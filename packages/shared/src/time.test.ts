import { describe, expect, it } from 'vitest';
import {
  DAY_MS, HOUR_MS, isWithinSendWindow, istClock, istDate, istToEpochMs, nextAllowedSendTime, nextOccurrenceOfIstTime,
} from './time.js';

const Q = { quietStart: '08:00', quietEnd: '20:00' };
const at = (y: number, m: number, d: number, hh: number, mm: number, ss = 0) => istToEpochMs(y, m, d, hh, mm, ss);

describe('nextAllowedSendTime (08:00-20:00 IST)', () => {
  const cases: [string, number, number][] = [
    ['07:59 -> 08:00 same day', at(2026, 12, 15, 7, 59), at(2026, 12, 15, 8, 0)],
    ['08:00 is inside, unchanged', at(2026, 12, 15, 8, 0), at(2026, 12, 15, 8, 0)],
    ['19:59 is inside, unchanged', at(2026, 12, 15, 19, 59), at(2026, 12, 15, 19, 59)],
    ['19:59:59.999 is inside', at(2026, 12, 15, 19, 59, 59) + 999, at(2026, 12, 15, 19, 59, 59) + 999],
    ['20:00 exactly -> 08:00 next day', at(2026, 12, 15, 20, 0), at(2026, 12, 16, 8, 0)],
    ['22:00 -> 08:00 next day', at(2026, 12, 15, 22, 0), at(2026, 12, 16, 8, 0)],
    ['03:00 -> 08:00 same day', at(2026, 12, 15, 3, 0), at(2026, 12, 15, 8, 0)],
    ['00:00 -> 08:00 same day', at(2026, 12, 15, 0, 0), at(2026, 12, 15, 8, 0)],
    ['23:59 -> 08:00 next day', at(2026, 12, 15, 23, 59), at(2026, 12, 16, 8, 0)],
    ['month boundary: Jan 31 22:00 -> Feb 1 08:00', at(2026, 1, 31, 22, 0), at(2026, 2, 1, 8, 0)],
    ['year boundary: Dec 31 22:00 -> Jan 1 08:00', at(2026, 12, 31, 22, 0), at(2027, 1, 1, 8, 0)],
    ['leap day: Feb 28 2028 23:00 -> Feb 29 08:00', at(2028, 2, 28, 23, 0), at(2028, 2, 29, 8, 0)],
    ['non-leap: Feb 28 2027 23:00 -> Mar 1 08:00', at(2027, 2, 28, 23, 0), at(2027, 3, 1, 8, 0)],
  ];
  it.each(cases)('%s', (_name, input, expected) => {
    expect(nextAllowedSendTime(input, Q)).toBe(expected);
  });

  it('is independent of the server timezone: IST date is derived from the UTC instant', () => {
    // 21:00 UTC on Dec 15 is 02:30 IST on Dec 16 -> 08:00 IST Dec 16
    expect(nextAllowedSendTime(Date.UTC(2026, 11, 15, 21, 0), Q)).toBe(at(2026, 12, 16, 8, 0));
    // 03:00 UTC Dec 15 is 08:30 IST Dec 15: inside
    expect(nextAllowedSendTime(Date.UTC(2026, 11, 15, 3, 0), Q)).toBe(Date.UTC(2026, 11, 15, 3, 0));
  });

  it('honours custom windows', () => {
    const q = { quietStart: '09:30', quietEnd: '18:15' };
    expect(nextAllowedSendTime(at(2026, 12, 15, 9, 29), q)).toBe(at(2026, 12, 15, 9, 30));
    expect(nextAllowedSendTime(at(2026, 12, 15, 18, 15), q)).toBe(at(2026, 12, 16, 9, 30));
  });

  it('properties: result is in the window, never earlier, idempotent, and a no-op inside the window', () => {
    let seed = 12345;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    for (let i = 0; i < 5000; i++) {
      const ms = Math.floor(rnd() * 4e9 * 1000) - 1e12; // wide range, including before 1970
      const out = nextAllowedSendTime(ms, Q);
      expect(isWithinSendWindow(out, Q)).toBe(true);
      expect(out).toBeGreaterThanOrEqual(ms);
      expect(out - ms).toBeLessThan(DAY_MS);
      expect(nextAllowedSendTime(out, Q)).toBe(out);
      if (isWithinSendWindow(ms, Q)) expect(out).toBe(ms);
    }
  });
});

describe('helpers', () => {
  it('formats IST date and clock', () => {
    const t = at(2026, 12, 31, 23, 30);
    expect(istDate(t)).toBe('2026-12-31');
    expect(istClock(t)).toBe('23:30');
    expect(istDate(t + HOUR_MS)).toBe('2027-01-01');
  });
  it('nextOccurrenceOfIstTime is strictly in the future, today or tomorrow', () => {
    const now = at(2026, 12, 15, 17, 0);
    expect(nextOccurrenceOfIstTime(now, '21:30')).toBe(at(2026, 12, 15, 21, 30));
    expect(nextOccurrenceOfIstTime(now, '08:00')).toBe(at(2026, 12, 16, 8, 0));
    expect(nextOccurrenceOfIstTime(now, '17:00')).toBe(at(2026, 12, 16, 17, 0));
  });
  it('rejects malformed times', () => {
    expect(() => nextOccurrenceOfIstTime(0, '8:00')).toThrow();
  });
});
