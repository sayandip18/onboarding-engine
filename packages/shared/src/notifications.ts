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

