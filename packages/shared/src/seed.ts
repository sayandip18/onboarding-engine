// Seed data, used by the db setup script and by the admin's Reset demo. Node-only.
import { DEFAULT_CONFIG } from './config.js';
import { DEFAULT_QUESTION_SET } from './questions/default-set.js';
import { assertValidQuestionSet } from './questions/validate.js';
import { DEFAULT_TEMPLATES } from './templates.js';

/** The part of a pg client this needs, so `shared` does not depend on pg. */
interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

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

/** Idempotent: safe to run any number of times. Does not touch rows created at runtime. Call inside a transaction. */
export async function seedDatabase(db: Queryable): Promise<void> {
  for (const c of CROS) {
    await db.query(
      `INSERT INTO cros (id, name, email, phone, is_lead) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
      [c.id, c.name, c.email, c.phone, c.is_lead],
    );
  }
  for (const s of STUDENTS) {
    await db.query(
      `INSERT INTO students (id, first_name, last_name, phone, email, cro_id) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO NOTHING`,
      [s.id, s.first_name, s.last_name, s.phone, s.email, s.cro_id],
    );
    await db.query(
      `INSERT INTO guardians (student_id, name, phone, email, preferred_channel) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (student_id) DO NOTHING`,
      [s.id, s.guardian.name, s.guardian.phone, s.guardian.email, s.guardian.preferred_channel],
    );
  }
  await db.query(`SELECT setval(pg_get_serial_sequence('cros','id'), GREATEST((SELECT max(id) FROM cros), 1))`);
  await db.query(`SELECT setval(pg_get_serial_sequence('students','id'), GREATEST((SELECT max(id) FROM students), 1))`);
  await db.query(
    `INSERT INTO config_versions (config, created_by) SELECT $1, 'seed' WHERE NOT EXISTS (SELECT 1 FROM config_versions)`,
    [JSON.stringify(DEFAULT_CONFIG)],
  );
  await db.query(
    `INSERT INTO question_sets (version, status, json, published_at)
     SELECT 1, 'published', $1, now() WHERE NOT EXISTS (SELECT 1 FROM question_sets)`,
    [JSON.stringify(assertValidQuestionSet(DEFAULT_QUESTION_SET))],
  );
  // Templates: insert missing ones only, so edits made in the admin are never overwritten.
  for (const t of DEFAULT_TEMPLATES) {
    await db.query(
      `INSERT INTO templates (name, channel, recipient, subject, body, bypass_quiet_hours)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (name, channel, recipient) DO NOTHING`,
      [t.name, t.channel, t.recipient, t.subject ?? null, t.body, t.bypassQuietHours ?? false],
    );
  }
}
