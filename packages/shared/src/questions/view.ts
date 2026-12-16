import { contentBlocksFor, nextQuestion, reconcile } from './engine.js';
import type { Answer, AnswerValue, QuestionNode, QuestionSet } from './types.js';

export interface QuestionView {
  id: string;
  text: string;
  type: QuestionNode['type'];
  options: { id: string; label: string }[];
}

/** What a student may see right now. Never includes tags, rules, or questions that do not apply to them. */
export interface IntakeView {
  /** Null when there is nothing left to ask. */
  question: QuestionView | null;
  answered: { question: QuestionView; value: AnswerValue }[];
  content: { id: string; title: string; body: string }[];
}

const viewOf = (n: QuestionNode): QuestionView => ({
  id: n.id,
  text: n.text,
  type: n.type,
  options: (n.options ?? []).map(({ id, label }) => ({ id, label })),
});

/** Built from current facts on every call (DESIGN s4.8): nothing about eligibility is cached. */
export function intakeView(set: QuestionSet, answers: Answer[]): IntakeView {
  const { answers: kept } = reconcile(set, answers);
  const next = nextQuestion(set, kept);
  return {
    question: next && viewOf(next),
    answered: kept.map((a) => ({ question: viewOf(set.nodes.find((n) => n.id === a.questionId)!), value: a.value })),
    content: contentBlocksFor(set, kept).map(({ id, title, body }) => ({ id, title, body })),
  };
}
