import type pg from 'pg';
import {
  ConfigSchema,
  extractVariables,
  isWithinSendWindow,
  renderTemplate,
  TemplateError,
  type Channel,
  type ChainFailure,
  type DeliveryPlan,
  type EngineConfig,
  type RecipientRole,
  type SendRequest,
  type SendResult,
  NOTIFY_MAX_ATTEMPTS,
} from '@onboarding/shared';
import { issueLinks, LINK_VARIABLES } from './links.js';
import { ProviderError, type ProviderRegistry } from './providers.js';

export interface Deps {
  pool: pg.Pool;
  providers: ProviderRegistry;
  /** Base for links placed in messages. */
  publicBaseUrl: string;
}

const PHONE_CHANNELS: Channel[] = ['whatsapp', 'sms'];

export async function loadConfig(pool: pg.Pool): Promise<{ version: number; config: EngineConfig }> {
  const { rows } = await pool.query<{ version: number; config: unknown }>(
    'SELECT version, config FROM config_versions ORDER BY version DESC LIMIT 1',
  );
  if (!rows[0]) throw new Error('no config version found; run the seed');
  return { version: rows[0].version, config: ConfigSchema.parse(rows[0].config) };
}

async function configForVersion(pool: pg.Pool, version: number): Promise<EngineConfig> {
  const { rows } = await pool.query<{ config: unknown }>('SELECT config FROM config_versions WHERE version = $1', [version]);
  return rows[0] ? ConfigSchema.parse(rows[0].config) : (await loadConfig(pool)).config;
}

type CroTarget = 'assigned' | 'lead';

interface Contacts {
  firstName: string;
  parentName: string;
  croName: string;
  assignedCroName: string;
  parent: { phone: string | null; email: string | null; preferred: Channel };
  studentPhone: string | null;
  studentEmail: string | null;
  cro: { phone: string | null; email: string | null };
}

async function loadContacts(
  pool: pg.Pool,
  studentId: number,
  croTarget: CroTarget = 'assigned',
  leadCroId: number | null = null,
): Promise<Contacts | null> {
  const { rows } = await pool.query(
    `SELECT s.first_name, s.phone AS s_phone, s.email AS s_email,
            g.name AS g_name, g.phone AS g_phone, g.email AS g_email, g.preferred_channel,
            c.name AS c_name, c.phone AS c_phone, c.email AS c_email
       FROM students s
       LEFT JOIN guardians g ON g.student_id = s.id
       JOIN cros c ON c.id = s.cro_id
      WHERE s.id = $1`,
    [studentId],
  );
  const r = rows[0];
  if (!r) return null;
  let cro = { name: r.c_name as string, phone: r.c_phone as string | null, email: r.c_email as string | null };
  if (croTarget === 'lead') {
    // The configured escalation contact, else whoever is flagged is_lead; fall back to the assigned CRO.
    const lead = await pool.query(
      `SELECT name, phone, email FROM cros
        WHERE ($1::int IS NOT NULL AND id = $1) OR ($1::int IS NULL AND is_lead) ORDER BY id LIMIT 1`,
      [leadCroId],
    );
    if (lead.rows[0]) cro = lead.rows[0];
  }
  return {
    firstName: r.first_name,
    parentName: r.g_name ?? 'Parent',
    croName: cro.name,
    assignedCroName: r.c_name,
    parent: { phone: r.g_phone, email: r.g_email, preferred: r.preferred_channel ?? 'whatsapp' },
    studentPhone: r.s_phone,
    studentEmail: r.s_email,
    cro: { phone: cro.phone, email: cro.email },
  };
}

/** Latest delivery state per channel and whether links were opened, for the CRO's action items (DESIGN s4.4). */
async function contextSummary(pool: pg.Pool, studentId: number): Promise<string> {
  const { rows } = await pool.query<{ channel: string; recipient: string; status: string }>(
    `SELECT DISTINCT ON (recipient, channel) recipient, channel, status FROM notifications
      WHERE student_id = $1 AND recipient IN ('parent','student') ORDER BY recipient, channel, id DESC`,
    [studentId],
  );
  if (!rows.length) return 'no messages sent yet';
  const links = await pool.query<{ purpose: string; opened: boolean }>(
    `SELECT purpose, bool_or(opened_at IS NOT NULL) AS opened FROM onboarding_links
      WHERE student_id = $1 AND purpose IN ('form','apk') GROUP BY purpose ORDER BY purpose DESC`,
    [studentId],
  );
  return [
    ...rows.map((r) => `${r.recipient} ${r.channel}: ${r.status}`),
    ...links.rows.map((l) => `${l.purpose === 'form' ? 'form' : 'app'} link ${l.opened ? 'opened' : 'not opened'}`),
  ].join('; ');
}

/** Phone channel order from config; a guardian's preferred phone channel goes first. */
function phoneChain(config: EngineConfig, preferred?: Channel): Channel[] {
  const order: Channel[] = [...config.phoneChannelOrder];
  if (preferred && PHONE_CHANNELS.includes(preferred) && order.includes(preferred)) {
    return [preferred, ...order.filter((c) => c !== preferred)];
  }
  return order;
}

/**
 * Which channels to try, as parallel chains (DESIGN s4.2):
 *  parent  -> [phone chain] and [email] in parallel (the spec asks for both)
 *  student -> [phone chain] (nothing if there is no number)
 *  cro     -> [email, then phone chain]: whichever still works
 */
export async function planDelivery(
  pool: pg.Pool,
  studentId: number,
  recipient: RecipientRole,
  croTarget: CroTarget = 'assigned',
): Promise<DeliveryPlan> {
  const { version, config } = await loadConfig(pool);
  const c = await loadContacts(pool, studentId, croTarget, config.escalation.escalationContactCroId);
  if (!c) throw new Error(`student ${studentId} not found`);
  const baseVariables = {
    studentFirstName: c.firstName,
    parentName: c.parentName,
    croName: c.croName,
    assignedCroName: c.assignedCroName,
    recipientRole: recipient,
    contextSummary: await contextSummary(pool, studentId),
  };

  const chains: Channel[][] = [];
  let skip = false;
  if (recipient === 'parent') {
    if (c.parent.phone) chains.push(phoneChain(config, c.parent.preferred));
    if (c.parent.email) chains.push(['email']);
  } else if (recipient === 'student') {
    if (c.studentPhone) chains.push(phoneChain(config));
    else skip = true;
  } else {
    const chain: Channel[] = [];
    if (c.cro.email) chain.push('email');
    if (c.cro.phone) chain.push(...phoneChain(config));
    if (chain.length) chains.push(chain);
  }
  return { configVersion: version, chains, skip, baseVariables };
}

function addressFor(c: Contacts, recipient: RecipientRole, channel: Channel): string | null {
  if (recipient === 'parent') return channel === 'email' ? c.parent.email : c.parent.phone;
  if (recipient === 'student') return channel === 'email' ? c.studentEmail : c.studentPhone;
  return channel === 'email' ? c.cro.email : c.cro.phone;
}

interface Row {
  id: number;
  status: string;
}

/**
 * Sends one message on one channel, exactly once per idempotency key (DESIGN s4.2).
 *  1. INSERT the outbox row ON CONFLICT DO NOTHING; an existing sent/delivered row means "already done".
 *  2. Call the provider with the same key as its idempotency key.
 *  3. Record an attempt row for every provider call.
 * Transient errors throw so Temporal retries with backoff; on the last attempt the row becomes `failed`
 * and the failure is returned instead. Permanent errors are returned straight away so the workflow can fall back.
 */
export async function sendOne(deps: Deps, req: SendRequest, temporalAttempt: number): Promise<SendResult> {
  const { pool, providers } = deps;

  const inserted = await pool.query<Row>(
    `INSERT INTO notifications (idempotency_key, student_id, recipient, channel, template, status, config_version, virtual_due_at, origin)
     VALUES ($1,$2,$3,$4,$5,'queued',$6,$7,$8)
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING id, status`,
    [req.key, req.studentId, req.recipient, req.channel, req.template, req.configVersion, req.virtualDueAt ?? null, req.origin ? JSON.stringify(req.origin) : null],
  );
  let row = inserted.rows[0];
  if (!row) {
    row = (await pool.query<Row>('SELECT id, status FROM notifications WHERE idempotency_key = $1', [req.key])).rows[0]!;
    if (row.status === 'sent' || row.status === 'delivered') return { notificationId: row.id, outcome: 'already_sent' };
    if (row.status === 'failed' || row.status === 'dead') {
      const last = await pool.query<{ error_class: 'transient' | 'permanent' | null; response: { code?: string } | null }>(
        'SELECT error_class, response FROM notification_attempts WHERE notification_id = $1 ORDER BY id DESC LIMIT 1',
        [row.id],
      );
      return {
        notificationId: row.id,
        outcome: 'failed',
        errorClass: last.rows[0]?.error_class ?? 'permanent',
        errorCode: last.rows[0]?.response?.code ?? 'unknown',
      };
    }
  }
  const id = row.id;

  const fail = async (errorClass: 'transient' | 'permanent', code: string, message: string): Promise<SendResult> => {
    await recordAttempt(pool, id, req.channel, errorClass, null, { code, message });
    await pool.query(`UPDATE notifications SET status = 'failed' WHERE id = $1 AND status IN ('queued','sending')`, [id]);
    return { notificationId: id, outcome: 'failed', errorClass, errorCode: code };
  };

  // Template and address problems are data errors: permanent, no retry, move on to the next channel.
  const tpl = await pool.query<{ subject: string | null; body: string; bypass_quiet_hours: boolean }>(
    'SELECT subject, body, bypass_quiet_hours FROM templates WHERE name = $1 AND channel = $2 AND recipient = $3',
    [req.template, req.channel, req.recipient],
  );
  if (!tpl.rows[0]) return fail('permanent', 'no_template', `no ${req.channel} template "${req.template}" for ${req.recipient}`);
  const config = await configForVersion(pool, req.configVersion);
  const contacts = await loadContacts(pool, req.studentId, req.croTarget ?? 'assigned', config.escalation.escalationContactCroId);
  const to = contacts ? addressFor(contacts, req.recipient, req.channel) : null;
  if (!to) return fail('permanent', 'no_address', `no ${req.channel} address for ${req.recipient}`);

  // Last line of defence for the "no sends outside quiet hours" invariant (DESIGN s4.3): the workflow already
  // schedules sends inside the window, so hitting this means a bug, which must be loud, not a silent night send.
  if (!req.bypassQuietHours && !tpl.rows[0].bypass_quiet_hours && !isWithinSendWindow(Date.parse(req.virtualNow), config)) {
    return fail('permanent', 'quiet_hours', `blocked: ${req.virtualNow} is outside ${config.quietStart}-${config.quietEnd} IST`);
  }

  const { subject: subjectTpl, body: bodyTpl } = tpl.rows[0];
  const render = (links: Record<string, string>) => {
    const vars = { ...req.variables, ...links };
    return { body: renderTemplate(bodyTpl, vars), subject: subjectTpl ? renderTemplate(subjectTpl, vars) : undefined };
  };
  let masked: ReturnType<typeof render>;
  try {
    // Rendered first with masked links: this is what we store, and it validates the template before a token exists.
    masked = render(Object.fromEntries(Object.entries(LINK_VARIABLES).map(([name, l]) => [name, `${deps.publicBaseUrl}${l.path}[secure-link]`])));
  } catch (err) {
    if (err instanceof TemplateError) return fail('permanent', 'template_error', err.message);
    throw err;
  }

  await pool.query(
    `UPDATE notifications SET status = 'sending', rendered = $2 WHERE id = $1 AND status IN ('queued','sending')`,
    [id, JSON.stringify({ to, ...masked })],
  );
  // Tokens are created here, not in the workflow, so plaintext never enters Temporal history or our outbox row.
  const links = await issueLinks(pool, deps.publicBaseUrl, {
    studentId: req.studentId,
    variables: extractVariables(`${subjectTpl ?? ''} ${bodyTpl}`),
    round: req.round ?? 0,
    supersede: req.supersedeLinks ?? false,
    virtualNowMs: Date.parse(req.virtualNow),
    expiryHours: config.linkExpiryHours,
  });
  const { subject, body } = render(links);

  try {
    const res = await providers[req.channel].send({ to, subject, body, idempotencyKey: req.key, studentId: req.studentId, recipient: req.recipient });
    await recordAttempt(pool, id, req.channel, null, res.providerMessageId, { ok: true, deduplicated: res.deduplicated });
    await pool.query(
      `UPDATE notifications SET status = 'sent', sent_at = now(), virtual_sent_at = $2 WHERE id = $1 AND status IN ('queued','sending')`,
      [id, req.virtualNow],
    );
    return { notificationId: id, outcome: 'sent' };
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err; // unexpected bug: let Temporal retry and surface it
    if (err.errorClass === 'permanent') return fail('permanent', err.code, err.message);
    await recordAttempt(pool, id, req.channel, 'transient', null, { code: err.code, message: err.message });
    if (temporalAttempt >= NOTIFY_MAX_ATTEMPTS) {
      await pool.query(`UPDATE notifications SET status = 'failed' WHERE id = $1 AND status IN ('queued','sending')`, [id]);
      return { notificationId: id, outcome: 'failed', errorClass: 'transient', errorCode: err.code };
    }
    throw err; // transient: Temporal retries with exponential backoff
  }
}

async function recordAttempt(
  pool: pg.Pool,
  notificationId: number,
  channel: Channel,
  errorClass: 'transient' | 'permanent' | null,
  providerMessageId: string | null,
  response: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    `INSERT INTO notification_attempts (notification_id, attempt_no, channel, error_class, provider_message_id, response)
     VALUES ($1, (SELECT count(*) + 1 FROM notification_attempts WHERE notification_id = $1), $2, $3, $4, $5)`,
    [notificationId, channel, errorClass, providerMessageId, JSON.stringify(response)],
  );
}

/**
 * A channel chain ran out: the last row becomes `dead` and an attention item is raised (DESIGN s4.2).
 * Safe to run twice (unique open attention item per student/reason/notification).
 */
export async function recordChainFailure(pool: pg.Pool, f: ChainFailure): Promise<void> {
  const reason = f.errorCode === 'invalid_number' ? 'invalid_number' : f.errorCode === 'bounce' ? 'bounce' : 'all_channels_failed';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (f.lastNotificationId) {
      await client.query(`UPDATE notifications SET status = 'dead' WHERE id = $1 AND status = 'failed'`, [f.lastNotificationId]);
    }
    await client.query(
      `INSERT INTO attention_items (student_id, reason, severity, detail, notification_id)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [
        f.studentId,
        reason,
        f.anyDelivered ? 'normal' : 'high',
        JSON.stringify({ kind: f.kind, recipient: f.recipient, channelsTried: f.channelsTried, errorCode: f.errorCode, reachedViaOtherChannel: f.anyDelivered }),
        f.lastNotificationId ?? null,
      ],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Raises an attention item for rows still `sent` after the configured delivery window. Returns how many. */
export async function sweepStaleDeliveries(pool: pg.Pool): Promise<number> {
  const { config } = await loadConfig(pool);
  const res = await pool.query(
    `INSERT INTO attention_items (student_id, reason, severity, detail, notification_id)
     SELECT n.student_id, 'delivery_timeout', 'normal',
            jsonb_build_object('channel', n.channel, 'template', n.template, 'sentAt', n.sent_at), n.id
       FROM notifications n
      WHERE n.status = 'sent' AND n.sent_at < now() - make_interval(mins => $1)
        -- once per message: an item an admin has resolved must not come back a minute later
        AND NOT EXISTS (SELECT 1 FROM attention_items i WHERE i.notification_id = n.id AND i.reason = 'delivery_timeout')
     ON CONFLICT DO NOTHING`,
    [config.deliveryWindowMinutes],
  );
  return res.rowCount ?? 0;
}

export interface RaiseAttentionInput {
  studentId: number;
  reason: string;
  severity: 'low' | 'normal' | 'high';
  detail?: Record<string, unknown>;
}

/** Idempotent: one open item per (student, reason). */
export async function raiseAttention(pool: pg.Pool, i: RaiseAttentionInput): Promise<void> {
  await pool.query(
    `INSERT INTO attention_items (student_id, reason, severity, detail) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
    [i.studentId, i.reason, i.severity, JSON.stringify(i.detail ?? {})],
  );
}
