import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from './config.js';
import { addDays, decideMorning, dueChecks, missedStreak, shouldNudgeStudent } from './engagement.js';
import { istToEpochMs } from './time.js';

const at = (d: number, hh: number, mm = 0) => istToEpochMs(2026, 12, d, hh, mm);
const cfg = { ...DEFAULT_CONFIG.dailyLog, quietStart: DEFAULT_CONFIG.quietStart, quietEnd: DEFAULT_CONFIG.quietEnd };
const day = (d: number) => `2026-12-${String(d).padStart(2, '0')}`;

describe('dueChecks', () => {
  it.each([
    ['nothing due yet', at(15, 8), at(15, 18, 59), false, false, at(15, 19)],
    ['evening check on time', at(15, 8), at(15, 19), false, true, at(16, 8)],
    ['morning check on time', at(15, 19), at(16, 8), true, false, at(16, 19)],
    ['already done', at(15, 19), at(15, 19, 1), false, false, at(16, 8)],
    ['a jump within a day runs both', at(15, 7), at(15, 19, 30), true, true, at(16, 8)],
    ['a jump over several days runs today only, once', at(10, 19), at(15, 12), true, false, at(15, 19)],
    ['a jump into the night sends nothing', at(15, 8), at(15, 23), false, false, at(16, 8)],
  ])('%s', (_name, last, now, parent, student, nextAtMs) => {
    expect(dueChecks(cfg, last, now)).toEqual({ parent, student, nextAtMs });
  });
});

describe('missedStreak', () => {
  it('counts from the later of the last log and the first counted day', () => {
    expect(missedStreak({ sinceDate: day(10), lastLogDate: null }, day(12))).toEqual({ startDate: day(10), days: 3 });
    expect(missedStreak({ sinceDate: day(10), lastLogDate: day(11) }, day(12))).toEqual({ startDate: day(12), days: 1 });
    expect(missedStreak({ sinceDate: day(10), lastLogDate: day(12) }, day(12)).days).toBe(0);
    expect(missedStreak({ sinceDate: day(10), lastLogDate: day(5) }, day(10))).toEqual({ startDate: day(10), days: 1 });
    expect(missedStreak({ sinceDate: day(14), lastLogDate: null }, day(12)).days).toBe(0);
  });
  it('crosses month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(missedStreak({ sinceDate: '2026-12-30', lastLogDate: null }, '2027-01-02').days).toBe(4);
  });
});

describe('the ladder', () => {
  const h = { sinceDate: day(10), lastLogDate: null };
  it('nudges the student each evening until the CRO has taken over', () => {
    expect([9, 10, 11, 12, 13, 14].map((d) => shouldNudgeStudent(h, at(d, 19), cfg))).toEqual([false, true, true, true, false, false]);
    expect(shouldNudgeStudent({ ...h, lastLogDate: day(10) }, at(10, 19), cfg)).toBe(false);
  });
  it('tells the parent each morning, and the CRO once on the third missed day', () => {
    const run = (d: number, escalated: string | null = null) => {
      const r = decideMorning(h, escalated, at(d, 8), cfg);
      return [r.nudgeParent, r.escalate, r.streak.days];
    };
    expect([10, 11, 12, 13].map((d) => run(d))).toEqual([[false, false, 0], [true, false, 1], [true, false, 2], [true, true, 3]]);
    expect(run(14, day(10))).toEqual([false, false, 4]);
  });
  it('a log ends the streak, and a later streak can escalate again', () => {
    const later = { ...h, lastLogDate: day(14) };
    expect(decideMorning(later, day(10), at(15, 8), cfg).nudgeParent).toBe(false);
    expect(decideMorning(later, day(10), at(18, 8), cfg)).toMatchObject({ nudgeParent: true, escalate: true, streak: { days: 3 } });
  });
});
