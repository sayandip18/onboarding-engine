import type pg from 'pg';
import { HOUR_MS } from '@onboarding/shared';
import { hashToken, newToken } from '@onboarding/shared/node';

/**
 * Template variables that stand for a secure link. `revokes` lists the token purposes a superseding message
 * invalidates: install tokens are derived from app links, so they go together.
 */
export const LINK_VARIABLES = {
  formLink: { purpose: 'form', path: '/f/', revokes: ['form'] },
  apkLink: { purpose: 'apk', path: '/d/', revokes: ['apk', 'install'] },
} as const;

export interface IssueLinksInput {
  studentId: number;
  /** Variables the template uses; only link variables among them cause a token to be issued. */
  variables: string[];
  round: number;
  supersede: boolean;
  virtualNowMs: number;
  expiryHours: number;
}

/**
 * Issues one fresh token per link in the message and stores only its hash (DESIGN s4.6). Expiry is in virtual
 * time, so fast-forwarding expires links too. Superseding revokes lower rounds only: the same link sent in
 * parallel on WhatsApp, email and to the student shares a round, and a retried activity cannot revoke newer links.
 */
export async function issueLinks(pool: pg.Pool, baseUrl: string, i: IssueLinksInput): Promise<Record<string, string>> {
  const urls: Record<string, string> = {};
  for (const [name, link] of Object.entries(LINK_VARIABLES)) {
    if (!i.variables.includes(name)) continue;
    if (i.supersede) {
      await pool.query(
        `UPDATE onboarding_links SET revoked_at = now()
          WHERE student_id = $1 AND purpose = ANY($2) AND round < $3 AND revoked_at IS NULL`,
        [i.studentId, link.revokes, i.round],
      );
    }
    const token = newToken();
    await pool.query(
      `INSERT INTO onboarding_links (token_hash, student_id, purpose, expires_at, round) VALUES ($1,$2,$3,$4,$5)`,
      [hashToken(token), i.studentId, link.purpose, new Date(i.virtualNowMs + i.expiryHours * HOUR_MS), i.round],
    );
    urls[name] = `${baseUrl}${link.path}${token}`;
  }
  return urls;
}
