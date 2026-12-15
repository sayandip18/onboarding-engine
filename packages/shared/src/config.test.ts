import { describe, expect, it } from 'vitest';
import { ConfigSchema, DEFAULT_CONFIG } from './config.js';

const bad = (patch: Record<string, unknown>) => ConfigSchema.safeParse({ ...DEFAULT_CONFIG, ...patch }).success;

describe('ConfigSchema', () => {
  it('accepts the defaults', () => {
    expect(ConfigSchema.safeParse(DEFAULT_CONFIG).success).toBe(true);
  });
  it('rejects quietStart after quietEnd', () => {
    expect(bad({ quietStart: '21:00', quietEnd: '08:00' })).toBe(false);
  });
  it('rejects intervals under 15 minutes', () => {
    expect(bad({ reminderIntervalMinutes: 10 })).toBe(false);
  });
  it('rejects a student nudge outside the send window', () => {
    expect(bad({ dailyLog: { ...DEFAULT_CONFIG.dailyLog, studentNudgeTime: '20:00' } })).toBe(false);
  });
});
