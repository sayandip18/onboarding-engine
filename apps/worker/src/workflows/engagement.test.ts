import { fileURLToPath } from 'node:url';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import type { WorkflowHandle } from '@temporalio/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DAY_MS, DEFAULT_CONFIG, istClock, istDate, istToEpochMs, type DeliveryPlan, type EngineConfig, type RecipientRole, type SendRequest,
} from '@onboarding/shared';
import { SIGNALS, type EngagementMonitorInput, type MonitorSnapshot } from '@onboarding/shared/lifecycle';
import type { Activities } from '../activities/index.js';

let env: TestWorkflowEnvironment;
const workflowsPath = fileURLToPath(new URL('./index.ts', import.meta.url));
beforeAll(async () => void (env = await TestWorkflowEnvironment.createTimeSkipping()), 120_000);
afterAll(async () => void (await env?.teardown()));

interface Harness {
  sends: SendRequest[];
  attention: { reason: string; severity: string; detail?: unknown }[];
  logs: string[];
  paused: boolean;
  offsetMs: number;
  config: EngineConfig;
  monitor: WorkflowHandle;
  /** Runs once, inside the next loadConfig, after it has read the clock. */
  duringLoad?: () => Promise<void>;
  /** Moves the virtual clock, as the admin's clock control does. */
  jump: (ms: number) => Promise<void>;
}

/** Runs a monitor for a student who became Active at 11:00 IST on 15 Dec, so the first day that counts is the 16th. */
async function withMonitor(fn: (h: Harness) => Promise<void>) {
  const queue = `q-${Math.random().toString(36).slice(2)}`;
  const activeSince = istToEpochMs(2026, 12, 15, 11);
  const h = { sends: [], attention: [], logs: [], paused: false, config: DEFAULT_CONFIG, offsetMs: activeSince - (await env.currentTimeMs()) } as unknown as Harness;
  const activities = {
    loadConfig: async () => {
      const read = { version: 1, config: h.config, clockOffsetMs: h.offsetMs };
      const hook = h.duringLoad;
      h.duringLoad = undefined;
      await hook?.();
      return read;
    },
    loadEngagement: async ({ today }: { today: string }) => ({
      paused: h.paused, lastLogDate: h.logs.filter((d) => d <= today).sort().at(-1) ?? null, lastLoginDate: '2026-12-15',
    }),
    raiseAttention: async (i: Harness['attention'][number]) => void h.attention.push(i),
    planDelivery: async ({ recipient }: { recipient: RecipientRole }): Promise<DeliveryPlan> => ({
      configVersion: 1, chains: [[recipient === 'cro' ? 'email' : 'whatsapp']], skip: false, baseVariables: {},
    }),
    sendNotification: async (req: SendRequest) => (h.sends.push(req), { notificationId: h.sends.length, outcome: 'sent' as const }),
  } as unknown as Activities;
  const worker = await Worker.create({ connection: env.nativeConnection, taskQueue: queue, workflowsPath, activities });
  const input: EngagementMonitorInput = { studentId: 1, activeSince: new Date(activeSince).toISOString() };
  await worker.runUntil(async () => {
    h.monitor = await env.client.workflow.start('EngagementMonitor', { workflowId: `m-${queue}`, taskQueue: queue, args: [input] });
    h.jump = async (ms) => {
      h.offsetMs += ms;
      await h.monitor.signal(SIGNALS.clockChanged, { offsetMs: h.offsetMs });
      await env.sleep('1 minute');
    };
    try {
      await fn(h);
    } finally {
      await h.monitor.terminate('test finished');
    }
  });
}

/** [kind, day of December, IST time] per send. */
const timeline = (h: Harness) =>
  h.sends.map((s) => {
    const t = Date.parse(s.virtualNow);
    return [s.template, Number(istDate(t).slice(-2)), istClock(t)];
  });

describe('EngagementMonitor: daily log rule', () => {
  it('EXIT CHECK: student nudge, parent next morning, CRO after 3 missed days, then quiet until the next log', async () => {
    await withMonitor(async (h) => {
      await env.sleep('8 days');
      const ladder = [
        ['daily-log-nudge', 16, '19:00'],
        ['daily-log-parent', 17, '08:00'],
        ['daily-log-nudge', 17, '19:00'],
        ['daily-log-parent', 18, '08:00'],
        ['daily-log-nudge', 18, '19:00'],
        ['daily-log-parent', 19, '08:00'],
        ['cro-missed-logs', 19, '08:00'],
      ];
      expect(timeline(h)).toEqual(ladder);
      expect(h.attention).toEqual([{ studentId: 1, reason: 'missed_daily_log', severity: 'high', detail: { missedDays: 3, lastLog: 'never', lastLogin: '2026-12-15' } }]);
      expect(h.sends.at(-1)!.variables).toMatchObject({ missedDaysText: '3 days in a row', lastLog: 'never', lastLogin: '2026-12-15' });
      // keys carry the date the message is about
      expect(h.sends[0]!.key).toBe('student-1:daily-log-nudge:whatsapp:2026-12-16');
      expect(h.sends[1]!.key).toBe('student-1:daily-log-parent:whatsapp:2026-12-16');
      expect(new Set(h.sends.map((s) => s.key)).size).toBe(h.sends.length);

      // it is now 11:00 on the 23rd: a log today, then silence again, restarts the ladder from the 24th
      h.logs.push('2026-12-23');
      await env.sleep('1 day');
      expect(timeline(h)).toEqual(ladder);
      await env.sleep('1 day');
      expect(timeline(h).slice(ladder.length)).toEqual([['daily-log-nudge', 24, '19:00'], ['daily-log-parent', 25, '08:00']]);
    });
  });

  it('a log before the cutoff means no messages; a late one still spares the parent', async () => {
    await withMonitor(async (h) => {
      h.logs.push('2026-12-16');
      await env.sleep('2 days'); // 11:00 on the 17th
      expect(h.sends).toEqual([]);
      await env.sleep('10 hours'); // 21:00: nudged at 19:00, logs at 21:00
      h.logs.push('2026-12-17');
      await env.sleep('14 hours');
      expect(timeline(h)).toEqual([['daily-log-nudge', 17, '19:00']]);
    });
  });

  it('jumping the clock over several days reports the whole streak once, with no burst', async () => {
    await withMonitor(async (h) => {
      await h.jump(4 * DAY_MS); // 11:00 on the 19th: 16, 17 and 18 were missed
      expect(timeline(h).map((x) => x.slice(0, 2))).toEqual([['daily-log-parent', 19], ['cro-missed-logs', 19]]);
      await h.jump(-4 * DAY_MS); // clock reset: the monitor must not wait four days to catch up
      const snap = (await h.monitor.query('getMonitor')) as MonitorSnapshot;
      expect(istDate(Date.parse(snap.nextCheckAt!))).toBe('2026-12-15');
    });
  });

  it('a clock change that lands while config is loading is not lost', async () => {
    await withMonitor(async (h) => {
      await env.sleep('1 minute');
      h.duringLoad = async () => {
        h.offsetMs += 46 * 60 * 60_000; // a second change: 12:00 on the 15th -> 10:00 on the 17th
        await h.monitor.signal(SIGNALS.clockChanged, { offsetMs: h.offsetMs });
      };
      await h.jump(60 * 60_000); // nothing is due at 12:00, so nothing else would make it look again
      await env.sleep('1 minute');
      expect(timeline(h).map((x) => x.slice(0, 2))).toEqual([['daily-log-parent', 17]]);
    });
  });

  it('paused days send nothing and do not count', async () => {
    await withMonitor(async (h) => {
      h.paused = true;
      await env.sleep('5 days'); // 11:00 on the 20th
      expect(h.sends).toEqual([]);
      h.paused = false;
      await env.sleep('2 days');
      expect(h.attention).toEqual([]);
      expect(timeline(h)).toEqual([['daily-log-nudge', 21, '19:00'], ['daily-log-parent', 22, '08:00']]);
    });
  });
});
