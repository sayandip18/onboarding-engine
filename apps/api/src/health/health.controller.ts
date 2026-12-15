import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import type { Connection } from '@temporalio/client';
import type pg from 'pg';
import { PG_POOL, TEMPORAL_CONNECTION } from '../infra/infra.module.js';

type Dep = 'ok' | 'down';

@Controller('health')
export class HealthController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(TEMPORAL_CONNECTION) private readonly temporal: Connection,
  ) {}

  @Get()
  async check() {
    const [db, temporal] = await Promise.all([
      this.pool.query('SELECT 1').then((): Dep => 'ok', (): Dep => 'down'),
      this.temporal.workflowService.getSystemInfo({}).then((): Dep => 'ok', (): Dep => 'down'),
    ]);
    const body = { status: db === 'ok' && temporal === 'ok' ? 'ok' : 'degraded', db, temporal };
    if (body.status !== 'ok') throw new ServiceUnavailableException(body);
    return body;
  }
}
