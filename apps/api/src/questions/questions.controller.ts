import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, ParseIntPipe, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { validateQuestionSet } from '@onboarding/shared';
import { AdminGuard } from '../admin/admin.guard.js';
import { QuestionsService } from './questions.service.js';

const Value = z.union([z.string(), z.array(z.string())]);
const PublishBody = z.object({ set: z.unknown(), baseVersion: z.number().int().positive() });
const SimulateBody = z.object({
  set: z.unknown(),
  answers: z.array(z.object({ questionId: z.string(), value: Value, tags: z.array(z.string()).optional() })).max(200).default([]),
  step: z.object({ questionId: z.string(), value: Value }).optional(),
});

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const p = schema.safeParse(body);
  if (!p.success) throw new BadRequestException(p.error.issues);
  return p.data;
}

@Controller('admin/question-sets')
@UseGuards(AdminGuard)
export class QuestionsController {
  constructor(@Inject(QuestionsService) private readonly questions: QuestionsService) {}

  @Get()
  list() {
    return this.questions.list();
  }

  @Get(':version')
  get(@Param('version', ParseIntPipe) version: number) {
    return this.questions.get(version);
  }

  @Post('validate')
  @HttpCode(200)
  validate(@Body() body: { set?: unknown } | undefined) {
    return { issues: validateQuestionSet(body?.set) };
  }

  @Post('simulate')
  @HttpCode(200)
  simulate(@Body() body: unknown) {
    const b = parse(SimulateBody, body);
    return this.questions.simulate(b.set, b.answers, b.step);
  }

  @Post('publish')
  @HttpCode(200)
  publish(@Body() body: unknown) {
    const b = parse(PublishBody, body);
    return this.questions.publish(b.set, b.baseVersion);
  }
}
