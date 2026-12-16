// Phase 7 exit check against the live stack (api, worker, postgres, temporal running):
//   INTEGRATION=1 npx vitest run src/ops/ops.int.spec.ts
// The demo reset wipes the local database, so it only runs when asked for: RESET_DEMO=1
import { randomUUID } from 'node:crypto';
import { Client, Connection } from '@temporalio/client';
import type { EngineConfig } from '@onboarding/shared';
import { admin, API, pool, stage, until } from '../../test/live.js';

interface Item { id: number; student_id: number; reason: string; severity: string; action: string | null; detail: Record<string, unknown> }
const post = <T = { message?: string }>(path: string, body: unknown = {}) => admin<T>(path, body);
const items = async (studentId: number) => (await admin<{ items: Item[] }>('/attention-items')).data.items.filter((i) => i.student_id === studentId);
const setClock = (time: string) => post('/clock/set', { time });

async function newStudent(parentPhone = '+919822200044', email: string | null = null): Promise<{ id: number; name: string }> {
  const name = randomUUID();
  const { rows } = await pool.query(`INSERT INTO students (first_name, last_name, cro_id) VALUES ('Ops', $1, 1) RETURNING id`, [name]);
  await pool.query(`INSERT INTO guardians (student_id, name, phone, email) VALUES ($1,'Ops Parent',$2,$3)`, [rows[0].id, parentPhone, email]);
  return { id: rows[0].id as number, name };
}
const sent = async (id: number, channel: string) =>
  (await pool.query<{ to: string; key: string }>(
    `SELECT rendered->>'to' AS "to", idempotency_key AS key FROM notifications
      WHERE student_id=$1 AND recipient='parent' AND channel=$2 AND status IN ('sent','delivered') ORDER BY id`, [id, channel])).rows;

describe.skipIf(!process.env.INTEGRATION)('admin operations (live stack)', { timeout: 90_000 }, () => {
  let connection: Connection;
  let temporal: Client;
  const reconcile = () => temporal.workflow.execute('ReconcileWorkflow', { taskQueue: 'onboarding', workflowId: `reconcile-test-${randomUUID()}` });

  beforeAll(async () => {
    connection = await Connection.connect({ address: process.env.TEMPORAL_ADDRESS ?? 'localhost:7233' });
    temporal = new Client({ connection });
  });
  beforeEach(async () => {
    await post('/clock/reset');
    await setClock('10:00');
  }, 60_000);
  afterAll(async () => {
    await post('/clock/reset');
    await connection.close();
    await pool.end();
  });

  it('EXIT CHECK: a failed send is fixed from the admin alone: correct the number, retry, and only the failed route is used', async () => {
    const { id } = await newStudent('+919822200044', 'ops.parent@test.test');
    await post('/failure-injection', { studentId: id, channel: 'whatsapp', recipient: 'parent', mode: 'invalid_number' });
    await post('/failure-injection', { studentId: id, channel: 'sms', recipient: 'parent', mode: 'invalid_number' });
    expect((await post('/demo/payment', { studentId: id })).data).toEqual({ status: 'started' });
    expect((await post('/demo/payment', { studentId: id })).data).toEqual({ status: 'duplicate' });

    const [item] = await until(() => items(id), (i) => i.length > 0);
    expect(item).toMatchObject({ reason: 'invalid_number', action: 'retry', detail: { kind: 'parent-link', reachedViaOtherChannel: true } });

    // the number was wrong: correct it (and the provider accepts the new one)
    expect((await post(`/students/${id}/contacts`, { studentPhone: '', parentName: 'Ops Parent', parentPhone: '12', parentEmail: '', preferredChannel: 'whatsapp' })).status).toBe(400);
    expect((await post(`/students/${id}/contacts`, { studentPhone: '', parentName: 'Ops Parent', parentPhone: '98222 00045', parentEmail: 'ops.parent@test.test', preferredChannel: 'whatsapp' })).status).toBe(200);
    for (const r of (await admin<{ items: { id: number; student_id: number }[] }>('/failure-injection')).data.items.filter((x) => x.student_id === id)) {
      await fetch(`${API}/admin/failure-injection/${r.id}`, { method: 'DELETE', headers: { 'x-admin-token': process.env.ADMIN_TOKEN ?? 'dev-admin-token' } });
    }

    const clicks = await Promise.all([1, 2].map(() => post(`/attention-items/${item!.id}/retry`)));
    expect(clicks.map((c) => c.status)).toEqual([200, 200]);
    const whatsapp = await until(() => sent(id, 'whatsapp'), (r) => r.length > 0);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await sent(id, 'whatsapp')).toEqual([{ to: '+919822200045', key: `student-${id}:parent-link:whatsapp:r${1_000_000 + Number(item!.id)}` }]);
    expect(await sent(id, 'email')).toHaveLength(1); // the email had arrived: not sent twice
    expect(whatsapp).toHaveLength(1);
    expect(await items(id)).toEqual([]);

    // the retried link works, and a later resend still replaces it
    const body = async () => (await pool.query(`SELECT body FROM mock_provider_messages WHERE idempotency_key = $1`, [whatsapp[0]!.key])).rows[0].body as string;
    const token = /\/f\/([\w-]{43})/.exec(await body())![1]!;
    const open = async () => (await fetch(`${API}/public/forms/${token}`, { headers: { 'x-forwarded-for': '10.9.9.9' } })).status;
    expect(await open()).toBe(200);
    await post(`/students/${id}/resend`);
    await until(open, (s) => s === 404);
  });

  it('retry is refused at night with a reason, and the item stays open', async () => {
    const { id } = await newStudent();
    await post('/failure-injection', { studentId: id, recipient: 'parent', mode: 'invalid_number' });
    await post('/demo/payment', { studentId: id });
    const [item] = await until(() => items(id), (i) => i.length > 0);
    await setClock('22:00');
    const res = await post(`/attention-items/${item!.id}/retry`);
    expect([res.status, res.data.message]).toEqual([409, 'Messages only go out between 08:00 and 20:00 IST. Try again then.']);
    expect((await items(id)).some((i) => i.id === item!.id)).toBe(true);
    expect((await post(`/attention-items/${item!.id}/resolve`)).status).toBe(200);
    expect((await items(id)).some((i) => i.id === item!.id)).toBe(false);
  });

  it('flags a stuck student once, and closes the item when they move on; paused students are not stuck', async () => {
    const [a, b] = [await newStudent(), await newStudent()];
    for (const s of [a, b]) await post('/demo/payment', { studentId: s.id });
    for (const s of [a, b]) await until(() => stage(s.id), (x) => x === 'awaiting_form');
    await post(`/students/${b.id}/pause`);
    const find = async (s: { name: string }) =>
      (await admin<{ items: { stuck: boolean; paused: boolean; seconds_in_stage: number }[]; total: number }>(`/students?q=${s.name}`)).data.items[0]!;
    await until(() => find(b), (x) => x.paused);
    expect((await find(a)).stuck).toBe(false);

    await post('/clock/advance', { hours: 8.5 }); // the threshold is 8 hours
    expect(await find(a)).toMatchObject({ stuck: true });
    expect((await find(a)).seconds_in_stage).toBeGreaterThan(8.4 * 3600);
    expect((await find(b)).stuck).toBe(false);
    const stuck = async (id: number) => (await items(id)).filter((i) => i.reason === 'stuck');
    await reconcile();
    expect(await stuck(a.id)).toMatchObject([{ severity: 'low', action: 'resend' }]);
    expect(await stuck(b.id)).toEqual([]);

    // resolved means resolved, until the next stage
    await post(`/attention-items/${(await stuck(a.id))[0]!.id}/resolve`);
    await reconcile();
    expect(await stuck(a.id)).toEqual([]);
  });

  it('the reconciler raises drift between database and workflow, and clears it once they agree', async () => {
    const { id } = await newStudent();
    await post('/demo/payment', { studentId: id });
    await until(() => stage(id), (s) => s === 'awaiting_form');
    await pool.query(`UPDATE students SET current_stage = 'active' WHERE id = $1`, [id]);
    const drift = async () => (await items(id)).filter((i) => i.reason === 'stage_drift');
    await reconcile();
    expect(await drift()).toMatchObject([{ severity: 'high', detail: { database: 'active', workflow: 'awaiting_form' } }]);
    await pool.query(`UPDATE students SET current_stage = 'awaiting_form' WHERE id = $1`, [id]);
    await reconcile();
    expect(await drift()).toEqual([]);
  });

  it('settings are validated, versioned, protected from overwrites, and used without a restart', async () => {
    const latest = async () => (await admin<{ items: { version: number; config: EngineConfig }[] }>('/config')).data.items[0]!;
    const before = await latest();
    const save = (config: unknown, baseVersion: number) => post<{ version: number; issues?: { path: string }[] }>('/config', { config, baseVersion });

    const bad = await save({ ...before.config, quietStart: '21:00', reminderIntervalMinutes: 5 }, before.version);
    expect(bad.status).toBe(400);
    expect(bad.data.issues!.map((i) => i.path)).toContain('reminderIntervalMinutes');
    expect((await latest()).version).toBe(before.version);

    const changed = { ...before.config, reminderIntervalMinutes: 60 };
    const race = await Promise.all([1, 2].map(() => save(changed, before.version)));
    expect(race.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
    try {
      const { id } = await newStudent();
      await post('/demo/payment', { studentId: id });
      const next = await until(
        async () => (await admin<{ workflow: { nextAction: string | null; nextActionAt: string } | null }>(`/students/${id}`)).data.workflow,
        (w) => w?.nextAction === 'reminder');
      const now = (await admin<{ virtualNow: string }>('/clock')).data.virtualNow;
      expect(Date.parse(next!.nextActionAt) - Date.parse(now)).toBeLessThanOrEqual(60 * 60_000);
    } finally {
      await save(before.config, (await latest()).version);
    }
  });

  it('the pipeline filters and pages', async () => {
    const { id, name } = await newStudent();
    type Page = { items: { id: number; current_stage: string | null }[]; total: number };
    const list = async (q: string) => (await admin<Page>(`/students?${q}`)).data;
    expect((await list(`q=${name}`)).items.map((s) => s.id)).toEqual([id]);
    expect((await list('stage=not_started&limit=5')).items.every((s) => s.current_stage === null)).toBe(true);
    const [first, second] = [await list('limit=2'), await list('limit=2&offset=2')];
    expect(new Set([...first.items, ...second.items].map((s) => s.id)).size).toBe(Math.min(4, first.total));
    expect((await admin('/students?stage=nope')).status).toBe(400);
    expect((await admin('/students/99999999')).status).toBe(404);
    for (const path of ['students', 'config', 'attention-items']) expect((await fetch(`${API}/admin/${path}`)).status).toBe(401);
    expect((await fetch(`${API}/admin/demo/reset`, { method: 'POST' })).status).toBe(401);
  });

  it.runIf(process.env.RESET_DEMO)('reset returns to the seed data, and the same student can start again', { timeout: 300_000 }, async () => {
    for (let round = 0; round < 2; round++) {
      expect((await post('/demo/reset')).status).toBe(200);
      const all = (await admin<{ items: { id: number; current_stage: string | null }[]; total: number }>('/students')).data;
      expect(all.items.map((s) => [s.id, s.current_stage])).toEqual([[1, null], [2, null], [3, null]]);
      expect((await admin<{ offsetMs: number }>('/clock')).data.offsetMs).toBe(0);
      await setClock('10:00');
      expect((await post('/demo/payment', { studentId: 1 })).data).toEqual({ status: 'started' });
      await until(() => sent(1, 'whatsapp'), (r) => r.length === 1);
    }
    await post('/demo/reset');
  });
});
