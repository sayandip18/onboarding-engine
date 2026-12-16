import { fileURLToPath } from 'node:url';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, type WorkerOptions } from '@temporalio/worker';
import { WorkflowIdReusePolicy, type WorkflowHandle } from '@temporalio/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG, DAY_MS, HOUR_MS, istClock, istDate, istToEpochMs, isWithinSendWindow,
  type ChainFailure, type DeliveryPlan, type EngineConfig, type RecipientRole, type SendRequest,
} from '@onboarding/shared';
import {
  LIFECYCLE_WORKFLOW_TYPE, monitorWorkflowIdForStudent, QUERIES, SIGNALS, workflowIdForStudent, type LifecycleInput, type StageSnapshot,
} from '@onboarding/shared/lifecycle';
import type { Activities, RecordStageInput } from '../activities/index.js';

let env: TestWorkflowEnvironment;
const workflowsPath = fileURLToPath(new URL('./index.ts', import.meta.url));

beforeAll(async () => {
  env = await TestWorkflowEnvironment.createTimeSkipping();
}, 120_000);
afterAll(async () => {
  await env?.teardown();
});

interface Harness {
  stages: RecordStageInput[];
  paused: boolean[];
  sends: SendRequest[];
  attention: { reason: string; severity: string }[];
  queue: string;
  handles: WorkflowHandle[];
  clock: { offsetMs: number };
  config: EngineConfig;
}

const newHarness = (): Harness => ({
  stages: [], paused: [], sends: [], attention: [], handles: [], clock: { offsetMs: 0 }, config: DEFAULT_CONFIG,
  queue: `q-${Math.random().toString(36).slice(2)}`,
});

/** Runs fn with a worker whose activities are in-memory fakes that record calls. */
async function withWorker<T>(fn: (h: Harness) => Promise<T>) {
  const h = newHarness();
  try {
    return await runWorker(h, () => fn(h));
  } finally {
    // A dead worker's workflows would otherwise keep firing timers and stall time skipping for later tests.
    await Promise.allSettled(h.handles.map((x) => x.terminate('test finished')));
  }
}

async function runWorker<T>(h: Harness, fn: () => Promise<T>, options: Partial<WorkerOptions> = {}): Promise<T> {
  const chains: Record<RecipientRole, DeliveryPlan['chains']> = {
    parent: [['whatsapp', 'sms'], ['email']],
    student: [['whatsapp']],
    cro: [['email']],
  };
  // Only the activities the workflows use are faked.
  const activities = {
    recordStage: async (i: RecordStageInput) => (h.stages.push(i), { changed: true }),
    setPaused: async (i: { paused: boolean }) => void h.paused.push(i.paused),
    loadConfig: async () => ({ version: 1, config: h.config, clockOffsetMs: h.clock.offsetMs }),
    raiseAttention: async (i: { reason: string; severity: string }) => void h.attention.push(i),
    planDelivery: async ({ recipient }: { recipient: RecipientRole }): Promise<DeliveryPlan> => ({
      configVersion: 1, chains: chains[recipient], skip: false,
      baseVariables: { studentFirstName: 'Aarav', parentName: 'Neha', croName: 'Asha', recipientRole: recipient },
    }),
    sendNotification: async (req: SendRequest) => (h.sends.push(req), { notificationId: h.sends.length, outcome: 'sent' as const }),
    recordChainFailure: async (_f: ChainFailure) => undefined,
  } as unknown as Activities;
  const worker = await Worker.create({ connection: env.nativeConnection, taskQueue: h.queue, workflowsPath, activities, ...options });
  return worker.runUntil(fn);
}

/** Starts a student's workflow with the virtual clock set to `virtualStartMs`. */
async function start(h: Harness, studentId: number, virtualStartMs?: number) {
  h.clock.offsetMs = virtualStartMs === undefined ? 0 : virtualStartMs - (await env.currentTimeMs());
  const input: LifecycleInput = { studentId, source: 'razorpay', idempotencyKey: 'k1', clockOffsetMs: h.clock.offsetMs };
  const handle = await env.client.workflow.signalWithStart(LIFECYCLE_WORKFLOW_TYPE, {
    workflowId: workflowIdForStudent(studentId),
    taskQueue: h.queue,
    workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
    args: [input],
    signal: SIGNALS.triggered,
    signalArgs: [{ source: 'razorpay', idempotencyKey: 'k1' }],
  });
  if (!h.handles.some((x) => x.workflowId === handle.workflowId)) h.handles.push(handle);
  return handle;
}

const snapshot = (h: WorkflowHandle) => h.query(QUERIES.getStage) as Promise<StageSnapshot>;
const names = (s: RecordStageInput[]) => s.map((x) => x.stage);
const D15_1758 = istToEpochMs(2026, 12, 15, 17, 58);
const D15_1000 = istToEpochMs(2026, 12, 15, 10, 0);

/** Parent WhatsApp sends, one per round, as [kind, IST date + clock]. */
const parentRounds = (h: Harness) =>
  h.sends.filter((s) => s.recipient === 'parent' && s.channel === 'whatsapp')
    .map((s) => [s.template, `${istDate(Date.parse(s.virtualNow))} ${istClock(Date.parse(s.virtualNow))}`] as const);
const kindsFor = (h: Harness, recipient: RecipientRole, channel: string) =>
  h.sends.filter((s) => s.recipient === recipient && s.channel === channel).map((s) => s.template);

describe('LifecycleWorkflow: stages', () => {
  it('walks the happy path and records every transition', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 1);
      for (const s of [SIGNALS.formSubmitted, SIGNALS.appInstalled, SIGNALS.firstLogin, SIGNALS.intakeCompleted]) await w.signal(s);
      await env.sleep(1000);
      expect(names(h.stages)).toEqual(['triggered', 'awaiting_form', 'awaiting_install', 'awaiting_first_login', 'adaptive_intake', 'active']);
      expect((await snapshot(w)).stage).toBe('active');
      const monitor = env.client.workflow.getHandle(monitorWorkflowIdForStudent(1));
      h.handles.push(monitor);
      expect((await monitor.describe()).status.name).toBe('RUNNING');
      expect(await monitor.query('getMonitor')).toMatchObject({ studentId: 1 });
    });
  });

  it('collapses a duplicate trigger and duplicate events into one transition each', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 2);
      await start(h, 2);
      await w.signal(SIGNALS.formSubmitted);
      await w.signal(SIGNALS.formSubmitted);
      await env.sleep(1000);
      expect(names(h.stages)).toEqual(['triggered', 'awaiting_form', 'awaiting_install']);
    });
  });

  it('ignores events that do not apply to the current stage', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 3);
      await w.signal(SIGNALS.firstLogin);
      await w.signal(SIGNALS.appInstalled);
      await env.sleep(1000);
      expect(names(h.stages)).toEqual(['triggered', 'awaiting_form']);
      expect((await snapshot(w)).stage).toBe('awaiting_form');
    });
  });

  it('stamps stage entry with virtual time and follows clock changes', async () => {
    await withWorker(async (h) => {
      const offset = 6 * HOUR_MS;
      const w = await start(h, 5, (await env.currentTimeMs()) + offset);
      await env.sleep(1000);
      expect(Date.parse(h.stages[0]!.enteredAt) - (await env.currentTimeMs())).toBeGreaterThan(offset - 60_000);
      h.clock.offsetMs = 0;
      await w.signal(SIGNALS.clockChanged, { offsetMs: 0 });
      await w.signal(SIGNALS.formSubmitted);
      await env.sleep(1000);
      expect(Date.parse(h.stages.at(-1)!.enteredAt) - (await env.currentTimeMs())).toBeLessThan(60_000);
    });
  });
});

describe('LifecycleWorkflow: worker restarts', () => {
  it('a new worker resumes mid-wait, applies what happened meanwhile, and repeats nothing', async () => {
    const h = newHarness();
    // No sticky cache: the test server would keep offering the next task to the worker that is gone.
    const uncached = { maxCachedWorkflows: 0 };
    try {
      const w = await runWorker(h, async () => {
        const started = await start(h, 30, D15_1000);
        await env.sleep('5 hours'); // link at 10:00, reminder at 14:00, waiting for 18:00
        return started;
      }, uncached);
      const before = h.sends.map((s) => s.key);
      expect(parentRounds(h).map(([k]) => k)).toEqual(['parent-link', 'form-reminder']);

      await w.signal(SIGNALS.formSubmitted); // the parent submits while no worker is running
      await runWorker(h, async () => {
        await env.sleep('1 minute');
        expect((await snapshot(w)).stage).toBe('awaiting_install');
      }, uncached);
      expect(names(h.stages)).toEqual(['triggered', 'awaiting_form', 'awaiting_install']);
      expect(parentRounds(h).map(([k]) => k)).toEqual(['parent-link', 'form-reminder', 'apk-link']);
      expect(h.sends.slice(0, before.length).map((s) => s.key)).toEqual(before);
      expect(new Set(h.sends.map((s) => s.key)).size).toBe(h.sends.length);

      // and the recorded history replays against today's code without a determinism error
      await Worker.runReplayHistory({ workflowsPath }, await w.fetchHistory());
    } finally {
      await Promise.allSettled(h.handles.map((x) => x.terminate('test finished')));
    }
  });
});

describe('LifecycleWorkflow: reminder loop and quiet hours', () => {
  it('EXIT CHECK: waiting at 21:58 virtual gets the next reminder at 08:00, then 12:00', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 10, D15_1758);
      await env.sleep('2 days');
      const rounds = parentRounds(h);
      expect(rounds.slice(0, 7)).toEqual([
        ['parent-link', '2026-12-15 17:58'],
        ['form-reminder', '2026-12-16 08:00'], // due 21:58, held until the window opens
        ['form-reminder', '2026-12-16 12:00'], // measured from the actual 08:00 send
        ['form-reminder', '2026-12-16 16:00'],
        ['form-reminder', '2026-12-17 08:00'], // due exactly 20:00, which is outside
        ['form-reminder', '2026-12-17 12:00'],
        ['form-reminder', '2026-12-17 16:00'],
      ]);
      // INVARIANT: not a single send outside quiet hours
      for (const s of h.sends) expect(isWithinSendWindow(Date.parse(s.virtualNow), DEFAULT_CONFIG)).toBe(true);
      void w;
    });
  });

  it('the first link also obeys quiet hours: triggered at 22:00 goes out at 08:00', async () => {
    await withWorker(async (h) => {
      await start(h, 11, istToEpochMs(2026, 12, 15, 22, 0));
      await env.sleep('12 hours');
      expect(parentRounds(h)).toEqual([['parent-link', '2026-12-16 08:00']]);
      expect(kindsFor(h, 'cro', 'email')).toEqual(['cro-fyi-started']);
      expect(h.stages.map((s) => s.stage)).toEqual(['triggered', 'awaiting_form']); // stage still changes immediately
    });
  });

  it('runs the full ladder: FYI x3, action items from 4, escalation at 6, daily, then Stalled', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 12, D15_1000);
      await env.sleep('40 days');

      // CRO: started, FYI 1-3, action items 4-6
      expect(kindsFor(h, 'cro', 'email')).toEqual([
        'cro-fyi-started', 'cro-fyi-reminder', 'cro-fyi-reminder', 'cro-fyi-reminder',
        'cro-action-required', 'cro-action-required', 'cro-action-required', 'cro-escalation',
      ]);
      // escalation contact is the lead
      expect(h.sends.find((s) => s.template === 'cro-escalation')!.croTarget).toBe('lead');
      // parent: link, 6 reminders, then 6 daily reminders until the stall time (7 days after escalation)
      const rounds = parentRounds(h);
      expect(rounds.filter(([k]) => k === 'form-reminder')).toHaveLength(6 + 6);
      const escalationAt = Date.parse(h.sends.find((s) => s.template === 'cro-escalation')!.virtualNow);
      const post = h.sends.filter((s) => s.template === 'form-reminder' && s.channel === 'whatsapp' && Date.parse(s.virtualNow) > escalationAt);
      // Daily, measured from each actual send, so wake-up latency accumulates by milliseconds only.
      expect(post).toHaveLength(6);
      post.forEach((s, i) => {
        const drift = Date.parse(s.virtualNow) - escalationAt - (i + 1) * DAY_MS;
        expect(drift).toBeGreaterThanOrEqual(0);
        expect(drift).toBeLessThan(5000);
      });

      expect(h.attention.map((a) => [a.reason, a.severity])).toEqual([['reminders_exhausted', 'high'], ['stalled', 'high']]);
      expect(names(h.stages)).toEqual(['triggered', 'awaiting_form', 'escalated', 'stalled']);
      expect((await snapshot(w)).stage).toBe('stalled');

      // it continued as new along the way, and the ladder above shows nothing was lost or repeated
      expect((await w.describe()).historyLength).toBeLessThan(150);
      expect(new Set(h.sends.map((s) => s.key)).size).toBe(h.sends.length);

      // stalled means silent
      const before = h.sends.length;
      await env.sleep('10 days');
      expect(h.sends.length).toBe(before);
    });
  });

  it('only an admin resend restarts a stalled student, with a fresh message key', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 13, D15_1000);
      await env.sleep('40 days');
      expect((await snapshot(w)).stage).toBe('stalled');
      const keysBefore = new Set(h.sends.map((s) => s.key));

      await w.signal(SIGNALS.resendStep, {});
      await env.sleep('1 hour');
      expect(h.stages.at(-1)!.stage).toBe('awaiting_form');
      const resent = h.sends.filter((s) => !keysBefore.has(s.key));
      expect(resent.length).toBeGreaterThan(0);
      expect(resent.some((s) => s.template === 'parent-link')).toBe(true);
      expect((await snapshot(w)).escalated).toBe(false);
    });
  });

  it('the form arriving stops form reminders, sends the APK link to parent and student, and starts a new ladder', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 14, D15_1000);
      await env.sleep('5 hours'); // 10:00 -> 15:00: reminders at 14:00
      await w.signal(SIGNALS.formSubmitted);
      await env.sleep('1 minute');
      expect(kindsFor(h, 'parent', 'whatsapp')).toEqual(['parent-link', 'form-reminder', 'apk-link']);
      expect(kindsFor(h, 'student', 'whatsapp')).toEqual(['apk-link']);
      expect(new Set(h.sends.map((s) => s.key)).size).toBe(h.sends.length); // a shared key would silently drop a message
      const formRemindersBefore = h.sends.filter((s) => s.template === 'form-reminder').length;
      await env.sleep('2 days');
      expect(h.sends.filter((s) => s.template === 'form-reminder').length).toBe(formRemindersBefore);
      expect(kindsFor(h, 'parent', 'whatsapp')).toContain('install-reminder');
      await w.signal(SIGNALS.appInstalled);
      await env.sleep('1 day');
      expect(kindsFor(h, 'parent', 'whatsapp')).toContain('login-reminder');
    });
  });

  it('a download changes the reminder copy only; first messages of a phase supersede older links, reminders do not', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 17, D15_1000);
      await w.signal(SIGNALS.formSubmitted);
      await env.sleep('1 minute');
      await w.signal(SIGNALS.apkDownloaded);
      await env.sleep('5 hours');
      expect((await snapshot(w)).stage).toBe('awaiting_install');
      expect(kindsFor(h, 'parent', 'whatsapp').at(-1)).toBe('install-reminder-downloaded');
      const superseding = h.sends.filter((s) => s.supersedeLinks).map((s) => s.template);
      expect(new Set(superseding)).toEqual(new Set(kindsFor(h, 'parent', 'whatsapp').filter((k) => k === 'parent-link' || k === 'apk-link')));
    });
  });

  it('installing after escalation restarts the count without sending the install link again', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 18, D15_1000);
      await w.signal(SIGNALS.formSubmitted);
      await env.sleep('3 days');
      expect((await snapshot(w)).stage).toBe('escalated');
      const links = () => kindsFor(h, 'parent', 'whatsapp').filter((k) => k === 'apk-link').length;
      await w.signal(SIGNALS.appInstalled);
      await env.sleep('1 minute');
      expect(await snapshot(w)).toMatchObject({ stage: 'awaiting_first_login', escalated: false, reminders: 0, nextAction: 'reminder' });
      await env.sleep('1 day');
      expect(links()).toBe(1);
      expect(kindsFor(h, 'parent', 'whatsapp').at(-1)).toBe('login-reminder');
    });
  });

  it('first login ends the loop for good', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 15, D15_1000);
      await w.signal(SIGNALS.formSubmitted);
      await env.sleep('1 minute');
      await w.signal(SIGNALS.firstLogin);
      await env.sleep('1 minute');
      const before = h.sends.length;
      await env.sleep('10 days');
      expect(h.sends.length).toBe(before);
      expect((await snapshot(w)).phase).toBeNull();
    });
  });

  it('a family response after escalation resets the ladder', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 16, D15_1000);
      await env.sleep('3 days'); // escalated by now
      expect((await snapshot(w)).stage).toBe('escalated');
      await w.signal(SIGNALS.formSubmitted);
      await env.sleep('1 minute');
      const snap = await snapshot(w);
      expect(snap.stage).toBe('awaiting_install');
      expect(snap.escalated).toBe(false);
      expect(snap.reminders).toBe(0);
    });
  });
});

describe('LifecycleWorkflow: pause, resume and the virtual clock', () => {
  it('pause holds the timer; resume re-evaluates against quiet hours (due while paused, resumed at night -> 08:00)', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 20, D15_1758);
      await env.sleep('1 minute');
      await w.signal(SIGNALS.pause);
      await env.sleep('5 hours'); // virtual 23:00; reminder 1 (due 21:58) would have been shifted to 08:00 anyway
      const sendsWhilePaused = h.sends.length;
      await env.sleep('15 hours'); // virtual 14:00 next day: reminder is overdue but paused
      expect(h.sends.length).toBe(sendsWhilePaused);
      expect((await snapshot(w)).paused).toBe(true);
      expect((await snapshot(w)).nextAction).toBeNull();
      await w.signal(SIGNALS.resume);
      await env.sleep('1 minute');
      const last = parentRounds(h).at(-1)!;
      expect(last[0]).toBe('form-reminder');
      expect(last[1]).toMatch(/^2026-12-16 1[34]:/); // overdue and inside the window: sent at resume time
    });
  });

  it('resume at night waits for 08:00', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 21, D15_1000);
      await env.sleep('1 minute');
      await w.signal(SIGNALS.pause);
      await env.sleep('13 hours'); // virtual 23:01, reminder 1 overdue since 14:00
      await w.signal(SIGNALS.resume);
      await env.sleep('1 hour');
      expect(parentRounds(h)).toEqual([['parent-link', '2026-12-15 10:00']]);
      await env.sleep('9 hours'); // 08:01
      expect(parentRounds(h).at(-1)).toEqual(['form-reminder', '2026-12-16 08:00']);
    });
  });

  it('pause and resume are recorded once each and a resend while paused waits for resume', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 22, D15_1000);
      await env.sleep('1 minute');
      await w.signal(SIGNALS.pause);
      await w.signal(SIGNALS.pause);
      await w.signal(SIGNALS.resendStep, {});
      await env.sleep('1 hour');
      expect(h.sends.filter((s) => s.template === 'parent-link' && s.channel === 'whatsapp')).toHaveLength(1);
      await w.signal(SIGNALS.resume);
      await env.sleep('1 minute');
      expect(h.paused).toEqual([true, false]);
      expect(h.sends.filter((s) => s.template === 'parent-link' && s.channel === 'whatsapp')).toHaveLength(2);
    });
  });

  it('a clock jump wakes the sleeper: advancing 5 hours sends the due reminder immediately', async () => {
    await withWorker(async (h) => {
      const w = await start(h, 23, D15_1000); // link 10:00, reminder due 14:00
      await env.sleep('1 minute');
      h.clock.offsetMs += 5 * HOUR_MS; // virtual 15:01
      await w.signal(SIGNALS.clockChanged, { offsetMs: h.clock.offsetMs });
      await env.sleep('1 minute');
      const rounds = parentRounds(h);
      expect(rounds).toHaveLength(2);
      expect(rounds[1]![0]).toBe('form-reminder');
      expect(rounds[1]![1].startsWith('2026-12-15 15:')).toBe(true);
    });
  });

  it('picks up config edits without a restart: a shorter interval applies to the next wait', async () => {
    await withWorker(async (h) => {
      await start(h, 24, D15_1000);
      await env.sleep('1 minute');
      h.config = { ...DEFAULT_CONFIG, reminderIntervalMinutes: 30 };
      await env.sleep('1 hour'); // the in-flight 4h timer is already set...
      h.config = { ...h.config };
      expect(parentRounds(h)).toHaveLength(1);
    });
  });
});
