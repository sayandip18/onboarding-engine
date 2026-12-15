import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type pg from 'pg';
import type { Logger } from '@onboarding/shared/node';
import { ENV, LOGGER, PG_POOL } from '../infra/infra.module.js';
import type { ApiEnv } from '../env.js';

/**
 * Stands in for a real provider's delivery callbacks: shortly after the mock "accepts" a message it posts
 * a receipt to our own webhook, so the production code path (verify, then move sent -> delivered) is exercised.
 * Messages injected with `no_receipt` never get one, which is what the stale-sent sweep is for.
 */
@Injectable()
export class MockReceiptsService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private busy = false;

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  onModuleInit() {
    if (!this.env.MOCK_RECEIPTS_ENABLED) return;
    this.timer = setInterval(() => void this.tick(), 2000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const { rows } = await this.pool.query<{ id: string; message_id: string; receipt_mode: 'delivered' | 'failed' }>(
        `SELECT id, message_id, receipt_mode FROM mock_provider_messages
          WHERE receipt_sent_at IS NULL AND receipt_mode <> 'none' AND created_at < now() - interval '2 seconds'
          ORDER BY id LIMIT 50`,
      );
      for (const m of rows) {
        const res = await fetch(`http://127.0.0.1:${this.env.PORT}/api/webhooks/provider/mock`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-provider-secret': this.env.PROVIDER_WEBHOOK_SECRET },
          body: JSON.stringify({
            providerMessageId: m.message_id,
            status: m.receipt_mode,
            ...(m.receipt_mode === 'failed' ? { errorCode: 'delivery_failed' } : {}),
          }),
        });
        if (res.ok) await this.pool.query('UPDATE mock_provider_messages SET receipt_sent_at = now() WHERE id = $1', [m.id]);
        else this.log.warn({ status: res.status, messageId: m.message_id }, 'mock receipt rejected');
      }
    } catch (err) {
      this.log.warn({ err }, 'mock receipts tick failed');
    } finally {
      this.busy = false;
    }
  }
}
