// Phase 5 exit check against the live stack (api, worker, postgres, temporal running):
//   INTEGRATION=1 npx vitest run src/family/intake.int.spec.ts
import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_QUESTION_SET, type IntakeView, type QuestionSet } from '@onboarding/shared';
import { newToken } from '@onboarding/shared/node';
import { admin, API, loggedIn, pool, post, stage, until } from '../../test/live.js';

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
