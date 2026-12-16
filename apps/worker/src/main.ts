import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { Client, Connection, ScheduleOverlapPolicy } from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';
import { createLogger } from '@onboarding/shared/node';
import { loadEnv } from './env.js';
import { createActivities } from './activities/index.js';

async function main() {
  const env = loadEnv();
  const log = createLogger('worker', env.LOG_LEVEL);
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 });

  // Under tsx the sources are .ts; after `tsc` build they are .js. The Temporal bundler handles both.
  const ext = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const workflowsPath = fileURLToPath(new URL(`./workflows/index.${ext}`, import.meta.url));

  const connection = await NativeConnection.connect({ address: env.TEMPORAL_ADDRESS });
  log.info({ address: env.TEMPORAL_ADDRESS }, 'connected to Temporal');

  const worker = await Worker.create({
    connection,
    namespace: env.TEMPORAL_NAMESPACE,
    taskQueue: env.TEMPORAL_TASK_QUEUE,
    workflowsPath,
    // Workflow code shares one JS thread. After a restart or a clock jump every student wakes at once; with the
    // default of 40 at a time they all overrun the 10s task timeout together, are discarded and start over.
    maxConcurrentWorkflowTaskExecutions: 8,
    activities: createActivities(pool, { publicBaseUrl: env.PUBLIC_BASE_URL }),
  });

  await ensureSweepSchedule(env, log);

  log.info({ taskQueue: env.TEMPORAL_TASK_QUEUE }, 'worker polling');
  try {
    await worker.run();
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

/** Creates (once) the schedule that flags messages sent but never delivered (DESIGN s4.2). */
async function ensureSweepSchedule(env: ReturnType<typeof loadEnv>, log: ReturnType<typeof createLogger>) {
  const connection = await Connection.connect({ address: env.TEMPORAL_ADDRESS });
  try {
    const client = new Client({ connection, namespace: env.TEMPORAL_NAMESPACE });
    await client.schedule.create({
      scheduleId: 'sweep-stale-deliveries',
      spec: { intervals: [{ every: '1 minute' }] },
      policies: { overlap: ScheduleOverlapPolicy.SKIP },
      action: { type: 'startWorkflow', workflowType: 'SweepWorkflow', taskQueue: env.TEMPORAL_TASK_QUEUE, workflowId: 'sweep-stale-deliveries-run' },
    });
    log.info('created sweep schedule');
  } catch (err) {
    if ((err as Error).name !== 'ScheduleAlreadyRunning') throw err;
  } finally {
    await connection.close();
  }
}
