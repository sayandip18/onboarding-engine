import { z } from 'zod';

/** Normalises Indian mobile numbers to +91XXXXXXXXXX. */
const IndianMobile = z
  .string()
  .transform((v) => v.replace(/[\s-]/g, '').replace(/^(\+?91|0)(?=\d{10}$)/, ''))
  .pipe(z.string().regex(/^[6-9]\d{9}$/, 'enter a 10-digit mobile number'))
  .transform((v) => `+91${v}`);

const blankToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

/** What the parent fills in. */
export const ParentFormSchema = z.object({
  school: z.string().trim().min(2, 'enter the school name').max(120),
  grade: z.coerce.number().int().min(1, 'choose a class').max(12, 'choose a class'),
  /** Optional: the app link also goes here. */
  studentPhone: z.preprocess(blankToUndefined, IndianMobile.optional()),
  goals: z.preprocess(blankToUndefined, z.string().trim().max(1000).optional()),
});
export type ParentForm = z.infer<typeof ParentFormSchema>;
