import { z } from 'zod';
import { baseEnvShape, parseEnv } from '@onboarding/shared/node';

const schema = z.object({
  ...baseEnvShape,
  PORT: z.coerce.number().int().positive().default(3000),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(8).default('dev-razorpay-secret'),
  PROVIDER_WEBHOOK_SECRET: z.string().min(8).default('dev-provider-secret'),
  /** Mock providers send delivery receipts back through the real webhook (DESIGN s4.2). */
  MOCK_RECEIPTS_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});
export type ApiEnv = z.infer<typeof schema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): ApiEnv {
  return parseEnv(schema, source);
}
