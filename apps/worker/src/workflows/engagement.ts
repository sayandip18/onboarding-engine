import { condition, continueAsNew, defineQuery, defineSignal, patched, proxyActivities, setHandler, workflowInfo } from '@temporalio/workflow';
import { addDays, decideMorning, dueChecks, shouldNudgeStudent } from '@onboarding/shared/engagement';
import { SIGNALS, type ClockChangedPayload, type EngagementMonitorInput, type MonitorSnapshot } from '@onboarding/shared/lifecycle';
import type { MessageSpec } from '@onboarding/shared/notify';
import { istDate } from '@onboarding/shared/time';
import type { Activities } from '../activities/index.js';
import { deliverMessage } from './notify.js';

const { loadConfig, loadEngagement, raiseAttention } = proxyActivities<Activities>({
  startToCloseTimeout: '30 seconds',
  retry: { initialInterval: '1 second', maximumInterval: '30 seconds', backoffCoefficient: 2 },
});

/**
 * Stage 6 (DESIGN s4.9): one per Active student. Wakes at the configured check times, applies the daily-log rule and
 * continues as new, so its history stays small for as long as the student is with us. Message keys carry the date,
 * so nothing is sent twice for the same day whatever restarts or clock changes happen.
 */
export async function EngagementMonitor(input: EngagementMonitorInput): Promise<void> {
  let offsetMs = 0;
  let clockEpoch = 0;
  let nextCheckAt: number | null = null;
  const state = input.state ?? {
    sinceDate: addDays(istDate(Date.parse(input.activeSince)), 1), // the day they became Active is free
    lastCheckMs: Date.parse(input.activeSince),
    escalatedStreakStart: null,
  };

  setHandler(defineSignal<[ClockChangedPayload]>(SIGNALS.clockChanged), (p) => {
    offsetMs = p.offsetMs;
    clockEpoch += 1;
  });
  setHandler(defineQuery<MonitorSnapshot>('getMonitor'), () => ({
    studentId: input.studentId,
    sinceDate: state.sinceDate,
    escalated: state.escalatedStreakStart !== null,
    nextCheckAt: nextCheckAt === null ? null : new Date(nextCheckAt).toISOString(),
  }));

  // Monitors started by Phase 5 only waited. They move to this code the first time the clock changes.
  if (!patched('daily-log-rule')) {
    await condition(() => clockEpoch > 0);
    await continueAsNew<typeof EngagementMonitor>(input);
  }

  for (;;) {
    const before = clockEpoch;
    const loaded = await loadConfig();
    if (clockEpoch === before) offsetMs = loaded.clockOffsetMs; // else a newer offset arrived while this one was loading
    const now = Date.now() + offsetMs;
    if (state.lastCheckMs > now) state.lastCheckMs = now; // the virtual clock was turned back

    const cfg = { ...loaded.config.dailyLog, quietStart: loaded.config.quietStart, quietEnd: loaded.config.quietEnd };
    const due = dueChecks(cfg, state.lastCheckMs, now);
    if (due.parent || due.student) {
      await check(now, due, cfg);
      state.lastCheckMs = now;
      await continueAsNew<typeof EngagementMonitor>({ ...input, state });
    }
    if (workflowInfo().continueAsNewSuggested) await continueAsNew<typeof EngagementMonitor>({ ...input, state });

    nextCheckAt = due.nextAtMs;
    const epoch = clockEpoch;
    const remaining = due.nextAtMs - (Date.now() + offsetMs);
    if (remaining > 0) await condition(() => clockEpoch !== epoch, remaining);
  }

  async function check(now: number, due: { parent: boolean; student: boolean }, cfg: Parameters<typeof dueChecks>[0]) {
    const today = istDate(now);
    const e = await loadEngagement({ studentId: input.studentId, today });
    if (e.paused || !cfg.enabled) {
      state.sinceDate = addDays(today, 1); // days nobody was watching are not held against the student
      return;
    }
    const history = { sinceDate: state.sinceDate, lastLogDate: e.lastLogDate };
    const send = (spec: Omit<MessageSpec, 'studentId' | 'virtualNow'>) =>
      deliverMessage({ ...spec, studentId: input.studentId, virtualNow: new Date(now).toISOString() });

    if (due.parent) {
      const { nudgeParent, escalate, streak } = decideMorning(history, state.escalatedStreakStart, now, cfg);
      const missedDays = streak.days;
      const missedDaysText = missedDays === 1 ? '1 day' : `${missedDays} days in a row`;
      const date = addDays(today, -1); // the day being reported
      if (nudgeParent) await send({ kind: 'daily-log-parent', recipient: 'parent', date, variables: { missedDaysText } });
      if (escalate) {
        const lastLog = e.lastLogDate ?? 'never';
        const lastLogin = e.lastLoginDate ?? 'never';
        await raiseAttention({ studentId: input.studentId, reason: 'missed_daily_log', severity: 'high', detail: { missedDays, lastLog, lastLogin } });
        await send({ kind: 'cro-missed-logs', recipient: 'cro', date, variables: { missedDaysText, lastLog, lastLogin } });
        state.escalatedStreakStart = streak.startDate;
      }
    }
    if (due.student && shouldNudgeStudent(history, now, cfg)) {
      await send({ kind: 'daily-log-nudge', recipient: 'student', date: today });
    }
  }
}
