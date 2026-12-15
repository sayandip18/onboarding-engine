import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from './config.js';
import { newCycle, phaseOf, planNextAction, reminderPlan, type ReminderCycle } from './reminders.js';
import { istClock, istToEpochMs, HOUR_MS, DAY_MS } from './time.js';

const cfg = DEFAULT_CONFIG;
const at = (d: number, hh: number, mm = 0) => istToEpochMs(2026, 12, d, hh, mm);
const sent = (over: Partial<ReminderCycle>): ReminderCycle => ({ ...newCycle(), initialSent: true, ...over });

describe('planNextAction', () => {
  it('the initial message is due now, shifted out of quiet hours', () => {
    expect(planNextAction(newCycle(), cfg, at(15, 17))).toEqual({ action: 'initial', atMs: at(15, 17) });
    expect(planNextAction(newCycle(), cfg, at(15, 22))).toEqual({ action: 'initial', atMs: at(16, 8) });
  });

  it('exit scenario: link at 17:58, reminder due 21:58 goes out at 08:00, the next at 12:00', () => {
    const first = planNextAction(sent({ lastSendMs: at(15, 17, 58) }), cfg, at(15, 17, 59));
    expect(first).toMatchObject({ action: 'reminder', number: 1, atMs: at(16, 8) });
    // the interval is measured from the ACTUAL send (08:00), so the next one is 12:00, not 02:00
    const second = planNextAction(sent({ lastSendMs: at(16, 8), reminders: 1 }), cfg, at(16, 8));
    expect(second).toMatchObject({ number: 2, atMs: at(16, 12) });
    expect(istClock(second.atMs)).toBe('12:00');
  });

  it('a reminder due exactly at 20:00 waits until 08:00', () => {
    expect(planNextAction(sent({ lastSendMs: at(15, 16), reminders: 3 }), cfg, at(15, 16)).atMs).toBe(at(16, 8));
  });

  it('an overdue reminder (e.g. after a pause) goes out now if inside the window, else at next 08:00', () => {
    const cycle = sent({ lastSendMs: at(15, 9), reminders: 1 });
    expect(planNextAction(cycle, cfg, at(15, 15)).atMs).toBe(at(15, 15));
    expect(planNextAction(cycle, cfg, at(15, 23)).atMs).toBe(at(16, 8));
  });

  it('after escalation the cadence is daily, and the student stalls after postEscalationDays', () => {
    const esc = (lastSendMs: number, over: Partial<ReminderCycle> = {}) =>
      sent({ escalated: true, escalatedAtMs: at(15, 16), lastSendMs, reminders: 6, ...over });
    expect(planNextAction(esc(at(15, 16)), cfg, at(15, 16))).toMatchObject({ action: 'reminder', atMs: at(16, 16) });
    // 6 days later the next daily reminder would land exactly on the stall time: stall instead
    const stall = planNextAction(esc(at(21, 16)), cfg, at(21, 16));
    expect(stall).toEqual({ action: 'stall', atMs: at(15, 16) + 7 * DAY_MS });
    // a stall is never delayed by quiet hours or an earlier "now"
    expect(planNextAction(esc(at(21, 16)), cfg, at(22, 23)).atMs).toBe(at(22, 23));
  });

  it('honours config changes: a different interval and window apply immediately', () => {
    const c = { ...cfg, reminderIntervalMinutes: 60, quietStart: '09:00' as const, quietEnd: '18:00' as const };
    expect(planNextAction(sent({ lastSendMs: at(15, 10) }), c, at(15, 10)).atMs).toBe(at(15, 11));
    expect(planNextAction(sent({ lastSendMs: at(15, 17, 30) }), c, at(15, 17, 30)).atMs).toBe(at(16, 9));
  });
});

describe('reminderPlan (escalation ladder)', () => {
  const plan = (n: number, escalated = false) => reminderPlan(n, cfg, escalated);
  it('reminders 1-3 are FYI, 4+ are action items, 6 escalates', () => {
    expect([1, 2, 3].map((n) => plan(n).cro)).toEqual(['fyi', 'fyi', 'fyi']);
    expect([4, 5, 6].map((n) => plan(n).cro)).toEqual(['action', 'action', 'action']);
    expect([1, 2, 3, 4, 5, 6].map((n) => plan(n).escalate)).toEqual([false, false, false, false, false, true]);
  });
  it('after escalation the parent is reminded alone and nothing escalates again', () => {
    expect(plan(7, true)).toEqual({ cro: null, escalate: false });
  });
  it('follows the config, not constants', () => {
    const c = { escalation: { ...cfg.escalation, croActionAtReminder: 2, highSeverityAtReminder: 3 } };
    expect([1, 2, 3].map((n) => reminderPlan(n, c, false))).toEqual([
      { cro: 'fyi', escalate: false }, { cro: 'action', escalate: false }, { cro: 'action', escalate: true },
    ]);
  });
});

describe('phaseOf', () => {
  it('groups install and first login into one ladder', () => {
    expect(phaseOf('awaiting_form')).toBe('form');
    expect(phaseOf('awaiting_install')).toBe('app');
    expect(phaseOf('awaiting_first_login')).toBe('app');
    expect(phaseOf('adaptive_intake')).toBeNull();
    expect(phaseOf('escalated')).toBeNull();
    expect(HOUR_MS).toBe(3_600_000);
  });
});
