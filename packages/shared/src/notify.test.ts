import { describe, expect, it } from 'vitest';
import { NOTIFICATION_STATUSES } from './notifications.js';
import { canTransition, notificationKey } from './notify.js';

describe('outbox state machine', () => {
  it('allows the happy path and the chain-exhausted path', () => {
    expect(canTransition('queued', 'sending')).toBe(true);
    expect(canTransition('sending', 'sent')).toBe(true);
    expect(canTransition('sent', 'delivered')).toBe(true);
    expect(canTransition('sending', 'failed')).toBe(true);
    expect(canTransition('failed', 'dead')).toBe(true);
  });
  it('has no moves out of delivered or dead, and never skips sent', () => {
    for (const s of NOTIFICATION_STATUSES) {
      expect(canTransition('delivered', s)).toBe(false);
      expect(canTransition('dead', s)).toBe(false);
    }
    expect(canTransition('queued', 'delivered')).toBe(false);
    expect(canTransition('sent', 'sending')).toBe(false);
    expect(canTransition('delivered', 'failed')).toBe(false);
  });
});

describe('notificationKey', () => {
  it('differs per channel and per round so fallback and reminders never collide', () => {
    const k = (channel: 'sms' | 'email', round: number) => notificationKey({ studentId: 7, kind: 'form-reminder', channel, round });
    expect(new Set([k('sms', 1), k('email', 1), k('sms', 2)]).size).toBe(3);
  });
});
