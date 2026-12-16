import { Inject, Injectable } from '@nestjs/common';
import type { Client } from '@temporalio/client';
import type pg from 'pg';
import { SIGNALS, workflowIdForStudent, type FamilyEvent } from '@onboarding/shared/lifecycle';
import { PG_POOL, TEMPORAL_CLIENT } from '../infra/infra.module.js';

/**
 * Turns something the family did into exactly one workflow signal. Two steps, so nothing is lost or doubled:
 * record() commits with the business data, then signalOnce() signals and stamps signalled_at. If we die in between,
 * the caller sees an error and the retry finishes the job.
 */
@Injectable()
export class FamilyEventsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(TEMPORAL_CLIENT) private readonly client: Client,
  ) {}

  async record(db: pg.Pool | pg.PoolClient, studentId: number, event: FamilyEvent, at: Date): Promise<void> {
    await db.query(
      `INSERT INTO lifecycle_events (student_id, event, occurred_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [studentId, event, at],
    );
  }

  /** The row lock serialises concurrent requests, so only the first one signals. */
  async signalOnce(studentId: number, event: FamilyEvent): Promise<void> {
    await inTransaction(this.pool, async (db) => {
      const { rows } = await db.query<{ signalled_at: Date | null }>(
        'SELECT signalled_at FROM lifecycle_events WHERE student_id = $1 AND event = $2 FOR UPDATE',
        [studentId, event],
      );
      if (!rows[0] || rows[0].signalled_at) return;
      await this.client.workflow.getHandle(workflowIdForStudent(studentId)).signal(SIGNALS[event]);
      await db.query('UPDATE lifecycle_events SET signalled_at = now() WHERE student_id = $1 AND event = $2', [studentId, event]);
    });
  }
}

export async function inTransaction<T>(pool: pg.Pool, fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await fn(db);
    await db.query('COMMIT');
    return result;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    db.release();
  }
}
