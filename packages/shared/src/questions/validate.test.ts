import { describe, expect, it } from 'vitest';
import { DEFAULT_QUESTION_SET } from './default-set.js';
import { assertValidQuestionSet, validateQuestionSet } from './validate.js';
import type { QuestionSet } from './types.js';

const clone = (): QuestionSet => structuredClone(DEFAULT_QUESTION_SET);
const codes = (s: unknown) => validateQuestionSet(s).map((i) => i.code);

describe('validateQuestionSet', () => {
  it('accepts the default set', () => {
    expect(validateQuestionSet(DEFAULT_QUESTION_SET)).toEqual([]);
    expect(() => assertValidQuestionSet(DEFAULT_QUESTION_SET)).not.toThrow();
  });

  it('rejects malformed structure', () => {
    expect(codes({})).toEqual(['schema']);
    expect(codes({ nodes: [] })).toEqual(['schema']);
    const s = clone();
    s.nodes[0]!.id = 'Bad Id';
    expect(codes(s)).toContain('schema');
  });

  it('flags a goto to a node that does not exist', () => {
    const s = clone();
    s.nodes[0]!.branches![0]!.goto = 'ghost';
    s.nodes[1]!.defaultNext = 'ghost2';
    expect(codes(s)).toEqual(['missing_goto', 'missing_goto']);
  });

  it('flags a branch on an unknown option', () => {
    const s = clone();
    s.nodes[0]!.branches![0]!.when.optionIds = ['nope'];
    expect(codes(s)).toContain('bad_option_ref');
  });

  it('flags cycles, including self loops', () => {
    const s = clone();
    s.nodes.find((n) => n.id === 'anything_else')!.defaultNext = 'goal';
    expect(codes(s)).toContain('cycle');
    const self = clone();
    self.nodes[1]!.defaultNext = 'exam_which';
    expect(codes(self)).toContain('cycle');
  });

  it('flags a node that both requires and excludes the same tag', () => {
    const s = clone();
    s.nodes[1]!.requires = ['x'];
    s.nodes[1]!.excludes = ['x'];
    expect(codes(s)).toContain('requires_excludes_conflict');
  });

  it('flags unreachable nodes and dead content blocks', () => {
    const s = clone();
    s.nodes.push({ id: 'orphan', text: 'Never', type: 'single', priority: 1, requires: ['tag_nobody_asserts'], options: [{ id: 'a', label: 'A' }] });
    s.contentBlocks!.push({ id: 'dead', title: 'D', body: 'B', requires: ['tag_nobody_asserts'] });
    // anything_else is a text node, which could emit any tag, so remove it to make the check strict
    s.nodes = s.nodes.filter((n) => n.id !== 'anything_else');
    s.nodes.find((n) => n.id === 'study_slots')!.defaultNext = undefined;
    const issues = validateQuestionSet(s);
    expect(issues.map((i) => i.code)).toEqual(expect.arrayContaining(['unreachable', 'dead_content_block']));
    expect(issues.find((i) => i.code === 'unreachable')?.nodeId).toBe('orphan');
  });

  it('flags option lists that do not match the question type', () => {
    const s = clone();
    s.nodes[0]!.options = [];
    s.nodes.find((n) => n.id === 'anything_else')!.options = [{ id: 'a', label: 'A' }];
    expect(codes(s).filter((c) => c === 'options_mismatch')).toHaveLength(2);
  });

  it('flags duplicate ids', () => {
    const s = clone();
    s.nodes.push({ ...s.nodes[0]! });
    expect(codes(s)).toContain('duplicate_id');
  });
});
