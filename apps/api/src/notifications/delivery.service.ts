import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import type { DeliveryReceiptStatus } from '@onboarding/shared';
import { PG_POOL } from '../infra/infra.module.js';

export type ReceiptOutcome = 'delivered' | 'failed' | 'duplicate' | 'ignored' | 'unknown';

/** Applies provider delivery receipts to the outbox (DESIGN s4.2). Idempotent and order-tolerant. */
@Injectable()
export class DeliveryService {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async applyReceipt(providerMessageId: string, status: DeliveryReceiptStatus, errorCode?: string): Promise<ReceiptOutcome> {
    const found = await this.pool.query<{ id: string; status: string; student_id: number; channel: string }>(
      `SELECT n.id, n.status, n.student_id, n.channel
         FROM notification_attempts a JOIN notifications n ON n.id = a.notification_id
        WHERE a.provider_message_id = $1 LIMIT 1`,
      [providerMessageId],
    );
    const row = found.rows[0];
    if (!row) return 'unknown';

    if (status === 'delivered') {
      // Only sent -> delivered is legal; the WHERE makes a concurrent duplicate a no-op.
      const upd = await this.pool.query(`UPDATE notifications SET status = 'delivered' WHERE id = $1 AND status = 'sent'`, [row.id]);
      if (upd.rowCount) return 'delivered';
      return row.status === 'delivered' ? 'duplicate' : 'ignored';
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const upd = await client.query(`UPDATE notifications SET status = 'failed' WHERE id = $1 AND status = 'sent'`, [row.id]);
      if (!upd.rowCount) {
        await client.query('ROLLBACK');
        return row.status === 'failed' || row.status === 'dead' ? 'duplicate' : 'ignored'; // e.g. failed after delivered: ignored
      }
      await client.query(
        `INSERT INTO notification_attempts (notification_id, attempt_no, channel, error_class, provider_message_id, response)
         VALUES ($1, (SELECT count(*) + 1 FROM notification_attempts WHERE notification_id = $1), $2, 'permanent', $3, $4)`,
        [row.id, row.channel, providerMessageId, JSON.stringify({ receipt: 'failed', code: errorCode ?? 'delivery_failed' })],
      );
      const reason = errorCode === 'bounce' || row.channel === 'email' ? 'bounce' : 'invalid_number';
      await client.query(
        `INSERT INTO attention_items (student_id, reason, severity, detail, notification_id)
         VALUES ($1,$2,'normal',$3,$4) ON CONFLICT DO NOTHING`,
        [row.student_id, reason, JSON.stringify({ channel: row.channel, source: 'delivery_receipt', errorCode: errorCode ?? null }), row.id],
      );
      await client.query('COMMIT');
      return 'failed';
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
