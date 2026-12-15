// IST time arithmetic. IST has no daylight saving, so everything is plain arithmetic on a +05:30 offset:
// no Intl, no timezone database, no dependence on the server's timezone. Safe inside the workflow sandbox.

export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

export interface QuietHours {
  /** Sends are allowed in [quietStart, quietEnd) IST, as HH:MM. */
  quietStart: string;
  quietEnd: string;
}

/** "HH:MM" to milliseconds since midnight. */
export function parseHHMM(hhmm: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) throw new Error(`invalid time "${hhmm}", expected HH:MM`);
  return Number(m[1]) * HOUR_MS + Number(m[2]) * 60_000;
}

/** Milliseconds since IST midnight for an epoch-ms instant. */
export function istMsOfDay(epochMs: number): number {
  const local = epochMs + IST_OFFSET_MS;
  return ((local % DAY_MS) + DAY_MS) % DAY_MS;
}

export function isWithinSendWindow(epochMs: number, q: QuietHours): boolean {
  const t = istMsOfDay(epochMs);
  return t >= parseHHMM(q.quietStart) && t < parseHHMM(q.quietEnd);
}

/**
 * Quiet hours (DESIGN s4.3). A candidate inside [quietStart, quietEnd) is returned unchanged; otherwise
 * the next quietStart IST. 22:00 -> 08:00 next day, 03:00 -> 08:00 same day, exactly 20:00 -> 08:00 next day.
 */
export function nextAllowedSendTime(candidateMs: number, q: QuietHours): number {
  const t = istMsOfDay(candidateMs);
  const start = parseHHMM(q.quietStart);
  const end = parseHHMM(q.quietEnd);
  if (t >= start && t < end) return candidateMs;
  const istMidnight = candidateMs - t;
  return t < start ? istMidnight + start : istMidnight + DAY_MS + start;
}

/** YYYY-MM-DD of the IST calendar date (used in date-scoped notification keys). */
export function istDate(epochMs: number): string {
  return new Date(epochMs + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** HH:MM in IST. */
export function istClock(epochMs: number): string {
  return new Date(epochMs + IST_OFFSET_MS).toISOString().slice(11, 16);
}

/** Epoch ms for a wall-clock time in IST. */
export function istToEpochMs(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  return Date.UTC(year, month - 1, day, hour, minute, second) - IST_OFFSET_MS;
}

/** The next instant strictly after `nowMs` whose IST wall clock reads `hhmm`. */
export function nextOccurrenceOfIstTime(nowMs: number, hhmm: string): number {
  const t = istMsOfDay(nowMs);
  const candidate = nowMs - t + parseHHMM(hhmm);
  return candidate > nowMs ? candidate : candidate + DAY_MS;
}
