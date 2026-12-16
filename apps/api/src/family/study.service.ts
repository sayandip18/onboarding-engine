import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type pg from 'pg';
import { hashToken, isTokenShaped } from '@onboarding/shared/node';
import { PG_POOL } from '../infra/infra.module.js';
import { OnboardingService } from '../onboarding/onboarding.service.js';

/** The daily study log the EngagementMonitor looks for (DESIGN s4.9). One per IST day is enough; more change nothing. */
@Injectable()
export class StudyService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService,
  ) {}

  async today(deviceToken: string | undefined) {
    const { studentId, now } = await this.authenticate(deviceToken);
    const { rowCount } = await this.pool.query(
      `SELECT 1 FROM engagement_events WHERE student_id = $1 AND type = 'daily_log' AND ${SAME_IST_DAY} LIMIT 1`,
      [studentId, now],
    );
    return { loggedToday: rowCount === 1 };
  }

  async log(deviceToken: string | undefined) {
    const { studentId, now } = await this.authenticate(deviceToken);
    await this.pool.query(
      `INSERT INTO engagement_events (student_id, type, occurred_at)
       SELECT $1, 'daily_log', $2 WHERE NOT EXISTS (
         SELECT 1 FROM engagement_events WHERE student_id = $1 AND type = 'daily_log' AND ${SAME_IST_DAY})`,
      [studentId, now],
    );
    return { loggedToday: true };
  }

  private async authenticate(deviceToken: string | undefined): Promise<{ studentId: number; now: Date }> {
    const { rows } = isTokenShaped(deviceToken)
      ? await this.pool.query<{ student_id: number }>(
          'SELECT student_id FROM app_devices WHERE token_hash = $1 AND first_login_at IS NOT NULL', [hashToken(deviceToken)])
      : { rows: [] };
    if (!rows[0]) throw new UnauthorizedException('Please log in again');
    return { studentId: rows[0].student_id, now: new Date(Date.now() + (await this.onboarding.currentClockOffsetMs())) };
  }
}

const SAME_IST_DAY = `(occurred_at AT TIME ZONE 'Asia/Kolkata')::date = ($2::timestamptz AT TIME ZONE 'Asia/Kolkata')::date`;
