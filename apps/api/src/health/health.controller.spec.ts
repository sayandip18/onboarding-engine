import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HealthController } from './health.controller.js';
import { PG_POOL, TEMPORAL_CONNECTION } from '../infra/infra.module.js';

// Health is tested against stubs; the real DB/Temporal wiring is covered by the compose smoke check.
async function build(db: boolean, temporal: boolean) {
  const ok = () => Promise.resolve({});
  const fail = () => Promise.reject(new Error('down'));
  const moduleRef = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [
      { provide: PG_POOL, useValue: { query: db ? ok : fail } },
      { provide: TEMPORAL_CONNECTION, useValue: { workflowService: { getSystemInfo: temporal ? ok : fail } } },
    ],
  }).compile();
  const app: INestApplication<App> = moduleRef.createNestApplication();
  await app.init();
  return app;
}

describe('GET /health', () => {
  it('returns ok when db and temporal are up', async () => {
    const app = await build(true, true);
    await request(app.getHttpServer()).get('/health').expect(200).expect({ status: 'ok', db: 'ok', temporal: 'ok' });
    await app.close();
  });

  it('returns 503 when a dependency is down', async () => {
    const app = await build(true, false);
    const res = await request(app.getHttpServer()).get('/health').expect(503);
    expect(res.body).toMatchObject({ status: 'degraded', db: 'ok', temporal: 'down' });
    await app.close();
  });
});
