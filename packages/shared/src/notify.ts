// Zod-free notification contract shared by the worker, the workflow bundle and the API.
import type { Channel, ErrorClass, NotificationStatus, RecipientRole } from './notifications.js';

/** Temporal retry ceiling for transient provider errors (DESIGN s4.2). */
export const NOTIFY_MAX_ATTEMPTS = 5;

const PART = /^[a-z0-9][a-z0-9-]*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface NotificationKeyParts {
  studentId: number;
  /** Message kind, kebab-case. The kind implies the recipient (parent-link, cro-fyi-reminder, ...). */
  kind: string;
  channel?: Channel;
  /** Reminder round, rendered as r0, r1, ... */
  round?: number;
  /** YYYY-MM-DD (virtual IST date) for date-scoped rules such as Stage 6. */
  date?: string;
}

/**
 * Deterministic outbox idempotency key (DESIGN s4.2), e.g.
 *   student-42:parent-link:email:r0
 *   student-42:daily-log-nudge:2026-12-15
 */
export function notificationKey(p: NotificationKeyParts): string {
  if (!Number.isInteger(p.studentId) || p.studentId <= 0) throw new Error(`invalid studentId: ${p.studentId}`);
  if (!PART.test(p.kind)) throw new Error(`invalid kind: ${p.kind}`);
  if (p.date !== undefined && !DATE.test(p.date)) throw new Error(`invalid date: ${p.date}`);
  if (p.round !== undefined && (!Number.isInteger(p.round) || p.round < 0)) throw new Error(`invalid round: ${p.round}`);

  const parts = [`student-${p.studentId}`, p.kind];
  if (p.channel) parts.push(p.channel);
  if (p.round !== undefined) parts.push(`r${p.round}`);
  if (p.date) parts.push(p.date);
  return parts.join(':');
}

/** Legal outbox status moves. `failed -> dead` happens when a channel chain is exhausted. */
export const NOTIFICATION_TRANSITIONS: Record<NotificationStatus, readonly NotificationStatus[]> = {
  queued: ['sending', 'failed', 'dead'],
  sending: ['queued', 'sent', 'failed', 'dead'],
  sent: ['delivered', 'failed'],
  delivered: [],
  failed: ['dead'],
  dead: [],
};

export function canTransition(from: NotificationStatus, to: NotificationStatus): boolean {
  return NOTIFICATION_TRANSITIONS[from].includes(to);
}

export type TemplateVars = Record<string, string | number>;

/** Rounds of admin retries start here, far above any workflow's own counter, so their keys never collide. */
export const RETRY_ROUND_BASE = 1_000_000;

/** What a message was about, kept with its outbox row so an admin can send it again. */
export type MessageOrigin = Pick<MessageSpec, 'kind' | 'template' | 'variables' | 'croTarget' | 'round' | 'linkRound' | 'date'>;

/** What a workflow asks the delivery engine to send. */
export interface MessageSpec {
  studentId: number;
  kind: string;
  /** Template name; defaults to `kind`. */
  template?: string;
  recipient: RecipientRole;
  round?: number;
  date?: string;
  variables?: TemplateVars;
  /** Which CRO: the student's assigned one (default) or the escalation contact (CRO lead). */
  croTarget?: 'assigned' | 'lead';
  /** Round recorded on links when it differs from `round` (retries), so a later resend still replaces them. */
  linkRound?: number;
  /** Use only the route that includes this channel (retries). */
  onlyChannel?: Channel;
  /** Links issued in earlier rounds stop working once this message goes out (admin resend, DESIGN s4.6). */
  supersedeLinks?: boolean;
  /** Skip the quiet-hours guard (admin test messages). Templates can also opt out in the database. */
  bypassQuietHours?: boolean;
  /** Virtual time of the request (ISO), stored for admin display. */
  virtualNow: string;
  virtualDueAt?: string;
}

export interface DeliveryPlan {
  configVersion: number;
  /** Chains run in parallel; channels inside a chain are tried in order (fallback). */
  chains: Channel[][];
  /** The recipient has no applicable contact and nothing is expected (e.g. student without a phone). */
  skip: boolean;
  baseVariables: Record<string, string>;
}

export interface SendRequest {
  key: string;
  studentId: number;
  recipient: RecipientRole;
  channel: Channel;
  template: string;
  variables: TemplateVars;
  croTarget?: 'assigned' | 'lead';
  round?: number;
  origin?: MessageOrigin;
  supersedeLinks?: boolean;
  bypassQuietHours?: boolean;
  configVersion: number;
  virtualNow: string;
  virtualDueAt?: string;
}

export type SendOutcome = 'sent' | 'already_sent' | 'failed';

export interface SendResult {
  notificationId?: number;
  outcome: SendOutcome;
  errorClass?: ErrorClass;
  errorCode?: string;
}

export interface ChainFailure {
  studentId: number;
  recipient: RecipientRole;
  kind: string;
  channelsTried: Channel[];
  lastNotificationId?: number;
  errorCode: string;
  /** Another chain for the same message reached the recipient. */
  anyDelivered: boolean;
}

export interface DeliveryResult {
  delivered: boolean;
  skipped: boolean;
  channels: Channel[];
}

export const DELIVERY_RECEIPT_STATUSES = ['delivered', 'failed'] as const;
export type DeliveryReceiptStatus = (typeof DELIVERY_RECEIPT_STATUSES)[number];
