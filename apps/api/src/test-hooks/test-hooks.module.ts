import { Controller, Get, Module } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { z } from 'zod';
import { Public } from '../auth/decorators.js';
import { ZodQuery } from '../common/zod.js';
import { MailService } from '../mail/mail.service.js';

/**
 * E2E 전용 훅: 브라우저 테스트가 초대·알림 메일 내용을 읽는다.
 * E2E_TEST_HOOKS=true 이고 운영이 아닐 때만 모듈을 붙인다(OpenAPI 에도 나오지 않는다).
 */
@ApiExcludeController()
@Controller('_test')
class TestHooksController {
  constructor(private readonly mail: MailService) {}

  @Public()
  @Get('mails')
  mails(@ZodQuery(z.object({ to: z.string().optional() })) query: { to?: string }) {
    return this.mail.outbox
      .filter((m) => !query.to || m.to.toLowerCase() === query.to.toLowerCase())
      .map((m) => ({ to: m.to, subject: m.subject, text: m.text }));
  }
}

@Module({ controllers: [TestHooksController] })
export class TestHooksModule {}
