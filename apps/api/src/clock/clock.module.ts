import { Module } from '@nestjs/common';
import { AdminGuard } from '../admin/admin.guard.js';
import { ClockController } from './clock.controller.js';
import { ClockService } from './clock.service.js';

@Module({ controllers: [ClockController], providers: [ClockService, AdminGuard], exports: [ClockService] })
export class ClockModule {}
