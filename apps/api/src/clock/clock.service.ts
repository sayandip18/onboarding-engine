import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { Client } from '@temporalio/client';
import type pg from 'pg';
import { istClock, istDate, nextOccurrenceOfIstTime, HOUR_MS } from '@onboarding/shared';
import { monitorWorkflowIdForStudent, SIGNALS, workflowIdForStudent } from '@onboarding/shared/lifecycle';
import type { Logger } from '@onboarding/shared/node';
import { ENV, LOGGER, PG_POOL, TEMPORAL_CLIENT } from '../infra/infra.module.js';
import type { ApiEnv } from '../env.js';

export interface ClockState {
  offsetMs: number;
  realNow: string;
  virtualNow: string;
  /** e.g. "2026-12-15 21:30": the virtual IST wall clock. */
  virtualIst: string;
  warpEnabled: boolean;
}

/**
 * The virtual clock (DESIGN s4.3): real time plus an offset stored in the `clock` table. Changing it writes the
 * offset and tells every running workflow (demo only: disabled by CLOCK_WARP_ENABLED=false in production).
 */
@Injectable()
export class ClockService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(TEMPORAL_CLIENT) private readonly client: Client,
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  async get(): Promise<ClockState> {
    const { rows } = await this.pool.query<{ offset_ms: string }>('SELECT offset_ms FROM clock WHERE id = 1');
    const offsetMs = Number(rows[0]?.offset_ms ?? 0);
    const real = Date.now();
    const virtual = real + offsetMs;
    return {
      offsetMs,
      realNow: new Date(real).toISOString(),
      virtualNow: new Date(virtual).toISOString(),
      virtualIst: `${istDate(virtual)} ${istClock(virtual)}`,
      warpEnabled: this.env.CLOCK_WARP_ENABLED,
    };
  }

  /** Moves virtual time forward by N hours (fractions allowed). */
  async advance(hours: number): Promise<ClockState> {
    const current = await this.get();
    return this.setOffset(current.offsetMs + Math.round(hours * HOUR_MS));
  }

  /** Sets virtual time to the next occurrence of HH:MM IST (never backwards in time). */
  async setTime(hhmm: string): Promise<ClockState> {
    const current = await this.get();
    const target = nextOccurrenceOfIstTime(Date.parse(current.virtualNow), hhmm);
    return this.setOffset(target - Date.now());
  }

  async reset(): Promise<ClockState> {
    return this.setOffset(0);
  }

  private async setOffset(offsetMs: number): Promise<ClockState> {
    if (!this.env.CLOCK_WARP_ENABLED) throw new ForbiddenException('clock warp is disabled in this environment');
    await this.pool.query('UPDATE clock SET offset_ms = $1, updated_at = now() WHERE id = 1', [offsetMs]);
    await this.broadcast(offsetMs);
    return this.get();
  }

  /** Signals every student's workflow, and the engagement monitor of Active ones. Workflows also re-read the offset from the DB each loop, so a miss self-heals. */
  private async broadcast(offsetMs: number): Promise<void> {
    const { rows } = await this.pool.query<{ id: number; current_stage: string }>('SELECT id, current_stage FROM students WHERE current_stage IS NOT NULL');
    const workflowIds = rows.flatMap((r) => [workflowIdForStudent(r.id), ...(r.current_stage === 'active' ? [monitorWorkflowIdForStudent(r.id)] : [])]);
    let failed = 0;
    for (let i = 0; i < workflowIds.length; i += 25) {
      const results = await Promise.allSettled(
        workflowIds.slice(i, i + 25).map((id) => this.client.workflow.getHandle(id).signal(SIGNALS.clockChanged, { offsetMs })),
      );
      failed += results.filter((r) => r.status === 'rejected').length;
    }
    this.log.info({ offsetMs, workflows: workflowIds.length, failed }, 'clock changed; broadcast sent');
  }
}
