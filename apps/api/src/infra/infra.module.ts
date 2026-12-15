import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Client, Connection } from '@temporalio/client';
import pg from 'pg';
import { createLogger, type Logger } from '@onboarding/shared/node';
import { loadEnv, type ApiEnv } from '../env.js';

export const ENV = Symbol('ENV');
export const LOGGER = Symbol('LOGGER');
export const PG_POOL = Symbol('PG_POOL');
export const TEMPORAL_CONNECTION = Symbol('TEMPORAL_CONNECTION');
export const TEMPORAL_CLIENT = Symbol('TEMPORAL_CLIENT');

@Injectable()
class Shutdown implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}
  async onApplicationShutdown() {
    await this.pool.end();
  }
}

/** Process-wide singletons: env, logger, Postgres pool, lazy Temporal connection. */
@Global()
@Module({
  providers: [
    { provide: ENV, useFactory: (): ApiEnv => loadEnv() },
    { provide: LOGGER, inject: [ENV], useFactory: (env: ApiEnv): Logger => createLogger('api', env.LOG_LEVEL) },
    { provide: PG_POOL, inject: [ENV], useFactory: (env: ApiEnv) => new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 }) },
    {
      // connectLazy: never blocks or crashes startup if Temporal is still booting; /health reports it.
      provide: TEMPORAL_CONNECTION,
      inject: [ENV],
      useFactory: (env: ApiEnv) => Connection.lazy({ address: env.TEMPORAL_ADDRESS }),
    },
    {
      provide: TEMPORAL_CLIENT,
      inject: [ENV, TEMPORAL_CONNECTION],
      useFactory: (env: ApiEnv, connection: Connection) => new Client({ connection, namespace: env.TEMPORAL_NAMESPACE }),
    },
    Shutdown,
  ],
  exports: [ENV, LOGGER, PG_POOL, TEMPORAL_CONNECTION, TEMPORAL_CLIENT],
})
export class InfraModule {}
