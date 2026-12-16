import { Module } from '@nestjs/common';
import { AdminController } from '../admin/admin.controller.js';
import { AdminGuard } from '../admin/admin.guard.js';
import { SessionEventsController } from '../webhooks/session-events.controller.js';
import { WebhooksController } from '../webhooks/webhooks.controller.js';
import { WebhooksService } from '../webhooks/webhooks.service.js';
import { OnboardingService } from './onboarding.service.js';

@Module({
  controllers: [WebhooksController, SessionEventsController, AdminController],
  providers: [OnboardingService, WebhooksService, AdminGuard],
  exports: [OnboardingService, WebhooksService],
})
export class OnboardingModule {}
