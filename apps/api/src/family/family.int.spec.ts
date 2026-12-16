// Phase 4 exit check against the live stack (api, worker, postgres, temporal running):
//   INTEGRATION=1 npx vitest run src/family/family.int.spec.ts
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { signRazorpayBody } from '../webhooks/razorpay-signature.js';

const API = process.env.API_URL ?? 'http://localhost:3001/api';
const ADMIN = { 'x-admin-token': process.env.ADMIN_TOKEN ?? 'dev-admin-token', 'content-type': 'application/json' };
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://onboarding:onboarding@localhost:5433/onboarding' });

const admin = (path: string, body?: unknown) =>
  fetch(`${API}${path}`, { method: 'POST', headers: ADMIN, body: body ? JSON.stringify(body) : undefined });

// Compose trusts one proxy hop, so each test can be its own client for the per-IP rate limit.
let ip = '';
const call = (path: string, init: { method?: string; body?: unknown; bearer?: string } = {}) =>
  fetch(`${API}${path}`, {
    method: init.method ?? 'GET',
    redirect: 'manual',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });

async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out; last value: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

async function newStudent(phone: string | null = null): Promise<number> {
  const { rows } = await pool.query(
    `INSERT INTO students (first_name, last_name, phone, cro_id) VALUES ('Family', $1, $2, 1) RETURNING id`, [randomUUID(), phone]);
  await pool.query(`INSERT INTO guardians (student_id, name, phone, email) VALUES ($1,'Family Parent','+919822200066','family.parent@test.test')`, [rows[0].id]);
  return rows[0].id;
}

async function pay(studentId: number) {
  const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { notes: { student_id: String(studentId) } } } } });
  const res = await fetch(`${API}/webhooks/razorpay`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-razorpay-event-id': `evt_${randomUUID()}`,
      'x-razorpay-signature': signRazorpayBody(body, process.env.RAZORPAY_WEBHOOK_SECRET ?? 'dev-razorpay-secret'),
    },
    body,
  });
  expect(res.status).toBe(200);
}

/** Tokens the family received on a channel, oldest first, read from the mock provider's inbox. */
async function inbox(studentId: number, kind: string, channel = 'whatsapp'): Promise<string[]> {
  const { rows } = await pool.query<{ body: string }>(
    `SELECT body FROM mock_provider_messages WHERE channel = $1 AND idempotency_key LIKE $2 ORDER BY id`,
    [channel, `student-${studentId}:${kind}:${channel}:%`]);
  return rows.map((r) => /\/[fd]\/([A-Za-z0-9_-]+)/.exec(r.body)![1]!);
}
const token = async (studentId: number, kind: string, nth = 1, channel = 'whatsapp') =>
  (await until(() => inbox(studentId, kind, channel), (t) => t.length >= nth))[nth - 1]!;

const stages = async (id: number) =>
  (await pool.query<{ stage: string }>('SELECT stage FROM stage_history WHERE student_id=$1 ORDER BY id', [id])).rows.map((r) => r.stage);
const reaches = (id: number, stage: string) => until(() => stages(id), (s) => s.at(-1) === stage);

/** Events that were handed to the workflow. */
async function signalled(id: number) {
  const { rows } = await pool.query<{ event: string }>(
    'SELECT event FROM lifecycle_events WHERE student_id=$1 AND signalled_at IS NOT NULL ORDER BY occurred_at', [id]);
  return rows.map((r) => r.event);
}

const FORM = { school: 'DPS Pune', grade: '9' };
async function download(apkToken: string): Promise<string> {
  const res = await call(`/d/${apkToken}`);
  expect(res.status).toBe(302);
  const url = new URL(res.headers.get('location')!);
  expect(url.pathname).toBe('/app');
  return new URLSearchParams(url.hash.slice(1)).get('install')!;
}

describe.skipIf(!process.env.INTEGRATION)('parent form, install and first login (live stack)', { timeout: 120_000 }, () => {
  beforeEach(async () => {
    ip = `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}`;
    await admin('/admin/clock/reset');
    expect((await admin('/admin/clock/set', { time: '10:00' })).status).toBe(200);
  });
  afterAll(async () => {
    await admin('/admin/clock/reset');
    await pool.end();
  });

  it('EXIT CHECK: payment, form, APK, install and login reach Adaptive intake', async () => {
    const id = await newStudent();
    await pay(id);
    const form = await token(id, 'parent-link');

    const open = await call(`/public/forms/${form}`);
    expect(await open.json()).toEqual({ studentFirstName: 'Family', submitted: false }); // and nothing else
    expect(open.headers.get('cache-control')).toBe('no-store');

    const bad = await call(`/public/forms/${form}`, { method: 'POST', body: { ...FORM, studentPhone: '123' } });
    expect(bad.status).toBe(400);
    expect((await bad.json()).errors).toEqual([{ field: 'studentPhone', message: 'enter a 10-digit mobile number' }]);

    // five concurrent submits: same answer, one transition
    const posts = await Promise.all(Array.from({ length: 5 }, () =>
      call(`/public/forms/${form}`, { method: 'POST', body: { ...FORM, studentPhone: '98111 00077' } })));
    for (const p of posts) expect([p.status, await p.json()]).toEqual([200, { submitted: true }]);
    await reaches(id, 'awaiting_install');
    expect((await (await call(`/public/forms/${form}`)).json()).submitted).toBe(true);

    // a later resubmit returns the same result and does not overwrite the data
    expect((await call(`/public/forms/${form}`, { method: 'POST', body: { school: 'Other', grade: '1' } })).status).toBe(200);
    const saved = await pool.query('SELECT data FROM form_submissions WHERE student_id=$1', [id]);
    expect(saved.rows).toEqual([{ data: { school: 'DPS Pune', grade: 9, studentPhone: '+919811100077' } }]);

    // app link to the parent (both channels) and to the number the parent just gave us
    const apk = await token(id, 'apk-link');
    await token(id, 'apk-link', 1, 'email');
    const toStudent = await until(
      async () => (await pool.query(`SELECT rendered->>'to' AS "to" FROM notifications WHERE student_id=$1 AND recipient='student' AND template='apk-link' AND status IN ('sent','delivered')`, [id])).rows,
      (r) => r.length > 0);
    expect(toStudent).toEqual([{ to: '+919811100077' }]);

    const install = await download(apk);
    expect((await call('/app/login', { method: 'POST', bearer: install })).status).toBe(401); // not a device token
    const reg = await call('/app/register', { method: 'POST', body: { installToken: install, deviceId: 'device-aaaa' } });
    expect(reg.status).toBe(200);
    await reaches(id, 'awaiting_first_login');
    // the same phone may retry; another one cannot reuse the install token
    const retry = await call('/app/register', { method: 'POST', body: { installToken: install, deviceId: 'device-aaaa' } });
    const { deviceToken } = (await retry.json()) as { deviceToken: string };
    expect((await call('/app/register', { method: 'POST', body: { installToken: install, deviceId: 'device-bbbb' } })).status).toBe(404);

    for (let i = 0; i < 2; i++) expect((await call('/app/login', { method: 'POST', bearer: deviceToken })).status).toBe(200);
    await reaches(id, 'adaptive_intake');
    expect(await stages(id)).toEqual(['triggered', 'awaiting_form', 'awaiting_install', 'awaiting_first_login', 'adaptive_intake']);
    expect((await signalled(id)).sort()).toEqual(['apkDownloaded', 'appInstalled', 'firstLogin', 'formSubmitted']);
  });

  it('EXIT CHECK: expired, unknown, malformed and wrong-purpose links all look the same', async () => {
    const id = await newStudent();
    await pay(id);
    const form = await token(id, 'parent-link');
    expect((await call(`/public/forms/${form}`)).status).toBe(200);
    const wrongPurpose = await call(`/d/${form}`);
    expect(wrongPurpose.headers.get('location')).toMatch(/\/link-expired$/);

    // links expire in virtual time: hold reminders, then jump past 72 hours
    await admin(`/admin/students/${id}/pause`);
    await admin('/admin/clock/advance', { hours: 73 });
    const answers = await Promise.all([form, 'A'.repeat(43), 'nonsense'].flatMap((t) => [
      call(`/public/forms/${t}`), call(`/public/forms/${t}`, { method: 'POST', body: {} }),
    ]));
    const bodies = await Promise.all(answers.map(async (a) => `${a.status} ${await a.text()}`));
    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]).toMatch(/^404 /);
    expect((await call(`/d/${'A'.repeat(43)}`)).headers.get('location')).toMatch(/\/link-expired$/);
  });

  it('a resend replaces older links on every channel; reminders do not', async () => {
    const id = await newStudent();
    await pay(id);
    const [first, firstEmail] = [await token(id, 'parent-link'), await token(id, 'parent-link', 1, 'email')];
    expect(first).not.toBe(firstEmail);

    await admin('/admin/clock/advance', { hours: 4 });
    const reminder = await token(id, 'form-reminder');
    for (const t of [first, firstEmail, reminder]) expect((await call(`/public/forms/${t}`)).status).toBe(200);

    await admin(`/admin/students/${id}/resend`);
    const [second, secondEmail] = [await token(id, 'parent-link', 2), await token(id, 'parent-link', 2, 'email')];
    for (const t of [first, firstEmail, reminder]) expect((await call(`/public/forms/${t}`)).status).toBe(404);
    for (const t of [second, secondEmail]) expect((await call(`/public/forms/${t}`)).status).toBe(200);
  });

  it('reminders change wording after a download, and the CRO sees whether links were opened', async () => {
    const id = await newStudent();
    await pay(id);
    await call(`/public/forms/${await token(id, 'parent-link')}`, { method: 'POST', body: FORM });
    await download(await token(id, 'apk-link'));
    await until(() => signalled(id), (s) => s.includes('apkDownloaded'));
    await admin('/admin/clock/advance', { hours: 4 });
    await token(id, 'install-reminder-downloaded');
    expect(await inbox(id, 'install-reminder')).toEqual([]);
    const fyi = await until(
      async () => (await pool.query(`SELECT rendered->>'body' AS body FROM notifications WHERE student_id=$1 AND template='cro-fyi-reminder' AND status IN ('sent','delivered')`, [id])).rows,
      (r) => r.length > 0);
    expect(fyi[0].body).toContain('form link not opened'); // submitted straight through the API, never viewed
    expect(fyi[0].body).toContain('app link opened');
    expect(await stages(id)).toEqual(['triggered', 'awaiting_form', 'awaiting_install']); // a download is not an install
  });

  it('never stores a token in plaintext outside the mock provider inbox', async () => {
    const id = await newStudent();
    await pay(id);
    const form = await token(id, 'parent-link');
    const { rows } = await pool.query(
      `SELECT (SELECT string_agg(l::text, '') FROM onboarding_links l WHERE student_id=$1) AS links,
              (SELECT string_agg(n::text, '') FROM notifications n WHERE student_id=$1) AS outbox`, [id]);
    expect(rows[0].links).not.toContain(form);
    expect(rows[0].outbox).not.toContain(form);
    expect(rows[0].outbox).toContain('/f/[secure-link]');
  });

  it('rate limits token guessing by IP without affecting other clients', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 40; i++) codes.push((await call(`/public/forms/guess-${i}`)).status);
    expect(codes[0]).toBe(404);
    expect(codes.at(-1)).toBe(429);
    ip = '10.251.251.251';
    expect((await call('/public/forms/guess')).status).toBe(404);
  });
});
