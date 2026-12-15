// Live integration checks against the running compose stack (Phase 1 exit check).
//   docker compose -f infra/docker-compose.yml up -d --build
//   INTEGRATION=1 npx vitest run src/webhooks/webhooks.int.spec.ts
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { signRazorpayBody } from './razorpay-signature.js';

const API = process.env.API_URL ?? 'http://localhost:3001/api';
const SECRET = process.env.RAZORPAY_WEBHOOK_SECRET ?? 'dev-razorpay-secret';
const ADMIN = { 'x-admin-token': process.env.ADMIN_TOKEN ?? 'dev-admin-token', 'content-type': 'application/json' };
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://onboarding:onboarding@localhost:5433/onboarding' });

async function newStudent(): Promise<number> {
  const { rows } = await pool.query(
    `INSERT INTO students (first_name, last_name, cro_id) VALUES ('Test', $1, 1) RETURNING id`, [randomUUID()]);
  return rows[0].id;
}

function webhook(studentId: number, eventId: string, secret = SECRET) {
  const body = JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_1', notes: { student_id: String(studentId) } } } },
  });
  return fetch(`${API}/webhooks/razorpay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-razorpay-event-id': eventId, 'x-razorpay-signature': signRazorpayBody(body, secret) },
    body,
  });
}

async function stages(studentId: number): Promise<string[]> {
  const { rows } = await pool.query('SELECT stage FROM stage_history WHERE student_id=$1 ORDER BY id', [studentId]);
  return rows.map((r) => r.stage);
}

async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 300));
  }
}

describe.skipIf(!process.env.INTEGRATION)('onboarding trigger (live stack)', { timeout: 30_000 }, () => {
  afterAll(() => pool.end());

  it('same webhook x5 concurrently => one event row, one workflow, one start row', async () => {
    const id = await newStudent();
    const eventId = `evt_${randomUUID()}`;
    const results = await Promise.all(Array.from({ length: 5 }, () => webhook(id, eventId)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);

    const got = await waitFor(() => stages(id), (s) => s.length >= 2);
    expect(got).toEqual(['triggered', 'awaiting_form']);

    const { rows } = await pool.query(`SELECT count(*)::int n, bool_and(processed_at IS NOT NULL) done FROM webhook_events WHERE event_id=$1`, [eventId]);
    expect(rows[0]).toEqual({ n: 1, done: true });

    // a late replay is a recognised duplicate
    const replay = await webhook(id, eventId);
    expect((await replay.json()).status).toBe('duplicate');
    expect(await stages(id)).toEqual(['triggered', 'awaiting_form']);
  });

  it('a different event for an already-onboarded student does not start a second run', async () => {
    const id = await newStudent();
    await webhook(id, `evt_${randomUUID()}`);
    await waitFor(() => stages(id), (s) => s.length >= 2);
    await webhook(id, `evt_${randomUUID()}`);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await stages(id)).toEqual(['triggered', 'awaiting_form']);
  });

  it('rejects a bad signature and writes nothing', async () => {
    const id = await newStudent();
    const eventId = `evt_${randomUUID()}`;
    expect((await webhook(id, eventId, 'wrong-secret-value')).status).toBe(401);
    const { rows } = await pool.query('SELECT 1 FROM webhook_events WHERE event_id=$1', [eventId]);
    expect(rows).toHaveLength(0);
    expect(await stages(id)).toEqual([]);
  });

  it('acknowledges a payment for an unknown student without starting anything', async () => {
    const res = await webhook(999999, `evt_${randomUUID()}`);
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('ignored_unknown_student');
  });

  it('double-clicked trial (same key) => one workflow; admin token required', async () => {
    const id = await newStudent();
    const body = JSON.stringify({ studentId: id, idempotencyKey: `click-${randomUUID()}` });
    const calls = await Promise.all([1, 2].map(() => fetch(`${API}/admin/trials`, { method: 'POST', headers: ADMIN, body })));
    expect(calls.map((r) => r.status)).toEqual([200, 200]);
    expect(await waitFor(() => stages(id), (s) => s.length >= 2)).toEqual(['triggered', 'awaiting_form']);

    const noAuth = await fetch(`${API}/admin/trials`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    expect(noAuth.status).toBe(401);
    const bad = await fetch(`${API}/admin/trials`, { method: 'POST', headers: ADMIN, body: '{}' });
    expect(bad.status).toBe(400);
  });

  it('exposes DB and live workflow state to the admin', async () => {
    const id = await newStudent();
    await webhook(id, `evt_${randomUUID()}`);
    await waitFor(() => stages(id), (s) => s.length >= 2);
    const res = await fetch(`${API}/admin/students/${id}/state`, { headers: ADMIN });
    const state = await res.json();
    expect(state.student.current_stage).toBe('awaiting_form');
    expect(state.workflow.stage).toBe('awaiting_form');
  });
});
