// Reminder ladder as pure functions (DESIGN s4.4). The workflow only executes what these decide.
import type { EngineConfig } from './config.js';
import type { Stage } from './stages.js';
import { DAY_MS, HOUR_MS, nextAllowedSendTime } from './time.js';

/** A "phase" is a stretch of waiting that shares one reminder ladder. */
export type Phase = 'form' | 'app';

export function phaseOf(stage: Stage | null): Phase | null {
  if (stage === 'awaiting_form') return 'form';
  if (stage === 'awaiting_install' || stage === 'awaiting_first_login') return 'app';
  return null;
}

export const STAGE_LABEL: Partial<Record<Stage, string>> = {
  awaiting_form: 'parent form',
  awaiting_install: 'app install',
  awaiting_first_login: 'first login',
};

/** Which message kinds each phase sends. The kind implies the recipient: it is part of the outbox key, so never share one. */
export const PHASE_MESSAGES = {
  form: {
    parentInitial: 'parent-link',
    studentInitial: null,
    croInitial: 'cro-fyi-started',
    reminder: { awaiting_form: 'form-reminder' },
  },
  app: {
    parentInitial: 'apk-link',
    studentInitial: { kind: 'student-apk-link', template: 'apk-link' },
    croInitial: 'cro-fyi-apk',
    reminder: { awaiting_install: 'install-reminder', awaiting_first_login: 'login-reminder' },
  },
} as const;

export interface ReminderCycle {
  /** The first message of the phase (link) has gone out. */
  initialSent: boolean;
  /** Reminders sent after the initial message. */
  reminders: number;
  /** Virtual time of the last actual send; the next interval is measured from here, not from the due time. */
  lastSendMs: number | null;
  escalated: boolean;
  escalatedAtMs: number | null;
  /** Reminders sent at the slower post-escalation cadence. */
  postEscalationSent: number;
}

export const newCycle = (): ReminderCycle => ({
  initialSent: false,
  reminders: 0,
  lastSendMs: null,
  escalated: false,
  escalatedAtMs: null,
  postEscalationSent: 0,
});

export type ReminderConfig = Pick<EngineConfig, 'reminderIntervalMinutes' | 'quietStart' | 'quietEnd' | 'escalation'>;

export interface NextAction {
  action: 'initial' | 'reminder' | 'stall';
  /** Virtual epoch ms at which to act; already shifted out of quiet hours for sends. */
  atMs: number;
  /** For reminders: the reminder number (1-based). */
  number?: number;
}

/**
 * What the workflow should do next and when.
 *  - initial: due now (shifted if it is night): the first link also obeys quiet hours.
 *  - reminder: lastSend + interval (4h, or daily after escalation), shifted to the next window start.
 *  - stall: postEscalationDays after escalation, instead of a reminder that would fall at or after it.
 */
export function planNextAction(cycle: ReminderCycle, cfg: ReminderConfig, nowMs: number): NextAction {
  if (!cycle.initialSent) return { action: 'initial', atMs: nextAllowedSendTime(nowMs, cfg) };

  const intervalMs = cycle.escalated ? cfg.escalation.postEscalationIntervalHours * HOUR_MS : cfg.reminderIntervalMinutes * 60_000;
  const dueMs = (cycle.lastSendMs ?? nowMs) + intervalMs;
  const sendAt = nextAllowedSendTime(Math.max(dueMs, nowMs), cfg);

  if (cycle.escalated && cycle.escalatedAtMs !== null) {
    const stallAt = cycle.escalatedAtMs + cfg.escalation.postEscalationDays * DAY_MS;
    if (sendAt >= stallAt) return { action: 'stall', atMs: Math.max(stallAt, nowMs) };
  }
  return { action: 'reminder', atMs: sendAt, number: cycle.reminders + 1 };
}

export interface ReminderPlan {
  /** Who besides the parent hears about it: FYI, an action item, or nobody (post-escalation). */
  cro: 'fyi' | 'action' | null;
  /** This reminder trips the escalation: high-severity item, escalation contact, stage Escalated. */
  escalate: boolean;
}

/** The ladder for reminder number n (DESIGN s4.4): 1-3 FYI, 4+ action item, 6 escalates, then parent-only daily. */
export function reminderPlan(n: number, cfg: Pick<EngineConfig, 'escalation'>, alreadyEscalated: boolean): ReminderPlan {
  if (alreadyEscalated) return { cro: null, escalate: false };
  return {
    cro: n >= cfg.escalation.croActionAtReminder ? 'action' : 'fyi',
    escalate: n === cfg.escalation.highSeverityAtReminder,
  };
}
