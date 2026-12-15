import { Module } from '@nestjs/common';
import { OnboardingModule } from '../onboarding/onboarding.module.js';
import { DeliveryService } from './delivery.service.js';
import { MockReceiptsService } from './mock-receipts.service.js';
import { NotificationsAdminController } from './notifications-admin.controller.js';
import { ProviderWebhookController } from './provider-webhook.controller.js';
import { AdminGuard } from '../admin/admin.guard.js';

@Module({
  imports: [OnboardingModule],
  controllers: [ProviderWebhookController, NotificationsAdminController],
  providers: [DeliveryService, MockReceiptsService, AdminGuard],
})
export class NotificationsModule {}
