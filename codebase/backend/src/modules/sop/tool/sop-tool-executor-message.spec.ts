/**
 * 이메일 · 웹훅 바인딩 실행(`CLE-SOP-TOOL-SERVICE-MSG`) 단위 테스트. 실행 층은 진짜이고 loopback 의 가짜 SMTP · HTTP 서버로
 * 보낸다. 승인 버전 · 연결 조회 · 호출 기록만 가짜다.
 */
import { Logger } from '@nestjs/common';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
} from '../../integrations/__test-utils__/integrations-service.mock';
import type { Integration } from '../../integrations/entities/integration.entity';
import type { IntegrationsService } from '../../integrations/integrations.service';
import { verifySignatureHeader } from '../../external-interaction/notification-signature.util';
import {
  fakeSmtpCredentials,
  type FakeSmtpScript,
  type FakeSmtpServer,
  startFakeSmtpServer,
} from '../../../nodes/integration/_ops/__test-utils__/fake-smtp-server';
import {
  type FakeWebhookServer,
  startFakeWebhookServer,
} from '../../../nodes/integration/_ops/__test-utils__/fake-webhook-server';
import {
  makeEmailIntegration,
  makeWebhookIntegration,
} from '../../../nodes/integration/_ops/__test-utils__/message-integrations';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import { setEnvForEach } from '../../../shared/testing/env';
import type { CompiledProcedureBook, ProcedureBookTool } from '../book';
import { args, makeTool } from './__test-utils__/tool-fixtures';
import type { SopGuideSearch } from './sop-guide-search';
import type { SopKnowledgeSearch } from './sop-knowledge-search';
import type { SopToolContracts } from './sop-tool-contracts';
import { SopToolExecutor } from './sop-tool-executor';
import type { SopToolWorkflows } from './sop-tool-workflows';
import { idempotencyKeyOf } from './sop-tool-keys';
import type { SopToolLedger } from './sop-tool-ledger';
import type { SopToolArg, SopToolCall, SopToolResult } from './sop-tool.types';

setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: 'true' });

const actionKey = {
  executionId: 'e-1',
  nodeId: 'n-1',
  caseId: 'c-1',
  pendingActionId: 'p-1',
};
const SIGNING_SECRET = 'whsec-test-only';
const BODY_TEXT = '환불 계좌를 확인해 주세요';

const notifyCustomer = makeTool({
  id: 'notify.customer',
  type: 'create',
  input: { 이메일: { kind: 'string' }, 내용: { kind: 'string' } },
  output: {
    메일번호: { kind: 'string' },
    거절: { kind: 'string', optional: true },
  },
  binding: {
    service: 'email',
    params: { to: ['$input.이메일'], subject: '안내', text: '$input.내용' },
    output: { 메일번호: 'messageId', 거절: 'rejected[0]' },
  },
} as Partial<ProcedureBookTool>);

const notifyTeam = makeTool({
  ...notifyCustomer,
  id: 'notify.team',
  input: { 내용: { kind: 'string' } },
  output: {},
  binding: {
    service: 'email',
    params: {
      to: ['cs-team@shop.example', 'lead@shop.example'],
      subject: '접수',
      text: '$input.내용',
    },
  },
} as Partial<ProcedureBookTool>);

const ticketNotify = makeTool({
  id: 'tickets.notify',
  type: 'create',
  input: { 접수번호: { kind: 'string' } },
  binding: {
    service: 'webhook',
    params: { body: { ticket: '$input.접수번호' } },
  },
} as Partial<ProcedureBookTool>);

const ticketCreate = makeTool({
  ...ticketNotify,
  id: 'tickets.create',
  output: { 번호: { kind: 'string' } },
  binding: {
    service: 'webhook',
    params: { body: { ticket: '$input.접수번호' } },
    responseExample: { id: 'T-1' },
    output: { 번호: 'id' },
  },
} as Partial<ProcedureBookTool>);

const TOOLS = [notifyCustomer, notifyTeam, ticketNotify, ticketCreate];

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  jest.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
});

async function smtp(script?: FakeSmtpScript): Promise<FakeSmtpServer> {
  const server = await startFakeSmtpServer(script);
  closers.push(() => server.close());
  return server;
}

async function hook(
  respond?: Parameters<typeof startFakeWebhookServer>[0],
): Promise<FakeWebhookServer> {
  const server = await startFakeWebhookServer(respond);
  closers.push(() => server.close());
  return server;
}

function emailVia(server: FakeSmtpServer): Integration {
  return makeEmailIntegration(fakeSmtpCredentials(server));
}

function webhookVia(server: FakeWebhookServer, path = '/hook'): Integration {
  return makeWebhookIntegration({
    url: `${server.origin}${path}`,
    method: 'POST',
    signing_secret: SIGNING_SECRET,
    signature_header: 'X-Shop-Signature',
  });
}

function setup(integration: Integration, tools = TOOLS) {
  const compiled = {
    tools,
    ontology: { classes: [] },
    guides: [],
  } as unknown as CompiledProcedureBook;
  const activity = makeIntegrationsServiceMock();
  const ops = new IntegrationOps({
    integrationsService: asIntegrationsService(activity),
  });
  closers.push(() => Promise.resolve(ops.close()));
  const run = jest.spyOn(ops, 'run');
  const integrations = {
    getForExecution: jest.fn().mockResolvedValue(integration),
  };
  const ledger = {
    start: jest.fn().mockResolvedValue({ kind: 'started', id: 'l-1' }),
    finish: jest.fn().mockResolvedValue(undefined),
  };
  const executor = new SopToolExecutor(
    {
      find: jest.fn().mockResolvedValue(compiled),
    } as unknown as SopToolContracts,
    ops,
    integrations as unknown as IntegrationsService,
    ledger as unknown as SopToolLedger,
    { search: jest.fn() } as unknown as SopGuideSearch,
    { search: jest.fn() } as unknown as SopKnowledgeSearch,
    { check: jest.fn() } as unknown as SopToolWorkflows,
  );
  return { executor, run, integrations, ledger, activity };
}

function call(overrides: Partial<SopToolCall>): SopToolCall {
  return {
    workspaceId: 'ws-1',
    bookVersionId: 'v-1',
    contractId: 'notify.customer',
    args: {
      이메일: {
        value: 'kim@example.com',
        source: 'api',
        readFromResponse: true,
      },
      ...args({ 내용: BODY_TEXT }, 'llm-composed'),
    },
    principal: null,
    connections: {
      email: { integrationId: 'mailpin000000001', fromExpression: false },
      webhook: { integrationId: 'hookpin000000001', fromExpression: false },
    },
    workflows: {},
    knowledgeBase: null,
    dryRun: false,
    signal: new AbortController().signal,
    nodeExecutionId: 'ne-1',
    executionId: 'e-1',
    recursionDepth: 0,
    workflowId: 'wf-1',
    nodeId: 'n-1',
    actionKey,
    ...overrides,
  };
}

const teamCall = (overrides: Partial<SopToolCall> = {}) =>
  call({
    contractId: 'notify.team',
    args: args({ 내용: BODY_TEXT }, 'llm-composed'),
    ...overrides,
  });

const ticketCall = (overrides: Partial<SopToolCall> = {}) =>
  call({
    contractId: 'tickets.notify',
    args: args({ 접수번호: 'T-1' }, 'api'),
    ...overrides,
  });

function failureOf(result: SopToolResult) {
  if (result.ok) throw new Error('expected a failure');
  return { errorClass: result.errorClass, code: result.code };
}

/** RCPT 명령의 주소 */
function recipients(server: FakeSmtpServer): string[] {
  return server
    .commands()
    .flatMap((line) => /^RCPT TO:<([^>]+)>/i.exec(line)?.[1] ?? []);
}

describe('SopToolExecutor — 이메일 바인딩', () => {
  it('조회 응답에서 읽은 주소로 한 통만 보내고 결과를 매핑한다', async () => {
    const server = await smtp();
    const { executor, ledger } = setup(emailVia(server));
    const result = await executor.call(call({}));
    const messageId = `<${idempotencyKeyOf(actionKey)}@sop.clemvion>`;
    expect(result).toMatchObject({
      ok: true,
      effect: 'create',
      output: { 메일번호: messageId },
      calls: [
        {
          purpose: 'main',
          service: 'email',
          operation: 'send',
          outcome: 'response',
        },
      ],
    });
    // SMTP 에는 응답 상태 코드 칸이 없다.
    expect(result.calls[0]).not.toHaveProperty('status');
    expect(recipients(server)).toEqual(['kim@example.com']);
    expect(server.messages()).toHaveLength(1);
    // 긴 머리글은 줄을 접어 싣는다.
    expect(server.messages()[0].replace(/\r\n\s+/g, ' ')).toContain(
      `Message-ID: ${messageId}`,
    );
    expect(ledger.start).toHaveBeenCalledTimes(1);
    expect(ledger.finish).toHaveBeenCalledWith('l-1', 'succeeded', {
      output: { 메일번호: messageId },
    });
  });

  it.each<[string, Omit<SopToolArg, 'value'>]>([
    ['고객이 적은', { source: 'user' }],
    ['조회로 확인됐지만 응답에서 읽지 않은', { source: 'api' }],
    ['고객의 말을 분류한', { source: 'user-classified' }],
    [
      '앞선 처리의 출력인',
      { source: 'previous-output', readFromResponse: true },
    ],
    ['모델이 만든', { source: 'llm-composed' }],
    ['기본값인', { source: 'default' }],
  ])(
    '%s 주소로는 보내지 않고 호출 기록도 남기지 않는다',
    async (_label, origin) => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const server = await smtp();
      const { executor, ledger, run } = setup(emailVia(server));
      const sent = call({});
      sent.args.이메일 = { value: 'kim@example.com', ...origin };
      expect(failureOf(await executor.call(sent))).toEqual({
        errorClass: 'invalid_input',
        code: 'SOP_TOOL_INVALID_INPUT',
      });
      expect(run).not.toHaveBeenCalled();
      expect(ledger.start).not.toHaveBeenCalled();
      expect(server.connections()).toBe(0);
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain('이메일');
      expect(logged).not.toContain('kim@example.com');
    },
  );

  it('dry-run 은 보내지 않고 모의 응답을 주지만 주소 검사는 그대로 한다', async () => {
    const server = await smtp();
    const { executor, ledger, integrations } = setup(emailVia(server));
    expect(await executor.call(call({ dryRun: true }))).toMatchObject({
      ok: true,
      dryRun: true,
      calls: [{ outcome: 'mocked', operation: 'send' }],
    });
    const refused = call({ dryRun: true });
    refused.args.이메일 = { value: 'kim@example.com', source: 'user' };
    expect(failureOf(await executor.call(refused)).code).toBe(
      'SOP_TOOL_INVALID_INPUT',
    );
    expect(server.connections()).toBe(0);
    expect(integrations.getForExecution).not.toHaveBeenCalled();
    expect(ledger.start).not.toHaveBeenCalled();
  });

  it('읽기 계약에 묶인 이메일은 보내지 않는다', async () => {
    const server = await smtp();
    const { executor, run } = setup(emailVia(server), [
      { ...notifyTeam, type: 'read' },
    ]);
    expect(failureOf(await executor.call(teamCall())).code).toBe(
      'SOP_TOOL_BINDING_INVALID',
    );
    expect(run).not.toHaveBeenCalled();
    expect(server.connections()).toBe(0);
  });

  it('받는 주소 일부만 거절되면 성공이다', async () => {
    const server = await smtp({
      onCommand: (line) =>
        line.includes('lead@') ? { say: '550 no such user' } : undefined,
    });
    const { executor, ledger } = setup(emailVia(server));
    expect((await executor.call(teamCall())).ok).toBe(true);
    expect(server.messages()).toHaveLength(1);
    expect(ledger.finish).toHaveBeenCalledWith('l-1', 'succeeded', {
      output: {},
    });
  });

  it.each([
    ['임시 거절', '450 busy', 'unavailable', 'SOP_TOOL_UNAVAILABLE'],
    ['영구 거절', '550 no such user', 'rejected', 'SOP_TOOL_REJECTED'],
  ])(
    '모든 주소가 %s이면 실패이고 다시 부를 수 있다',
    async (_label, say, errorClass, code) => {
      const server = await smtp({
        onCommand: (line) => (line.startsWith('RCPT') ? { say } : undefined),
      });
      const { executor, ledger } = setup(emailVia(server));
      expect(failureOf(await executor.call(teamCall()))).toEqual({
        errorClass,
        code,
      });
      expect(server.messages()).toEqual([]);
      expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
        errorCode: code,
      });
    },
  );

  it('로그인을 거절당하면 auth 다', async () => {
    const server = await smtp({
      onCommand: (line) =>
        line.startsWith('AUTH') ? { say: '535 bad credentials' } : undefined,
    });
    const { executor } = setup(emailVia(server));
    expect(failureOf(await executor.call(teamCall()))).toEqual({
      errorClass: 'auth',
      code: 'SOP_TOOL_AUTH_FAILED',
    });
  });

  it('본문을 보낸 뒤 시한이 지나면 unknown_outcome 이고 다시 보내지 않는다', async () => {
    const controller = new AbortController();
    const server = await smtp({
      onMessage: () => {
        setImmediate(() =>
          controller.abort(new DOMException('deadline', 'TimeoutError')),
        );
        return 'silent';
      },
    });
    const { executor, ledger, run } = setup(emailVia(server));
    expect(
      failureOf(await executor.call(teamCall({ signal: controller.signal }))),
    ).toEqual({
      errorClass: 'unknown_outcome',
      code: 'SOP_TOOL_UNKNOWN_OUTCOME',
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(server.messages()).toHaveLength(1);
    expect(ledger.finish).toHaveBeenCalledWith('l-1', 'unknown', {
      errorCode: 'SOP_TOOL_UNKNOWN_OUTCOME',
    });
  });

  it('메일 본문을 로그와 활동 로그에 남기지 않는다', async () => {
    const logs = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map(
      (level) => jest.spyOn(Logger.prototype, level).mockImplementation(),
    );
    const server = await smtp({
      onCommand: (line) =>
        line.startsWith('RCPT') ? { say: '550 no such user' } : undefined,
    });
    const { executor, activity } = setup(emailVia(server));
    await executor.call(teamCall());
    const written = JSON.stringify([
      ...logs.map((log) => log.mock.calls),
      ...Object.values(activity).map((method) =>
        jest.isMockFunction(method) ? method.mock.calls : [],
      ),
    ]);
    expect(written).toContain('SEND');
    expect(written).not.toContain(BODY_TEXT);
  });

  describe('사설 주소의 메일 서버', () => {
    setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: 'false' });

    it('연결하지 않고 auth 다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const server = await smtp();
      const { executor } = setup(emailVia(server));
      expect(failureOf(await executor.call(teamCall()))).toEqual({
        errorClass: 'auth',
        code: 'SOP_TOOL_AUTH_FAILED',
      });
      expect(server.connections()).toBe(0);
    });
  });
});

describe('SopToolExecutor — 웹훅 바인딩', () => {
  it('통합의 주소로 한 번 보내고 서명과 Idempotency-Key 를 싣는다', async () => {
    const server = await hook((res) => {
      res.writeHead(200);
      res.end('ok');
    });
    const { executor, ledger } = setup(webhookVia(server));
    // 출력이 없는 계약은 응답이 JSON 이 아니어도 성공이다.
    expect(await executor.call(ticketCall())).toMatchObject({
      ok: true,
      output: {},
      calls: [
        {
          service: 'webhook',
          operation: 'send',
          outcome: 'response',
          status: 200,
        },
      ],
    });
    const [request, ...rest] = server.requests();
    expect(rest).toEqual([]);
    expect(request).toMatchObject({ method: 'POST', url: '/hook' });
    expect(JSON.parse(request.rawBody)).toEqual({ ticket: 'T-1' });
    expect(request.headers['idempotency-key']).toBe(
      idempotencyKeyOf(actionKey),
    );
    expect(
      verifySignatureHeader(
        request.headers['x-shop-signature'] as string,
        request.rawBody,
        SIGNING_SECRET,
      ).valid,
    ).toBe(true);
    expect(ledger.finish).toHaveBeenCalledWith('l-1', 'succeeded', {
      output: {},
    });
  });

  it('출력이 있으면 JSON 응답을 매핑하고 읽지 못하면 output_mismatch 다', async () => {
    let body = '{"id":"T-9"}';
    const server = await hook((res) => {
      res.writeHead(200);
      res.end(body);
    });
    const { executor, ledger } = setup(webhookVia(server));
    const create = ticketCall({ contractId: 'tickets.create' });
    expect(await executor.call(create)).toMatchObject({
      ok: true,
      output: { 번호: 'T-9' },
    });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    body = 'ok';
    expect(failureOf(await executor.call(create)).errorClass).toBe(
      'output_mismatch',
    );
    expect(ledger.finish).toHaveBeenLastCalledWith('l-1', 'unknown', {
      errorCode: 'SOP_TOOL_OUTPUT_MISMATCH',
    });
  });

  it.each([
    [302, 'unknown_outcome'],
    [400, 'rejected'],
    [401, 'auth'],
    [429, 'unavailable'],
    [500, 'unknown_outcome'],
  ])('상태 %d 는 %s 이고 다시 보내지 않는다', async (status, errorClass) => {
    const server = await hook((res) => {
      res.writeHead(status, { location: '/other', 'retry-after': '1' });
      res.end();
    });
    const { executor } = setup(webhookVia(server));
    expect(failureOf(await executor.call(ticketCall())).errorClass).toBe(
      errorClass,
    );
    expect(server.requests()).toHaveLength(1);
  });

  it.each<[string, Record<string, unknown>]>([
    ['제어 문자가 든 기본 헤더', { default_headers: { 'X-Shop': 'a\u0001' } }],
    [
      'fetch 가 거절하는 기본 헤더 이름',
      { default_headers: { 'Transfer-Encoding': 'chunked' } },
    ],
    [
      '본문 길이와 다른 Content-Length',
      { default_headers: { 'Content-Length': '1' } },
    ],
  ])(
    '%s: 보내지 않고 auth 다. 결과를 모르는 것으로 남기지 않는다',
    async (_label, credentials) => {
      const server = await hook();
      const { executor, ledger } = setup(
        makeWebhookIntegration({ url: server.origin, ...credentials }),
      );
      expect(failureOf(await executor.call(ticketCall()))).toEqual({
        errorClass: 'auth',
        code: 'SOP_TOOL_AUTH_FAILED',
      });
      expect(server.requests()).toEqual([]);
      expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
        errorCode: 'SOP_TOOL_AUTH_FAILED',
      });
    },
  );

  it('받은 뒤 답이 없어 시한이 지나면 unknown_outcome 이고 다시 보내지 않는다', async () => {
    const controller = new AbortController();
    const server = await hook(() =>
      controller.abort(new DOMException('deadline', 'TimeoutError')),
    );
    const { executor } = setup(webhookVia(server));
    expect(
      failureOf(await executor.call(ticketCall({ signal: controller.signal })))
        .errorClass,
    ).toBe('unknown_outcome');
    expect(server.requests()).toHaveLength(1);
  });

  it('dry-run 은 보내지 않는다', async () => {
    const server = await hook();
    const { executor } = setup(webhookVia(server));
    expect(await executor.call(ticketCall({ dryRun: true }))).toMatchObject({
      ok: true,
      calls: [{ outcome: 'mocked' }],
    });
    expect(server.requests()).toEqual([]);
  });

  describe('사설 주소의 받는 서버', () => {
    setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: 'false' });

    it('보내지 않고 auth 다', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const server = await hook();
      const { executor } = setup(webhookVia(server, '/private-path'));
      expect(failureOf(await executor.call(ticketCall()))).toEqual({
        errorClass: 'auth',
        code: 'SOP_TOOL_AUTH_FAILED',
      });
      expect(server.requests()).toEqual([]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(SIGNING_SECRET);
    });
  });
});
