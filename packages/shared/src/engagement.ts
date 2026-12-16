// Daily-log rule as pure functions (DESIGN s4.9). The EngagementMonitor workflow only executes what these decide.
// All dates are IST calendar dates, YYYY-MM-DD, so they compare correctly as strings.
import type { EngineConfig } from './config.js';
import { DAY_MS, istDate, istMsOfDay, isWithinSendWindow, nextOccurrenceOfIstTime, parseHHMM, type QuietHours } from './time.js';

export type DailyLogConfig = EngineConfig['dailyLog'];

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY_MS;

export interface DueChecks {
  /** Morning check: did the student log yesterday? */
  parent: boolean;
  /** Evening check: has the student logged today? */
  student: boolean;
  /** Virtual time of the next check after now. */
  nextAtMs: number;
}

/**
 * Which of today's checks became due since the last look. Checks missed on earlier days are not replayed: the
 * next morning check counts the whole streak anyway, so a clock jump or an outage never causes a burst.
 * Outside the send window nothing is due.
 */
export function dueChecks(cfg: DailyLogConfig & QuietHours, lastCheckMs: number, nowMs: number): DueChecks {
  const midnight = nowMs - istMsOfDay(nowMs);
  const due = (hhmm: string) => {
    const at = midnight + parseHHMM(hhmm);
    return isWithinSendWindow(nowMs, cfg) && at > lastCheckMs && at <= nowMs;
  };
  return {
    parent: due(cfg.parentNudgeTime),
    student: due(cfg.studentNudgeTime),
    nextAtMs: Math.min(nextOccurrenceOfIstTime(nowMs, cfg.parentNudgeTime), nextOccurrenceOfIstTime(nowMs, cfg.studentNudgeTime)),
  };
}

export interface LogHistory {
  /** First day that counts (the day after the student became Active, or after a pause). */
  sinceDate: string;
  lastLogDate: string | null;
}

export interface Streak {
  /** First missed day: identifies the streak. */
  startDate: string;
  /** Consecutive days without a log, up to and including `throughDate`. */
  days: number;
}

export function missedStreak(h: LogHistory, throughDate: string): Streak {
  const afterLog = h.lastLogDate ? addDays(h.lastLogDate, 1) : h.sinceDate;
  const startDate = afterLog > h.sinceDate ? afterLog : h.sinceDate;
  return { startDate, days: Math.max(0, daysBetween(startDate, throughDate) + 1) };
}

/** Evening: nudge unless they logged today, or the CRO has already taken over this streak. */
export function shouldNudgeStudent(h: LogHistory, nowMs: number, cfg: DailyLogConfig): boolean {
  const { days } = missedStreak(h, istDate(nowMs));
  return days > 0 && days - 1 < cfg.croEscalationAfterMissedDays;
}

export interface MorningDecision {
  nudgeParent: boolean;
  escalate: boolean;
  streak: Streak;
}

/**
 * Morning: the parent hears about each missed day, and when the streak reaches the limit the CRO is told once.
 * After that the automation goes quiet until the student logs again: from here a person follows up.
 */
export function decideMorning(h: LogHistory, escalatedStreakStart: string | null, nowMs: number, cfg: DailyLogConfig): MorningDecision {
  const streak = missedStreak(h, addDays(istDate(nowMs), -1));
  const handedOver = escalatedStreakStart === streak.startDate;
  const nudgeParent = streak.days > 0 && !handedOver;
  return { nudgeParent, escalate: nudgeParent && streak.days >= cfg.croEscalationAfterMissedDays, streak };
}
