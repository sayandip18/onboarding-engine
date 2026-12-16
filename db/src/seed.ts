import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { z } from 'zod';
import { baseEnvShape, createLogger, parseEnv, seedDatabase } from '@onboarding/shared/node';
import { createPool } from './db.js';

/** Idempotent: safe to run any number of times. */
export async function seed(pool: ReturnType<typeof createPool>, log = createLogger('seed')): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await seedDatabase(client);
    await client.query('COMMIT');
    log.info('seed complete');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = parseEnv(z.object(baseEnvShape), process.env);
  const pool = createPool(env.DATABASE_URL);
  seed(pool, createLogger('seed', env.LOG_LEVEL))
    .then(() => pool.end())
    .catch(async (err) => {
      console.error(err);
      await pool.end();
      process.exit(1);
    });
}
