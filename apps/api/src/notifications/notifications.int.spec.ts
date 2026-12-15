// Phase 2 exit check against the live stack (needs api, worker, postgres, temporal running):
//   INTEGRATION=1 npx vitest run src/notifications/notifications.int.spec.ts
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const API = process.env.API_URL ?? 'http://localhost:3001/api';
const H = { 'x-admin-token': process.env.ADMIN_TOKEN ?? 'dev-admin-token', 'content-type': 'application/json' };
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://onboarding:onboarding@localhost:5433/onboarding' });

async function newStudent(): Promise<number> {
  const { rows } = await pool.query(
    `INSERT INTO students (first_name, last_name, phone, cro_id) VALUES ('Notify', $1, '+919800000077', 1) RETURNING id`, [randomUUID()]);
  await pool.query(`INSERT INTO guardians (student_id, name, phone, email) VALUES ($1,'Test Parent','+919822200077','parent@test.test')`, [rows[0].id]);
  return rows[0].id;
}
const post = (path: string, body: unknown) => fetch(`${API}${path}`, { method: 'POST', headers: H, body: JSON.stringify(body) });
const inject = (body: unknown) => post('/admin/failure-injection', body);
const sendTest = (studentId: number, recipient = 'parent') => post('/admin/notifications/test', { studentId, recipient });

interface Row { channel: string; recipient: string; status: string; template: string; attempts: { errorClass: string | null }[] }
async function outbox(studentId: number, until: (rows: Row[]) => boolean, ms = 40000): Promise<Row[]> {
  const end = Date.now() + ms;
  for (;;) {
    const res = await fetch(`${API}/admin/notifications?studentId=${studentId}&limit=100`, { headers: H });
    const rows = ((await res.json()) as { items: Row[] }).items;
    if (until(rows) || Date.now() > end) return rows;
    await new Promise((r) => setTimeout(r, 500));
  }
}
const by = (rows: Row[], channel: string, recipient = 'parent') => rows.find((r) => r.channel === channel && r.recipient === recipient);
async function attention(studentId: number) {
  const res = await fetch(`${API}/admin/attention-items`, { headers: H });
  return ((await res.json()) as { items: { student_id: number; reason: string; severity: string }[] }).items.filter((i) => i.student_id === studentId);
}

describe.skipIf(!process.env.INTEGRATION)('notification engine (live stack)', { timeout: 60_000 }, () => {
  afterAll(() => pool.end());

  it('happy path: parent gets WhatsApp and email, receipts move both to delivered', async () => {
    const id = await newStudent();
    await sendTest(id);
    const rows = await outbox(id, (r) => r.length >= 2 && r.every((x) => x.status === 'delivered'));
    expect(rows.map((r) => `${r.channel}:${r.status}`).sort()).toEqual(['email:delivered', 'whatsapp:delivered']);
    expect(by(rows, 'sms')).toBeUndefined(); // no fallback needed
  });

  it('transient errors are retried and succeed: attempts are visible', async () => {
    const id = await newStudent();
    await inject({ studentId: id, channel: 'whatsapp', mode: 'transient_error', remaining: 2 });
    await sendTest(id);
    const rows = await outbox(id, (r) => by(r, 'whatsapp')?.status === 'sent' || by(r, 'whatsapp')?.status === 'delivered');
    expect(by(rows, 'whatsapp')!.attempts.map((a) => a.errorClass)).toEqual(['transient', 'transient', null]);
  });

  it('permanent WhatsApp failure falls back to SMS; no attention item because the parent was reached', async () => {
    const id = await newStudent();
    await inject({ studentId: id, channel: 'whatsapp', recipient: 'parent', mode: 'invalid_number', remaining: 1 });
    await sendTest(id);
    const rows = await outbox(id, (r) => !!by(r, 'sms') && by(r, 'sms')!.status !== 'queued' && by(r, 'sms')!.status !== 'sending');
    expect(by(rows, 'whatsapp')!.status).toBe('failed');
    expect(['sent', 'delivered']).toContain(by(rows, 'sms')!.status);
    expect(await attention(id)).toEqual([]);
  });

  it('all parent channels failing: dead rows, a high-severity attention item, and the CRO is told by email', async () => {
    const id = await newStudent();
    await inject({ studentId: id, recipient: 'parent', mode: 'invalid_number' });
    await sendTest(id);
    const rows = await outbox(id, (r) => !!by(r, 'email', 'cro') && by(r, 'email', 'cro')!.status !== 'queued' && by(r, 'email', 'cro')!.status !== 'sending');
    expect(by(rows, 'whatsapp')!.status).toBe('failed');
    expect(by(rows, 'sms')!.status).toBe('dead');
    expect(by(rows, 'email')!.status).toBe('dead');
    expect(['sent', 'delivered']).toContain(by(rows, 'email', 'cro')!.status);
    expect(by(rows, 'email', 'cro')!.template).toBe('cro-delivery-failed');
    const items = await attention(id);
    expect(items.map((i) => i.reason).sort()).toEqual(['invalid_number', 'invalid_number']); // sms chain + email chain
    expect(items.every((i) => i.severity === 'high')).toBe(true);
  });

  it('a message accepted but never delivered is flagged by the sweep', async () => {
    const id = await newStudent();
    await inject({ studentId: id, channel: 'email', mode: 'no_receipt', remaining: 1 });
    await sendTest(id);
    const rows = await outbox(id, (r) => by(r, 'email')?.status === 'sent');
    const emailRow = by(rows, 'email')!;
    expect(emailRow.status).toBe('sent');
    // age the row past the delivery window instead of waiting 30 minutes, then let the schedule sweep run
    await pool.query(`UPDATE notifications SET sent_at = now() - interval '2 hours' WHERE student_id = $1 AND channel = 'email'`, [id]);
    const end = Date.now() + 90_000;
    let items = await attention(id);
    while (!items.some((i) => i.reason === 'delivery_timeout') && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 3000));
      items = await attention(id);
    }
    expect(items.map((i) => i.reason)).toContain('delivery_timeout');
  });

  it('delivery receipts are idempotent and ignore out-of-order failures', async () => {
    const id = await newStudent();
    await sendTest(id);
    await outbox(id, (r) => r.length >= 2 && r.every((x) => x.status === 'delivered'));
    const { rows } = await pool.query(
      `SELECT a.provider_message_id AS m FROM notification_attempts a JOIN notifications n ON n.id=a.notification_id WHERE n.student_id=$1 AND n.channel='email' LIMIT 1`, [id]);
    const hook = (status: string) => fetch(`${API}/webhooks/provider/mock`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-provider-secret': process.env.PROVIDER_WEBHOOK_SECRET ?? 'dev-provider-secret' },
      body: JSON.stringify({ providerMessageId: rows[0].m, status }) });
    expect((await (await hook('delivered')).json()).status).toBe('duplicate');
    expect((await (await hook('failed')).json()).status).toBe('ignored');
    const bad = await fetch(`${API}/webhooks/provider/mock`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-provider-secret': 'nope-nope-nope' }, body: '{}' });
    expect(bad.status).toBe(401);
    const unknown = await fetch(`${API}/webhooks/provider/mock`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-provider-secret': 'dev-provider-secret' }, body: JSON.stringify({ providerMessageId: 'nope', status: 'delivered' }) });
    expect((await unknown.json()).status).toBe('unknown');
  });
});
