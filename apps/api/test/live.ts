// Helpers for the *.int.spec.ts files, which run against the live compose stack.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { hashToken, newToken } from '@onboarding/shared/node';

export const API = process.env.API_URL ?? 'http://localhost:3001/api';
const ADMIN = { 'x-admin-token': process.env.ADMIN_TOKEN ?? 'dev-admin-token', 'content-type': 'application/json' };
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://onboarding:onboarding@localhost:5433/onboarding' });

export const admin = async <T>(path: string, body?: unknown) => {
  const res = await fetch(`${API}/admin${path}`, { method: body ? 'POST' : 'GET', headers: ADMIN, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json()) as T };
};
const ip = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}`;
export const post = (path: string, body?: unknown, bearer = '') =>
  fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip(), authorization: `Bearer ${bearer}` },
    body: body ? JSON.stringify(body) : undefined,
  });

export async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out; last value: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
export const stage = async (id: number) => (await pool.query('SELECT current_stage FROM students WHERE id=$1', [id])).rows[0].current_stage as string;

/** A student who has just logged in. Links are planted directly; issuing them is covered by the Phase 4 spec. */
export async function loggedIn(): Promise<{ id: number; device: string }> {
  const { rows } = await pool.query(`INSERT INTO students (first_name, last_name, cro_id) VALUES ('Intake', $1, 1) RETURNING id`, [randomUUID()]);
  const id = rows[0].id as number;
  await pool.query(`INSERT INTO guardians (student_id, name, email) VALUES ($1,'Intake Parent','intake.parent@test.test')`, [id]);
  await admin('/trials', { studentId: id, idempotencyKey: randomUUID() });
  await until(() => stage(id), (s) => s === 'awaiting_form');
  const plant = async (purpose: string) => {
    const t = newToken();
    await pool.query(`INSERT INTO onboarding_links (token_hash, student_id, purpose, expires_at, round) VALUES ($1,$2,$3, now() + interval '30 days', 99)`, [hashToken(t), id, purpose]);
    return t;
  };
  expect((await post(`/public/forms/${await plant('form')}`, { school: 'DPS', grade: 9, studentPhone: '9811100099' })).status).toBe(200);
  const reg = (await (await post('/app/register', { installToken: await plant('install'), deviceId: randomUUID() })).json()) as { deviceToken: string };
  expect((await post('/app/login', undefined, reg.deviceToken)).status).toBe(200);
  return { id, device: reg.deviceToken };
}

/** Answers every question, which makes the student Active. */
export async function becomeActive(): Promise<{ id: number; device: string }> {
  const s = await loggedIn();
  for (const [questionId, value] of [['goal', 'explore'], ['study_slots', ['morning']], ['skill_area', 'design'], ['anything_else', 'no']]) {
    expect((await post('/app/intake/answers', { questionId, value }, s.device)).status).toBe(200);
  }
  await until(() => stage(s.id), (x) => x === 'active');
  return s;
}
