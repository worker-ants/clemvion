/**
 * `runOperationToolCall` 단위 테스트. 실행 층(`IntegrationOps`)을 fake 로 두고 브리지 쪽 계약만 본다.
 *
 * 호출 순서([CLE-NODE-INT-COMMON-OPS] 「호출자별 순서」의 브리지 줄)와 단계별 도구 결과 모양을 직접 고정한다.
 * 실제 실행 층을 거친 결과 · 활동 로그 행 · 에러 코드 표 · 취소 신호는
 * `nodes/integration/ops-pin/integration-tool-bridge.pin.spec.ts` 가 Cafe24 · MakeShop provider 를 거쳐 고정한다.
 */
import type { Integration } from '../../../../modules/integrations/entities/integration.entity';
import { sanitizeMcpErrorMessage } from '../../../../modules/mcp/mcp-error-codes';
import type { IntegrationOps } from '../../../integration/_ops/integration-ops';
import type {
  OpCall,
  OpContext,
  OpFailure,
  OpResponse,
  OperationOpTarget,
} from '../../../integration/_ops/integration-ops.types';
import type { ProviderExecCtx } from './agent-tool-provider.interface';
import { buildDryRunMockedToolResult } from './dry-run-tool-result';
import {
  type OperationToolCall,
  runOperationToolCall,
} from './integration-operation-tool-call';

const TOOL_CALL_ID = 'call-1';
const INTEGRATION = { id: 'int-1' } as Integration;
const PREVIEW = { operation: 'product_get', method: 'GET' };

/** 각 단계가 돌려줄 값. 비우면 그 단계는 통과한다(`send` 는 200 응답). */
interface Plan {
  begin?: OpFailure;
  validate?: OpFailure;
  mock?: boolean;
  attach?: OpFailure;
  send?: () => Promise<OpResponse | OpFailure>;
}

interface Fake {
  ops: IntegrationOps;
  begin: jest.Mock<OpCall | OpFailure, [OperationOpTarget, OpContext]>;
  call: {
    validate: jest.Mock;
    shouldMock: jest.Mock;
    preview: jest.Mock;
    attach: jest.Mock;
    send: jest.Mock;
  };
  /** 부른 단계 이름을 부른 순서대로 담는다. */
  steps: string[];
}

function makeFake(plan: Plan = {}): Fake {
  const steps: string[] = [];
  const call = {
    api: { label: 'cafe24.product.product_get', method: 'GET', path: 'p' },
    effect: 'read' as const,
    validate: jest.fn(() => {
      steps.push('validate');
      return Promise.resolve(plan.validate ?? null);
    }),
    shouldMock: jest.fn(() => {
      steps.push('shouldMock');
      return plan.mock ?? false;
    }),
    preview: jest.fn(() => {
      steps.push('preview');
      return PREVIEW;
    }),
    attach: jest.fn(() => {
      steps.push('attach');
      return Promise.resolve(plan.attach ?? null);
    }),
    send: jest.fn(() => {
      steps.push('send');
      return plan.send ? plan.send() : Promise.resolve(response());
    }),
  };
  const opCall: OpCall = call;
  const begin = jest.fn<OpCall | OpFailure, [OperationOpTarget, OpContext]>(
    () => {
      steps.push('begin');
      return plan.begin ?? opCall;
    },
  );
  return {
    ops: { begin } as unknown as IntegrationOps,
    begin,
    call,
    steps,
  };
}

function response(status = 200, body: unknown = { ok: true }): OpResponse {
  return { kind: 'response', status, body, meta: {}, durationMs: 1 };
}

function failure(fields: Partial<OpFailure> & { code: string }): OpFailure {
  return { kind: 'failed', message: 'failed', requestSent: false, ...fields };
}

function input(
  fake: Fake,
  ctx: Partial<ProviderExecCtx> = {},
  mockKind = 'cafe24_tool',
): OperationToolCall {
  return {
    ops: fake.ops,
    service: 'cafe24',
    mockKind,
    toolCallId: TOOL_CALL_ID,
    integration: INTEGRATION,
    resource: 'product',
    operationId: 'product_get',
    args: { product_no: 7 },
    ctx: { config: {}, workspaceId: 'ws-1', ...ctx },
  };
}

describe('runOperationToolCall — 호출 순서', () => {
  it('begin → validate → shouldMock → attach → send 순서로 부르고 2xx 응답을 { status, response } 로 돌려준다', async () => {
    const fake = makeFake();
    const result = await runOperationToolCall(input(fake));

    expect(fake.steps).toEqual([
      'begin',
      'validate',
      'shouldMock',
      'attach',
      'send',
    ]);
    expect(fake.call.attach).toHaveBeenCalledWith(INTEGRATION);
    expect(result).toStrictEqual({
      toolCallId: TOOL_CALL_ID,
      content: JSON.stringify({ status: 200, response: { ok: true } }),
      status: 'success',
    });
  });

  it('begin 에 대상과 도구 경로 규칙(rules: tool)의 실행 컨텍스트를 넘긴다', async () => {
    const fake = makeFake();
    const signal = new AbortController().signal;
    await runOperationToolCall(
      input(fake, {
        nodeExecutionId: 'ne-1',
        workflowId: 'wf-1',
        dryRun: true,
        signal,
      }),
    );

    expect(fake.begin).toHaveBeenCalledTimes(1);
    const [target, opCtx] = fake.begin.mock.calls[0];
    expect(target).toStrictEqual({
      service: 'cafe24',
      operationId: 'product_get',
      resource: 'product',
      params: { product_no: 7 },
    });
    expect(opCtx).toStrictEqual({
      nodeExecutionId: 'ne-1',
      workflowId: 'wf-1',
      dryRun: 'writes',
      rules: 'tool',
      signal,
    });
  });

  it('실행 컨텍스트에 없는 값은 키를 넣지 않고, dry-run 이 아니면 off 다', async () => {
    const fake = makeFake();
    await runOperationToolCall(input(fake));

    expect(fake.begin.mock.calls[0][1]).toStrictEqual({
      dryRun: 'off',
      rules: 'tool',
    });
  });
});

describe('runOperationToolCall — 모의 응답', () => {
  it.each(['cafe24_tool', 'makeshop_tool'])(
    'shouldMock 이면 preview 로 모의 응답(%s)을 만들고 attach · send 를 부르지 않는다',
    async (mockKind) => {
      const fake = makeFake({ mock: true });
      const result = await runOperationToolCall(input(fake, {}, mockKind));

      expect(result).toStrictEqual(
        buildDryRunMockedToolResult(TOOL_CALL_ID, mockKind, PREVIEW),
      );
      expect(fake.steps).toEqual([
        'begin',
        'validate',
        'shouldMock',
        'preview',
      ]);
      expect(fake.call.attach).not.toHaveBeenCalled();
      expect(fake.call.send).not.toHaveBeenCalled();
    },
  );
});

describe('runOperationToolCall — 입력 거절(begin · validate)', () => {
  const missing = failure({
    code: 'CAFE24_MISSING_FIELDS',
    message: 'missing required fields [product_no] for product.product_get',
    invalidInput: { missing: ['product_no', 'shop_no'] },
  });
  const violation = failure({
    code: 'CAFE24_INVALID_INPUT',
    message: 'constraint failed',
    invalidInput: { violation: 'start_date 를 주면 end_date 도 줘야 한다' },
  });

  it.each([
    ['begin', { begin: missing }, ['begin']],
    ['validate', { validate: missing }, ['begin', 'validate']],
  ] as const)(
    '%s 가 필수 필드를 거절하면 { error: { code, missing } } 이고 mcpErrorDelta 가 없다',
    async (_step, plan, steps) => {
      const fake = makeFake(plan);
      const result = await runOperationToolCall(input(fake));

      expect(result).toStrictEqual({
        toolCallId: TOOL_CALL_ID,
        content: JSON.stringify({
          error: {
            code: 'CAFE24_MISSING_FIELDS',
            missing: ['product_no', 'shop_no'],
          },
        }),
        status: 'error',
        error: 'Missing required fields: product_no, shop_no',
      });
      expect(fake.steps).toEqual(steps);
    },
  );

  it.each([
    ['begin', { begin: violation }, ['begin']],
    ['validate', { validate: violation }, ['begin', 'validate']],
  ] as const)(
    '%s 가 조건부 제약을 거절하면 위반 문장을 message 로 내고 mcpErrorDelta 가 없다',
    async (_step, plan, steps) => {
      const fake = makeFake(plan);
      const result = await runOperationToolCall(input(fake));

      expect(result).toStrictEqual({
        toolCallId: TOOL_CALL_ID,
        content: JSON.stringify({
          error: {
            code: 'CAFE24_INVALID_INPUT',
            message: 'start_date 를 주면 end_date 도 줘야 한다',
          },
        }),
        status: 'error',
        error: 'start_date 를 주면 end_date 도 줘야 한다',
      });
      expect(fake.steps).toEqual(steps);
    },
  );

  it('begin 의 그 밖의 실패는 실패 메시지를 쓰고 mcpErrorDelta 가 없다', async () => {
    const fake = makeFake({
      begin: failure({
        code: 'INTEGRATION_SERVICE_UNAVAILABLE',
        message: 'Cafe24 API client is not available',
      }),
    });
    const result = await runOperationToolCall(input(fake));

    expect(result).toStrictEqual({
      toolCallId: TOOL_CALL_ID,
      content: JSON.stringify({
        error: {
          code: 'INTEGRATION_SERVICE_UNAVAILABLE',
          message: 'Cafe24 API client is not available',
        },
      }),
      status: 'error',
      error: 'Cafe24 API client is not available',
    });
    expect(fake.steps).toEqual(['begin']);
  });
});

describe('runOperationToolCall — 호출 실패(attach · send)', () => {
  /** 줄바꿈은 가림 함수가 공백으로 바꾼다. 도구 결과 본문에는 원문이 남는다. */
  const RAW_MESSAGE = 'upstream failed\nretry later';

  it('가림 전후 메시지가 다르다(아래 단언의 전제)', () => {
    expect(sanitizeMcpErrorMessage(RAW_MESSAGE)).not.toBe(RAW_MESSAGE);
  });

  it.each([
    [
      'attach',
      {
        attach: failure({
          code: 'INTEGRATION_NOT_CONNECTED',
          message: RAW_MESSAGE,
        }),
      },
      ['begin', 'validate', 'shouldMock', 'attach'],
      'INTEGRATION_NOT_CONNECTED',
    ],
    [
      'send',
      {
        send: () =>
          Promise.resolve(
            failure({
              code: 'CAFE24_CALL_FAILED',
              message: RAW_MESSAGE,
              requestSent: true,
            }),
          ),
      },
      ['begin', 'validate', 'shouldMock', 'attach', 'send'],
      'CAFE24_CALL_FAILED',
    ],
  ] as const)(
    '%s 실패는 { error: { code, message } } 이고 가린 메시지로 mcpErrorDelta 를 싣는다',
    async (_step, plan, steps, code) => {
      const fake = makeFake(plan);
      const result = await runOperationToolCall(input(fake));

      expect(result).toStrictEqual({
        toolCallId: TOOL_CALL_ID,
        content: JSON.stringify({ error: { code, message: RAW_MESSAGE } }),
        status: 'error',
        error: RAW_MESSAGE,
        mcpErrorDelta: {
          integrationId: 'int-1',
          phase: 'tools/call',
          code,
          message: sanitizeMcpErrorMessage(RAW_MESSAGE),
        },
      });
      expect(fake.steps).toEqual(steps);
    },
  );

  it('failure.response 가 있으면 error.response 로 남긴다', async () => {
    const fake = makeFake({
      send: () =>
        Promise.resolve(
          failure({
            code: 'CAFE24_AUTH_FAILED',
            message: 'auth failed',
            requestSent: true,
            status: 401,
            response: { error: 'invalid_token' },
          }),
        ),
    });
    const result = await runOperationToolCall(input(fake));

    expect(JSON.parse(result.content)).toStrictEqual({
      error: {
        code: 'CAFE24_AUTH_FAILED',
        message: 'auth failed',
        response: { error: 'invalid_token' },
      },
    });
    expect(result.mcpErrorDelta).toStrictEqual({
      integrationId: 'int-1',
      phase: 'tools/call',
      code: 'CAFE24_AUTH_FAILED',
      message: 'auth failed',
    });
  });

  it('예외 없이 돌아온 2xx 밖 응답(fromResponse)은 { status, response } 이고 mcpErrorDelta 를 싣는다', async () => {
    const fake = makeFake({
      send: () =>
        Promise.resolve(
          failure({
            code: 'CAFE24_CALL_FAILED',
            message: 'Cafe24 API 404',
            requestSent: true,
            status: 404,
            response: { error: 'not_found' },
            fromResponse: true,
          }),
        ),
    });
    const result = await runOperationToolCall(input(fake));

    expect(result).toStrictEqual({
      toolCallId: TOOL_CALL_ID,
      content: JSON.stringify({
        status: 404,
        response: { error: 'not_found' },
      }),
      status: 'error',
      mcpErrorDelta: {
        integrationId: 'int-1',
        phase: 'tools/call',
        code: 'CAFE24_CALL_FAILED',
        message: 'Cafe24 API 404',
      },
    });
  });

  it('send 가 던진 AbortError 는 도구 결과로 바꾸지 않고 그대로 올려 보낸다', async () => {
    const aborted = new DOMException('aborted', 'AbortError');
    const fake = makeFake({ send: () => Promise.reject(aborted) });

    await expect(runOperationToolCall(input(fake))).rejects.toBe(aborted);
  });
});
