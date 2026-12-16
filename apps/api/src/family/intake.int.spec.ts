// Phase 5 exit check against the live stack (api, worker, postgres, temporal running):
//   INTEGRATION=1 npx vitest run src/family/intake.int.spec.ts
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import pg from 'pg';
import { DEFAULT_QUESTION_SET, type IntakeView, type QuestionSet } from '@onboarding/shared';
import { hashToken, newToken } from '@onboarding/shared/node';

const API = process.env.API_URL ?? 'http://localhost:3001/api';
const ADMIN = { 'x-admin-token': process.env.ADMIN_TOKEN ?? 'dev-admin-token', 'content-type': 'application/json' };
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://onboarding:onboarding@localhost:5433/onboarding' });

const admin = async <T>(path: string, body?: unknown) => {
  const res = await fetch(`${API}/admin${path}`, { method: body ? 'POST' : 'GET', headers: ADMIN, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json()) as T };
};
const ip = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}`;
const post = (path: string, body?: unknown, bearer = '') =>
  fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip(), authorization: `Bearer ${bearer}` },
    body: body ? JSON.stringify(body) : undefined,
  });

async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out; last value: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
const stage = async (id: number) => (await pool.query('SELECT current_stage FROM students WHERE id=$1', [id])).rows[0].current_stage as string;

/** A student who has just logged in. Links are planted directly; issuing them is covered by the Phase 4 spec. */
async function loggedIn(): Promise<{ id: number; device: string }> {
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
  expect((await post(`/public/forms/${await plant('form')}`, { school: 'DPS', grade: 9 })).status).toBe(200);
  const reg = (await (await post('/app/register', { installToken: await plant('install'), deviceId: randomUUID() })).json()) as { deviceToken: string };
  expect((await post('/app/login', undefined, reg.deviceToken)).status).toBe(200);
  return { id, device: reg.deviceToken };
}

type Result = IntakeView & { removedAnswers: number };
const open = async (device: string) => (await (await fetch(`${API}/app/intake`, { headers: { authorization: `Bearer ${device}` } })).json()) as Result;
async function answer(device: string, questionId: string, value: string | string[]): Promise<Result> {
  const res = await post('/app/intake/answers', { questionId, value }, device);
  const data = (await res.json()) as Result;
  expect(res.status, JSON.stringify(data)).toBe(200);
  return data;
}
const answers = async (id: number) =>
  (await pool.query('SELECT question_id, answer, tags FROM answers WHERE student_id=$1 ORDER BY id', [id])).rows;

const liveVersion = async () =>
  (await admin<{ items: { version: number; status: string }[] }>('/question-sets')).data.items.find((v) => v.status === 'published')!.version;
const publish = (set: unknown, baseVersion: number) => admin<{ version: number; message?: string; issues?: { code: string }[] }>('/question-sets/publish', { set, baseVersion });

describe.skipIf(!process.env.INTEGRATION)('adaptive intake (live stack)', { timeout: 60_000 }, () => {
  let original: { version: number; set: QuestionSet };
  beforeAll(async () => {
    original = (await admin<{ version: number; set: QuestionSet }>(`/question-sets/${await liveVersion()}`)).data;
    // known content, whatever has been published on this machine
    if (!isDeepStrictEqual(original.set, DEFAULT_QUESTION_SET)) await publish(DEFAULT_QUESTION_SET, original.version);
  });
  afterAll(async () => {
    // leave the tree that was live before, as a new version if tests published over it
    const now = await liveVersion();
    if (now !== original.version) await publish(original.set, now);
    await pool.end();
  });

  it('EXIT CHECK: "not preparing for an exam" never shows exam content, including after editing an earlier answer', async () => {
    const { id, device } = await loggedIn();
    expect((await open(device)).question!.id).toBe('goal');

    // start down the exam path: exam content is right here, so its absence below means something
    let v = await answer(device, 'goal', 'exam');
    expect(v.question!.id).toBe('exam_which');
    expect(v.content.map((c) => c.id)).toContain('exam_plan');
    await answer(device, 'exam_which', 'jee');
    await answer(device, 'exam_hours', 'hours_4p');
    await answer(device, 'study_slots', ['evening']);

    // change of mind: from here on nothing about exams may appear anywhere in any response
    const seen: Result[] = [];
    v = await answer(device, 'goal', 'skills');
    seen.push(v);
    expect(v.removedAnswers).toBe(2);
    expect(v.question!.id).toBe('skill_area');
    expect(v.answered.map((a) => a.question.id)).toEqual(['goal', 'study_slots']);

    expect((await post('/app/intake/answers', { questionId: 'exam_which', value: 'jee' }, device)).status).toBe(400);
    seen.push(await answer(device, 'skill_area', 'coding'));
    v = await answer(device, 'anything_else', 'I have coaching till 7');
    seen.push(v, await open(device));
    expect(v.question).toBeNull();
    // The goal question must stay changeable, so the option they turned down is the one allowed mention.
    const turnedDown = JSON.stringify({ id: 'exam', label: 'Preparing for a competitive exam' });
    for (const r of seen) expect(JSON.stringify(r).replaceAll(turnedDown, '')).not.toMatch(/exam|JEE|NEET/i);

    expect(await answers(id)).toEqual([
      { question_id: 'goal', answer: 'skills', tags: [] },
      { question_id: 'study_slots', answer: ['evening'], tags: [] },
      { question_id: 'skill_area', answer: 'coding', tags: [] },
      { question_id: 'anything_else', answer: 'I have coaching till 7', tags: ['schedule_constraints'] },
    ]);
    await until(() => stage(id), (s) => s === 'active');
  });

  it('completing is automatic, happens once, and later edits do not undo it', async () => {
    const { id, device } = await loggedIn();
    await answer(device, 'goal', 'explore');
    await answer(device, 'study_slots', ['morning']);
    await answer(device, 'skill_area', 'design');
    // a double tap on the last answer
    const last = await Promise.all([1, 2, 3].map(() => answer(device, 'anything_else', 'no')));
    for (const l of last) expect(l.question).toBeNull();
    await until(() => stage(id), (s) => s === 'active');

    const v = await answer(device, 'goal', 'exam');
    expect(v.question!.id).toBe('exam_which');
    await new Promise((r) => setTimeout(r, 1000));
    const { rows } = await pool.query(`SELECT count(*)::int n FROM stage_history WHERE student_id=$1 AND stage='active'`, [id]);
    expect(rows[0].n).toBe(1);
    expect(await stage(id)).toBe('active');
  });

  it('a completion signal lost to a crash is delivered when the app is reopened', async () => {
    const { id, device } = await loggedIn();
    await open(device); // pins the version
    const version = await liveVersion();
    // all answers stored, but the process died before recording or signalling completion
    for (const [q, a] of [['goal', 'explore'], ['study_slots', ['morning']], ['skill_area', 'design'], ['anything_else', 'no']] as const) {
      await pool.query('INSERT INTO answers (student_id, question_set_version, question_id, answer) VALUES ($1,$2,$3,$4)', [id, version, q, JSON.stringify(a)]);
    }
    expect((await open(device)).question).toBeNull();
    await until(() => stage(id), (s) => s === 'active');
  });

  it('publishing changes the tree for new students only; published versions are immutable', async () => {
    const early = await loggedIn();
    await open(early.device);
    const base = await liveVersion();

    const edited = structuredClone(DEFAULT_QUESTION_SET);
    edited.nodes[0]!.text = 'Why did you join us?';
    const published = await publish(edited, base);
    expect(published).toMatchObject({ status: 200 });

    const late = await loggedIn();
    expect((await open(late.device)).question!.text).toBe('Why did you join us?');
    expect((await open(early.device)).question!.text).toBe('What brings you to Alcovia?');

    // someone else editing from the old version is told, not overwritten; two at once: one wins
    expect((await publish(edited, base)).status).toBe(409);
    const race = await Promise.all([1, 2].map(() => publish(edited, published.data.version)));
    expect(race.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
    await expect(pool.query(`UPDATE question_sets SET json = '{}' WHERE version = $1`, [base])).rejects.toThrow(/cannot be changed/);
  });

  it('refuses to publish or simulate a broken tree, and simulates without storing anything', async () => {
    const broken = structuredClone(DEFAULT_QUESTION_SET);
    broken.nodes[0]!.branches![0]!.goto = 'ghost';
    broken.nodes.push({ id: 'orphan', text: 'Never asked', type: 'text', priority: 1, requires: ['nobody_asserts_this'] });
    const before = await liveVersion();
    const res = await publish(broken, before);
    expect([res.status, res.data.issues!.map((i) => i.code)]).toEqual([400, ['missing_goto', 'unreachable']]);
    expect((await admin('/question-sets/simulate', { set: broken })).status).toBe(400);
    expect(await liveVersion()).toBe(before);

    const sim = await admin<{ facts: string[]; view: IntakeView }>('/question-sets/simulate', {
      set: DEFAULT_QUESTION_SET, answers: [], step: { questionId: 'goal', value: 'exam' },
    });
    expect(sim.data.facts).toEqual(['preparing_exam']);
    expect(sim.data.view.question!.id).toBe('exam_which');
  });

  it('needs a logged-in device', async () => {
    for (const t of ['', 'nonsense', newToken()]) expect((await post('/app/intake/answers', { questionId: 'goal', value: 'exam' }, t)).status).toBe(401);
    const { device } = await loggedIn();
    expect((await post('/app/intake/answers', { questionId: 'goal', value: 'nope' }, device)).status).toBe(400);
    expect((await fetch(`${API}/admin/question-sets`)).status).toBe(401);
  });
});
