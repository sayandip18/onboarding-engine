import { Module } from '@nestjs/common';
import { AdminGuard } from '../admin/admin.guard.js';
import { OnboardingModule } from '../onboarding/onboarding.module.js';
import { AttentionController } from './attention.controller.js';
import { ConfigController } from './config.controller.js';
import { DemoController } from './demo.controller.js';
import { StudentsController } from './students.controller.js';

/** Admin pages for running the show: pipeline, student detail, needs attention, config and demo controls. */
@Module({
  imports: [OnboardingModule],
  controllers: [StudentsController, AttentionController, ConfigController, DemoController],
  providers: [AdminGuard],
})
export class OpsModule {}
