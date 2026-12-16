import { WorkflowNotFoundError, type Client } from '@temporalio/client';
import type pg from 'pg';
import { QUERIES, workflowIdForStudent, type StageSnapshot } from '@onboarding/shared/lifecycle';
import { loadConfig } from './notifications/service.js';

const BATCH = 10;

interface DbRow {
  id: number;
  current_stage: string;
  paused: boolean;
}

/**
 * Compares each student's database stage with their workflow, which is the source of truth (DESIGN s4.7), and
 * raises a drift item when they differ. Closes it again once they agree.
 */
export async function reconcileStages(pool: pg.Pool, client: Client, recheckMs = 3000): Promise<number> {
  const { rows } = await pool.query<DbRow>('SELECT id, current_stage, paused FROM students WHERE current_stage IS NOT NULL ORDER BY id');
  let drifted = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const found = await Promise.all(rows.slice(i, i + BATCH).map(async (row) => {
      if (!(await drift(client, row))) return null;
      // A transition writes the database just before the workflow moves on, so look again before crying wolf.
      await new Promise((r) => setTimeout(r, recheckMs));
      const fresh = await pool.query<DbRow>('SELECT id, current_stage, paused FROM students WHERE id = $1', [row.id]);
      const detail = fresh.rows[0] ? await drift(client, fresh.rows[0]) : null;
      return detail && { id: row.id, detail };
    }));
    const bad = found.filter((f) => f !== null);
    drifted += bad.length;
    for (const f of bad) {
      await pool.query(
        `INSERT INTO attention_items (student_id, reason, severity, detail) VALUES ($1,'stage_drift','high',$2) ON CONFLICT DO NOTHING`,
        [f.id, JSON.stringify(f.detail)],
      );
    }
    const agreed = rows.slice(i, i + BATCH).map((r) => r.id).filter((id) => !bad.some((f) => f.id === id));
    await pool.query(
      `UPDATE attention_items SET resolved_at = now() WHERE reason = 'stage_drift' AND resolved_at IS NULL AND student_id = ANY($1)`,
      [agreed],
    );
  }
  return drifted;
}

async function drift(client: Client, row: DbRow): Promise<Record<string, unknown> | null> {
  try {
    const wf = await client.workflow.getHandle(workflowIdForStudent(row.id)).query<StageSnapshot>(QUERIES.getStage);
    if (wf.stage === row.current_stage && wf.paused === row.paused) return null;
    return { database: row.current_stage, workflow: wf.stage, databasePaused: row.paused, workflowPaused: wf.paused };
  } catch (err) {
    if (err instanceof WorkflowNotFoundError) return { database: row.current_stage, workflow: 'not found' };
    throw err;
  }
}

/**
 * Raises a low-severity item for students over their stage's threshold, once per stage visit, and closes items that
 * no longer apply because the student has moved on. Paused students are not stuck: someone is holding them.
 */
export async function sweepStuckStudents(pool: pg.Pool): Promise<number> {
  const { config } = await loadConfig(pool);
  await pool.query(
    `UPDATE attention_items i SET resolved_at = now() FROM students s
      WHERE s.id = i.student_id AND i.resolved_at IS NULL AND (
            (i.reason = 'stuck' AND (i.detail->>'stage', (i.detail->>'since')::timestamptz) IS DISTINCT FROM (s.current_stage, s.stage_entered_at))
         OR (i.reason = 'reminders_exhausted' AND s.current_stage NOT IN ('escalated','stalled'))
         OR (i.reason = 'stalled' AND s.current_stage <> 'stalled'))`,
  );
  const res = await pool.query(
    `INSERT INTO attention_items (student_id, reason, severity, detail)
     SELECT s.id, 'stuck', 'low', jsonb_build_object('stage', s.current_stage, 'since', s.stage_entered_at)
       FROM students s
      WHERE NOT s.paused
        AND virtual_now() - s.stage_entered_at > make_interval(mins => ($1::jsonb->>s.current_stage)::int)
        AND NOT EXISTS (SELECT 1 FROM attention_items i WHERE i.student_id = s.id AND i.reason = 'stuck'
                           AND (i.detail->>'since')::timestamptz = s.stage_entered_at)
     ON CONFLICT DO NOTHING`,
    [JSON.stringify(config.stuckThresholdMinutes)],
  );
  return res.rowCount ?? 0;
}
