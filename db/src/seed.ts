import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { z } from 'zod';
import { assertValidQuestionSet, DEFAULT_CONFIG, DEFAULT_QUESTION_SET, DEFAULT_TEMPLATES } from '@onboarding/shared';
import { baseEnvShape, createLogger, parseEnv } from '@onboarding/shared/node';
import { createPool } from './db.js';

type Pool = ReturnType<typeof createPool>;

const CROS = [
  { id: 1, name: 'Asha Verma', email: 'asha.verma@alcovia.test', phone: '+919800000001', is_lead: false },
  { id: 2, name: 'Rohit Nair (CRO lead)', email: 'rohit.nair@alcovia.test', phone: '+919800000002', is_lead: true },
];

const STUDENTS = [
  { id: 1, first_name: 'Aarav', last_name: 'Mehta', phone: '+919811100001', email: 'aarav@student.test', cro_id: 1,
    guardian: { name: 'Neha Mehta', phone: '+919822200001', email: 'neha.mehta@parent.test', preferred_channel: 'whatsapp' } },
  { id: 2, first_name: 'Diya', last_name: 'Kapoor', phone: null, email: null, cro_id: 1,
    guardian: { name: 'Sanjay Kapoor', phone: '+919822200002', email: 'sanjay.kapoor@parent.test', preferred_channel: 'sms' } },
  { id: 3, first_name: 'Kabir', last_name: 'Iyer', phone: '+919811100003', email: 'kabir@student.test', cro_id: 2,
    guardian: { name: 'Lakshmi Iyer', phone: '+919822200003', email: 'lakshmi.iyer@parent.test', preferred_channel: 'whatsapp' } },
];

/** Idempotent: safe to run any number of times. Does not touch rows created at runtime. */
export async function seed(pool: Pool, log = createLogger('seed')): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const c of CROS) {
      await client.query(
        `INSERT INTO cros (id, name, email, phone, is_lead) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
        [c.id, c.name, c.email, c.phone, c.is_lead],
      );
    }
    for (const s of STUDENTS) {
      await client.query(
        `INSERT INTO students (id, first_name, last_name, phone, email, cro_id) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO NOTHING`,
        [s.id, s.first_name, s.last_name, s.phone, s.email, s.cro_id],
      );
      await client.query(
        `INSERT INTO guardians (student_id, name, phone, email, preferred_channel) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (student_id) DO NOTHING`,
        [s.id, s.guardian.name, s.guardian.phone, s.guardian.email, s.guardian.preferred_channel],
      );
    }
    await client.query(`SELECT setval(pg_get_serial_sequence('cros','id'), GREATEST((SELECT max(id) FROM cros), 1))`);
    await client.query(`SELECT setval(pg_get_serial_sequence('students','id'), GREATEST((SELECT max(id) FROM students), 1))`);
    const { rows } = await client.query('SELECT count(*)::int AS n FROM config_versions');
    if (rows[0].n === 0) {
      await client.query(`INSERT INTO config_versions (config, created_by) VALUES ($1, 'seed')`, [JSON.stringify(DEFAULT_CONFIG)]);
    }
    await client.query(
      `INSERT INTO question_sets (version, status, json, published_at)
       SELECT 1, 'published', $1, now() WHERE NOT EXISTS (SELECT 1 FROM question_sets)`,
      [JSON.stringify(assertValidQuestionSet(DEFAULT_QUESTION_SET))],
    );
    // Templates: insert missing ones only, so edits made in the admin are never overwritten.
    for (const t of DEFAULT_TEMPLATES) {
      await client.query(
        `INSERT INTO templates (name, channel, recipient, subject, body, bypass_quiet_hours)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (name, channel, recipient) DO NOTHING`,
        [t.name, t.channel, t.recipient, t.subject ?? null, t.body, t.bypassQuietHours ?? false],
      );
    }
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
