import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type pg from 'pg';
import {
  AnswerRejectedError, answerQuestion, interpretAnswer, intakeView, QuestionSetSchema, reconcile, ruleBasedInterpreter, validateQuestionSet,
  type Answer, type AnswerOutcome, type AnswerValue, type QuestionSet,
} from '@onboarding/shared';
import { PG_POOL } from '../infra/infra.module.js';
import { inTransaction } from '../infra/transaction.js';

/** Versioned question sets (DESIGN s4.8): published versions never change; publishing adds a new one. */
@Injectable()
export class QuestionsService {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async list() {
    const { rows } = await this.pool.query(
      `SELECT q.version, q.status, q.published_at, count(s.id)::int AS students
         FROM question_sets q LEFT JOIN students s ON s.question_set_version = q.version
        GROUP BY q.id ORDER BY q.version DESC`,
    );
    return { items: rows };
  }

  async get(version: number, db: pg.Pool | pg.PoolClient = this.pool): Promise<{ version: number; set: QuestionSet }> {
    const { rows } = await db.query<{ json: unknown }>('SELECT json FROM question_sets WHERE version = $1', [version]);
    if (!rows[0]) throw new NotFoundException(`question set v${version} not found`);
    return { version, set: QuestionSetSchema.parse(rows[0].json) };
  }

  /** `baseVersion` is the live version the editor started from: publishing over someone else's change is refused. */
  async publish(input: unknown, baseVersion: number): Promise<{ version: number }> {
    const issues = validateQuestionSet(input);
    if (issues.length) throw new BadRequestException({ message: 'The question set has problems', issues });
    const set = QuestionSetSchema.parse(input);
    return inTransaction(this.pool, async (db) => {
      // Concurrent publishers queue on this row; the loser then finds it is no longer the live one.
      const archived = await db.query(`UPDATE question_sets SET status = 'archived' WHERE version = $1 AND status = 'published'`, [baseVersion]);
      if (!archived.rowCount) throw new ConflictException(`v${baseVersion} is no longer the live version. Load the live version and apply your changes to it.`);
      const { rows } = await db.query<{ version: number }>(
        `INSERT INTO question_sets (version, status, json, published_at)
         VALUES ((SELECT max(version) + 1 FROM question_sets), 'published', $1, now()) RETURNING version`,
        [JSON.stringify(set)],
      );
      return rows[0]!;
    });
  }

  /** One answer through the engine; free text is turned into tags first. */
  async applyAnswer(set: QuestionSet, answers: Answer[], questionId: string, value: AnswerValue): Promise<AnswerOutcome> {
    const node = set.nodes.find((n) => n.id === questionId);
    if (node?.type !== 'text' || typeof value !== 'string') return answerQuestion(set, answers, questionId, value);
    const tags = await interpretAnswer(ruleBasedInterpreter, { question: node.text, answer: value });
    try {
      return answerQuestion(set, answers, questionId, value, tags);
    } catch (err) {
      // Our reading of the text clashes with an earlier answer: keep the text, drop the reading.
      if (err instanceof AnswerRejectedError && tags.length) return answerQuestion(set, answers, questionId, value, []);
      throw err;
    }
  }

  /** Stateless dry run for the editor: exactly what a student would see, plus the facts behind it. */
  async simulate(input: unknown, answers: Answer[], step?: { questionId: string; value: AnswerValue }) {
    const issues = validateQuestionSet(input);
    if (issues.length) throw new BadRequestException({ message: 'Fix the problems before simulating', issues });
    const set = QuestionSetSchema.parse(input);
    try {
      const outcome = step ? await this.applyAnswer(set, answers, step.questionId, step.value) : { answers, dropped: [] };
      return {
        answers: outcome.answers,
        removed: outcome.dropped,
        facts: [...reconcile(set, outcome.answers).facts],
        view: intakeView(set, outcome.answers),
      };
    } catch (err) {
      if (err instanceof AnswerRejectedError) throw new BadRequestException(err.message);
      throw err;
    }
  }
}
