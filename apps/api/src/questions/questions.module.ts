import { Module } from '@nestjs/common';
import { AdminGuard } from '../admin/admin.guard.js';
import { QuestionsController } from './questions.controller.js';
import { QuestionsService } from './questions.service.js';

@Module({ controllers: [QuestionsController], providers: [QuestionsService, AdminGuard], exports: [QuestionsService] })
export class QuestionsModule {}
