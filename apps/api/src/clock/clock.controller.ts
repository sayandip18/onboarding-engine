import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AdminGuard } from '../admin/admin.guard.js';
import { ClockService } from './clock.service.js';

const Advance = z.object({ hours: z.number().positive().max(24 * 365) });
const SetTime = z.object({ time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM') });

@Controller('admin/clock')
@UseGuards(AdminGuard)
export class ClockController {
  constructor(@Inject(ClockService) private readonly clock: ClockService) {}

  @Get()
  get() {
    return this.clock.get();
  }

  /** "Advance by N hours". */
  @Post('advance')
  @HttpCode(200)
  advance(@Body() body: unknown) {
    const p = Advance.safeParse(body);
    if (!p.success) throw new BadRequestException(p.error.issues);
    return this.clock.advance(p.data.hours);
  }

  /** "Set time to HH:MM IST" (next occurrence). */
  @Post('set')
  @HttpCode(200)
  set(@Body() body: unknown) {
    const p = SetTime.safeParse(body);
    if (!p.success) throw new BadRequestException(p.error.issues);
    return this.clock.setTime(p.data.time);
  }

  @Post('reset')
  @HttpCode(200)
  reset() {
    return this.clock.reset();
  }
}
