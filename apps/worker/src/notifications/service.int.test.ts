// Reliability guarantees against the real database (needs the compose Postgres with migrations applied):
//   docker compose -f infra/docker-compose.yml up -d postgres migrate
//   INTEGRATION=1 npx vitest run src/notifications/service.int.test.ts
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import type { SendRequest } from '@onboarding/shared';
import { createMockProviders } from './mock-provider.js';
import { ProviderError } from './providers.js';
import { recordChainFailure, sendOne, sweepStaleDeliveries } from './service.js';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://onboarding:onboarding@localhost:5433/onboarding' });
const providers = createMockProviders(pool);
const deps = { pool, providers, publicBaseUrl: 'http://app.test' };

async function newStudent(): Promise<number> {
  const { rows } = await pool.query(
    `INSERT INTO students (first_name, last_name, phone, cro_id) VALUES ('Test', $1, '+919800000099', 1) RETURNING id`, [randomUUID()]);
  await pool.query(`INSERT INTO guardians (student_id, name, phone, email) VALUES ($1,'Test Parent','+919822200099','p@parent.test')`, [rows[0].id]);
  return rows[0].id;
}

const req = (studentId: number, channel: 'whatsapp' | 'sms' | 'email' = 'whatsapp', key = `student-${studentId}:test-message:${channel}:r0`): SendRequest => ({
  key, studentId, recipient: 'parent', channel, template: 'test-message',
  variables: { studentFirstName: 'Test', recipientRole: 'parent' }, configVersion: 1, virtualNow: new Date().toISOString(),
  bypassQuietHours: true, // these tests are about idempotency, whatever time of day they run
});

const count = async (sql: string, args: unknown[]) => Number((await pool.query(sql, args)).rows[0].n);
const providerMsgs = (key: string) => count('SELECT count(*) n FROM mock_provider_messages WHERE idempotency_key = $1', [key]);
const inject = (studentId: number, mode: string, remaining: number | null, channel: string | null = null) =>
  pool.query('INSERT INTO failure_injection (student_id, channel, mode, remaining) VALUES ($1,$2,$3,$4)', [studentId, channel, mode, remaining]);

describe.skipIf(!process.env.INTEGRATION)('sendOne (real Postgres, mock providers)', { timeout: 30_000 }, () => {
  afterAll(() => pool.end());

  it('re-running the same key does not send twice', async () => {
    const id = await newStudent();
    const r = req(id);
    expect((await sendOne(deps, r, 1)).outcome).toBe('sent');
    expect((await sendOne(deps, r, 1)).outcome).toBe('already_sent');
    expect(await providerMsgs(r.key)).toBe(1);
    expect(await count('SELECT count(*) n FROM notifications WHERE idempotency_key = $1', [r.key])).toBe(1);
    expect(await count('SELECT count(*) n FROM notification_attempts a JOIN notifications n ON n.id=a.notification_id WHERE n.idempotency_key = $1', [r.key])).toBe(1);
  });

  it('20 concurrent executions of the same key produce one provider message and one row', async () => {
    const id = await newStudent();
    const r = req(id);
    await Promise.all(Array.from({ length: 20 }, () => sendOne(deps, r, 1)));
    expect(await providerMsgs(r.key)).toBe(1);
    expect(await count('SELECT count(*) n FROM notifications WHERE idempotency_key = $1', [r.key])).toBe(1);
    expect((await pool.query('SELECT status FROM notifications WHERE idempotency_key = $1', [r.key])).rows[0].status).toBe('sent');
  });

  it('a replay after the provider accepted but before our DB write finishes still yields one message', async () => {
    const id = await newStudent();
    const r = req(id);
    // simulate the crash window: provider already accepted this key, our row is still queued
    await providers.whatsapp.send({ to: '+919822200099', body: 'x', idempotencyKey: r.key, studentId: id });
    await pool.query(
      `INSERT INTO notifications (idempotency_key, student_id, recipient, channel, template, status, config_version) VALUES ($1,$2,'parent','whatsapp','test-message','sending',1)`,
      [r.key, id]);
    expect((await sendOne(deps, r, 2)).outcome).toBe('sent');
    expect(await providerMsgs(r.key)).toBe(1);
  });

  it('transient errors throw (Temporal retries), then succeed; every provider call is an attempt row', async () => {
    const id = await newStudent();
    await inject(id, 'transient_error', 2);
    const r = req(id);
    await expect(sendOne(deps, r, 1)).rejects.toBeInstanceOf(ProviderError);
    await expect(sendOne(deps, r, 2)).rejects.toBeInstanceOf(ProviderError);
    expect((await sendOne(deps, r, 3)).outcome).toBe('sent');
    const attempts = await pool.query(
      'SELECT a.attempt_no, a.error_class FROM notification_attempts a JOIN notifications n ON n.id=a.notification_id WHERE n.idempotency_key=$1 ORDER BY a.id', [r.key]);
    expect(attempts.rows.map((a) => [a.attempt_no, a.error_class])).toEqual([[1, 'transient'], [2, 'transient'], [3, null]]);
    expect(await providerMsgs(r.key)).toBe(1);
  });

  it('on the final attempt a transient failure becomes failed and is returned, not thrown', async () => {
    const id = await newStudent();
    await inject(id, 'transient_error', null);
    const res = await sendOne(deps, req(id), 5);
    expect(res).toMatchObject({ outcome: 'failed', errorClass: 'transient' });
    expect((await pool.query('SELECT status FROM notifications WHERE id=$1', [res.notificationId])).rows[0].status).toBe('failed');
  });

  it('a permanent error is returned immediately (no retry) and the next channel succeeds', async () => {
    const id = await newStudent();
    await inject(id, 'invalid_number', 1, 'whatsapp');
    const wa = await sendOne(deps, req(id, 'whatsapp'), 1);
    expect(wa).toMatchObject({ outcome: 'failed', errorClass: 'permanent', errorCode: 'invalid_number' });
    expect((await sendOne(deps, req(id, 'sms'), 1)).outcome).toBe('sent');
    // re-running the failed key reports the same failure and does not call the provider again
    expect(await sendOne(deps, req(id, 'whatsapp'), 1)).toMatchObject({ outcome: 'failed', errorCode: 'invalid_number' });
    expect(await providerMsgs(req(id, 'whatsapp').key)).toBe(0);
  });

  it('missing template variables fail the row permanently instead of sending a broken message', async () => {
    const id = await newStudent();
    const r = { ...req(id), variables: {} };
    expect(await sendOne(deps, r, 1)).toMatchObject({ outcome: 'failed', errorCode: 'template_error' });
    expect(await providerMsgs(r.key)).toBe(0);
  });

  it('chain failure marks the last row dead and raises one attention item, even if recorded twice', async () => {
    const id = await newStudent();
    await inject(id, 'invalid_number', null);
    const res = await sendOne(deps, req(id, 'sms'), 1);
    const failure = { studentId: id, recipient: 'parent' as const, kind: 'test-message', channelsTried: ['whatsapp' as const, 'sms' as const],
      lastNotificationId: res.notificationId, errorCode: 'invalid_number', anyDelivered: false };
    await recordChainFailure(pool, failure);
    await recordChainFailure(pool, failure);
    expect((await pool.query('SELECT status FROM notifications WHERE id=$1', [res.notificationId])).rows[0].status).toBe('dead');
    const items = await pool.query('SELECT reason, severity FROM attention_items WHERE student_id=$1', [id]);
    expect(items.rows).toEqual([{ reason: 'invalid_number', severity: 'high' }]);
  });

  it('the quiet-hours guard refuses to send at night and records why (never a silent night send)', async () => {
    const id = await newStudent();
    const night = new Date(Date.UTC(2026, 11, 15, 17, 0)).toISOString(); // 22:30 IST
    const r = { ...req(id), bypassQuietHours: false, virtualNow: night };
    expect(await sendOne(deps, r, 1)).toMatchObject({ outcome: 'failed', errorCode: 'quiet_hours' });
    expect(await providerMsgs(r.key)).toBe(0);
    const day = new Date(Date.UTC(2026, 11, 15, 8, 0)).toISOString(); // 13:30 IST
    const ok = { ...req(id, 'sms'), bypassQuietHours: false, virtualNow: day };
    expect((await sendOne(deps, ok, 1)).outcome).toBe('sent');
  });

  it('the sweep flags sent-but-undelivered rows once', async () => {
    const id = await newStudent();
    const res = await sendOne(deps, req(id), 1);
    await pool.query(`UPDATE notifications SET sent_at = now() - interval '2 hours' WHERE id = $1`, [res.notificationId]);
    await sweepStaleDeliveries(pool);
    await sweepStaleDeliveries(pool);
    const items = await pool.query(`SELECT reason FROM attention_items WHERE student_id=$1`, [id]);
    expect(items.rows).toEqual([{ reason: 'delivery_timeout' }]);
  });
});
