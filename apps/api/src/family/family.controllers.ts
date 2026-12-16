import {
  BadRequestException, Body, Controller, Get, Header, Headers, HttpCode, Inject, NotFoundException, Param, Post, Redirect, UseGuards,
} from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { z } from 'zod';
import type { ApiEnv } from '../env.js';
import { ENV } from '../infra/infra.module.js';
import { FamilyService } from './family.service.js';
import { IntakeService } from './intake.service.js';
import { StudyService } from './study.service.js';

const RegisterBody = z.object({ installToken: z.string(), deviceId: z.string().min(8).max(100) });
const AnswerBody = z.object({ questionId: z.string().max(100), value: z.union([z.string(), z.array(z.string()).max(100)]) });

const bearer = (authorization?: string) => authorization?.replace(/^Bearer\s+/i, '');

/** Parent form. Public: the token is the only credential, and every route is rate limited by IP. */
@Controller('public/forms')
@UseGuards(ThrottlerGuard)
export class FormsController {
  constructor(@Inject(FamilyService) private readonly family: FamilyService) {}

  @Get(':token')
  @Header('Cache-Control', 'no-store')
  open(@Param('token') token: string) {
    return this.family.openForm(token);
  }

  @Post(':token')
  @HttpCode(200)
  submit(@Param('token') token: string, @Body() body: unknown) {
    return this.family.submitForm(token, body);
  }
}

/** Tracked app link, reached as /d/{token} on the public site. */
@Controller('d')
@UseGuards(ThrottlerGuard)
export class DownloadController {
  constructor(
    @Inject(FamilyService) private readonly family: FamilyService,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

  @Get(':token')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Redirect()
  async download(@Param('token') token: string) {
    try {
      const { installToken } = await this.family.download(token);
      // In the fragment, so the token stays out of server logs and Referer headers.
      return { url: `${this.env.WEB_ORIGIN}/app#install=${installToken}`, statusCode: 302 };
    } catch (err) {
      if (err instanceof NotFoundException) return { url: `${this.env.WEB_ORIGIN}/link-expired`, statusCode: 302 };
      throw err;
    }
  }
}

/** Endpoints the student app calls. */
@Controller('app')
@UseGuards(ThrottlerGuard)
export class StudentAppController {
  constructor(@Inject(FamilyService) private readonly family: FamilyService) {}

  @Post('register')
  @HttpCode(200)
  register(@Body() body: unknown) {
    const parsed = RegisterBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.family.registerDevice(parsed.data.installToken, parsed.data.deviceId);
  }

  @Post('login')
  @HttpCode(200)
  login(@Headers('authorization') authorization?: string) {
    return this.family.login(bearer(authorization));
  }
}

/** The adaptive questions. Needs a logged-in device, so no IP limit: a whole class may share one connection. */
@Controller('app/intake')
export class IntakeController {
  constructor(@Inject(IntakeService) private readonly intake: IntakeService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  open(@Headers('authorization') authorization?: string) {
    return this.intake.open(bearer(authorization));
  }

  @Post('answers')
  @HttpCode(200)
  answer(@Body() body: unknown, @Headers('authorization') authorization?: string) {
    const parsed = AnswerBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.intake.answer(bearer(authorization), parsed.data.questionId, parsed.data.value);
  }
}

/** The Log study button. */
@Controller('app/study-log')
export class StudyController {
  constructor(@Inject(StudyService) private readonly study: StudyService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  today(@Headers('authorization') authorization?: string) {
    return this.study.today(bearer(authorization));
  }

  @Post()
  @HttpCode(200)
  log(@Headers('authorization') authorization?: string) {
    return this.study.log(bearer(authorization));
  }
}
