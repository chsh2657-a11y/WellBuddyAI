import type { NestExpressApplication } from '@nestjs/platform-express';
import { truncateAll } from '@wellbuddy/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Agent, createTestApp, inviteAndJoin, ownerWithCompany } from './helpers.js';

/** 1×1 PNG */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** P3-16 인쇄양식 설정: 로고·직인·입금계좌·안내문·열 표시 */
describe('인쇄양식 설정(P3-16)', () => {
  let app: NestExpressApplication;
  let owner: Agent;
  let accountant: Agent;
  let other: Agent;

  const upload = async (agent: Agent, file: Buffer, name: string) =>
    (await agent.post('/api/files').attach('file', file, name).expect(201)).body.id as string;

  beforeAll(async () => {
    await truncateAll();
    app = await createTestApp();
    ({ agent: owner } = await ownerWithCompany(app, 'owner@print.local', '인쇄상사'));
    accountant = await inviteAndJoin(app, owner, 'acc@print.local', 'accountant');
    ({ agent: other } = await ownerWithCompany(app, 'other@print.local', '다른회사'));
  });

  afterAll(async () => {
    await app.close();
  });

  it('저장하지 않으면 기본값(모든 열 표시, 서명란 표시)', async () => {
    expect((await owner.get('/api/settings/print').expect(200)).body).toEqual({
      logoFileId: null,
      sealFileId: null,
      bankInfo: '',
      footerNote: '',
      quoteNote: '',
      columns: { spec: true, unitPrice: true, vat: true },
      showReceiverSign: true,
    });
  });

  it('로고·직인 이미지와 안내문·열 표시를 저장하고, 영업 권한만 있어도 읽는다', async () => {
    const logo = await upload(owner, PNG, 'logo.png');
    const seal = await upload(owner, PNG, 'seal.png');
    const body = {
      logoFileId: logo,
      sealFileId: seal,
      bankInfo: '국민은행 123-45-6789 예금주 인쇄상사',
      footerNote: '항상 감사드립니다.',
      quoteNote: '견적 유효기간: 발행일로부터 30일',
      columns: { spec: false, unitPrice: true, vat: true },
      showReceiverSign: false,
    };
    expect((await owner.put('/api/settings/print').send(body).expect(200)).body).toEqual(body);
    expect((await accountant.get('/api/settings/print').expect(200)).body).toEqual(body);
    // 경리는 회사정보 설정을 읽기만 할 수 있어 저장하지 못한다
    await accountant.put('/api/settings/print').send(body).expect(403);
    // 다른 회사는 자기 기본값을 본다
    expect((await other.get('/api/settings/print').expect(200)).body.logoFileId).toBeNull();
  });

  it('이미지가 아닌 파일, 없는 파일, 다른 회사 파일은 로고로 쓸 수 없다', async () => {
    const csv = await upload(owner, Buffer.from('a,b\n1,2\n'), 'list.csv');
    const theirs = await upload(other, PNG, 'their-logo.png');
    for (const id of [csv, theirs, '00000000-0000-4000-8000-000000000000']) {
      const res = await owner.put('/api/settings/print').send({ logoFileId: id }).expect(400);
      expect(res.body).toMatchObject({ code: 'PRINT_IMAGE_INVALID' });
    }
    // 실패한 저장은 이전 설정을 바꾸지 않는다
    expect((await owner.get('/api/settings/print').expect(200)).body.bankInfo).toBe(
      '국민은행 123-45-6789 예금주 인쇄상사',
    );
  });
});
