// Contract between the API (client) and the worker (LifecycleWorkflow). Zod-free and import-type-only
// so the Temporal workflow bundle stays small and deterministic.
import type { Stage, TriggerSource } from './stages.js';

export const LIFECYCLE_WORKFLOW_TYPE = 'LifecycleWorkflow';

/** One workflow per student; the ID is the idempotency anchor (DESIGN s4.1). */
export function workflowIdForStudent(studentId: number): string {
  return `student-${studentId}`;
}

/** Child workflow that watches an Active student (DESIGN s4.9). */
export function monitorWorkflowIdForStudent(studentId: number): string {
  return `student-${studentId}-monitor`;
}

export interface EngagementMonitorInput {
  studentId: number;
  /** Virtual time (ISO) the student became Active. */
  activeSince: string;
  /** Carried across continueAsNew. */
  state?: MonitorState;
}

export interface MonitorState {
  /** First IST date that counts towards a missed streak. */
  sinceDate: string;
  /** Virtual time up to which checks have been handled. */
  lastCheckMs: number;
  /** The streak (by its first missed day) already handed to the CRO. */
  escalatedStreakStart: string | null;
}

export interface MonitorSnapshot {
  studentId: number;
  sinceDate: string;
  /** Whether a streak has been handed to the CRO (the latest one; it may have ended since). */
  escalated: boolean;
  nextCheckAt: string | null;
}

export interface LifecycleInput {
  studentId: number;
  source: TriggerSource;
  idempotencyKey: string;
  /** Virtual clock offset at start, so new workflows begin with the current offset (DESIGN s4.3). */
  clockOffsetMs: number;
}

export interface TriggeredPayload {
  source: TriggerSource;
  idempotencyKey: string;
}

export interface ClockChangedPayload {
  offsetMs: number;
}

export interface ResendPayload {
  step?: string;
}

export const SIGNALS = {
  /** Start signal for signalWithStart. Idempotent: a second delivery does nothing. */
  triggered: 'triggered',
  formSubmitted: 'formSubmitted',
  /** Weak signal: the app link was opened. Changes reminder copy only, never the stage (DESIGN s4.5). */
  apkDownloaded: 'apkDownloaded',
  appInstalled: 'appInstalled',
  firstLogin: 'firstLogin',
  intakeCompleted: 'intakeCompleted',
  pause: 'pause',
  resume: 'resume',
  resendStep: 'resendStep',
  clockChanged: 'clockChanged',
} as const;

export const QUERIES = { getStage: 'getStage' } as const;

export interface StageSnapshot {
  stage: Stage | null;
  paused: boolean;
  clockOffsetMs: number;
  resendCount: number;
  phase: 'form' | 'app' | null;
  /** Reminders sent in the current phase (after the initial message). */
  reminders: number;
  escalated: boolean;
  apkDownloaded: boolean;
  /** Virtual time (ISO) of the next automated send or stall, if one is scheduled. */
  nextActionAt: string | null;
  nextAction: 'initial' | 'reminder' | 'stall' | null;
}

/** Events reported by the parent form and the app; recorded in lifecycle_events and signalled once each. */
export type FamilyEvent = 'formSubmitted' | 'apkDownloaded' | 'appInstalled' | 'firstLogin' | 'intakeCompleted';

/** Events that move a student forward. pause/resume/resend/clock are handled separately. */
export const LIFECYCLE_EVENTS = ['formSubmitted', 'appInstalled', 'firstLogin', 'intakeCompleted'] as const;
export type LifecycleEvent = (typeof LIFECYCLE_EVENTS)[number];

/**
 * Pure transition table. Returns the next stage, or null when the event does not apply in the
 * current stage (duplicates and out-of-order events are ignored, never errors).
 * first login is authoritative: it ends Stage 4 whether or not an install was reported (DESIGN s4.5).
 */
export function nextStage(stage: Stage | null, event: LifecycleEvent): Stage | null {
  switch (event) {
    case 'formSubmitted':
      return stage === 'awaiting_form' ? 'awaiting_install' : null;
    case 'appInstalled':
      return stage === 'awaiting_install' ? 'awaiting_first_login' : null;
    case 'firstLogin':
      return stage === 'awaiting_install' || stage === 'awaiting_first_login' ? 'adaptive_intake' : null;
    case 'intakeCompleted':
      return stage === 'adaptive_intake' ? 'active' : null;
  }
}
