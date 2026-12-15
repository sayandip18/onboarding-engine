import { fileURLToPath } from 'node:url';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import { WorkflowIdReusePolicy } from '@temporalio/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LIFECYCLE_WORKFLOW_TYPE,
  QUERIES,
  SIGNALS,
  workflowIdForStudent,
  type LifecycleInput,
  type StageSnapshot,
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

/** Runs fn with a worker whose activities are in-memory fakes that record calls. */
async function withWorker<T>(fn: (ctx: { stages: RecordStageInput[]; paused: boolean[]; queue: string }) => Promise<T>) {
  const stages: RecordStageInput[] = [];
  const paused: boolean[] = [];
  const queue = `q-${Math.random().toString(36).slice(2)}`;
  // Only the activities the lifecycle workflow uses are faked.
  const activities = {
    recordStage: async (i: RecordStageInput) => {
      stages.push(i);
      return { changed: true };
    },
    setPaused: async (i: { paused: boolean }) => void paused.push(i.paused),
  } as unknown as Activities;
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: queue,
    workflowsPath,
    activities,
  });
  return worker.runUntil(fn({ stages, paused, queue }));
}

function start(queue: string, studentId: number, clockOffsetMs = 0) {
  const input: LifecycleInput = { studentId, source: 'razorpay', idempotencyKey: 'k1', clockOffsetMs };
  return env.client.workflow.signalWithStart(LIFECYCLE_WORKFLOW_TYPE, {
    workflowId: workflowIdForStudent(studentId),
    taskQueue: queue,
    workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
    args: [input],
    signal: SIGNALS.triggered,
    signalArgs: [{ source: 'razorpay', idempotencyKey: 'k1' }],
  });
}

const snapshot = (h: { query: (q: string) => Promise<unknown> }) => h.query(QUERIES.getStage) as Promise<StageSnapshot>;
const names = (s: RecordStageInput[]) => s.map((x) => x.stage);

describe('LifecycleWorkflow', () => {
  it('walks the happy path and records every transition', async () => {
    await withWorker(async ({ stages, queue }) => {
      const h = await start(queue, 1);
      await h.signal(SIGNALS.formSubmitted);
      await h.signal(SIGNALS.appInstalled);
      await h.signal(SIGNALS.firstLogin);
      await h.signal(SIGNALS.intakeCompleted);
      await env.sleep(1000);
      expect(names(stages)).toEqual([
        'triggered', 'awaiting_form', 'awaiting_install', 'awaiting_first_login', 'adaptive_intake', 'active',
      ]);
      expect((await snapshot(h)).stage).toBe('active');
    });
  });

  it('collapses a duplicate trigger and duplicate events into one transition each', async () => {
    await withWorker(async ({ stages, queue }) => {
      const h = await start(queue, 2);
      await start(queue, 2); // second signalWithStart on a running workflow: just a no-op signal
      await h.signal(SIGNALS.formSubmitted);
      await h.signal(SIGNALS.formSubmitted);
      await env.sleep(1000);
      expect(names(stages)).toEqual(['triggered', 'awaiting_form', 'awaiting_install']);
    });
  });

  it('ignores events that do not apply to the current stage', async () => {
    await withWorker(async ({ stages, queue }) => {
      const h = await start(queue, 3);
      await h.signal(SIGNALS.firstLogin); // too early
      await h.signal(SIGNALS.appInstalled); // too early
      await env.sleep(1000);
      expect(names(stages)).toEqual(['triggered', 'awaiting_form']);
      expect((await snapshot(h)).stage).toBe('awaiting_form');
    });
  });

  it('records pause and resume once each, and keeps advancing stages while paused', async () => {
    await withWorker(async ({ stages, paused, queue }) => {
      const h = await start(queue, 4);
      await h.signal(SIGNALS.pause);
      await h.signal(SIGNALS.pause);
      await h.signal(SIGNALS.formSubmitted);
      await h.signal(SIGNALS.resume);
      await env.sleep(1000);
      expect(paused).toEqual([true, false]);
      expect(names(stages)).toContain('awaiting_install');
      expect((await snapshot(h)).paused).toBe(false);
    });
  });

  it('stamps stage entry with virtual time (real time plus the clock offset)', async () => {
    await withWorker(async ({ stages, queue }) => {
      const offset = 6 * 60 * 60 * 1000;
      const h = await start(queue, 5, offset);
      await env.sleep(1000);
      const entered = new Date(stages[0]!.enteredAt).getTime();
      expect(entered - Date.now()).toBeGreaterThan(offset - 60_000);
      await h.signal(SIGNALS.clockChanged, { offsetMs: 0 });
      await h.signal(SIGNALS.formSubmitted);
      await env.sleep(1000);
      const after = new Date(stages.at(-1)!.enteredAt).getTime();
      expect(after - Date.now()).toBeLessThan(60_000);
    });
  });
});
