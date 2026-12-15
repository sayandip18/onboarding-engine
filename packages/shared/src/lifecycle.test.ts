import { describe, expect, it } from 'vitest';
import { STAGES } from './stages.js';
import { LIFECYCLE_EVENTS, nextStage, workflowIdForStudent } from './lifecycle.js';

describe('nextStage', () => {
  it('walks the happy path', () => {
    expect(nextStage('awaiting_form', 'formSubmitted')).toBe('awaiting_install');
    expect(nextStage('awaiting_install', 'appInstalled')).toBe('awaiting_first_login');
    expect(nextStage('awaiting_first_login', 'firstLogin')).toBe('adaptive_intake');
    expect(nextStage('adaptive_intake', 'intakeCompleted')).toBe('active');
  });

  it('treats first login as authoritative even without a reported install', () => {
    expect(nextStage('awaiting_install', 'firstLogin')).toBe('adaptive_intake');
  });

  it('ignores events that do not apply, and never returns the current stage', () => {
    expect(nextStage('awaiting_form', 'firstLogin')).toBeNull();
    expect(nextStage('active', 'formSubmitted')).toBeNull();
    expect(nextStage(null, 'formSubmitted')).toBeNull();
    for (const stage of STAGES) for (const ev of LIFECYCLE_EVENTS) expect(nextStage(stage, ev)).not.toBe(stage);
  });
});

it('derives the workflow id from the student', () => {
  expect(workflowIdForStudent(42)).toBe('student-42');
});
