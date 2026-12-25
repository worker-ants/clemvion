import * as smtpHostGuard from '../send-email/smtp-host-guard';
import {
  type FakeSmtpScript,
  type FakeSmtpServer,
  fakeSmtpCredentials,
  startFakeSmtpServer,
} from './__test-utils__/fake-smtp-server';
import {
  type SmtpCredentials,
  type SmtpSendResult,
  SmtpTransportPool,
} from './email-transport';
import { classifySmtpFailure } from './smtp-failure';

const MAIL = {
  to: ['customer@example.com'],
  subject: '안내',
  text: '본문',
};

describe('SmtpTransportPool', () => {
  const savedFlag = process.env.ALLOW_PRIVATE_HOST_TARGETS;
  let server: FakeSmtpServer | undefined;
  let pool: SmtpTransportPool;

  beforeEach(() => {
    process.env.ALLOW_PRIVATE_HOST_TARGETS = 'true';
    pool = new SmtpTransportPool();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    pool.close();
    await server?.close();
    server = undefined;
    if (savedFlag === undefined) delete process.env.ALLOW_PRIVATE_HOST_TARGETS;
    else process.env.ALLOW_PRIVATE_HOST_TARGETS = savedFlag;
  });

  async function sendTo(script: FakeSmtpScript): Promise<SmtpSendResult> {
    server = await startFakeSmtpServer(script);
    return pool.send(
      'mail1',
      fakeSmtpCredentials(server) as unknown as SmtpCredentials,
      MAIL,
    );
  }

  it.each<[string, FakeSmtpScript, boolean]>([
    ['인사말 거절', { greeting: { say: '554 no' } }, false],
    [
      '받는 주소 거절',
      {
        onCommand: (line) =>
          line.startsWith('RCPT') ? { say: '550 no' } : undefined,
      },
      false,
    ],
    ['본문 뒤 끊김', { onMessage: () => 'close' }, true],
    ['본문 뒤 거절', { onMessage: () => ({ say: '554 no' }) }, true],
  ])(
    '%s 이면 내용을 읽기 시작했는지를 함께 돌려준다',
    async (_label, script, contentStarted) => {
      expect(await sendTo(script)).toMatchObject({ ok: false, contentStarted });
    },
  );

  it('소켓을 여는 훅이 돌려준 오류는 필드가 없어도 나가지 않은 것으로 본다', async () => {
    // 훅의 연결 시한 오류에는 nodemailer 의 `timeoutType` 이 없다.
    const timeout = Object.assign(new Error('Connection timeout'), {
      code: 'ETIMEDOUT',
    });
    jest
      .spyOn(smtpHostGuard, 'guardedSmtpGetSocket')
      .mockReturnValue((_options, callback) => callback(timeout));
    const result = await sendTo({});
    if (result.ok) throw new Error('보내지 말아야 한다');

    expect(server?.connections()).toBe(0);
    expect(classifySmtpFailure(result.error, result.contentStarted)).toEqual({
      requestSent: false,
    });
  });

  it('invalidate 는 그 통합의 연결만 닫는다', async () => {
    server = await startFakeSmtpServer();
    const credentials = fakeSmtpCredentials(
      server,
    ) as unknown as SmtpCredentials;
    await pool.send('mail1', credentials, MAIL);
    await pool.send('mail2', credentials, MAIL);
    pool.invalidate('mail1');
    await pool.send('mail1', credentials, MAIL);
    await pool.send('mail2', credentials, MAIL);
    expect(server.connections()).toBe(3);
  });
});
