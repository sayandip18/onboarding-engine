// Free text -> tags from a closed enum (DESIGN s4.8). The only place an LLM may ever sit: it can describe an
// answer, but next question, gating and every other decision stay in the deterministic engine.
import { KNOWN_TEXT_TAGS } from './default-set.js';

export type TextTag = (typeof KNOWN_TEXT_TAGS)[number];

export interface TagGuess {
  tag: string;
  /** 0 to 1. */
  confidence: number;
}

/** Implementations: rule-based (below). An LLM version would satisfy the same interface. */
export interface AnswerInterpreter {
  guess(input: { question: string; answer: string }): Promise<TagGuess[]>;
}

export const TAG_CONFIDENCE_THRESHOLD = 0.7;

/**
 * Runs an interpreter and keeps only known tags above the threshold. An unsure, failing or misbehaving
 * interpreter means "no tags", never a blocked student and never a tag outside the enum.
 */
export async function interpretAnswer(interpreter: AnswerInterpreter, input: { question: string; answer: string }): Promise<TextTag[]> {
  const guesses = await interpreter.guess(input).catch((): TagGuess[] => []);
  return KNOWN_TEXT_TAGS.filter((tag) => guesses.some((g) => g.tag === tag && g.confidence >= TAG_CONFIDENCE_THRESHOLD));
}

const RULES: Record<TextTag, RegExp> = {
  needs_more_support: /\b(struggl\w*|weak (in|at)|needs? (more |extra |some |a lot of )?(help|support)|falling behind|(hard|difficult) to (follow|understand))/gi,
  wants_faster_pace: /\b(faster|advanced|bored|too (easy|slow)|more challeng\w*)/gi,
  schedule_constraints: /\b(only (on |in )?(the )?(weekends?|mornings?|evenings?)|(school|classes|coaching|tuition) (until|till)|busy)/gi,
};

/** A negation shortly before the match, in the same clause: "I do not need extra help". */
const NEGATED = /\b(no|not|never|don'?t|doesn'?t|isn'?t|aren'?t|without)\b[^.,;!?]{0,20}$/i;

export const ruleBasedInterpreter: AnswerInterpreter = {
  guess: ({ answer }) =>
    Promise.resolve(
      KNOWN_TEXT_TAGS.flatMap((tag) =>
        [...answer.matchAll(RULES[tag])].map((m) => ({ tag, confidence: NEGATED.test(answer.slice(0, m.index)) ? 0.2 : 0.9 })),
      ),
    ),
};
