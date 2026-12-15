import { timingSafeEqual } from 'node:crypto';
import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { ENV } from '../infra/infra.module.js';
import type { ApiEnv } from '../env.js';

/** v1 admin auth: one shared token in `x-admin-token` or `Authorization: Bearer` (DESIGN s9). */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(ENV) private readonly env: ApiEnv) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    const provided = (req.headers['x-admin-token'] as string | undefined) ?? bearer;
    const a = Buffer.from(provided ?? '');
    const b = Buffer.from(this.env.ADMIN_TOKEN);
    if (!provided || a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('admin token required');
    }
    return true;
  }
}
