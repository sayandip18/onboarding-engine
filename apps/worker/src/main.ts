import { fileURLToPath } from 'node:url';
import pg from 'pg';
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
    activities: createActivities(pool),
  });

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
