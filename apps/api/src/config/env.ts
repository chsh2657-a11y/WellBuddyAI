import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL 이 필요합니다'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET 은 32자 이상이어야 합니다'),
  FIELD_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, {
    message: 'FIELD_ENCRYPTION_KEY 는 32바이트 키의 base64 문자열이어야 합니다',
  }),
  /** 키 교체 후에도 예전 암호문을 읽기 위한 이전 키 목록: "k0:base64,k00:base64" */
  FIELD_ENCRYPTION_PREVIOUS_KEYS: z.string().default(''),
  FIELD_ENCRYPTION_KEY_ID: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .default('k1'),
  WEB_ORIGIN: z.string().default('http://localhost:3000'),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('./storage'),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('ap-northeast-2'),
  S3_BUCKET: z.string().default('wellbuddy'),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: z.string().default('WellBuddy <no-reply@wellbuddy.local>'),
  /** 웹 푸시(VAPID). 비우면 푸시는 보내지 않는다(앱 안 알림·메일은 그대로) */
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default('mailto:no-reply@wellbuddy.local'),
  /** true 이면 작업 큐를 거치지 않고 요청 안에서 바로 실행(테스트·워커 없는 개발 환경) */
  QUEUE_INLINE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /**
   * E2E 전용: 보낸 메일(outbox)을 읽는 /api/_test/mails 를 연다. 운영에서는 절대 켜지 않는다
   * (SMTP 를 설정하면 outbox 에 쌓이지 않으므로 함께 쓸 수 없다).
   */
  E2E_TEST_HOOKS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** 가입·로그인 요청 제한: IP 하나가 1분에 보낼 수 있는 횟수(E2E 를 한꺼번에 돌릴 때만 크게 둔다) */
  AUTH_RATE_LIMIT: z.coerce.number().int().positive().default(20),
});

export type Env = z.infer<typeof EnvSchema>;

export interface AppConfig {
  env: Env['NODE_ENV'];
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  fieldEncryption: { key: Buffer; keyId: string; previousKeys: Record<string, Buffer> };
  webOrigin: string;
  storage: {
    driver: Env['STORAGE_DRIVER'];
    localDir: string;
    s3: {
      endpoint?: string;
      region: string;
      bucket: string;
      accessKey?: string;
      secretKey?: string;
    };
  };
  mail: { host?: string; port: number; user?: string; pass?: string; from: string };
  push: { publicKey?: string; privateKey?: string; subject: string };
  queue: { inline: boolean };
  /** E2E 전용 훅(/api/_test/*) */
  testHooks: boolean;
}

export const APP_CONFIG = Symbol('APP_CONFIG');

/**
 * 가입·로그인 요청 제한(@Throttle 은 데코레이터라 설정 객체를 받지 못해 요청마다 환경변수를 읽는다).
 * 값은 앱을 띄울 때 loadConfig 가 이미 검증했다.
 */
export function authRateLimit(source: NodeJS.ProcessEnv = process.env): number {
  return EnvSchema.shape.AUTH_RATE_LIMIT.parse(source.AUTH_RATE_LIMIT);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/** 저장소 루트의 .env 를 (있으면) 읽고, 환경변수를 검증해 설정 객체로 바꾼다. */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const envFile = path.join(repoRoot, '.env');
  if (source === process.env && process.env.NODE_ENV !== 'test' && existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }

  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`환경변수 설정이 올바르지 않습니다:\n${lines.join('\n')}`);
  }
  const e = parsed.data;
  return {
    env: e.NODE_ENV,
    port: e.API_PORT,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    jwtSecret: e.JWT_SECRET,
    fieldEncryption: {
      key: Buffer.from(e.FIELD_ENCRYPTION_KEY, 'base64'),
      keyId: e.FIELD_ENCRYPTION_KEY_ID,
      previousKeys: parsePreviousKeys(e.FIELD_ENCRYPTION_PREVIOUS_KEYS),
    },
    webOrigin: e.WEB_ORIGIN,
    storage: {
      driver: e.STORAGE_DRIVER,
      localDir: path.resolve(repoRoot, e.STORAGE_LOCAL_DIR),
      s3: {
        endpoint: e.S3_ENDPOINT,
        region: e.S3_REGION,
        bucket: e.S3_BUCKET,
        accessKey: e.S3_ACCESS_KEY,
        secretKey: e.S3_SECRET_KEY,
      },
    },
    mail: {
      host: e.SMTP_HOST || undefined,
      port: e.SMTP_PORT,
      user: e.SMTP_USER || undefined,
      pass: e.SMTP_PASS || undefined,
      from: e.MAIL_FROM,
    },
    push: {
      publicKey: e.VAPID_PUBLIC_KEY || undefined,
      privateKey: e.VAPID_PRIVATE_KEY || undefined,
      subject: e.VAPID_SUBJECT,
    },
    queue: { inline: e.QUEUE_INLINE },
    testHooks: e.E2E_TEST_HOOKS && e.NODE_ENV !== 'production',
  };
}

function parsePreviousKeys(value: string): Record<string, Buffer> {
  const keys: Record<string, Buffer> = {};
  for (const entry of value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)) {
    const [id, key] = entry.split(':');
    if (!id || !key) throw new Error('FIELD_ENCRYPTION_PREVIOUS_KEYS 형식: "keyId:base64,..."');
    keys[id] = Buffer.from(key, 'base64');
  }
  return keys;
}
