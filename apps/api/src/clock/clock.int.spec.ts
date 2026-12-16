// Phase 3 exit check against the live stack (api, worker, postgres, temporal running):
//   INTEGRATION=1 npx vitest run src/clock/clock.int.spec.ts
import { randomUUID, createHmac } from 'node:crypto';
import pg from 'pg';
import { istClock, istDate } from '@onboarding/shared';

const API = process.env.API_URL ?? 'http://localhost:3001/api';
const H = { 'x-admin-token': process.env.ADMIN_TOKEN ?? 'dev-admin-token', 'content-type': 'application/json' };
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://onboarding:onboarding@localhost:5433/onboarding' });
const post = (path: string, body?: unknown) => fetch(`${API}${path}`, { method: 'POST', headers: H, body: body ? JSON.stringify(body) : undefined });

async function newStudent(): Promise<number> {
  const { rows } = await pool.query(
    `INSERT INTO students (first_name, last_name, phone, cro_id) VALUES ('Clock', $1, '+919800000055', 1) RETURNING id`, [randomUUID()]);
  await pool.query(`INSERT INTO guardians (student_id, name, phone, email) VALUES ($1,'Clock Parent','+919822200055','clock.parent@test.test')`, [rows[0].id]);
  return rows[0].id;
}

function razorpay(studentId: number) {
  const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { notes: { student_id: String(studentId) } } } } });
  const sig = createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET ?? 'dev-razorpay-secret').update(body).digest('hex');
  return fetch(`${API}/webhooks/razorpay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-razorpay-event-id': `evt_${randomUUID()}`, 'x-razorpay-signature': sig },
    body,
  });
}

interface Row { channel: string; recipient: string; template: string; status: string; virtual_sent_at: string | null }
const outbox = async (id: number): Promise<Row[]> =>
  ((await (await fetch(`${API}/admin/notifications?studentId=${id}&limit=100`, { headers: H })).json()) as { items: Row[] }).items;
const state = async (id: number) =>
  (await (await fetch(`${API}/admin/students/${id}/state`, { headers: H })).json()) as { workflow: { nextAction: string | null; nextActionAt: string | null; reminders: number; stage: string } };

async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 30000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 400));
  }
}
const sentOf = (rows: Row[], template: string, channel: string, recipient = 'parent') =>
  rows.filter((r) => r.template === template && r.channel === channel && r.recipient === recipient && r.virtual_sent_at !== null);
const istLabel = (iso: string) => `${istDate(Date.parse(iso))} ${istClock(Date.parse(iso))}`;

describe.skipIf(!process.env.INTEGRATION)('virtual clock, quiet hours and reminders (live stack)', { timeout: 120_000 }, () => {
  afterAll(async () => {
    await post('/admin/clock/reset');
    await pool.end();
  });

  it('link at 17:58; reminder due 21:58 is held to 08:00; the next is 12:00; nothing is sent at night', async () => {
    await post('/admin/clock/reset');
    expect((await post('/admin/clock/set', { time: '17:58' })).status).toBe(200);
    const id = await newStudent();
    expect((await razorpay(id)).status).toBe(200);

    // link to the parent on WhatsApp and email, CRO notified
    const first = await until(() => outbox(id), (r) => !!sentOf(r, 'parent-link', 'whatsapp')[0] && !!sentOf(r, 'parent-link', 'email')[0] && !!sentOf(r, 'cro-fyi-started', 'email', 'cro')[0]);
    expect(sentOf(first, 'parent-link', 'whatsapp')).toHaveLength(1);
    expect(sentOf(first, 'parent-link', 'email')).toHaveLength(1);
    expect(sentOf(first, 'cro-fyi-started', 'email', 'cro')).toHaveLength(1);
    expect(istLabel(sentOf(first, 'parent-link', 'whatsapp')[0]!.virtual_sent_at!)).toContain('17:58');

    // 21:58 virtual: the reminder is due but it is night: nothing goes out, and it is queued for 08:00
    expect((await post('/admin/clock/set', { time: '21:58' })).status).toBe(200);
    const night = await until(() => state(id), (s) => s.workflow.nextAction === 'reminder' && istClock(Date.parse(s.workflow.nextActionAt!)) === '08:00');
    expect(night.workflow.nextAction).toBe('reminder');
    expect(istClock(Date.parse(night.workflow.nextActionAt!))).toBe('08:00');
    await new Promise((r) => setTimeout(r, 2500));
    expect((await outbox(id)).filter((r) => r.template === 'form-reminder')).toEqual([]);

    // 08:00: the reminder goes out, and the one after is due at 12:00 (measured from this send)
    expect((await post('/admin/clock/set', { time: '08:00' })).status).toBe(200);
    const morning = await until(() => outbox(id), (r) => !!sentOf(r, 'form-reminder', 'whatsapp')[0]);
    const reminder = sentOf(morning, 'form-reminder', 'whatsapp')[0]!;
    expect(istClock(Date.parse(reminder.virtual_sent_at!))).toBe('08:00');
    const noon = await until(() => state(id), (s) => s.workflow.reminders === 1 && istClock(Date.parse(s.workflow.nextActionAt ?? 0 as unknown as string)) === '12:00');
    expect(istClock(Date.parse(noon.workflow.nextActionAt!))).toBe('12:00');

    // 4 hours later the second reminder is sent
    expect((await post('/admin/clock/advance', { hours: 4 })).status).toBe(200);
    const second = await until(() => outbox(id), (r) => sentOf(r, 'form-reminder', 'whatsapp').length >= 2);
    expect(sentOf(second, 'form-reminder', 'whatsapp')).toHaveLength(2);
    expect(istClock(Date.parse(sentOf(second, 'form-reminder', 'whatsapp')[0]!.virtual_sent_at!))).toBe('12:00');
    expect((await outbox(id)).filter((r) => r.template === 'cro-fyi-reminder' && r.channel === 'email')).toHaveLength(2);
  });

  it('pause stops reminders; resume continues; invalid clock input is rejected', async () => {
    await post('/admin/clock/reset');
    await post('/admin/clock/set', { time: '10:00' });
    const id = await newStudent();
    await razorpay(id);
    await until(() => outbox(id), (r) => !!sentOf(r, 'parent-link', 'whatsapp')[0]);
    expect((await post(`/admin/students/${id}/pause`)).status).toBe(200);
    await until(() => state(id), (s) => s.workflow.nextAction === null);
    await post('/admin/clock/advance', { hours: 6 });
    await new Promise((r) => setTimeout(r, 3000));
    expect((await outbox(id)).filter((r) => r.template === 'form-reminder')).toEqual([]);
    expect((await post(`/admin/students/${id}/resume`)).status).toBe(200);
    const after = await until(() => outbox(id), (r) => !!sentOf(r, 'form-reminder', 'whatsapp')[0]);
    expect(sentOf(after, 'form-reminder', 'whatsapp')).toHaveLength(1);

    expect((await post('/admin/clock/advance', { hours: -3 })).status).toBe(400);
    expect((await post('/admin/clock/set', { time: '25:99' })).status).toBe(400);
    expect((await fetch(`${API}/admin/clock`)).status).toBe(401);
  });
});
