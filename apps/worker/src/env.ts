import { z } from 'zod';
import { baseEnvShape, parseEnv } from '@onboarding/shared/node';

const schema = z.object({ ...baseEnvShape });
export type WorkerEnv = z.infer<typeof schema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): WorkerEnv {
  return parseEnv(schema, source);
}
