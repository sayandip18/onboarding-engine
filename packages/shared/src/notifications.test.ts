import { describe, expect, it } from 'vitest';
import { notificationKey } from './notifications.js';

describe('notificationKey', () => {
  it('builds the documented examples', () => {
    expect(notificationKey({ studentId: 42, kind: 'parent-link', channel: 'email', round: 0 })).toBe(
      'student-42:parent-link:email:r0',
    );
    expect(notificationKey({ studentId: 42, kind: 'form-reminder', channel: 'whatsapp', round: 3 })).toBe(
      'student-42:form-reminder:whatsapp:r3',
    );
    expect(notificationKey({ studentId: 42, kind: 'daily-log-nudge', date: '2026-12-15' })).toBe(
      'student-42:daily-log-nudge:2026-12-15',
    );
  });

  it('rejects malformed parts', () => {
    expect(() => notificationKey({ studentId: 0, kind: 'x' })).toThrow();
    expect(() => notificationKey({ studentId: 1, kind: 'Bad Kind' })).toThrow();
    expect(() => notificationKey({ studentId: 1, kind: 'a', date: '15-12-2026' })).toThrow();
    expect(() => notificationKey({ studentId: 1, kind: 'a', round: -1 })).toThrow();
  });
});
