import { BadRequestException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type pg from 'pg';
import { AnswerRejectedError, intakeView, type Answer, type AnswerValue, type IntakeView, type QuestionSet } from '@onboarding/shared';
import { hashToken, isTokenShaped } from '@onboarding/shared/node';
import { PG_POOL } from '../infra/infra.module.js';
import { inTransaction } from '../infra/transaction.js';
import { OnboardingService } from '../onboarding/onboarding.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { FamilyEventsService } from './family-events.service.js';

export interface IntakeResult extends IntakeView {
  /**
   * How many later answers an edit invalidated. A count only: naming them would show, say, an exam question to a
   * student who just said they are not preparing for one.
   */
  removedAnswers: number;
}

/**
 * Adaptive intake (DESIGN s4.8). Answers are stored per student in the order first given; the engine decides
 * everything else from them on every request.
 */
@Injectable()
export class IntakeService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService,
    @Inject(QuestionsService) private readonly questions: QuestionsService,
    @Inject(FamilyEventsService) private readonly events: FamilyEventsService,
  ) {}

  open(deviceToken: string | undefined): Promise<IntakeResult> {
    return this.run(deviceToken, async (_db, _ctx, answers) => ({ answers, removed: 0 }));
  }

  /** Answers the current question or edits an earlier one. Repeating the same answer changes nothing. */
  answer(deviceToken: string | undefined, questionId: string, value: AnswerValue): Promise<IntakeResult> {
    return this.run(deviceToken, async (db, ctx, before) => {
      const outcome = await this.questions.applyAnswer(ctx.set, before, questionId, value).catch((err: unknown) => {
        if (err instanceof AnswerRejectedError) throw new BadRequestException('That answer does not fit this question. Please check it and try again.');
        throw err;
      });
      const saved = outcome.answers.find((a) => a.questionId === questionId)!;
      // The upsert keeps the row id, and so the answer's place in the order.
      await db.query(
        `INSERT INTO answers (student_id, question_set_version, question_id, answer, tags, answered_at) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (student_id, question_id) DO UPDATE SET answer = EXCLUDED.answer, tags = EXCLUDED.tags, answered_at = EXCLUDED.answered_at`,
        [ctx.studentId, ctx.version, questionId, JSON.stringify(value), saved.tags ?? [], ctx.now],
      );
      await db.query('DELETE FROM answers WHERE student_id = $1 AND question_id = ANY($2)', [ctx.studentId, outcome.dropped.map((d) => d.questionId)]);
      return { answers: outcome.answers, removed: outcome.dropped.length };
    });
  }

  /** Authenticates, locks the student (so concurrent answers apply one at a time), runs `fn` and reports completion. */
  private async run(
    deviceToken: string | undefined,
    fn: (
      db: pg.PoolClient,
      ctx: { studentId: number; version: number; set: QuestionSet; now: Date },
      answers: Answer[],
    ) => Promise<{ answers: Answer[]; removed: number }>,
  ): Promise<IntakeResult> {
    if (!isTokenShaped(deviceToken)) throw notLoggedIn();
    const now = new Date(Date.now() + (await this.onboarding.currentClockOffsetMs()));

    const { studentId, view, removed } = await inTransaction(this.pool, async (db) => {
      // The first login must have reached the workflow, or it would ignore the completion signal that follows.
      const student = await db.query<{ id: number; question_set_version: number | null }>(
        `SELECT s.id, s.question_set_version FROM students s
           JOIN app_devices d ON d.student_id = s.id AND d.token_hash = $1 AND d.first_login_at IS NOT NULL
           JOIN lifecycle_events e ON e.student_id = s.id AND e.event = 'firstLogin' AND e.signalled_at IS NOT NULL
            FOR UPDATE OF s`,
        [hashToken(deviceToken)],
      );
      if (!student.rows[0]) throw notLoggedIn();
      const studentId = student.rows[0].id;
      const version = student.rows[0].question_set_version ?? (await this.pin(db, studentId));
      const { set } = await this.questions.get(version, db);
      const stored = await db.query<{ question_id: string; answer: AnswerValue; tags: string[] }>(
        'SELECT question_id, answer, tags FROM answers WHERE student_id = $1 ORDER BY id',
        [studentId],
      );
      const before = stored.rows.map((r): Answer => ({ questionId: r.question_id, value: r.answer, tags: r.tags }));
      const { answers, removed } = await fn(db, { studentId, version, set, now }, before);
      const view = intakeView(set, answers);
      if (!view.question) await this.events.record(db, studentId, 'intakeCompleted', now);
      return { studentId, view, removed };
    });

    // Also on a plain open: if a crash lost the signal after the last answer, reopening the app delivers it.
    if (!view.question) await this.events.signalOnce(studentId, 'intakeCompleted');
    return { ...view, removedAnswers: removed };
  }

  private async pin(db: pg.PoolClient, studentId: number): Promise<number> {
    const { rows } = await db.query<{ question_set_version: number }>(
      `UPDATE students SET question_set_version = (SELECT version FROM question_sets WHERE status = 'published')
        WHERE id = $1 RETURNING question_set_version`,
      [studentId],
    );
    return rows[0]!.question_set_version;
  }
}

const notLoggedIn = () => new UnauthorizedException('Please log in again');
