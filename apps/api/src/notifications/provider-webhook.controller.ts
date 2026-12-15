import { timingSafeEqual } from 'node:crypto';
import { BadRequestException, Body, Controller, Headers, HttpCode, Inject, NotFoundException, Param, Post, UnauthorizedException } from '@nestjs/common';
import { z } from 'zod';
import { DELIVERY_RECEIPT_STATUSES } from '@onboarding/shared';
import { ENV } from '../infra/infra.module.js';
import type { ApiEnv } from '../env.js';
import { DeliveryService } from './delivery.service.js';

const Receipt = z.object({
  providerMessageId: z.string().min(1),
  status: z.enum(DELIVERY_RECEIPT_STATUSES),
  errorCode: z.string().optional(),
});

/** POST /webhooks/provider/:name moves outbox rows from sent to delivered or failed. */
@Controller('webhooks/provider')
export class ProviderWebhookController {
  constructor(
    @Inject(DeliveryService) private readonly delivery: DeliveryService,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

  @Post(':name')
  @HttpCode(200)
  async receipt(@Param('name') name: string, @Headers('x-provider-secret') secret: string | undefined, @Body() body: unknown) {
    if (name !== 'mock') throw new NotFoundException(`unknown provider "${name}"`);
    const a = Buffer.from(secret ?? '');
    const b = Buffer.from(this.env.PROVIDER_WEBHOOK_SECRET);
    if (!secret || a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('invalid provider secret');
    const parsed = Receipt.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const outcome = await this.delivery.applyReceipt(parsed.data.providerMessageId, parsed.data.status, parsed.data.errorCode);
    return { status: outcome };
  }
}
