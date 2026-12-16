import { BadRequestException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type pg from 'pg';
import { ParentFormSchema } from '@onboarding/shared';
import { hashToken, isTokenShaped, newToken, type Logger } from '@onboarding/shared/node';
import { LOGGER, PG_POOL } from '../infra/infra.module.js';
import { inTransaction } from '../infra/transaction.js';
import { OnboardingService } from '../onboarding/onboarding.service.js';
import { FamilyEventsService } from './family-events.service.js';

type LinkPurpose = 'form' | 'apk' | 'install';

interface Link {
  id: string;
  student_id: number;
  expires_at: Date;
  used_at: Date | null;
  round: number;
}

/** One answer for unknown, malformed, expired and revoked links, so a caller learns nothing (DESIGN s4.6). */
const linkGone = () => new NotFoundException('This link is no longer valid');

/** Everything the family does: open and submit the form, download, install and log in (DESIGN s4.5, s4.6). */
@Injectable()
export class FamilyService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService,
    @Inject(FamilyEventsService) private readonly events: FamilyEventsService,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  /** The student's first name and whether the form is done: nothing else leaves the server. */
  async openForm(token: string) {
    const now = await this.virtualNow();
    const link = await this.findLink(this.pool, token, 'form', now);
    await this.markOpened(link, now);
    const { rows } = await this.pool.query<{ first_name: string; submitted: boolean }>(
      `SELECT s.first_name, EXISTS (SELECT 1 FROM lifecycle_events e WHERE e.student_id = s.id
                AND e.event = 'formSubmitted' AND e.signalled_at IS NOT NULL) AS submitted
         FROM students s WHERE s.id = $1`,
      [link.student_id],
    );
    return { studentFirstName: rows[0]!.first_name, submitted: rows[0]!.submitted };
  }

  /** Idempotent: once a submission has reached the workflow, later ones change nothing and return the same result. */
  async submitForm(token: string, body: unknown) {
    const now = await this.virtualNow();
    const link = await this.findLink(this.pool, token, 'form', now);
    const parsed = ParentFormSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Please check the form',
        errors: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }
    const form = parsed.data;
    const studentId = link.student_id;

    await inTransaction(this.pool, async (db) => {
      const saved = await db.query(
        `INSERT INTO form_submissions (student_id, data, submitted_at) VALUES ($1,$2,$3)
         ON CONFLICT (student_id) DO UPDATE SET data = EXCLUDED.data, submitted_at = EXCLUDED.submitted_at
          WHERE NOT EXISTS (SELECT 1 FROM lifecycle_events e WHERE e.student_id = EXCLUDED.student_id
                               AND e.event = 'formSubmitted' AND e.signalled_at IS NOT NULL)`,
        [studentId, JSON.stringify(form), now],
      );
      if (!saved.rowCount) return;
      // A number given by the parent is newer than the one on file, and the app link goes to it next.
      if (form.studentPhone) await db.query('UPDATE students SET phone = $2 WHERE id = $1', [studentId, form.studentPhone]);
      await db.query('UPDATE onboarding_links SET used_at = COALESCE(used_at, $2) WHERE id = $1', [link.id, now]);
      await this.events.record(db, studentId, 'formSubmitted', now);
    });
    await this.events.signalOnce(studentId, 'formSubmitted');
    return { submitted: true };
  }

  /**
   * The tracked app link: records the (weak) download signal and hands out an install token. Each click gets a
   * new one, so a reinstall or a second phone works for as long as the link itself does.
   */
  async download(token: string): Promise<{ installToken: string }> {
    const now = await this.virtualNow();
    const link = await this.findLink(this.pool, token, 'apk', now);
    await this.markOpened(link, now);
    const installToken = newToken();
    await this.pool.query(
      `INSERT INTO onboarding_links (token_hash, student_id, purpose, expires_at, round) VALUES ($1,$2,'install',$3,$4)`,
      [hashToken(installToken), link.student_id, link.expires_at, link.round],
    );
    try {
      await this.events.record(this.pool, link.student_id, 'apkDownloaded', now);
      await this.events.signalOnce(link.student_id, 'apkDownloaded');
    } catch (err) {
      // Only changes reminder wording: never stand between the family and the app. The next click retries it.
      this.log.warn({ err, studentId: link.student_id }, 'could not signal apkDownloaded');
    }
    return { installToken };
  }

  /** First launch. An install token works for one device; the same device may retry and gets a fresh device token. */
  async registerDevice(installToken: string, deviceId: string) {
    const now = await this.virtualNow();
    const deviceToken = newToken();
    const studentId = await inTransaction(this.pool, async (db) => {
      const link = await this.findLink(db, installToken, 'install', now, true);
      if (link.used_at) {
        const same = await db.query('SELECT 1 FROM app_devices WHERE link_id = $1 AND device_id = $2', [link.id, deviceId]);
        if (!same.rowCount) throw linkGone();
      }
      await db.query('UPDATE onboarding_links SET used_at = COALESCE(used_at, $2) WHERE id = $1', [link.id, now]);
      await db.query(
        `INSERT INTO app_devices (student_id, device_id, link_id, token_hash, registered_at) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (student_id, device_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, link_id = EXCLUDED.link_id`,
        [link.student_id, deviceId, link.id, hashToken(deviceToken), now],
      );
      await this.events.record(db, link.student_id, 'appInstalled', now);
      return link.student_id;
    });
    await this.events.signalOnce(studentId, 'appInstalled');
    return { deviceToken, studentFirstName: await this.firstName(studentId) };
  }

  /** An authenticated session. The student's first one is what ends Stage 4 (DESIGN s4.5). */
  async login(deviceToken: string | undefined) {
    if (!isTokenShaped(deviceToken)) throw notInstalled();
    const now = await this.virtualNow();
    const studentId = await inTransaction(this.pool, async (db) => {
      const { rows } = await db.query<{ student_id: number }>(
        `UPDATE app_devices SET first_login_at = COALESCE(first_login_at, $2) WHERE token_hash = $1 RETURNING student_id`,
        [hashToken(deviceToken), now],
      );
      if (!rows[0]) throw notInstalled();
      const id = rows[0].student_id;
      await db.query(`INSERT INTO engagement_events (student_id, type, occurred_at) VALUES ($1,'login',$2)`, [id, now]);
      await this.events.record(db, id, 'firstLogin', now);
      return id;
    });
    await this.events.signalOnce(studentId, 'firstLogin');
    return { studentFirstName: await this.firstName(studentId) };
  }

  private async virtualNow(): Promise<Date> {
    return new Date(Date.now() + (await this.onboarding.currentClockOffsetMs()));
  }

  private async findLink(db: pg.Pool | pg.PoolClient, token: string, purpose: LinkPurpose, now: Date, lock = false): Promise<Link> {
    if (!isTokenShaped(token)) throw linkGone();
    const { rows } = await db.query<Link>(
      `SELECT id, student_id, expires_at, used_at, round FROM onboarding_links
        WHERE token_hash = $1 AND purpose = $2 AND revoked_at IS NULL AND expires_at > $3 ${lock ? 'FOR UPDATE' : ''}`,
      [hashToken(token), purpose, now],
    );
    if (!rows[0]) throw linkGone();
    return rows[0];
  }

  private async markOpened(link: Link, now: Date): Promise<void> {
    await this.pool.query('UPDATE onboarding_links SET opened_at = $2 WHERE id = $1 AND opened_at IS NULL', [link.id, now]);
  }

  private async firstName(studentId: number): Promise<string> {
    const { rows } = await this.pool.query<{ first_name: string }>('SELECT first_name FROM students WHERE id = $1', [studentId]);
    return rows[0]!.first_name;
  }
}

const notInstalled = () => new UnauthorizedException('Please install the app again from your link');
