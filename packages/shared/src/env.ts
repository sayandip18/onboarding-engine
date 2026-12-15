import { z } from 'zod';

/** Env vars common to every Node process (api, worker, db tools). */
export const baseEnvShape = {
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().url().default('postgres://onboarding:onboarding@localhost:5433/onboarding'),
  TEMPORAL_ADDRESS: z.string().default('localhost:7233'),
  TEMPORAL_NAMESPACE: z.string().default('default'),
  TEMPORAL_TASK_QUEUE: z.string().default('onboarding'),
  /** Shared admin token (v1 auth, DESIGN s9). */
  ADMIN_TOKEN: z.string().min(8).default('dev-admin-token'),
  /** Enables the clock-warp broadcast. Must be false in production (DESIGN s4.3). */
  CLOCK_WARP_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
} as const;

/** Parses env with a zod schema and throws one readable error listing every problem. */
export function parseEnv<S extends z.ZodType>(schema: S, source: Record<string, string | undefined>): z.infer<S> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  return result.data;
}
