import { ConflictException, Controller, Get, HttpCode, Inject, NotFoundException, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { WorkflowExecutionAlreadyStartedError, type Client } from '@temporalio/client';
import type pg from 'pg';
import { ConfigSchema, isWithinSendWindow, RETRY_ROUND_BASE, type Channel, type MessageOrigin, type MessageSpec, type RecipientRole } from '@onboarding/shared';
import { AdminGuard } from '../admin/admin.guard.js';
import type { ApiEnv } from '../env.js';
import { ENV, PG_POOL, TEMPORAL_CLIENT } from '../infra/infra.module.js';

/** Needs attention: what went wrong, and the one action that usually fixes it. */
@Controller('admin/attention-items')
@UseGuards(AdminGuard)
export class AttentionController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(TEMPORAL_CLIENT) private readonly client: Client,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

  @Get()
  async list(@Query('open') open?: string) {
    const { rows } = await this.pool.query(
      `SELECT i.id, i.student_id, s.first_name || ' ' || s.last_name AS student_name, i.reason, i.severity, i.detail,
              i.notification_id, i.created_at, i.virtual_created_at, i.resolved_at,
              CASE WHEN n.origin IS NOT NULL THEN 'retry'
                   WHEN i.reason IN ('stuck','reminders_exhausted','stalled')
                        AND s.current_stage IN ('awaiting_form','awaiting_install','awaiting_first_login','escalated','stalled') THEN 'resend'
              END AS action
         FROM attention_items i JOIN students s ON s.id = i.student_id LEFT JOIN notifications n ON n.id = i.notification_id
        WHERE ($1 = false OR i.resolved_at IS NULL)
        ORDER BY (i.resolved_at IS NULL) DESC, array_position(ARRAY['high','normal','low'], i.severity), i.id DESC LIMIT 200`,
      [open !== 'false'],
    );
    return { items: rows };
  }

  @Post(':id/resolve')
  @HttpCode(200)
  async resolve(@Param('id', ParseIntPipe) id: number) {
    const { rowCount } = await this.pool.query('UPDATE attention_items SET resolved_at = COALESCE(resolved_at, now()) WHERE id = $1', [id]);
    if (!rowCount) throw new NotFoundException(`attention item ${id} not found`);
    return { ok: true };
  }

  /**
   * Sends the failed message again to the current contact details, on the route that failed (so a parent who already
   * got the email does not get it twice). Once per item: the round, and so every outbox key, comes from the item id.
   * If it fails again, that raises a new item.
   */
  @Post(':id/retry')
  @HttpCode(200)
  async retry(@Param('id', ParseIntPipe) id: number) {
    const { rows } = await this.pool.query<{
      student_id: number; recipient: RecipientRole; channel: Channel; origin: MessageOrigin | null; config: unknown; virtual_now: Date;
    }>(
      `SELECT i.student_id, n.recipient, n.channel, n.origin, virtual_now() AS virtual_now,
              (SELECT config FROM config_versions ORDER BY version DESC LIMIT 1) AS config
         FROM attention_items i LEFT JOIN notifications n ON n.id = i.notification_id WHERE i.id = $1`,
      [id],
    );
    const item = rows[0];
    if (!item) throw new NotFoundException(`attention item ${id} not found`);
    if (!item.origin) throw new ConflictException('There is no message to send again for this item');
    const config = ConfigSchema.parse(item.config);
    if (!isWithinSendWindow(item.virtual_now.getTime(), config)) {
      throw new ConflictException(`Messages only go out between ${config.quietStart} and ${config.quietEnd} IST. Try again then.`);
    }

    const { origin } = item;
    const spec: MessageSpec = {
      ...origin,
      studentId: item.student_id,
      recipient: item.recipient,
      round: RETRY_ROUND_BASE + id,
      linkRound: origin.linkRound ?? origin.round ?? 0,
      onlyChannel: item.channel,
      virtualNow: item.virtual_now.toISOString(),
    };
    try {
      await this.client.workflow.start('NotifyWorkflow', { workflowId: `notify-retry-${id}`, taskQueue: this.env.TEMPORAL_TASK_QUEUE, args: [spec] });
    } catch (err) {
      if (!(err instanceof WorkflowExecutionAlreadyStartedError)) throw err; // a double click
    }
    return this.resolve(id);
  }
}
