// Deterministic question engine (DESIGN s4.8). Pure functions, no I/O, no LLM: next question, content
// gating and contradiction handling must be auditable, so they are plain set logic over tags.
import type { Answer, AnswerValue, ContentBlock, QuestionNode, QuestionSet } from './types.js';

export class AnswerRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnswerRejectedError';
  }
}

const MAX_TEXT_LENGTH = 2000;

export type Facts = ReadonlySet<string>;

function indexNodes(set: QuestionSet): Map<string, QuestionNode> {
  return new Map(set.nodes.map((n) => [n.id, n]));
}

export function isEligible(item: { requires?: string[]; excludes?: string[] }, facts: Facts): boolean {
  return (item.requires ?? []).every((t) => facts.has(t)) && !(item.excludes ?? []).some((t) => facts.has(t));
}

const asArray = (v: AnswerValue): string[] => (Array.isArray(v) ? v : [v]);

/** Tags an answer asserts. */
export function answerTags(node: QuestionNode, answer: Answer): string[] {
  if (node.type === 'text') return [...new Set(answer.tags ?? [])];
  const chosen = new Set(asArray(answer.value));
  return [...new Set((node.options ?? []).filter((o) => chosen.has(o.id)).flatMap((o) => o.assertTags ?? []))];
}

/** Null when the value is well-formed for the node, else a reason. */
export function validateAnswerValue(node: QuestionNode, value: AnswerValue): string | null {
  if (node.type === 'text') {
    if (typeof value !== 'string' || value.trim() === '') return 'text answer must be a non-empty string';
    if (value.length > MAX_TEXT_LENGTH) return `text answer longer than ${MAX_TEXT_LENGTH} characters`;
    return null;
  }
  const ids = new Set((node.options ?? []).map((o) => o.id));
  if (node.type === 'single') {
    if (typeof value !== 'string' || !ids.has(value)) return 'unknown option';
    return null;
  }
  if (!Array.isArray(value) || value.length === 0) return 'select at least one option';
  if (new Set(value).size !== value.length) return 'duplicate options';
  if (!value.every((v) => ids.has(v))) return 'unknown option';
  return null;
}

export interface Reconciled {
  /** Answers that are still valid, in their original order. */
  answers: Answer[];
  /** Question ids whose answers were dropped, with the reason. */
  dropped: { questionId: string; reason: string }[];
  facts: Set<string>;
}

/**
 * Contradiction guard. Replays answers in order (earlier answers win) and keeps an answer only if
 *  - its node exists and the value is well-formed,
 *  - the node is eligible (requires met, excludes absent) against the facts built so far, and
 *  - nothing it asserts is excluded by a node already kept.
 * So after editing an earlier answer, every dependent answer that no longer holds is dropped and facts
 * are recomputed from what remains. The result is always globally consistent (see checkConsistency).
 */
export function reconcile(set: QuestionSet, answers: Answer[]): Reconciled {
  const nodes = indexNodes(set);
  const kept: Answer[] = [];
  const dropped: Reconciled['dropped'] = [];
  const facts = new Set<string>();
  const excluded = new Set<string>();
  const seen = new Set<string>();

  for (const a of answers) {
    const node = nodes.get(a.questionId);
    const drop = (reason: string) => void dropped.push({ questionId: a.questionId, reason });
    if (!node) {
      drop('unknown question');
      continue;
    }
    if (seen.has(a.questionId)) {
      drop('duplicate answer');
      continue;
    }
    const bad = validateAnswerValue(node, a.value);
    if (bad) {
      drop(bad);
      continue;
    }
    if (!isEligible(node, facts)) {
      drop('not eligible given earlier answers');
      continue;
    }
    const tags = answerTags(node, a);
    const conflict = tags.find((t) => excluded.has(t) || (node.excludes ?? []).includes(t));
    if (conflict) {
      drop(`asserts "${conflict}", which an earlier answer excludes`);
      continue;
    }
    seen.add(a.questionId);
    kept.push(a);
    tags.forEach((t) => facts.add(t));
    (node.excludes ?? []).forEach((t) => excluded.add(t));
  }
  return { answers: kept, dropped, facts };
}

/** Violations of the invariants for a given answer list (empty = consistent). Used by tests and as a runtime assertion. */
export function checkConsistency(set: QuestionSet, answers: Answer[]): string[] {
  const nodes = indexNodes(set);
  const problems: string[] = [];
  const facts = new Set<string>();
  const prior = new Set<string>();
  for (const a of answers) {
    const node = nodes.get(a.questionId);
    if (!node) {
      problems.push(`${a.questionId}: unknown question`);
      continue;
    }
    if (!(node.requires ?? []).every((t) => prior.has(t))) problems.push(`${node.id}: requires not met by earlier answers`);
    answerTags(node, a).forEach((t) => {
      facts.add(t);
      prior.add(t);
    });
  }
  for (const a of answers) {
    const node = nodes.get(a.questionId);
    const hit = (node?.excludes ?? []).find((t) => facts.has(t));
    if (node && hit) problems.push(`${node.id}: excluded by fact "${hit}"`);
  }
  return problems;
}

function matchesBranch(
  b: NonNullable<QuestionNode['branches']>[number],
  answer: Answer,
  tags: string[],
): boolean {
  const chosen = new Set(typeof answer.value === 'string' ? [answer.value] : answer.value);
  return (b.when.optionIds ?? []).some((id) => chosen.has(id)) || (b.when.tags ?? []).some((t) => tags.includes(t));
}

/**
 * The next question to show, or null when onboarding questions are complete.
 * Order: the matching branch of an answered node (if its target is eligible and unanswered), else that node's
 * defaultNext (same checks), else the highest-priority eligible unanswered node. Eligibility is always
 * re-evaluated against the current facts, never cached.
 */
export function nextQuestion(set: QuestionSet, answers: Answer[]): QuestionNode | null {
  const nodes = indexNodes(set);
  const { answers: kept, facts } = reconcile(set, answers);
  const answered = new Set(kept.map((a) => a.questionId));
  const candidate = (id: string | undefined): QuestionNode | undefined => {
    const n = id ? nodes.get(id) : undefined;
    return n && !answered.has(n.id) && isEligible(n, facts) ? n : undefined;
  };

  // Scan answers in order and take the first node whose intended next question is still open. For a
  // straight run this is just the last answer's successor; after an edit it resumes from the edited
  // node, so questions skipped by the old path are asked instead of being left for the very end.
  for (const a of kept) {
    const node = nodes.get(a.questionId)!;
    const tags = answerTags(node, a);
    // The intended successor: first matching branch whose target is eligible, else defaultNext if eligible.
    // If it is already answered, this node's part of the flow is done (do not fall through to defaultNext).
    const targets = [
      ...(node.branches ?? []).filter((b) => matchesBranch(b, a, tags)).map((b) => b.goto),
      ...(node.defaultNext ? [node.defaultNext] : []),
    ];
    const intended = targets.map((id) => nodes.get(id)).find((n) => n && isEligible(n, facts));
    if (intended && !answered.has(intended.id)) return intended;
  }

  let best: QuestionNode | null = null;
  for (const n of set.nodes) {
    if (!candidate(n.id)) continue;
    if (best === null || n.priority > best.priority) best = n; // ties keep the earlier node: stable
  }
  return best;
}

/** Content blocks the student may see right now: eligible against current facts (never cached). */
export function contentBlocksFor(set: QuestionSet, answers: Answer[]): ContentBlock[] {
  const { facts } = reconcile(set, answers);
  return (set.contentBlocks ?? []).filter((b) => isEligible(b, facts));
}

export interface AnswerOutcome {
  answers: Answer[];
  /** Other answers dropped because this change made them contradictory. */
  dropped: { questionId: string; reason: string }[];
}

/**
 * Records or edits an answer. An edit replaces the answer in place, then dependent answers that no longer
 * hold are dropped. Throws AnswerRejectedError when the answer itself cannot be accepted.
 */
export function answerQuestion(
  set: QuestionSet,
  answers: Answer[],
  questionId: string,
  value: AnswerValue,
  tags?: string[],
): AnswerOutcome {
  const next: Answer = { questionId, value, ...(tags ? { tags } : {}) };
  const idx = answers.findIndex((a) => a.questionId === questionId);
  const candidate = idx >= 0 ? answers.map((a, i) => (i === idx ? next : a)) : [...answers, next];
  const result = reconcile(set, candidate);
  if (!result.answers.some((a) => a.questionId === questionId)) {
    const why = result.dropped.find((d) => d.questionId === questionId)?.reason ?? 'rejected';
    throw new AnswerRejectedError(`answer to "${questionId}" rejected: ${why}`);
  }
  return { answers: result.answers, dropped: result.dropped.filter((d) => d.questionId !== questionId) };
}

export interface SimulationStep {
  questionId: string;
  value: AnswerValue;
  tags: string[];
  contentBlockIds: string[];
}

/** Admin "Simulate path": drives the engine with a chooser and reports what the student would see. */
export function simulate(
  set: QuestionSet,
  choose: (node: QuestionNode, facts: Facts) => { value: AnswerValue; tags?: string[] },
  maxSteps = 200,
): { steps: SimulationStep[]; complete: boolean; contentBlockIds: string[] } {
  let answers: Answer[] = [];
  const steps: SimulationStep[] = [];
  for (let i = 0; i < maxSteps; i++) {
    const node = nextQuestion(set, answers);
    if (!node) {
      return { steps, complete: true, contentBlockIds: contentBlocksFor(set, answers).map((b) => b.id) };
    }
    const { facts } = reconcile(set, answers);
    const pick = choose(node, facts);
    answers = answerQuestion(set, answers, node.id, pick.value, pick.tags).answers;
    steps.push({
      questionId: node.id,
      value: pick.value,
      tags: answerTags(node, { questionId: node.id, value: pick.value, tags: pick.tags }),
      contentBlockIds: contentBlocksFor(set, answers).map((b) => b.id),
    });
  }
  return { steps, complete: false, contentBlockIds: contentBlocksFor(set, answers).map((b) => b.id) };
}
