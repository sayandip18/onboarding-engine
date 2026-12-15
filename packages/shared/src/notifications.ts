import { z } from 'zod';

export const CHANNELS = ['whatsapp', 'sms', 'email'] as const;
export const ChannelSchema = z.enum(CHANNELS);
export type Channel = z.infer<typeof ChannelSchema>;

export const RECIPIENT_ROLES = ['parent', 'student', 'cro'] as const;
export const RecipientRoleSchema = z.enum(RECIPIENT_ROLES);
export type RecipientRole = z.infer<typeof RecipientRoleSchema>;

/** Outbox row states (DESIGN s4.2). */
export const NOTIFICATION_STATUSES = ['queued', 'sending', 'sent', 'delivered', 'failed', 'dead'] as const;
export const NotificationStatusSchema = z.enum(NOTIFICATION_STATUSES);
export type NotificationStatus = z.infer<typeof NotificationStatusSchema>;

export const ERROR_CLASSES = ['transient', 'permanent'] as const;
export type ErrorClass = (typeof ERROR_CLASSES)[number];

export const ATTENTION_REASONS = [
  'invalid_number',
  'bounce',
  'all_channels_failed',
  'delivery_timeout',
  'stuck',
  'stage_drift',
  'reminders_exhausted',
  'stalled',
  'missed_daily_log',
] as const;
export type AttentionReason = (typeof ATTENTION_REASONS)[number];

const PART = /^[a-z0-9][a-z0-9-]*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface NotificationKeyParts {
  studentId: number;
  /** Message kind, kebab-case: parent-link, form-reminder, daily-log-nudge, ... */
  kind: string;
  channel?: Channel;
  /** Reminder round, rendered as r0, r1, ... */
  round?: number;
  /** YYYY-MM-DD (virtual IST date) for date-scoped rules such as Stage 6. */
  date?: string;
  /** Distinguishes recipients when one kind goes to several (e.g. parent vs cro). */
  recipient?: string;
}

/**
 * Deterministic outbox idempotency key (DESIGN s4.2), e.g.
 *   student-42:parent-link:email:r0
 *   student-42:daily-log-nudge:2026-12-15
 */
export function notificationKey(p: NotificationKeyParts): string {
  if (!Number.isInteger(p.studentId) || p.studentId <= 0) throw new Error(`invalid studentId: ${p.studentId}`);
  if (!PART.test(p.kind)) throw new Error(`invalid kind: ${p.kind}`);
  if (p.recipient !== undefined && !PART.test(p.recipient)) throw new Error(`invalid recipient: ${p.recipient}`);
  if (p.date !== undefined && !DATE.test(p.date)) throw new Error(`invalid date: ${p.date}`);
  if (p.round !== undefined && (!Number.isInteger(p.round) || p.round < 0)) throw new Error(`invalid round: ${p.round}`);

  const parts = [`student-${p.studentId}`, p.kind];
  if (p.recipient) parts.push(p.recipient);
  if (p.channel) parts.push(p.channel);
  if (p.round !== undefined) parts.push(`r${p.round}`);
  if (p.date) parts.push(p.date);
  return parts.join(':');
}
