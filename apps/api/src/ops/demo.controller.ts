import { BadRequestException, Body, Controller, ForbiddenException, HttpCode, Inject, Post, UseGuards } from '@nestjs/common';
import { WorkflowNotFoundError, type Client } from '@temporalio/client';
import type pg from 'pg';
import { z } from 'zod';
import { monitorWorkflowIdForStudent, workflowIdForStudent } from '@onboarding/shared/lifecycle';
import { seedDatabase } from '@onboarding/shared/node';
import { AdminGuard } from '../admin/admin.guard.js';
import type { ApiEnv } from '../env.js';
import { ENV, PG_POOL, TEMPORAL_CLIENT } from '../infra/infra.module.js';
import { inTransaction } from '../infra/transaction.js';
import { signRazorpayBody } from '../webhooks/razorpay-signature.js';
import { WebhooksService } from '../webhooks/webhooks.service.js';

const PaymentBody = z.object({ studentId: z.number().int().positive() });

/** Demo-only controls. Off wherever the virtual clock is off, so never available in production. */
@Controller('admin/demo')
@UseGuards(AdminGuard)
export class DemoController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(TEMPORAL_CLIENT) private readonly client: Client,
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(WebhooksService) private readonly webhooks: WebhooksService,
  ) {}

  /**
   * Plays Razorpay: a signed payment webhook through the real handler. The event id is fixed per student, so a
   * second click is a redelivery of the same event.
   */
  @Post('payment')
  @HttpCode(200)
  payment(@Body() body: unknown) {
    this.assertDemo();
    const p = PaymentBody.safeParse(body);
    if (!p.success) throw new BadRequestException(p.error.issues);
    const { studentId } = p.data;
    const raw = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: `pay_demo_${studentId}`, notes: { student_id: String(studentId) } } } },
    });
    return this.webhooks.handleRazorpay(Buffer.from(raw), signRazorpayBody(raw, this.env.RAZORPAY_WEBHOOK_SECRET), `evt_demo_${studentId}`);
  }

  /** Back to the seed data: workflows, students, messages, config, question sets and the clock. */
  @Post('reset')
  @HttpCode(200)
  async reset() {
    this.assertDemo();
    // Workflows first, so nothing writes while the tables are emptied. A terminated workflow may start again.
    const { rows } = await this.pool.query<{ id: number }>('SELECT id FROM students WHERE current_stage IS NOT NULL');
    const ids = rows.flatMap((r) => [workflowIdForStudent(r.id), monitorWorkflowIdForStudent(r.id)]);
    for (let i = 0; i < ids.length; i += 20) await Promise.all(ids.slice(i, i + 20).map((id) => this.terminate(id)));

    await inTransaction(this.pool, async (db) => {
      await db.query(
        `TRUNCATE students, cros, question_sets, config_versions, templates, webhook_events, idempotency_keys,
                  mock_provider_messages, failure_injection CASCADE`,
      );
      await db.query(`ALTER SEQUENCE config_versions_version_seq RESTART`);
      await db.query('UPDATE clock SET offset_ms = 0, updated_at = now() WHERE id = 1');
      await seedDatabase(db);
    });
    return { ok: true, workflowsStopped: ids.length };
  }

  private async terminate(workflowId: string): Promise<void> {
    try {
      await this.client.workflow.getHandle(workflowId).terminate('demo reset');
    } catch (err) {
      if (!(err instanceof WorkflowNotFoundError)) throw err; // never started, or already over
    }
  }

  private assertDemo() {
    if (!this.env.CLOCK_WARP_ENABLED) throw new ForbiddenException('demo controls are disabled in this environment');
  }
}
