import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import type { ApiEnv } from '../env.js';
import { ENV } from '../infra/infra.module.js';
import { OnboardingModule } from '../onboarding/onboarding.module.js';
import { QuestionsModule } from '../questions/questions.module.js';
import { DownloadController, FormsController, IntakeController, StudentAppController, StudyController } from './family.controllers.js';
import { FamilyEventsService } from './family-events.service.js';
import { FamilyService } from './family.service.js';
import { IntakeService } from './intake.service.js';
import { StudyService } from './study.service.js';

@Module({
  imports: [
    OnboardingModule,
    QuestionsModule,
    // Counts per IP and route, in memory: with several API instances this needs a shared store.
    ThrottlerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: ApiEnv) => [{ ttl: 60_000, limit: env.PUBLIC_RATE_LIMIT_PER_MINUTE }],
    }),
  ],
  controllers: [FormsController, DownloadController, StudentAppController, IntakeController, StudyController],
  providers: [FamilyService, FamilyEventsService, IntakeService, StudyService],
})
export class FamilyModule {}
