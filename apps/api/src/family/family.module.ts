import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import type { ApiEnv } from '../env.js';
import { ENV } from '../infra/infra.module.js';
import { OnboardingModule } from '../onboarding/onboarding.module.js';
import { DownloadController, FormsController, StudentAppController } from './family.controllers.js';
import { FamilyEventsService } from './family-events.service.js';
import { FamilyService } from './family.service.js';

@Module({
  imports: [
    OnboardingModule,
    // Counts per IP and route, in memory: with several API instances this needs a shared store.
    ThrottlerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: ApiEnv) => [{ ttl: 60_000, limit: env.PUBLIC_RATE_LIMIT_PER_MINUTE }],
    }),
  ],
  controllers: [FormsController, DownloadController, StudentAppController],
  providers: [FamilyService, FamilyEventsService],
})
export class FamilyModule {}
