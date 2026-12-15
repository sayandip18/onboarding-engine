import { QuestionSetSchema, type QuestionSet } from './types.js';

export interface ValidationIssue {
  code:
    | 'schema'
    | 'duplicate_id'
    | 'missing_goto'
    | 'bad_option_ref'
    | 'options_mismatch'
    | 'cycle'
    | 'requires_excludes_conflict'
    | 'unreachable'
    | 'dead_content_block';
  message: string;
  nodeId?: string;
}

/**
 * Publish-time validation (DESIGN s4.8). Empty array = publishable.
 *  - structure and unique ids; option lists match the question type
 *  - every goto / defaultNext exists; branch conditions reference real options
 *  - no cycles in the branch graph
 *  - no node (or block) both requires and excludes the same tag
 *  - every node is reachable: its required tags can be asserted by some reachable answer
 */
export function validateQuestionSet(input: unknown): ValidationIssue[] {
  const parsed = QuestionSetSchema.safeParse(input);
  if (!parsed.success) {
    return parsed.error.issues.map((i) => ({ code: 'schema', message: `${i.path.join('.') || '(root)'}: ${i.message}` }));
  }
  const set: QuestionSet = parsed.data;
  const issues: ValidationIssue[] = [];
  const add = (i: ValidationIssue) => void issues.push(i);

  const ids = new Set<string>();
  for (const n of set.nodes) {
    if (ids.has(n.id)) add({ code: 'duplicate_id', nodeId: n.id, message: `duplicate question id "${n.id}"` });
    ids.add(n.id);
  }
  const blockIds = new Set<string>();
  for (const b of set.contentBlocks ?? []) {
    if (blockIds.has(b.id)) add({ code: 'duplicate_id', message: `duplicate content block id "${b.id}"` });
    blockIds.add(b.id);
  }

  for (const n of set.nodes) {
    const optionIds = new Set<string>();
    for (const o of n.options ?? []) {
      if (optionIds.has(o.id)) add({ code: 'duplicate_id', nodeId: n.id, message: `${n.id}: duplicate option "${o.id}"` });
      optionIds.add(o.id);
    }
    if (n.type === 'text' && (n.options?.length ?? 0) > 0) {
      add({ code: 'options_mismatch', nodeId: n.id, message: `${n.id}: text questions cannot have options` });
    }
    if (n.type !== 'text' && (n.options?.length ?? 0) === 0) {
      add({ code: 'options_mismatch', nodeId: n.id, message: `${n.id}: ${n.type} questions need options` });
    }
    for (const b of n.branches ?? []) {
      if (!ids.has(b.goto)) add({ code: 'missing_goto', nodeId: n.id, message: `${n.id}: branch goes to unknown "${b.goto}"` });
      for (const o of b.when.optionIds ?? []) {
        if (!optionIds.has(o)) add({ code: 'bad_option_ref', nodeId: n.id, message: `${n.id}: branch references unknown option "${o}"` });
      }
    }
    if (n.defaultNext && !ids.has(n.defaultNext)) {
      add({ code: 'missing_goto', nodeId: n.id, message: `${n.id}: defaultNext is unknown "${n.defaultNext}"` });
    }
    const clash = (n.requires ?? []).find((t) => (n.excludes ?? []).includes(t));
    if (clash) add({ code: 'requires_excludes_conflict', nodeId: n.id, message: `${n.id}: both requires and excludes "${clash}"` });
  }
  for (const b of set.contentBlocks ?? []) {
    const clash = (b.requires ?? []).find((t) => (b.excludes ?? []).includes(t));
    if (clash) add({ code: 'requires_excludes_conflict', message: `content block ${b.id}: both requires and excludes "${clash}"` });
  }

  // Cycles in the branch/defaultNext graph (iterative-safe DFS with colors).
  const edges = new Map<string, string[]>(
    set.nodes.map((n) => [n.id, [...(n.branches ?? []).map((b) => b.goto), ...(n.defaultNext ? [n.defaultNext] : [])].filter((t) => ids.has(t))]),
  );
  const color = new Map<string, 1 | 2>();
  const reported = new Set<string>();
  const visit = (id: string, path: string[]) => {
    color.set(id, 1);
    for (const to of edges.get(id) ?? []) {
      if (color.get(to) === 1) {
        const cyc = [...path.slice(path.indexOf(to)), to];
        const key = [...cyc].sort().join(',');
        if (!reported.has(key)) {
          reported.add(key);
          add({ code: 'cycle', nodeId: to, message: `cycle: ${cyc.join(' -> ')}` });
        }
      } else if (!color.has(to)) {
        visit(to, [...path, to]);
      }
    }
    color.set(id, 2);
  };
  for (const n of set.nodes) if (!color.has(n.id)) visit(n.id, [n.id]);

  // Reachability by tag satisfiability: start from nodes needing nothing, add the tags their options can
  // assert, repeat. A node whose requires can never be met (or only by itself) is unreachable.
  const assertable = new Set<string>();
  const reachable = new Set<string>();
  const tagsOfNode = (n: QuestionSet['nodes'][number]) => (n.options ?? []).flatMap((o) => o.assertTags ?? []);
  let grew = true;
  while (grew) {
    grew = false;
    for (const n of set.nodes) {
      if (reachable.has(n.id) || !(n.requires ?? []).every((t) => assertable.has(t))) continue;
      reachable.add(n.id);
      tagsOfNode(n).forEach((t) => assertable.add(t));
      grew = true;
    }
  }
  // Text nodes' tags come from interpretAnswer, which can emit any tag, so treat tags referenced by
  // branches or requires elsewhere as assertable only if a text node is reachable.
  const hasReachableText = set.nodes.some((n) => n.type === 'text' && reachable.has(n.id));
  for (const n of set.nodes) {
    if (!reachable.has(n.id) && !hasReachableText) {
      add({ code: 'unreachable', nodeId: n.id, message: `${n.id}: requires [${(n.requires ?? []).join(', ')}] which no reachable answer can assert` });
    }
  }
  for (const b of set.contentBlocks ?? []) {
    const missing = (b.requires ?? []).find((t) => !assertable.has(t));
    if (missing && !hasReachableText) {
      add({ code: 'dead_content_block', message: `content block ${b.id}: requires "${missing}" which no answer can assert` });
    }
  }
  return issues;
}

export function assertValidQuestionSet(input: unknown): QuestionSet {
  const issues = validateQuestionSet(input);
  if (issues.length) throw new Error(`question set invalid:\n${issues.map((i) => `  - ${i.message}`).join('\n')}`);
  return QuestionSetSchema.parse(input);
}
