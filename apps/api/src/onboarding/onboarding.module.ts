import { Module } from '@nestjs/common';
import { AdminController } from '../admin/admin.controller.js';
import { AdminGuard } from '../admin/admin.guard.js';
import { WebhooksController } from '../webhooks/webhooks.controller.js';
import { WebhooksService } from '../webhooks/webhooks.service.js';
import { OnboardingService } from './onboarding.service.js';

@Module({
  controllers: [WebhooksController, AdminController],
  providers: [OnboardingService, WebhooksService, AdminGuard],
  exports: [OnboardingService],
})
export class OnboardingModule {}
