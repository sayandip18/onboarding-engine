import { z } from 'zod';

const Id = z.string().regex(/^[a-z][a-z0-9_]*$/, 'ids are snake_case: a-z, 0-9, _');
const Tag = Id;

export const OptionSchema = z.object({
  id: Id,
  label: z.string().min(1),
  /** Tags this answer adds to the student's facts. */
  assertTags: z.array(Tag).optional(),
});

export const BranchSchema = z
  .object({
    when: z
      .object({
        /** Matches when any of these options was selected. */
        optionIds: z.array(Id).optional(),
        /** Matches when the answer asserted any of these tags (use for free-text answers). */
        tags: z.array(Tag).optional(),
      })
      .refine((w) => (w.optionIds?.length ?? 0) + (w.tags?.length ?? 0) > 0, 'branch needs optionIds or tags'),
    goto: Id,
  });

export const NodeSchema = z.object({
  id: Id,
  text: z.string().min(1),
  type: z.enum(['single', 'multi', 'text']),
  options: z.array(OptionSchema).optional(),
  /** Tags that must all be present in facts for this node to be eligible. */
  requires: z.array(Tag).optional(),
  /** Tags that must all be absent. */
  excludes: z.array(Tag).optional(),
  /** Higher number = asked first when several nodes are eligible. */
  priority: z.number().int(),
  branches: z.array(BranchSchema).optional(),
  defaultNext: Id.optional(),
});

export const ContentBlockSchema = z.object({
  id: Id,
  title: z.string().min(1),
  body: z.string().min(1),
  requires: z.array(Tag).optional(),
  excludes: z.array(Tag).optional(),
});

/** The editable, versioned question set (DESIGN s4.8). Stored as JSON in question_sets.json. */
export const QuestionSetSchema = z.object({
  nodes: z.array(NodeSchema).min(1),
  contentBlocks: z.array(ContentBlockSchema).optional(),
});

export type QuestionOption = z.infer<typeof OptionSchema>;
export type QuestionBranch = z.infer<typeof BranchSchema>;
export type QuestionNode = z.infer<typeof NodeSchema>;
export type ContentBlock = z.infer<typeof ContentBlockSchema>;
export type QuestionSet = z.infer<typeof QuestionSetSchema>;

export type AnswerValue = string | string[];

/**
 * A recorded answer. For `text` questions `tags` carries the output of interpretAnswer (closed enum);
 * for single/multi the tags come from the chosen options, so `tags` is ignored.
 */
export interface Answer {
  questionId: string;
  value: AnswerValue;
  tags?: string[];
}
