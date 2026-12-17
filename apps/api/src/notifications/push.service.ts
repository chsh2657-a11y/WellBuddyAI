import { Inject, Injectable, Logger } from '@nestjs/common';
import webpush from 'web-push';
import { APP_CONFIG, type AppConfig } from '../config/env.js';

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushPayload {
  title: string;
  body?: string | null;
  link?: string | null;
}

/**
 * 웹 푸시(VAPID). 키가 없으면 보내지 않는다. 테스트 환경은 실제로 보내지 않고 outbox 에 쌓는다.
 * 만료된 구독(404·410)은 지울 수 있도록 결과로 알려 준다.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger('Push');
  readonly outbox: (PushPayload & { endpoint: string })[] = [];

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get publicKey(): string | null {
    return this.config.push.publicKey && this.config.push.privateKey
      ? this.config.push.publicKey
      : null;
  }

  /** 보내고 만료된 구독이면 'gone' */
  async send(target: PushTarget, payload: PushPayload): Promise<'sent' | 'gone' | 'skipped'> {
    const { publicKey, privateKey, subject } = this.config.push;
    if (!publicKey || !privateKey) return 'skipped';
    if (this.config.env === 'test') {
      this.outbox.push({ ...payload, endpoint: target.endpoint });
      return 'sent';
    }
    try {
      await webpush.sendNotification(
        { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
        JSON.stringify(payload),
        { vapidDetails: { subject, publicKey, privateKey }, TTL: 60 * 60 * 24 },
      );
      return 'sent';
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) return 'gone';
      this.logger.warn(`푸시 실패(${status ?? '?'}): ${(e as Error).message}`);
      return 'skipped';
    }
  }
}
