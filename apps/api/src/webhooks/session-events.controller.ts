import { timingSafeEqual } from 'node:crypto';
import { BadRequestException, Body, Controller, Headers, HttpCode, Inject, Post, UnauthorizedException } from '@nestjs/common';
import type pg from 'pg';
import { z } from 'zod';
import type { ApiEnv } from '../env.js';
import { ENV, PG_POOL } from '../infra/infra.module.js';
import { inTransaction } from '../infra/transaction.js';
import { OnboardingService } from '../onboarding/onboarding.service.js';

const SessionEvent = z.object({
  /** The mentor system's own id: a redelivery is recognised by it. */
  eventId: z.string().min(1).max(200),
  studentId: z.number().int().positive(),
  type: z.enum(['pending', 'missed']),
  /** Defaults to the current virtual time. */
  occurredAt: z.iso.datetime({ offset: true }).optional(),
  sessionId: z.string().max(200).optional(),
});

/**
 * Mock of the mentor system (DESIGN s4.9). v1 records session events once each; acting on them (telling the student,
 * parent and CRO) is a later rule, so nothing is sent from here.
 */
@Controller('events')
export class SessionEventsController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService,
  ) {}

  @Post('session')
  @HttpCode(200)
  async session(@Headers('x-mentor-secret') secret: string | undefined, @Body() body: unknown) {
    const a = Buffer.from(secret ?? '');
    const b = Buffer.from(this.env.MENTOR_WEBHOOK_SECRET);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('invalid mentor secret');
    const parsed = SessionEvent.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const e = parsed.data;
    const occurredAt = e.occurredAt ?? new Date(Date.now() + (await this.onboarding.currentClockOffsetMs())).toISOString();

    return inTransaction(this.pool, async (db) => {
      const first = await db.query(
        `INSERT INTO webhook_events (provider, event_id, payload, processed_at) VALUES ('mentor', $1, $2, now()) ON CONFLICT DO NOTHING`,
        [e.eventId, JSON.stringify(e)],
      );
      if (!first.rowCount) return { status: 'duplicate' };
      const saved = await db.query(
        `INSERT INTO engagement_events (student_id, type, occurred_at, payload) SELECT id, $2, $3, $4 FROM students WHERE id = $1`,
        [e.studentId, `session_${e.type}`, occurredAt, JSON.stringify({ sessionId: e.sessionId ?? null })],
      );
      return { status: saved.rowCount ? 'recorded' : 'ignored_unknown_student' };
    });
  }
}
