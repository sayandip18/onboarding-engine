import {
  BadRequestException, Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, ParseIntPipe, Post, Query, UseGuards,
} from '@nestjs/common';
import { WorkflowNotFoundError, type Client } from '@temporalio/client';
import type pg from 'pg';
import { z } from 'zod';
import { ContactsSchema, StageSchema } from '@onboarding/shared';
import { QUERIES, workflowIdForStudent, type StageSnapshot } from '@onboarding/shared/lifecycle';
import { AdminGuard } from '../admin/admin.guard.js';
import { PG_POOL, TEMPORAL_CLIENT } from '../infra/infra.module.js';
import { inTransaction } from '../infra/transaction.js';

const ListQuery = z.object({
  stage: z.union([StageSchema, z.literal('not_started')]).optional(),
  stuck: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

/** Every student with time in stage (virtual) and whether that is over the stage's configured threshold. */
const PIPELINE = `
  SELECT s.id, s.first_name || ' ' || s.last_name AS name, c.name AS cro_name, s.current_stage, s.stage_entered_at, s.paused, s.trigger_source,
         CASE WHEN s.stage_entered_at IS NOT NULL THEN GREATEST(0, EXTRACT(EPOCH FROM virtual_now() - s.stage_entered_at))::float8 END AS seconds_in_stage,
         COALESCE(NOT s.paused AND virtual_now() - s.stage_entered_at > make_interval(mins =>
           (SELECT (config->'stuckThresholdMinutes'->>s.current_stage)::int FROM config_versions ORDER BY version DESC LIMIT 1)), false) AS stuck,
         (SELECT count(*)::int FROM attention_items i WHERE i.student_id = s.id AND i.resolved_at IS NULL) AS open_items
    FROM students s JOIN cros c ON c.id = s.cro_id`;

@Controller('admin')
@UseGuards(AdminGuard)
export class StudentsController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(TEMPORAL_CLIENT) private readonly client: Client,
  ) {}

  @Get('students')
  async list(@Query() query: unknown) {
    const p = ListQuery.safeParse(query);
    if (!p.success) throw new BadRequestException(p.error.issues);
    const { stage, stuck, q, limit, offset } = p.data;
    const { rows } = await this.pool.query<{ total: number }>(
      `SELECT *, count(*) OVER ()::int AS total FROM (${PIPELINE}) p
        WHERE ($1::text IS NULL OR COALESCE(current_stage, 'not_started') = $1) AND (NOT $2 OR stuck)
          AND ($3::text IS NULL OR strpos(lower(name), lower($3)) > 0 OR id::text = $3)
        ORDER BY stuck DESC, stage_entered_at NULLS LAST, id LIMIT $4 OFFSET $5`,
      [stage ?? null, stuck, q || null, limit, offset],
    );
    const counts = await this.pool.query(`SELECT COALESCE(current_stage, 'not_started') AS stage, count(*)::int AS n FROM students GROUP BY 1`);
    return { items: rows, total: rows[0]?.total ?? 0, counts: counts.rows };
  }

  /** Everything about one student except their messages, which come from the outbox endpoint. */
  @Get('students/:id')
  async detail(@Param('id', ParseIntPipe) id: number) {
    const one = async (sql: string) => (await this.pool.query(sql, [id])).rows;
    const [student] = await one(`SELECT * FROM (${PIPELINE}) p WHERE id = $1`);
    if (!student) throw new NotFoundException(`student ${id} not found`);
    const [[contacts], history, attention, [form], [activity]] = await Promise.all([
      one(`SELECT s.phone AS "studentPhone", g.name AS "parentName", g.phone AS "parentPhone", g.email AS "parentEmail",
                  g.preferred_channel AS "preferredChannel"
             FROM students s LEFT JOIN guardians g ON g.student_id = s.id WHERE s.id = $1`),
      one('SELECT stage, entered_at, source, reason FROM stage_history WHERE student_id = $1 ORDER BY id'),
      one('SELECT id, reason, severity, detail, virtual_created_at FROM attention_items WHERE student_id = $1 AND resolved_at IS NULL ORDER BY id DESC'),
      one('SELECT data FROM form_submissions WHERE student_id = $1'),
      one(`SELECT max(occurred_at) FILTER (WHERE type = 'login') AS last_login, max(occurred_at) FILTER (WHERE type = 'daily_log') AS last_log
             FROM engagement_events WHERE student_id = $1`),
    ]);
    let workflow: StageSnapshot | null = null;
    try {
      workflow = await this.client.workflow.getHandle(workflowIdForStudent(id)).query<StageSnapshot>(QUERIES.getStage);
    } catch (err) {
      if (!(err instanceof WorkflowNotFoundError)) throw err;
    }
    return { student, contacts, history, attention, form: form?.data ?? null, activity, workflow };
  }

  /** Fixing a wrong number is what makes retrying a failed message worthwhile. */
  @Post('students/:id/contacts')
  @HttpCode(200)
  async updateContacts(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const p = ContactsSchema.safeParse(body);
    if (!p.success) {
      throw new BadRequestException({ message: p.error.issues.map((i) => i.message).join('; '), issues: p.error.issues });
    }
    const c = p.data;
    await inTransaction(this.pool, async (db) => {
      const s = await db.query('UPDATE students SET phone = $2 WHERE id = $1', [id, c.studentPhone]);
      if (!s.rowCount) throw new NotFoundException(`student ${id} not found`);
      await db.query(
        `INSERT INTO guardians (student_id, name, phone, email, preferred_channel) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (student_id) DO UPDATE SET name = EXCLUDED.name, phone = EXCLUDED.phone, email = EXCLUDED.email, preferred_channel = EXCLUDED.preferred_channel`,
        [id, c.parentName, c.parentPhone, c.parentEmail, c.preferredChannel],
      );
    });
    return { ok: true };
  }
}
