import { BadRequestException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type pg from 'pg';
import { z } from 'zod';
import type { Logger } from '@onboarding/shared/node';
import { ENV, LOGGER, PG_POOL } from '../infra/infra.module.js';
import type { ApiEnv } from '../env.js';
import { OnboardingService } from '../onboarding/onboarding.service.js';
import { verifyRazorpaySignature } from './razorpay-signature.js';

const RazorpayEvent = z.object({
  event: z.string(),
  payload: z
    .object({
      payment: z.object({
        entity: z.object({ id: z.string().optional(), notes: z.record(z.string(), z.unknown()).nullish() }),
      }),
    })
    .partial()
    .optional(),
});

export type WebhookOutcome =
  | 'duplicate'
  | 'started'
  | 'already_onboarding'
  | 'ignored_event'
  | 'ignored_no_student'
  | 'ignored_unknown_student';

@Injectable()
export class WebhooksService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly log: Logger,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService,
  ) {}

  /**
   * Verify -> dedupe -> start (DESIGN s4.1). The event row is inserted first with a unique constraint;
   * processed_at is set only after the workflow start succeeded, so if we crash in between, Razorpay's
   * retry finishes the job instead of being swallowed as a "duplicate".
   */
  async handleRazorpay(rawBody: Buffer | undefined, signature: string | undefined, eventId: string | undefined) {
    if (!rawBody || !verifyRazorpaySignature(rawBody, signature, this.env.RAZORPAY_WEBHOOK_SECRET)) {
      throw new UnauthorizedException('invalid signature');
    }
    if (!eventId) throw new BadRequestException('missing x-razorpay-event-id');

    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('body is not valid JSON');
    }
    const parsed = RazorpayEvent.safeParse(json);
    if (!parsed.success) throw new BadRequestException('unexpected payload shape');

    await this.pool.query(
      `INSERT INTO webhook_events (provider, event_id, payload) VALUES ('razorpay', $1, $2)
       ON CONFLICT (provider, event_id) DO NOTHING`,
      [eventId, JSON.stringify(json)],
    );
    const { rows } = await this.pool.query<{ id: string; processed_at: Date | null }>(
      `SELECT id, processed_at FROM webhook_events WHERE provider = 'razorpay' AND event_id = $1`,
      [eventId],
    );
    const row = rows[0]!;
    if (row.processed_at) return { status: 'duplicate' as WebhookOutcome };

    const outcome = await this.process(parsed.data, eventId);
    await this.pool.query(`UPDATE webhook_events SET processed_at = now() WHERE id = $1 AND processed_at IS NULL`, [row.id]);
    return { status: outcome };
  }

  private async process(evt: z.infer<typeof RazorpayEvent>, eventId: string): Promise<WebhookOutcome> {
    if (evt.event !== 'payment.captured') return 'ignored_event';

    const raw = evt.payload?.payment?.entity.notes?.student_id;
    const studentId = Number(raw);
    if (raw === undefined || raw === null || !Number.isInteger(studentId) || studentId <= 0) {
      this.log.error({ eventId }, 'payment.captured without a valid notes.student_id');
      return 'ignored_no_student';
    }
    try {
      const res = await this.onboarding.startOnboarding(studentId, 'razorpay', `razorpay:${eventId}`);
      return res.alreadyOnboarding ? 'already_onboarding' : 'started';
    } catch (err) {
      if (err instanceof NotFoundException) {
        this.log.error({ eventId, studentId }, 'payment for unknown student');
        return 'ignored_unknown_student';
      }
      throw err; // Temporal/DB trouble: non-2xx so Razorpay retries; processed_at stays null
    }
  }
}
