import { NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.js';
import { loadEnv } from './env.js';
import { createLogger } from '@onboarding/shared/node';

async function bootstrap() {
  const env = loadEnv();
  const log = createLogger('api', env.LOG_LEVEL);
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
    // Raw body is needed for Razorpay HMAC verification in Phase 1.
    rawBody: true,
  });
  app.setGlobalPrefix('api');
  // Dev: the Vite proxy makes requests same-origin; CORS covers direct calls / production.
  app.enableCors({ origin: env.WEB_ORIGIN });
  app.enableShutdownHooks();
  await app.listen(env.PORT, '0.0.0.0');
  log.info({ port: env.PORT }, 'api listening');
}
await bootstrap();
