import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { Channel } from '@onboarding/shared';
import { ProviderError, type ProviderClient, type ProviderRegistry, type ProviderSendRequest, type ProviderSendResult } from './providers.js';

type Mode = 'transient_error' | 'invalid_number' | 'bounce' | 'no_receipt' | 'delivery_failed';

/**
 * Mock SMS / WhatsApp / email provider. It honors idempotency keys (a repeated key returns the first
 * message without a second "send") and applies admin-controlled failure injection from the DB.
 */
export class MockProvider implements ProviderClient {
  constructor(
    readonly channel: Channel,
    private readonly pool: pg.Pool,
  ) {}

  async send(req: ProviderSendRequest): Promise<ProviderSendResult> {
    const existing = await this.pool.query<{ message_id: string }>(
      'SELECT message_id FROM mock_provider_messages WHERE channel = $1 AND idempotency_key = $2',
      [this.channel, req.idempotencyKey],
    );
    if (existing.rows[0]) return { providerMessageId: existing.rows[0].message_id, deduplicated: true };

    const mode = await this.consumeInjection(req.studentId, req.recipient);
    if (mode === 'transient_error') throw new ProviderError('transient', 'provider_timeout', 'simulated 503 / timeout');
    if (mode === 'invalid_number') throw new ProviderError('permanent', 'invalid_number', 'simulated invalid number');
    if (mode === 'bounce') throw new ProviderError('permanent', 'bounce', 'simulated hard bounce');

    const receiptMode = mode === 'no_receipt' ? 'none' : mode === 'delivery_failed' ? 'failed' : 'delivered';
    const messageId = `${this.channel}_${randomUUID()}`;
    const ins = await this.pool.query<{ message_id: string }>(
      `INSERT INTO mock_provider_messages (channel, idempotency_key, message_id, to_address, subject, body, receipt_mode)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (channel, idempotency_key) DO NOTHING RETURNING message_id`,
      [this.channel, req.idempotencyKey, messageId, req.to, req.subject ?? null, req.body, receiptMode],
    );
    if (ins.rows[0]) return { providerMessageId: ins.rows[0].message_id, deduplicated: false };
    // Lost a race with a concurrent call for the same key: return the winner's message.
    const winner = await this.pool.query<{ message_id: string }>(
      'SELECT message_id FROM mock_provider_messages WHERE channel = $1 AND idempotency_key = $2',
      [this.channel, req.idempotencyKey],
    );
    return { providerMessageId: winner.rows[0]!.message_id, deduplicated: true };
  }

  /** Atomically takes one use of the first matching active rule. */
  private async consumeInjection(studentId?: number, recipient?: string): Promise<Mode | null> {
    const { rows } = await this.pool.query<{ mode: Mode }>(
      `WITH cand AS (
         SELECT id FROM failure_injection
          WHERE active AND (channel IS NULL OR channel = $1)
            AND (student_id IS NULL OR student_id = $2)
            AND (recipient IS NULL OR recipient = $3)
            AND (remaining IS NULL OR remaining > 0)
          ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
       UPDATE failure_injection f
          SET remaining = CASE WHEN f.remaining IS NULL THEN NULL ELSE f.remaining - 1 END,
              active = CASE WHEN f.remaining IS NOT NULL AND f.remaining - 1 <= 0 THEN false ELSE f.active END
         FROM cand WHERE f.id = cand.id RETURNING f.mode`,
      [this.channel, studentId ?? null, recipient ?? null],
    );
    return rows[0]?.mode ?? null;
  }
}

export function createMockProviders(pool: pg.Pool): ProviderRegistry {
  return {
    whatsapp: new MockProvider('whatsapp', pool),
    sms: new MockProvider('sms', pool),
    email: new MockProvider('email', pool),
  };
}
