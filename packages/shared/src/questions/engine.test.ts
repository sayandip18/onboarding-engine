import { describe, expect, it } from 'vitest';
import {
  AnswerRejectedError,
  answerQuestion,
  checkConsistency,
  contentBlocksFor,
  nextQuestion,
  reconcile,
  simulate,
} from './engine.js';
import { DEFAULT_QUESTION_SET as SET } from './default-set.js';
import type { Answer, QuestionSet } from './types.js';

const EXAM_NODES = ['exam_which', 'exam_hours'];

/** Applies a list of [question, value] answers, always going through answerQuestion. */
function answer(pairs: [string, string | string[]][], base: Answer[] = []): Answer[] {
  return pairs.reduce((acc, [q, v]) => answerQuestion(SET, acc, q, v).answers, base);
}

describe('nextQuestion', () => {
  it('starts with the highest priority eligible node', () => {
    expect(nextQuestion(SET, [])?.id).toBe('goal');
  });

  it('follows branches and defaultNext down the exam path, then finishes', () => {
    let a = answer([['goal', 'exam']]);
    expect(nextQuestion(SET, a)?.id).toBe('exam_which');
    a = answer([['exam_which', 'jee']], a);
    expect(nextQuestion(SET, a)?.id).toBe('exam_hours');
    a = answer([['exam_hours', 'hours_2_4']], a);
    expect(nextQuestion(SET, a)?.id).toBe('study_slots');
    a = answer([['study_slots', ['morning', 'evening']]], a);
    expect(nextQuestion(SET, a)?.id).toBe('anything_else');
    a = answerQuestion(SET, a, 'anything_else', 'I have school until 4pm', ['schedule_constraints']).answers;
    expect(nextQuestion(SET, a)).toBeNull();
  });

  it('uses defaultNext when no branch matches', () => {
    expect(nextQuestion(SET, answer([['goal', 'explore']]))?.id).toBe('study_slots');
  });

  it('falls back from an ineligible branch target to defaultNext (eligibility is rechecked)', () => {
    const set: QuestionSet = {
      nodes: [
        { id: 'a', text: 'A', type: 'single', priority: 10, options: [{ id: 'x', label: 'X', assertTags: ['t'] }],
          branches: [{ when: { optionIds: ['x'] }, goto: 'blocked' }], defaultNext: 'fallback' },
        { id: 'blocked', text: 'B', type: 'text', priority: 5, excludes: ['t'] },
        { id: 'fallback', text: 'F', type: 'text', priority: 1 },
      ],
    };
    const a = answerQuestion(set, [], 'a', 'x').answers;
    expect(nextQuestion(set, a)?.id).toBe('fallback');
  });

  it('falls back to highest priority eligible unanswered node, ties by order', () => {
    const set: QuestionSet = {
      nodes: [
        { id: 'a', text: 'A', type: 'text', priority: 10 },
        { id: 'b', text: 'B', type: 'text', priority: 5 },
        { id: 'c', text: 'C', type: 'text', priority: 5 },
        { id: 'd', text: 'D', type: 'text', priority: 20, requires: ['never'] },
      ],
    };
    let a = answerQuestion(set, [], 'a', 'x').answers;
    expect(nextQuestion(set, a)?.id).toBe('b');
    a = answerQuestion(set, a, 'b', 'x').answers;
    expect(nextQuestion(set, a)?.id).toBe('c');
  });

  it('branches on interpreted tags for text answers', () => {
    const set: QuestionSet = {
      nodes: [
        { id: 'free', text: 'Tell us', type: 'text', priority: 10, branches: [{ when: { tags: ['needs_more_support'] }, goto: 'support' }], defaultNext: 'other' },
        { id: 'support', text: 'S', type: 'text', priority: 1 },
        { id: 'other', text: 'O', type: 'text', priority: 2 },
      ],
    };
    expect(nextQuestion(set, answerQuestion(set, [], 'free', 'help', ['needs_more_support']).answers)?.id).toBe('support');
    expect(nextQuestion(set, answerQuestion(set, [], 'free', 'fine', []).answers)?.id).toBe('other');
  });
});

describe('contradiction guard: not preparing for an exam', () => {
  it('never offers exam questions or exam content on the non-exam path', () => {
    const a = answer([['goal', 'skills']]);
    const ids = new Set<string>();
    let cur = a;
    for (let n = nextQuestion(SET, cur); n; n = nextQuestion(SET, cur)) {
      ids.add(n.id);
      cur = answerQuestion(SET, cur, n.id, n.type === 'multi' ? [n.options![0]!.id] : n.type === 'text' ? 'ok' : n.options![0]!.id).answers;
    }
    for (const e of EXAM_NODES) expect(ids.has(e)).toBe(false);
    const blocks = contentBlocksFor(SET, cur).map((b) => b.id);
    expect(blocks).not.toContain('exam_plan');
    expect(blocks).toEqual(expect.arrayContaining(['welcome', 'skills_intro']));
  });

  it('rejects answering an exam question after saying not preparing', () => {
    const a = answer([['goal', 'skills']]);
    expect(() => answerQuestion(SET, a, 'exam_which', 'jee')).toThrow(AnswerRejectedError);
  });

  it('drops exam answers and content when an earlier answer is edited to not-preparing', () => {
    let a = answer([['goal', 'exam'], ['exam_which', 'jee'], ['exam_hours', 'hours_4p'], ['study_slots', ['evening']]]);
    expect(contentBlocksFor(SET, a).map((b) => b.id)).toContain('exam_plan');

    const edited = answerQuestion(SET, a, 'goal', 'skills');
    expect(edited.dropped.map((d) => d.questionId).sort()).toEqual(['exam_hours', 'exam_which']);
    a = edited.answers;
    expect(a.map((x) => x.questionId)).toEqual(['goal', 'study_slots']);
    const { facts } = reconcile(SET, a);
    expect(facts.has('exam_jee')).toBe(false);
    expect(facts.has('not_preparing_exam')).toBe(true);
    expect(contentBlocksFor(SET, a).map((b) => b.id)).not.toContain('exam_plan');
    expect(nextQuestion(SET, a)?.id).toBe('skill_area');
    expect(checkConsistency(SET, a)).toEqual([]);
  });

  it('drops skills answers when edited back to exam, and keeps unrelated answers', () => {
    const a = answer([['goal', 'skills'], ['skill_area', 'coding'], ['study_slots', ['morning']]]);
    const edited = answerQuestion(SET, a, 'goal', 'exam');
    expect(edited.dropped.map((d) => d.questionId)).toEqual(['skill_area']);
    expect(edited.answers.map((x) => x.questionId)).toEqual(['goal', 'study_slots']);
    expect(nextQuestion(SET, edited.answers)?.id).toBe('exam_which');
  });

  it('drops a later answer that asserts a tag an earlier kept node excludes', () => {
    const set: QuestionSet = {
      nodes: [
        { id: 'a', text: 'A', type: 'text', priority: 2, excludes: ['bad'] },
        { id: 'b', text: 'B', type: 'single', priority: 1, options: [{ id: 'o', label: 'O', assertTags: ['bad'] }, { id: 'p', label: 'P' }] },
      ],
    };
    const a = answerQuestion(set, [], 'a', 'x').answers;
    expect(() => answerQuestion(set, a, 'b', 'o')).toThrow(AnswerRejectedError);
    expect(answerQuestion(set, a, 'b', 'p').answers).toHaveLength(2);
  });
});

describe('answer validation', () => {
  it('rejects unknown options, empty multi, duplicates, empty and oversized text', () => {
    expect(() => answerQuestion(SET, [], 'goal', 'nope')).toThrow(AnswerRejectedError);
    expect(() => answerQuestion(SET, [], 'study_slots', [])).toThrow(AnswerRejectedError);
    expect(() => answerQuestion(SET, [], 'study_slots', ['morning', 'morning'])).toThrow(AnswerRejectedError);
    expect(() => answerQuestion(SET, [], 'anything_else', '  ')).toThrow(AnswerRejectedError);
    expect(() => answerQuestion(SET, [], 'anything_else', 'x'.repeat(2001))).toThrow(AnswerRejectedError);
    expect(() => answerQuestion(SET, [], 'missing', 'x')).toThrow(AnswerRejectedError);
  });
});

describe('simulate', () => {
  it('walks a path and reports the content shown', () => {
    const out = simulate(SET, (n) => ({ value: n.type === 'multi' ? [n.options![0]!.id] : n.type === 'text' ? 'ok' : n.options![0]!.id }));
    expect(out.complete).toBe(true);
    expect(out.steps.map((s) => s.questionId)).toEqual(['goal', 'exam_which', 'exam_hours', 'study_slots', 'anything_else']);
    expect(out.contentBlockIds).toEqual(['welcome', 'exam_plan']);
  });
});

// Seeded PRNG so failures are reproducible.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('randomized invariant: no contradictory question or content, ever', () => {
  it('holds across random answer sequences with random edits of earlier answers', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const r = rng(seed);
      const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]!;
      const valueFor = (n: QuestionSet['nodes'][number]) =>
        n.type === 'text' ? 'free text' : n.type === 'multi'
          ? n.options!.filter(() => r() < 0.5).map((o) => o.id).concat(pick(n.options!).id).filter((v, i, arr) => arr.indexOf(v) === i)
          : pick(n.options!).id;

      let answers: Answer[] = [];
      for (let step = 0; step < 25; step++) {
        const editable = answers.filter((a) => a.questionId !== 'anything_else');
        if (editable.length > 0 && r() < 0.3) {
          const target = pick(editable);
          answers = answerQuestion(SET, answers, target.questionId, valueFor(SET.nodes.find((n) => n.id === target.questionId)!)).answers;
        } else {
          const next = nextQuestion(SET, answers);
          if (!next) break;
          answers = answerQuestion(SET, answers, next.id, valueFor(next)).answers;
        }

        expect(checkConsistency(SET, answers), `seed ${seed} step ${step}`).toEqual([]);
        const { facts } = reconcile(SET, answers);
        const upcoming = nextQuestion(SET, answers);
        const blocks = contentBlocksFor(SET, answers).map((b) => b.id);
        if (facts.has('not_preparing_exam')) {
          const shown = [...answers.map((a) => a.questionId), upcoming?.id].filter(Boolean);
          for (const e of EXAM_NODES) expect(shown, `seed ${seed}`).not.toContain(e);
          expect(blocks, `seed ${seed}`).not.toContain('exam_plan');
        }
        if (facts.has('preparing_exam')) expect(blocks).not.toContain('skills_intro');
        if (upcoming) expect(answers.some((a) => a.questionId === upcoming.id)).toBe(false);
      }
    }
  });
});
