// Phase 6 exit check against the live stack (api, worker, postgres, temporal running):
//   INTEGRATION=1 npx vitest run src/family/engagement.int.spec.ts
import { randomUUID } from 'node:crypto';
import { istClock } from '@onboarding/shared';
import { admin, API, becomeActive, pool, post, stage, until } from '../../test/live.js';

const setClock = async (time: string) => expect((await admin('/clock/set', { time })).status).toBe(200);
const KINDS = ['daily-log-nudge', 'daily-log-parent', 'cro-missed-logs'];
/** Stage 6 messages on their main channel, oldest first, as "template recipient HH:MM". */
async function messages(id: number): Promise<string[]> {
  const { rows } = await pool.query<{ template: string; recipient: string; virtual_sent_at: Date }>(
    `SELECT template, recipient, virtual_sent_at FROM notifications
      WHERE student_id = $1 AND template = ANY($2) AND channel = CASE recipient WHEN 'student' THEN 'whatsapp' ELSE 'email' END
        AND status IN ('sent','delivered') ORDER BY virtual_sent_at, template DESC`, [id, KINDS]);
  return rows.map((r) => `${r.template} ${r.recipient} ${istClock(r.virtual_sent_at.getTime())}`);
}
const has = (id: number, n: number) => until(() => messages(id), (m) => m.length >= n, 60_000);
const settle = () => new Promise((r) => setTimeout(r, 4000));

describe.skipIf(!process.env.INTEGRATION)('daily log monitoring (live stack)', { timeout: 240_000 }, () => {
  beforeEach(async () => {
    await admin('/clock/reset', {});
    await setClock('10:00');
  });
  afterAll(async () => {
    await admin('/clock/reset', {});
    await pool.end();
  });

  it('EXIT CHECK: student nudge, parent nudge next morning, CRO escalation after 3 missed days, then quiet', async () => {
    const [silent, diligent] = [await becomeActive(), await becomeActive()];
    const log = () => post('/app/study-log', undefined, diligent.device);

    await setClock('19:00'); // the day they became Active is free
    await settle();
    expect(await messages(silent.id)).toEqual([]);

    const expected: string[] = [];
    for (let day = 1; day <= 3; day++) {
      await setClock('08:00');
      if (day > 1) {
        expected.push('daily-log-parent parent 08:00');
        await has(silent.id, expected.length);
      }
      const [a, b] = await Promise.all([log(), log()]); // a double tap
      expect([a.status, b.status]).toEqual([200, 200]);
      await setClock('19:00');
      expected.push('daily-log-nudge student 19:00');
      expect(await has(silent.id, expected.length)).toEqual(expected);
    }
    await setClock('08:00');
    expected.push('daily-log-parent parent 08:00', 'cro-missed-logs cro 08:00');
    expect(await has(silent.id, expected.length)).toEqual(expected);

    const item = await pool.query(`SELECT severity, detail->>'missedDays' AS days FROM attention_items WHERE student_id=$1 AND reason='missed_daily_log'`, [silent.id]);
    expect(item.rows).toEqual([{ severity: 'high', days: '3' }]);
    const cro = await pool.query(`SELECT rendered->>'body' AS body FROM notifications WHERE student_id=$1 AND template='cro-missed-logs'`, [silent.id]);
    expect(cro.rows[0].body).toMatch(/missed the daily study log 3 days in a row[\s\S]*Last log: never\nLast login: 20\d\d-/);

    // the CRO has it now: no more automatic messages; and the student who logged every day never got one
    await setClock('19:00');
    await settle();
    expect(await messages(silent.id)).toEqual(expected);
    expect(await has(diligent.id, 1)).toEqual(['daily-log-nudge student 19:00']); // only today, not logged yet
    expect(await stage(silent.id)).toBe('active');
  });

  it('the log is per IST day and needs a logged-in device', async () => {
    const { device } = await becomeActive();
    const today = async () => (await (await fetch(`${API}/app/study-log`, { headers: { authorization: `Bearer ${device}` } })).json()) as { loggedToday: boolean };
    expect(await today()).toEqual({ loggedToday: false });
    await post('/app/study-log', undefined, device);
    expect(await today()).toEqual({ loggedToday: true });
    await setClock('00:30'); // half past midnight IST is a new day
    expect(await today()).toEqual({ loggedToday: false });
    expect((await post('/app/study-log', undefined, 'nope')).status).toBe(401);
  });

  it('session events are recorded once, with a secret', async () => {
    const { rows } = await pool.query(`INSERT INTO students (first_name, last_name, cro_id) VALUES ('Session', $1, 1) RETURNING id`, [randomUUID()]);
    const studentId = rows[0].id as number;
    const send = (body: unknown, secret = 'dev-mentor-secret') =>
      fetch(`${API}/events/session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-mentor-secret': secret }, body: JSON.stringify(body) });
    const event = { eventId: randomUUID(), studentId, type: 'missed', sessionId: 's-1' };
    const all = await Promise.all([1, 2, 3].map(async () => ((await (await send(event)).json()) as { status: string }).status));
    expect(all.sort((a, b) => a.localeCompare(b))).toEqual(['duplicate', 'duplicate', 'recorded']);
    const saved = await pool.query('SELECT type, payload FROM engagement_events WHERE student_id=$1', [studentId]);
    expect(saved.rows).toEqual([{ type: 'session_missed', payload: { sessionId: 's-1' } }]);
    expect((await send(event, 'wrong')).status).toBe(401);
    expect((await send({ ...event, type: 'late' })).status).toBe(400);
    expect(await (await send({ ...event, eventId: randomUUID(), studentId: 999999 })).json()).toEqual({ status: 'ignored_unknown_student' });
  });
});
