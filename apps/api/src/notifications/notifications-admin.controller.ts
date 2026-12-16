import {
  BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, ParseIntPipe, Post, Query, UseGuards,
} from '@nestjs/common';
import { WorkflowExecutionAlreadyStartedError, type Client } from '@temporalio/client';
import type pg from 'pg';
import { z } from 'zod';
import { CHANNELS, RECIPIENT_ROLES, type MessageSpec } from '@onboarding/shared';
import { ENV, PG_POOL, TEMPORAL_CLIENT } from '../infra/infra.module.js';
import type { ApiEnv } from '../env.js';
import { AdminGuard } from '../admin/admin.guard.js';
import { OnboardingService } from '../onboarding/onboarding.service.js';

const INJECTION_MODES = ['transient_error', 'invalid_number', 'bounce', 'no_receipt', 'delivery_failed'] as const;

const InjectionBody = z.object({
  channel: z.enum(CHANNELS).nullish(),
  studentId: z.number().int().positive().nullish(),
  recipient: z.enum(RECIPIENT_ROLES).nullish(),
  mode: z.enum(INJECTION_MODES),
  /** Fail the next N sends, then switch off. Omit for "until removed". */
  remaining: z.number().int().min(1).max(1000).nullish(),
});

const TestBody = z.object({
  studentId: z.number().int().positive(),
  recipient: z.enum(RECIPIENT_ROLES),
  /** Reuse the same key to make a click idempotent; omit for a fresh send. */
  idempotencyKey: z.string().min(8).max(100).optional(),
});

const ListQuery = z.object({
  studentId: z.coerce.number().int().positive().optional(),
  status: z.enum(['queued', 'sending', 'sent', 'delivered', 'failed', 'dead']).optional(),
  channel: z.enum(CHANNELS).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** Stable non-negative 31-bit hash, so one client key always maps to one delivery key. */
function stableHash(text: string): number {
  let h = 0;
  for (const ch of text) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return h & 0x7fffffff;
}

@Controller('admin')
@UseGuards(AdminGuard)
export class NotificationsAdminController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(TEMPORAL_CLIENT) private readonly client: Client,
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService,
  ) {}

  /** The outbox: every notification with its attempts (what was sent, channel, status, attempts). */
  @Get('notifications')
  async list(@Query() query: unknown) {
    const parsed = ListQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const q = parsed.data;
    const { rows } = await this.pool.query(
      `SELECT n.id, n.idempotency_key, n.student_id, s.first_name AS student_name, n.recipient, n.channel, n.template,
              n.status, n.config_version, n.rendered, n.created_at, n.sent_at, n.virtual_sent_at, n.virtual_due_at,
              -- Stored bodies have links masked; the mock provider's inbox is what the family would have received.
              (SELECT m.body FROM mock_provider_messages m
                WHERE m.channel = n.channel AND m.idempotency_key = n.idempotency_key) AS mock_inbox_body,
              COALESCE(json_agg(json_build_object(
                'attemptNo', a.attempt_no, 'channel', a.channel, 'errorClass', a.error_class,
                'providerMessageId', a.provider_message_id, 'response', a.response, 'at', a.created_at
              ) ORDER BY a.id) FILTER (WHERE a.id IS NOT NULL), '[]'::json) AS attempts
         FROM notifications n
         JOIN students s ON s.id = n.student_id
         LEFT JOIN notification_attempts a ON a.notification_id = n.id
        WHERE ($1::int IS NULL OR n.student_id = $1) AND ($2::text IS NULL OR n.status = $2) AND ($3::text IS NULL OR n.channel = $3)
        GROUP BY n.id, s.first_name
        ORDER BY n.id DESC LIMIT $4 OFFSET $5`,
      [q.studentId ?? null, q.status ?? null, q.channel ?? null, q.limit, q.offset],
    );
    return { items: rows };
  }

  /** Starts a one-shot delivery (the same engine real messages use), handy for the failure-injection demo. */
  @Post('notifications/test')
  @HttpCode(200)
  async sendTest(@Body() body: unknown) {
    const parsed = TestBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const { studentId, recipient, idempotencyKey } = parsed.data;
    const exists = await this.pool.query('SELECT 1 FROM students WHERE id = $1', [studentId]);
    if (!exists.rowCount) throw new NotFoundException(`student ${studentId} not found`);

    const offset = await this.onboarding.currentClockOffsetMs();
    const round = idempotencyKey ? stableHash(idempotencyKey) : Math.floor(Date.now() / 1000);
    const spec: MessageSpec = {
      studentId, recipient, kind: 'test-message', round, bypassQuietHours: true,
      virtualNow: new Date(Date.now() + offset).toISOString(),
    };
    const workflowId = `notify-test-${studentId}-${recipient}-${idempotencyKey ?? round}`;
    try {
      await this.client.workflow.start('NotifyWorkflow', { workflowId, taskQueue: this.env.TEMPORAL_TASK_QUEUE, args: [spec] });
      return { workflowId, started: true };
    } catch (err) {
      if (err instanceof WorkflowExecutionAlreadyStartedError) return { workflowId, started: false };
      throw err;
    }
  }

  @Get('failure-injection')
  async injections() {
    const { rows } = await this.pool.query('SELECT id, channel, student_id, recipient, mode, remaining, active, created_at FROM failure_injection ORDER BY id DESC LIMIT 100');
    return { items: rows };
  }

  @Post('failure-injection')
  @HttpCode(200)
  async addInjection(@Body() body: unknown) {
    const parsed = InjectionBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const b = parsed.data;
    const { rows } = await this.pool.query(
      'INSERT INTO failure_injection (channel, student_id, recipient, mode, remaining) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [b.channel ?? null, b.studentId ?? null, b.recipient ?? null, b.mode, b.remaining ?? null],
    );
    return { id: rows[0].id };
  }

  @Delete('failure-injection/:id')
  async removeInjection(@Param('id', ParseIntPipe) id: number) {
    await this.pool.query('UPDATE failure_injection SET active = false WHERE id = $1', [id]);
    return { ok: true };
  }

  @Post('failure-injection/clear')
  @HttpCode(200)
  async clearInjections() {
    const res = await this.pool.query('UPDATE failure_injection SET active = false WHERE active');
    return { cleared: res.rowCount };
  }

  @Get('attention-items')
  async attention(@Query('open') open?: string) {
    const onlyOpen = open !== 'false';
    const { rows } = await this.pool.query(
      `SELECT i.id, i.student_id, s.first_name AS student_name, i.reason, i.severity, i.detail, i.notification_id, i.created_at, i.resolved_at
         FROM attention_items i JOIN students s ON s.id = i.student_id
        WHERE ($1::boolean = false OR i.resolved_at IS NULL)
        ORDER BY i.id DESC LIMIT 200`,
      [onlyOpen],
    );
    return { items: rows };
  }
}
