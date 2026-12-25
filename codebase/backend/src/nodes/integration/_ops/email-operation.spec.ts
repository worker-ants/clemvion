/**
 * 실행 층 이메일 대상([CLE-NODE-INT-COMMON-OPS-MSG]) 단위 테스트.
 *
 * 실제 nodemailer 가 loopback 의 가짜 SMTP 서버와 대화한다. 밖으로 나가는 메일은 없다. Send Email 노드의 출력 · 포트 ·
 * 활동 로그는 `send-email/send-email.handler.spec.ts` 가 고정한다.
 */
import { lookup as connectLookup } from 'node:dns';
import type { LookupAddress } from 'node:dns';
import { lookup as preflightLookup } from 'node:dns/promises';
import { Logger } from '@nestjs/common';
import { SSRF_GUARD_FAILED_CLIENT_MESSAGE } from '../../../common/utils/ssrf/outbound-guard';
import type { Integration } from '../../../modules/integrations/entities/integration.entity';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
  type IntegrationsServiceMock,
} from '../../../modules/integrations/__test-utils__/integrations-service.mock';
import { setEnvForEach } from '../../../shared/testing/env';
import {
  PIN_NODE_EXECUTION_ID,
  PIN_NODE_ID,
  PIN_WORKFLOW_ID,
  rows,
} from '../ops-pin/__test-utils__/ops-pin-fixtures';
import { EMAIL_HOST_BLOCKED_MESSAGE } from '../send-email/smtp-host-guard';
import {
  type FakeSmtpScript,
  type FakeSmtpServer,
  fakeSmtpCredentials,
  startFakeSmtpServer,
} from './__test-utils__/fake-smtp-server';
import { makeEmailIntegration } from './__test-utils__/message-integrations';
import { IntegrationOps } from './integration-ops';
import type {
  EmailOpMessage,
  EmailOpTarget,
  OpContext,
  OpFailure,
  OpResult,
} from './integration-ops.types';

jest.mock('node:dns', () => ({
  ...jest.requireActual('node:dns'),
  lookup: jest.fn(jest.requireActual('node:dns').lookup),
}));
jest.mock('node:dns/promises', () => ({
  ...jest.requireActual('node:dns/promises'),
  lookup: jest.fn(),
}));
const mockedConnectLookup = connectLookup as unknown as jest.Mock;
const mockedPreflightLookup = preflightLookup as unknown as jest.MockedFunction<
  (hostname: string, options: { all: true }) => Promise<LookupAddress[]>
>;

// 가짜 서버가 loopback 에 있다. 사설망 차단을 보는 시험만 이 값을 지운다.
setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: 'true' });

const CTX: OpContext = {
  nodeExecutionId: PIN_NODE_EXECUTION_ID,
  workflowId: PIN_WORKFLOW_ID,
  nodeId: PIN_NODE_ID,
  dryRun: 'off',
};
const SECRET_BODY = 'order 1001 has shipped';

let servers: FakeSmtpServer[] = [];
let openOps: IntegrationOps[] = [];

async function smtp(script: FakeSmtpScript = {}): Promise<FakeSmtpServer> {
  const server = await startFakeSmtpServer(script);
  servers.push(server);
  return server;
}

function makeSubject(): {
  ops: IntegrationOps;
  service: IntegrationsServiceMock;
} {
  const service = makeIntegrationsServiceMock();
  const ops = new IntegrationOps({
    integrationsService: asIntegrationsService(service),
  });
  openOps.push(ops);
  return { ops, service };
}

function emailTarget(message: Partial<EmailOpMessage> = {}): EmailOpTarget {
  return {
    service: 'email',
    message: {
      to: ['a@example.com'],
      subject: 'Shipped',
      text: SECRET_BODY,
      ...message,
    },
  };
}

function send(
  ops: IntegrationOps,
  integration: Integration,
  message: Partial<EmailOpMessage> = {},
  ctx: Partial<OpContext> = {},
): Promise<OpResult> {
  return ops.run(emailTarget(message), { ...CTX, ...ctx }, () =>
    Promise.resolve(integration),
  );
}

function asFailure(result: OpResult): OpFailure {
  if (result.kind !== 'failed') {
    throw new Error(`expected a failure, got ${result.kind}`);
  }
  return result;
}

function timeoutReason(): DOMException {
  return new DOMException('signal timed out', 'TimeoutError');
}

let warn: jest.SpyInstance;

beforeEach(() => {
  warn = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
  mockedPreflightLookup.mockReset();
});

afterEach(async () => {
  for (const ops of openOps) ops.close();
  openOps = [];
  await Promise.all(servers.map((server) => server.close()));
  servers = [];
  jest.restoreAllMocks();
});

describe('이메일 대상 — 보내기 전 단계', () => {
  it('늘 쓰기라 dry-run(writes)에서도 모의로 대신하고 본문을 싣지 않는다', async () => {
    const { ops, service } = makeSubject();
    const acquire = jest.fn();

    const result = await ops.run(
      emailTarget(),
      { ...CTX, dryRun: 'writes' },
      acquire,
    );

    expect(result).toEqual({
      kind: 'mocked',
      wouldHaveCalled: { to: ['a@example.com'], subject: 'Shipped' },
    });
    expect(acquire).not.toHaveBeenCalled();
    expect(rows(service)).toEqual([]);
  });

  it('받는 주소가 없으면 dry-run 이어도 EMAIL_NO_RECIPIENTS 다', async () => {
    const { ops } = makeSubject();
    const result = await ops.run(
      emailTarget({ to: [] }),
      { ...CTX, dryRun: 'all' },
      jest.fn(),
    );

    expect(result).toMatchObject({
      kind: 'failed',
      code: 'EMAIL_NO_RECIPIENTS',
      requestSent: false,
    });
  });

  it('유형이 다른 통합은 보내지 않고 SMTP host 없이 기록한다', async () => {
    const server = await smtp();
    const { ops, service } = makeSubject();
    const result = await send(
      ops,
      makeEmailIntegration(fakeSmtpCredentials(server), {
        serviceType: 'http',
      }),
    );

    expect(asFailure(result)).toMatchObject({
      code: 'INTEGRATION_TYPE_MISMATCH',
      requestSent: false,
    });
    expect(server.connections()).toBe(0);
    expect(rows(service)).toEqual([
      expect.objectContaining({
        status: 'failed',
        api: { method: 'SEND', path: null },
      }),
    ]);
  });

  it('자격 증명이 빠졌으면 INTEGRATION_INCOMPLETE 이고 연결하지 않는다', async () => {
    const server = await smtp();
    const { ops, service } = makeSubject();
    const result = await send(
      ops,
      makeEmailIntegration({ ...fakeSmtpCredentials(server), password: '' }),
    );

    expect(asFailure(result)).toMatchObject({
      code: 'INTEGRATION_INCOMPLETE',
      message: 'SMTP integration is missing fields: password',
      requestSent: false,
    });
    expect(server.connections()).toBe(0);
    expect(rows(service)).toEqual([
      expect.objectContaining({ api: { method: 'SEND', path: '127.0.0.1' } }),
    ]);
  });

  it('사설 주소 host 는 보내기 전 검사가 막는다', async () => {
    delete process.env.ALLOW_PRIVATE_HOST_TARGETS;
    const server = await smtp();
    const { ops } = makeSubject();
    const result = await send(
      ops,
      makeEmailIntegration(fakeSmtpCredentials(server)),
    );

    expect(asFailure(result)).toMatchObject({
      code: 'EMAIL_HOST_BLOCKED',
      message: EMAIL_HOST_BLOCKED_MESSAGE,
      requestSent: false,
    });
    expect(asFailure(result).refused).toBeUndefined();
    expect(server.connections()).toBe(0);
  });

  it('연결할 때 푼 주소가 사설이면 막고 나가지 않은 것으로 본다', async () => {
    delete process.env.ALLOW_PRIVATE_HOST_TARGETS;
    const server = await smtp();
    mockedPreflightLookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ]);
    mockedConnectLookup.mockImplementationOnce((_host, _options, callback) =>
      callback(null, [{ address: '127.0.0.1', family: 4 }]),
    );
    const { ops, service } = makeSubject();
    const result = await send(
      ops,
      makeEmailIntegration({
        ...fakeSmtpCredentials(server),
        host: 'rebind.test',
      }),
    );

    expect(asFailure(result)).toMatchObject({
      code: 'EMAIL_HOST_BLOCKED',
      message: EMAIL_HOST_BLOCKED_MESSAGE,
      requestSent: false,
    });
    expect(server.connections()).toBe(0);
    // 막힌 주소는 서버 경고 로그에만 남는다.
    expect(JSON.stringify(rows(service))).not.toContain('127.0.0.1');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('127.0.0.1'));
  });

  it('보내기 전 검사가 고장 나면 고정 문구이고 나가지 않았다', async () => {
    delete process.env.ALLOW_PRIVATE_HOST_TARGETS;
    // DNS 실패는 가드가 통과시키므로 오류가 아닌 답으로 고장을 만든다.
    mockedPreflightLookup.mockResolvedValue(null as never);
    const { ops } = makeSubject();
    const result = await send(
      ops,
      makeEmailIntegration({
        ...fakeSmtpCredentials({ host: 'mail.example.com', port: 1 }),
      }),
    );

    expect(asFailure(result)).toMatchObject({
      code: 'EMAIL_SEND_FAILED',
      message: SSRF_GUARD_FAILED_CLIENT_MESSAGE,
      requestSent: false,
    });
  });
});

describe('이메일 대상 — 보내기', () => {
  it('통합의 기본 주소로 한 통을 보내고 넘긴 Message-ID 를 쓴다', async () => {
    const server = await smtp();
    const { ops, service } = makeSubject();
    const result = await send(
      ops,
      makeEmailIntegration(fakeSmtpCredentials(server)),
      { messageId: '<key-1@sop.clemvion>' },
    );

    expect(result).toEqual({
      kind: 'response',
      body: {
        messageId: '<key-1@sop.clemvion>',
        accepted: ['a@example.com'],
        rejected: [],
      },
      meta: {},
      durationMs: expect.any(Number),
    });
    expect(server.messages()).toHaveLength(1);
    const [raw] = server.messages();
    expect(raw).toContain('From: Shop <shop@example.com>');
    expect(raw).toContain('To: a@example.com');
    expect(raw).toContain('Message-ID: <key-1@sop.clemvion>');
    expect(raw).toContain('Content-Type: text/plain');
    expect(raw).toContain(SECRET_BODY);
    expect(server.commands()).toContain('MAIL FROM:<shop@example.com>');
    expect(rows(service)).toEqual([
      expect.objectContaining({
        status: 'success',
        api: { method: 'SEND', path: '127.0.0.1' },
      }),
    ]);
    expect(JSON.stringify(rows(service))).not.toContain(SECRET_BODY);
  });

  it('받는 주소 일부만 거절되면 성공이고 거절된 주소를 돌려준다', async () => {
    const server = await smtp({
      onCommand: (line) =>
        line.startsWith('RCPT TO:<gone@')
          ? { say: '550 no such user' }
          : undefined,
    });
    const { ops } = makeSubject();
    const result = await send(
      ops,
      makeEmailIntegration(fakeSmtpCredentials(server)),
      { to: ['a@example.com', 'gone@example.com'] },
    );

    expect(result).toMatchObject({
      kind: 'response',
      body: { accepted: ['a@example.com'], rejected: ['gone@example.com'] },
    });
    expect(server.messages()).toHaveLength(1);
  });

  it('같은 통합이면 연결을 다시 쓰고 자격 증명이 바뀌면 새로 연결한다', async () => {
    const server = await smtp();
    const { ops } = makeSubject();
    const credentials = fakeSmtpCredentials(server);

    await send(ops, makeEmailIntegration(credentials));
    await send(ops, makeEmailIntegration(credentials));
    expect(server.connections()).toBe(1);

    await send(
      ops,
      makeEmailIntegration({ ...credentials, password: 'rotated-test-only' }),
    );
    expect(server.connections()).toBe(2);
    expect(server.messages()).toHaveLength(3);
  });

  it('close 뒤에는 열어 둔 연결이 남지 않는다', async () => {
    const server = await smtp();
    const { ops } = makeSubject();
    await send(ops, makeEmailIntegration(fakeSmtpCredentials(server)));

    ops.close();
    await send(ops, makeEmailIntegration(fakeSmtpCredentials(server)));

    expect(server.connections()).toBe(2);
  });
});

describe('이메일 대상 — 실패 분류', () => {
  const at =
    (verb: string, say: string) =>
    (line: string): { say: string } | undefined =>
      line.toUpperCase().startsWith(verb) ? { say } : undefined;

  it.each<[string, FakeSmtpScript, Partial<OpFailure>]>([
    [
      '로그인 거절',
      { onCommand: at('AUTH', '535 bad credentials') },
      { refused: 'auth' },
    ],
    [
      '로그인 임시 거절',
      { onCommand: at('AUTH', '454 try later') },
      { refused: 'temporary' },
    ],
    [
      '보내는 주소 영구 거절',
      { onCommand: at('MAIL', '550 not allowed') },
      { refused: 'permanent' },
    ],
    [
      '받는 주소 전부 임시 거절',
      { onCommand: at('RCPT', '450 mailbox busy') },
      { refused: 'temporary' },
    ],
    [
      '본문 보내기 전 거절',
      { onCommand: at('DATA', '554 no') },
      { refused: 'permanent' },
    ],
    [
      '본문을 받은 뒤 임시 거절',
      { onMessage: () => ({ say: '451 local error' }) },
      { refused: 'temporary' },
    ],
    [
      '본문을 받은 뒤 영구 거절',
      { onMessage: () => ({ say: '552 too large' }) },
      { refused: 'permanent' },
    ],
  ])('%s 은 나갔고 접수되지 않았다', async (_label, script, expected) => {
    const server = await smtp(script);
    const { ops, service } = makeSubject();
    const result = asFailure(
      await send(ops, makeEmailIntegration(fakeSmtpCredentials(server))),
    );

    expect(result).toMatchObject({
      code: 'EMAIL_SEND_FAILED',
      requestSent: true,
      ...expected,
    });
    // SMTP 응답 코드는 HTTP 상태가 아니다.
    expect(result.status).toBeUndefined();
    expect(rows(service)).toEqual([
      expect.objectContaining({
        status: 'failed',
        error: expect.objectContaining({ code: 'EMAIL_SEND_FAILED' }),
      }),
    ]);
  });

  it('임시 거절과 영구 거절이 섞여 전부 거절되면 임시다', async () => {
    const server = await smtp({
      onCommand: (line) => {
        if (line.startsWith('RCPT TO:<a@')) return { say: '450 busy' };
        if (line.startsWith('RCPT TO:<b@')) return { say: '550 gone' };
        return undefined;
      },
    });
    const { ops } = makeSubject();
    const result = await send(
      ops,
      makeEmailIntegration(fakeSmtpCredentials(server)),
      { to: ['a@example.com', 'b@example.com'] },
    );

    expect(asFailure(result)).toMatchObject({
      requestSent: true,
      refused: 'temporary',
    });
    expect(server.messages()).toHaveLength(0);
  });

  it.each<[string, FakeSmtpScript]>([
    ['인사말 거절', { greeting: { say: '554 no service' } }],
    [
      'EHLO · HELO 거절',
      {
        onCommand: (line) =>
          /^(EHLO|HELO)/.test(line) ? { say: '550 go away' } : undefined,
      },
    ],
  ])('%s 은 나가지 않았다', async (_label, script) => {
    const server = await smtp(script);
    const { ops } = makeSubject();
    const result = asFailure(
      await send(ops, makeEmailIntegration(fakeSmtpCredentials(server))),
    );

    expect(result).toMatchObject({
      code: 'EMAIL_SEND_FAILED',
      requestSent: false,
    });
    expect(result.refused).toBeUndefined();
  });

  it('연결을 거부당하면 나가지 않았다', async () => {
    const server = await smtp();
    const credentials = fakeSmtpCredentials(server);
    await server.close();
    const { ops } = makeSubject();

    expect(
      asFailure(await send(ops, makeEmailIntegration(credentials))),
    ).toMatchObject({ code: 'EMAIL_SEND_FAILED', requestSent: false });
  });

  it('본문을 받은 뒤 답 없이 끊기면 결과를 모르고 다시 보내지 않는다', async () => {
    const server = await smtp({ onMessage: () => 'close' });
    const { ops } = makeSubject();
    const result = asFailure(
      await send(ops, makeEmailIntegration(fakeSmtpCredentials(server))),
    );

    expect(result).toMatchObject({
      code: 'EMAIL_SEND_FAILED',
      requestSent: true,
    });
    expect(result.refused).toBeUndefined();
    expect(server.messages()).toHaveLength(1);
    expect(server.connections()).toBe(1);
  });

  it('다시 쓰던 연결이 본문 뒤에 끊겨도 다시 보내지 않는다', async () => {
    let received = 0;
    const server = await smtp({
      onMessage: () => (++received === 2 ? 'close' : { say: '250 queued' }),
    });
    const { ops } = makeSubject();
    const integration = makeEmailIntegration(fakeSmtpCredentials(server));
    await send(ops, integration);
    const second = asFailure(await send(ops, integration));

    expect(second).toMatchObject({ requestSent: true });
    expect(second.refused).toBeUndefined();
    expect(server.messages()).toHaveLength(2);
    expect(server.connections()).toBe(1);
  });
});

describe('이메일 대상 — 시한과 취소', () => {
  it('보내기 전에 시한이 지났으면 연결하지 않고 행도 남기지 않는다', async () => {
    const server = await smtp();
    const { ops, service } = makeSubject();
    const caller = new AbortController();
    caller.abort(timeoutReason());
    const result = await send(
      ops,
      makeEmailIntegration(fakeSmtpCredentials(server)),
      {},
      { signal: caller.signal },
    );

    expect(asFailure(result)).toMatchObject({
      code: 'EMAIL_SEND_FAILED',
      message: 'Email call stopped by the caller deadline',
      requestSent: false,
      timedOut: true,
    });
    expect(server.connections()).toBe(0);
    expect(rows(service)).toEqual([]);
  });

  it('보낸 뒤 시한이 지나면 결과를 모르고 다시 보내지 않으며 다른 전송은 이어진다', async () => {
    const caller = new AbortController();
    let received = 0;
    const server = await smtp({
      onMessage: () => {
        received += 1;
        if (received > 1) return { say: '250 queued' };
        setImmediate(() => caller.abort(timeoutReason()));
        return 'silent';
      },
    });
    const { ops, service } = makeSubject();
    const integration = makeEmailIntegration(fakeSmtpCredentials(server));
    const stopped = asFailure(
      await send(ops, integration, {}, { signal: caller.signal }),
    );

    expect(stopped).toMatchObject({
      code: 'EMAIL_SEND_FAILED',
      requestSent: true,
      timedOut: true,
    });
    expect(stopped.refused).toBeUndefined();
    expect(server.messages()).toHaveLength(1);
    expect(rows(service)).toHaveLength(1);

    await expect(send(ops, integration)).resolves.toMatchObject({
      kind: 'response',
    });
    expect(server.messages()).toHaveLength(2);
  });

  it('호출자가 취소하면 결과가 아니라 다시 던지고 행을 남기지 않는다', async () => {
    const caller = new AbortController();
    const server = await smtp({
      onMessage: () => {
        setImmediate(() => caller.abort());
        return 'silent';
      },
    });
    const { ops, service } = makeSubject();

    await expect(
      send(
        ops,
        makeEmailIntegration(fakeSmtpCredentials(server)),
        {},
        { signal: caller.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(rows(service)).toEqual([]);
  });

  it('통합을 얻다가 시한이 지나면 이메일 코드로 돌려준다', async () => {
    const { ops } = makeSubject();
    const caller = new AbortController();
    const result = await ops.run(
      emailTarget(),
      { ...CTX, signal: caller.signal },
      () => {
        const reason = timeoutReason();
        caller.abort(reason);
        return Promise.reject(reason);
      },
    );

    expect(result).toMatchObject({
      kind: 'failed',
      code: 'EMAIL_SEND_FAILED',
      requestSent: false,
      timedOut: true,
    });
  });
});

describe('이메일 대상 — 단계 순서', () => {
  it('validate 와 attach 를 지나지 않으면 보낼 수 없다', async () => {
    const { ops } = makeSubject();
    const call = ops.begin(emailTarget(), CTX);
    const integration = makeEmailIntegration(
      fakeSmtpCredentials({ host: '127.0.0.1', port: 1 }),
    );

    await expect(call.attach(integration)).rejects.toThrow(/validate/);
    await expect(call.send()).rejects.toThrow(/attach/);
  });
});
