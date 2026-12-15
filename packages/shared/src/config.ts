import { z } from 'zod';
import { ChannelSchema } from './notifications.js';
import { StageSchema } from './stages.js';

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM (24h)');

/**
 * Editable engine config (DESIGN s4.4, s4.10). Stored as versioned JSON in config_versions
 * and loaded by workflows through an activity on each loop iteration.
 */
export const ConfigSchema = z
  .object({
    reminderIntervalMinutes: z.number().int().min(15, 'interval must be at least 15 minutes'),
    maxReminders: z.number().int().min(1).max(50),
    quietStart: HHMM,
    quietEnd: HHMM,
    timezone: z.literal('Asia/Kolkata'),
    escalation: z.object({
      /** From this reminder number the CRO message becomes an action item ("call the parent"). */
      croActionAtReminder: z.number().int().min(1),
      /** At this reminder: high-severity attention item and the escalation contact is notified. */
      highSeverityAtReminder: z.number().int().min(1),
      /** Parent cadence after the ladder is exhausted. */
      postEscalationIntervalHours: z.number().int().min(1),
      postEscalationDays: z.number().int().min(0),
      /** CRO id of the escalation contact (CRO lead). Null means "the cro flagged is_lead". */
      escalationContactCroId: z.number().int().positive().nullable(),
    }),
    linkExpiryHours: z.number().int().min(1),
    /** Order of channels tried for a phone number; email is sent in parallel, not as fallback. */
    phoneChannelOrder: z.array(ChannelSchema.exclude(['email'])).min(1),
    /** A sent row not delivered within this window raises an attention item. */
    deliveryWindowMinutes: z.number().int().min(1),
    stuckThresholdMinutes: z.partialRecord(StageSchema, z.number().int().min(1)),
    dailyLog: z.object({
      enabled: z.boolean(),
      /** Student is nudged at this time if no log yet. Must be inside quiet hours window. */
      studentNudgeTime: HHMM,
      parentNudgeTime: HHMM,
      croEscalationAfterMissedDays: z.number().int().min(1),
    }),
  })
  .superRefine((c, ctx) => {
    if (c.quietStart >= c.quietEnd) {
      ctx.addIssue({ code: 'custom', path: ['quietStart'], message: 'quietStart must be before quietEnd' });
    }
    if (c.escalation.highSeverityAtReminder < c.escalation.croActionAtReminder) {
      ctx.addIssue({
        code: 'custom',
        path: ['escalation', 'highSeverityAtReminder'],
        message: 'must be >= croActionAtReminder',
      });
    }
    if (c.escalation.highSeverityAtReminder > c.maxReminders) {
      ctx.addIssue({
        code: 'custom',
        path: ['escalation', 'highSeverityAtReminder'],
        message: 'must be <= maxReminders',
      });
    }
    const inWindow = (t: string) => t >= c.quietStart && t < c.quietEnd;
    for (const key of ['studentNudgeTime', 'parentNudgeTime'] as const) {
      if (!inWindow(c.dailyLog[key])) {
        ctx.addIssue({
          code: 'custom',
          path: ['dailyLog', key],
          message: 'must fall inside the allowed send window [quietStart, quietEnd)',
        });
      }
    }
  });

export type EngineConfig = z.infer<typeof ConfigSchema>;

/** v1 defaults from DESIGN s4.4. Student nudge is 19:00 because 20:00 is outside [08:00, 20:00). */
export const DEFAULT_CONFIG: EngineConfig = ConfigSchema.parse({
  reminderIntervalMinutes: 240,
  maxReminders: 6,
  quietStart: '08:00',
  quietEnd: '20:00',
  timezone: 'Asia/Kolkata',
  escalation: {
    croActionAtReminder: 4,
    highSeverityAtReminder: 6,
    postEscalationIntervalHours: 24,
    postEscalationDays: 7,
    escalationContactCroId: null,
  },
  linkExpiryHours: 72,
  phoneChannelOrder: ['whatsapp', 'sms'],
  deliveryWindowMinutes: 30,
  stuckThresholdMinutes: {
    awaiting_form: 480,
    awaiting_install: 480,
    awaiting_first_login: 480,
    adaptive_intake: 240,
  },
  dailyLog: {
    enabled: true,
    studentNudgeTime: '19:00',
    parentNudgeTime: '08:00',
    croEscalationAfterMissedDays: 3,
  },
});
