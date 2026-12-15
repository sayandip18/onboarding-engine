import { ApplicationFailure, Context } from '@temporalio/activity';
import type pg from 'pg';
import type { ChainFailure, DeliveryPlan, RecipientRole, SendRequest, SendResult, Stage, TriggerSource } from '@onboarding/shared';
import { createMockProviders } from '../notifications/mock-provider.js';
import type { ProviderRegistry } from '../notifications/providers.js';
import { loadConfig, planDelivery, recordChainFailure, sendOne, sweepStaleDeliveries } from '../notifications/service.js';

export interface RecordStageInput {
  studentId: number;
  stage: Stage;
  /** Virtual time the stage was entered (workflow clock), ISO string. */
  enteredAt: string;
  source: string;
  reason?: string;
  triggerSource?: TriggerSource;
}

export interface RecordStageResult {
  changed: boolean;
}

/** Activities do all the I/O (DESIGN s3). Built from a pool so tests can inject their own. */
export function createActivities(pool: pg.Pool, providers: ProviderRegistry = createMockProviders(pool)) {
  return {
    /**
     * Single transaction: append stage_history and update students.current_stage / stage_entered_at
     * (DESIGN s4.7). Idempotent: if the student is already in `stage` it is a no-op, so retries and
     * replays after a crash never write a second history row.
     */
    async recordStage(input: RecordStageInput): Promise<RecordStageResult> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query<{ current_stage: string | null }>(
          'SELECT current_stage FROM students WHERE id = $1 FOR UPDATE',
          [input.studentId],
        );
        if (rows.length === 0) {
          throw ApplicationFailure.nonRetryable(`student ${input.studentId} not found`, 'StudentNotFound');
        }
        if (rows[0]!.current_stage === input.stage) {
          await client.query('COMMIT');
          return { changed: false };
        }
        await client.query(
          `INSERT INTO stage_history (student_id, stage, entered_at, source, reason) VALUES ($1,$2,$3,$4,$5)`,
          [input.studentId, input.stage, input.enteredAt, input.source, input.reason ?? null],
        );
        await client.query(
          `UPDATE students
              SET current_stage = $2, stage_entered_at = $3,
                  trigger_source = COALESCE(trigger_source, $4)
            WHERE id = $1`,
          [input.studentId, input.stage, input.enteredAt, input.triggerSource ?? null],
        );
        await client.query('COMMIT');
        return { changed: true };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },

    async setPaused(input: { studentId: number; paused: boolean }): Promise<void> {
      await pool.query('UPDATE students SET paused = $2 WHERE id = $1', [input.studentId, input.paused]);
    },

    /** Config is loaded through an activity so workflows pick up edits without a deploy (DESIGN s4.10). */
    async loadConfig() {
      return loadConfig(pool);
    },

    async planDelivery(input: { studentId: number; recipient: RecipientRole }): Promise<DeliveryPlan> {
      return planDelivery(pool, input.studentId, input.recipient);
    },

    /** One channel, exactly once per key. Throws on transient errors so Temporal retries. */
    async sendNotification(req: SendRequest): Promise<SendResult> {
      return sendOne({ pool, providers }, req, Context.current().info.attempt);
    },

    async recordChainFailure(f: ChainFailure): Promise<void> {
      await recordChainFailure(pool, f);
    },

    async sweepStaleDeliveries(): Promise<number> {
      return sweepStaleDeliveries(pool);
    },
  };
}

export type Activities = ReturnType<typeof createActivities>;
