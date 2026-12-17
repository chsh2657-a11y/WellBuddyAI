import { Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { UuidParam, ZodBody, ZodQuery, ZodResponse } from '../common/zod.js';
import { NotificationsService } from './notifications.service.js';

const NotificationSchema = z.object({
  id: z.uuid(),
  kind: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  link: z.string().nullable(),
  read: z.boolean(),
  createdAt: z.string(),
});
const UnreadSchema = z.object({ unread: z.number().int() });
const SubscriptionSchema = z.object({
  endpoint: z.url().max(1000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});

/** 내 알림(P5-07): 회사를 고른 로그인 사용자면 누구나 */
@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ZodResponse(z.array(NotificationSchema), { description: '최근 알림 50개' })
  list(@ZodQuery(z.object({ unread: z.stringbool().optional() })) query: { unread?: boolean }) {
    return this.notifications.list(query.unread ?? false);
  }

  @Get('unread-count')
  @ZodResponse(UnreadSchema)
  unread() {
    return this.notifications.unreadCount();
  }

  @Post(':id/read')
  @HttpCode(200)
  @ZodResponse(UnreadSchema)
  read(@UuidParam('id') id: string) {
    return this.notifications.markRead(id);
  }

  @Post('read-all')
  @HttpCode(200)
  @ZodResponse(UnreadSchema)
  readAll() {
    return this.notifications.markAllRead();
  }

  @Get('push-key')
  @ZodResponse(z.object({ publicKey: z.string().nullable() }), {
    description: '웹 푸시 공개키(설정이 없으면 null)',
  })
  pushKey() {
    return this.notifications.pushKey();
  }

  @Post('push-subscriptions')
  @ZodResponse(z.object({ subscribed: z.boolean() }), { status: 201 })
  subscribe(
    @ZodBody(SubscriptionSchema) body: z.infer<typeof SubscriptionSchema>,
    @Req() req: Request,
  ) {
    return this.notifications.subscribe(body, req.headers['user-agent']);
  }

  @Post('push-subscriptions/remove')
  @HttpCode(200)
  @ZodResponse(z.object({ subscribed: z.boolean() }))
  unsubscribe(@ZodBody(z.object({ endpoint: z.url().max(1000) })) body: { endpoint: string }) {
    return this.notifications.unsubscribe(body.endpoint);
  }
}
