import { Logger } from '@nestjs/common';
import { SUB_WORKFLOW_MAX_RECURSION_DEPTH } from '../../../nodes/core/node-types.constants';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import type { TriggerParameterDefinition } from '../../execution-engine/types/trigger-parameter.types';
import type { IntegrationsService } from '../../integrations/integrations.service';
import type { CallableWorkflowQuery } from '../../workflows/callable-workflow.query';
import type { CompiledProcedureBook, ProcedureBookTool } from '../book';
import { args, makeTool } from './__test-utils__/tool-fixtures';
import type { SopGuideSearch } from './sop-guide-search';
import type { SopKnowledgeSearch } from './sop-knowledge-search';
import type { SopToolContracts } from './sop-tool-contracts';
import { SopToolExecutor } from './sop-tool-executor';
import type { SopToolLedger } from './sop-tool-ledger';
import { SopToolWorkflows } from './sop-tool-workflows';
import type { SopToolCall, SopToolResult } from './sop-tool.types';
import type {
  SopWorkflowRun,
  SopWorkflowRunResult,
} from './sop-workflow-runner.port';

/**
 * 워크플로우 바인딩의 실행기 갈래. 정본은 NERV `CLE-SOP-TOOL-SERVICE-WF` 다. 부르기 전 확인(`SopToolWorkflows`)은 실제
 * 것을 쓰고 DB 읽기와 자식 실행만 가짜다. 실제 엔진 · 실제 DB 로 도는 것은 `sop-tool-workflow.e2e-spec.ts` 가 본다.
 */

const CHECK_LABEL = '배송지 변경 가능 확인';
const EXCHANGE_LABEL = '교환 접수';
const CHECK_ID = '11111111-1111-4111-8111-111111111111';
const EXCHANGE_ID = '22222222-2222-4222-8222-222222222222';

const orderInput = { orderId: { kind: 'string' } } as const;

const TOOLS = [
  makeTool({
    id: 'address.check',
    input: orderInput,
    output: { 가능: { kind: 'boolean' } },
    binding: {
      service: 'workflow',
      operation: CHECK_LABEL,
      params: { orderId: '$input.orderId' },
      output: { 가능: 'ok' },
    },
  }),
  makeTool({
    id: 'address.checkOwn',
    access: 'owner',
    input: orderInput,
    output: { 가능: { kind: 'boolean' } },
    binding: {
      service: 'workflow',
      operation: CHECK_LABEL,
      params: { orderId: '$input.orderId' },
      output: { 가능: 'ok' },
      owner: { path: 'memberId' },
    },
  }),
  makeTool({
    id: 'exchange.create',
    type: 'create',
    input: { ...orderInput, count: { kind: 'string', optional: true } },
    output: { 접수번호: { kind: 'string' } },
    binding: {
      service: 'workflow',
      operation: EXCHANGE_LABEL,
      params: { orderId: '$input.orderId', count: '$input.count' },
      output: { 접수번호: 'ticket' },
    },
  }),
  makeTool({
    id: 'exchange.createOwn',
    type: 'create',
    access: 'owner',
    input: orderInput,
    binding: {
      service: 'workflow',
      operation: EXCHANGE_LABEL,
      params: { orderId: '$input.orderId', count: 1 },
      owner: {
        check: 'address.checkOwn',
        params: { orderId: '$input.orderId' },
      },
    },
  }),
  makeTool({
    id: 'exchange.noCount',
    type: 'create',
    input: orderInput,
    binding: {
      service: 'workflow',
      operation: EXCHANGE_LABEL,
      params: { orderId: '$input.orderId' },
    },
  }),
  makeTool({
    id: 'exchange.inherited',
    type: 'create',
    input: orderInput,
    binding: { service: 'workflow', operation: 'constructor' },
  }),
] as unknown as ProcedureBookTool[];

const PARAMETERS: Record<string, TriggerParameterDefinition[]> = {
  [CHECK_ID]: [{ name: 'orderId', type: 'string', required: true }],
  [EXCHANGE_ID]: [
    { name: 'orderId', type: 'string', required: true },
    { name: 'count', type: 'number', required: true },
  ],
};

const ended = (
  over: Partial<Extract<SopWorkflowRunResult, { kind: 'ended' }>> = {},
): SopWorkflowRunResult => ({
  kind: 'ended',
  executionId: 'child-1',
  completed: true,
  output: { ok: true, memberId: 'm1', ticket: 'T-1' },
  callerStopped: false,
  ...over,
});

function setup() {
  const compiled = {
    tools: TOOLS,
    ontology: { classes: [] },
    guides: [],
  } as unknown as CompiledProcedureBook;
  const callable = {
    findExistingIds: jest.fn((ids: string[]) =>
      Promise.resolve(new Set(ids.filter((id) => id in PARAMETERS))),
    ),
    waitsForUserInput: jest.fn().mockResolvedValue(false),
    loadParameters: jest.fn((id: string) => Promise.resolve(PARAMETERS[id])),
  };
  const ops = new IntegrationOps();
  const opsRun = jest.spyOn(ops, 'run');
  const integrations = { getForExecution: jest.fn() };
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
    new SopToolWorkflows(callable as unknown as CallableWorkflowQuery),
  );
  const runner = {
    run: jest.fn<Promise<SopWorkflowRunResult>, [SopWorkflowRun]>(() =>
      Promise.resolve(ended()),
    ),
  };
  return {
    executor,
    callable,
    opsRun,
    integrations,
    ledger,
    runner,
    call: (over: Partial<SopToolCall> = {}) =>
      executor.call(makeCall(over), runner),
  };
}

function makeCall(overrides: Partial<SopToolCall> = {}): SopToolCall {
  return {
    workspaceId: 'ws-1',
    bookVersionId: 'v-1',
    contractId: 'address.check',
    args: args({ orderId: 'A-1' }),
    principal: { userId: 'm1', source: null },
    connections: {},
    workflows: { [CHECK_LABEL]: CHECK_ID, [EXCHANGE_LABEL]: EXCHANGE_ID },
    knowledgeBase: null,
    dryRun: false,
    signal: new AbortController().signal,
    nodeExecutionId: 'ne-1',
    executionId: 'e-1',
    recursionDepth: 0,
    workflowId: 'wf-1',
    nodeId: 'n-1',
    actionKey: {
      executionId: 'e-1',
      nodeId: 'n-1',
      caseId: 'c-1',
      pendingActionId: 'p-1',
    },
    ...overrides,
  };
}

const exchange = (
  over: Partial<SopToolCall> = {},
  count: unknown = '2',
): Partial<SopToolCall> => ({
  contractId: 'exchange.create',
  args: args({ orderId: 'A-1', count }),
  ...over,
});

function failureOf(result: SopToolResult) {
  if (result.ok) throw new Error('expected a failure');
  const { errorClass, code, message, sourceCode } = result;
  return {
    errorClass,
    code,
    message,
    ...(sourceCode !== undefined ? { sourceCode } : {}),
  };
}

const timedOut = () => {
  const controller = new AbortController();
  controller.abort(new DOMException('timed out', 'TimeoutError'));
  return controller.signal;
};

describe('SopToolExecutor — 워크플로우 바인딩', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  const logged = () => warn.mock.calls.map(([line]) => String(line));

  describe('부르기', () => {
    it('연결 없이 고른 워크플로우를 자식 실행으로 부르고 최종 출력을 매핑한다', async () => {
      const t = setup();
      const signal = new AbortController().signal;
      const result = await t.call({ signal, recursionDepth: 3 });

      expect(result).toMatchObject({
        ok: true,
        output: { 가능: true },
        effect: 'read',
        dryRun: false,
      });
      expect(t.runner.run).toHaveBeenCalledTimes(1);
      expect(t.runner.run).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        workflowId: CHECK_ID,
        input: { __triggerSource: 'manual', parameters: { orderId: 'A-1' } },
        parentExecutionId: 'e-1',
        callerNodeExecutionId: 'ne-1',
        recursionDepth: 4,
        signal,
      });
      expect(result.calls).toEqual([
        {
          purpose: 'main',
          contractId: 'address.check',
          service: 'workflow',
          operation: CHECK_LABEL,
          outcome: 'response',
          childExecutionId: 'child-1',
          durationMs: expect.any(Number),
        },
      ]);
      expect(t.opsRun).not.toHaveBeenCalled();
      expect(t.integrations.getForExecution).not.toHaveBeenCalled();
      expect(t.ledger.start).not.toHaveBeenCalled();
    });

    it('쓰기 계약은 부른 워크플로우를 대상으로 기록하고 형을 바꾼 값을 넘긴다', async () => {
      const t = setup();
      const result = await t.call(exchange({ targetKey: ['A-1'] }));

      expect(result).toMatchObject({ ok: true, output: { 접수번호: 'T-1' } });
      expect(t.runner.run.mock.calls[0][0].input).toEqual({
        __triggerSource: 'manual',
        parameters: { orderId: 'A-1', count: 2 },
      });
      expect(t.ledger.start).toHaveBeenCalledWith(
        expect.objectContaining({
          service: 'workflow',
          operation: EXCHANGE_LABEL,
          integrationId: null,
          calledWorkflowId: EXCHANGE_ID,
          targetKey: expect.stringContaining(EXCHANGE_ID),
        }),
      );
      expect(t.ledger.finish).toHaveBeenCalledWith('l-1', 'succeeded', {
        output: { 접수번호: 'T-1' },
      });
    });

    it('같은 실행 키로 이미 성공했으면 자식을 다시 만들지 않는다', async () => {
      const t = setup();
      t.ledger.start.mockResolvedValue({
        kind: 'replay',
        output: { 접수번호: 'T-1' },
      });
      await expect(t.call(exchange())).resolves.toMatchObject({
        ok: true,
        replayed: true,
        output: { 접수번호: 'T-1' },
        calls: [],
      });
      expect(t.runner.run).not.toHaveBeenCalled();
    });

    it('owner.path 는 최종 출력에서 읽고 회원이 다르면 not_found 다', async () => {
      const t = setup();
      const own = { contractId: 'address.checkOwn' };
      await expect(t.call(own)).resolves.toMatchObject({
        ok: true,
        owner: { result: 'matched' },
      });
      const other = await t.call({
        ...own,
        principal: { userId: 'm2', source: null },
      });
      expect(failureOf(other).code).toBe('SOP_TOOL_NOT_FOUND');
      expect(other.owner.result).toBe('mismatched');
    });

    it('사전 조회도 워크플로우로 부르고 두 자식의 부모와 깊이가 같다', async () => {
      const t = setup();
      t.runner.run
        .mockResolvedValueOnce(ended({ executionId: 'child-lookup' }))
        .mockResolvedValueOnce(ended({ executionId: 'child-main' }));
      const result = await t.call({
        contractId: 'exchange.createOwn',
        recursionDepth: 2,
      });
      expect(result.ok).toBe(true);
      expect(
        t.runner.run.mock.calls.map(([run]) => [
          run.workflowId,
          run.parentExecutionId,
          run.recursionDepth,
        ]),
      ).toEqual([
        [CHECK_ID, 'e-1', 3],
        [EXCHANGE_ID, 'e-1', 3],
      ]);
      expect(result.calls.map((c) => [c.purpose, c.childExecutionId])).toEqual([
        ['owner_check', 'child-lookup'],
        ['main', 'child-main'],
      ]);
    });

    it('읽을 것이 없는 쓰기 계약은 최종 출력이 비어도 성공이다', async () => {
      const t = setup();
      t.runner.run.mockResolvedValue(ended({ output: null }));
      const result = await t.call({
        contractId: 'exchange.createOwn',
        dryRun: false,
      });
      // 사전 조회(owner.path)는 빈 출력에서 회원을 읽지 못해 소유자를 확인하지 못한다.
      expect(failureOf(result).code).toBe('SOP_TOOL_NOT_FOUND');

      t.runner.run
        .mockReset()
        .mockResolvedValueOnce(ended())
        .mockResolvedValueOnce(ended({ output: null }));
      await expect(
        t.call({ contractId: 'exchange.createOwn' }),
      ).resolves.toMatchObject({ ok: true, output: {} });
    });
  });

  describe('부르기 전에 끝나는 실패', () => {
    /** 자식도 호출 기록도 만들지 않았다. */
    const expectNothingStarted = (
      t: ReturnType<typeof setup>,
      result: SopToolResult,
    ) => {
      expect(t.runner.run).not.toHaveBeenCalled();
      expect(t.ledger.start).not.toHaveBeenCalled();
      expect(result.calls).toEqual([]);
      expect(failureOf(result)).not.toHaveProperty('sourceCode');
    };

    it('고르지 않았거나 찾을 수 없는 워크플로우는 결과가 똑같다', async () => {
      const missingId = '33333333-3333-4333-8333-333333333333';
      const cases: Partial<SopToolCall>[] = [
        exchange({ workflows: {} }),
        exchange({ workflows: { [EXCHANGE_LABEL]: missingId } }),
        exchange({ workflows: { [EXCHANGE_LABEL]: 'not-a-uuid' } }),
        // 객체가 물려받은 이름을 고른 값으로 읽지 않는다.
        { contractId: 'exchange.inherited' },
      ];
      const seen: unknown[] = [];
      for (const over of cases) {
        const t = setup();
        const result = await t.call(over);
        expectNothingStarted(t, result);
        seen.push(failureOf(result));
      }
      expect(seen[0]).toMatchObject({
        errorClass: 'auth',
        code: 'SOP_TOOL_NO_WORKFLOW',
      });
      for (const failure of seen) expect(failure).toEqual(seen[0]);
    });

    it('실행의 워크스페이스로 찾는다', async () => {
      const t = setup();
      await t.call({ workspaceId: 'ws-9' });
      expect(t.callable.findExistingIds).toHaveBeenCalledWith(
        [CHECK_ID],
        'ws-9',
      );
      expect(t.callable.waitsForUserInput).toHaveBeenCalledWith(
        CHECK_ID,
        'ws-9',
      );
      expect(t.callable.loadParameters).toHaveBeenCalledWith(CHECK_ID, 'ws-9');
    });

    it('재귀 깊이 한도를 넘으면 부르지 않고 한도까지는 부른다', async () => {
      const deep = setup();
      const refused = await deep.call(
        exchange({ recursionDepth: SUB_WORKFLOW_MAX_RECURSION_DEPTH }),
      );
      expect(failureOf(refused)).toMatchObject({
        errorClass: 'auth',
        code: 'SOP_TOOL_WORKFLOW_NOT_CALLABLE',
      });
      expectNothingStarted(deep, refused);
      expect(logged().join('\n')).toContain('recursion-depth');

      const last = setup();
      await expect(
        last.call(
          exchange({ recursionDepth: SUB_WORKFLOW_MAX_RECURSION_DEPTH - 1 }),
        ),
      ).resolves.toMatchObject({ ok: true });
    });

    it('입력을 기다리는 노드가 있으면 부르지 않는다', async () => {
      const t = setup();
      t.callable.waitsForUserInput.mockResolvedValue(true);
      const result = await t.call(exchange());
      expect(failureOf(result).code).toBe('SOP_TOOL_WORKFLOW_NOT_CALLABLE');
      expectNothingStarted(t, result);
      expect(logged().join('\n')).toContain('input-wait');
    });

    it('형 변환에 실패한 값은 쓰기여도 invalid_input 이고 로그에 값이 없다', async () => {
      const t = setup();
      const result = await t.call(exchange({}, '두 개'));
      expect(failureOf(result)).toMatchObject({
        errorClass: 'invalid_input',
        code: 'SOP_TOOL_INVALID_INPUT',
      });
      expectNothingStarted(t, result);
      expect(logged().join('\n')).toContain('count:coerce_failed');
      expect(logged().join('\n')).not.toContain('두 개');
      expect(JSON.stringify(result)).not.toContain('두 개');
    });

    it('필수 파라미터를 적지 않은 바인딩은 auth 다', async () => {
      const t = setup();
      const result = await t.call({ contractId: 'exchange.noCount' });
      expect(failureOf(result)).toMatchObject({
        errorClass: 'auth',
        code: 'SOP_TOOL_BINDING_INVALID',
      });
      expectNothingStarted(t, result);
      expect(logged().join('\n')).toContain('missing=count');
    });

    it.each([
      'findExistingIds',
      'waitsForUserInput',
      'loadParameters',
    ] as const)('%s 가 실패하면 쓰기여도 unavailable 이다', async (method) => {
      const t = setup();
      t.callable[method].mockRejectedValue(new Error('connection reset'));
      const result = await t.call(exchange());
      expect(failureOf(result)).toMatchObject({
        errorClass: 'unavailable',
        code: 'SOP_TOOL_UNAVAILABLE',
      });
      expectNothingStarted(t, result);
    });

    it('확인하는 동안 시한이 지나면 자식을 만들지 않고 시한으로 끝낸다', async () => {
      const t = setup();
      const controller = new AbortController();
      t.callable.loadParameters.mockImplementation((id) => {
        controller.abort(new DOMException('timed out', 'TimeoutError'));
        return Promise.resolve(PARAMETERS[id]);
      });
      const result = await t.call(exchange({ signal: controller.signal }));
      expect(failureOf(result).code).toBe('SOP_TOOL_TIMEOUT');
      expectNothingStarted(t, result);
    });
  });

  describe('시작 기록 뒤에 자식을 만들지 못했다', () => {
    it.each([
      ['not_found', 'SOP_TOOL_NO_WORKFLOW'],
      ['too_deep', 'SOP_TOOL_WORKFLOW_NOT_CALLABLE'],
      ['unavailable', 'SOP_TOOL_UNAVAILABLE'],
    ] as const)('%s 는 not_executed 로 끝맺는다', async (reason, code) => {
      const t = setup();
      t.runner.run.mockResolvedValue({ kind: 'not_started', reason });
      const result = await t.call(exchange());
      expect(failureOf(result)).toMatchObject({ code });
      expect(failureOf(result)).not.toHaveProperty('sourceCode');
      expect(result.calls).toEqual([
        expect.objectContaining({ outcome: 'failed', code }),
      ]);
      expect(result.calls[0]).not.toHaveProperty('childExecutionId');
      expect(t.ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
        errorCode: code,
      });
    });
  });

  describe('자식의 실패', () => {
    const failed = ended({
      completed: false,
      output: null,
      errorCode: 'HTTP_5XX',
    });

    it('읽기는 unavailable 이고 추적에 자식과 코드를 남긴다', async () => {
      const t = setup();
      t.runner.run.mockResolvedValue(failed);
      const result = await t.call();
      expect(failureOf(result)).toMatchObject({
        errorClass: 'unavailable',
        code: 'SOP_TOOL_UNAVAILABLE',
        sourceCode: 'HTTP_5XX',
      });
      expect(result.calls).toEqual([
        expect.objectContaining({
          outcome: 'failed',
          code: 'HTTP_5XX',
          childExecutionId: 'child-1',
        }),
      ]);
    });

    it('소유자 경로가 있는 읽기는 not_found 로 바꾸고 까닭은 추적에만 남긴다', async () => {
      const t = setup();
      t.runner.run.mockResolvedValue(failed);
      const result = await t.call({ contractId: 'address.checkOwn' });
      expect(failureOf(result)).toMatchObject({ code: 'SOP_TOOL_NOT_FOUND' });
      expect(failureOf(result)).not.toHaveProperty('sourceCode');
      expect(result.calls[0]).toMatchObject({
        code: 'HTTP_5XX',
        childExecutionId: 'child-1',
      });
    });

    it('쓰기는 unknown_outcome 이고 기록도 unknown 이다', async () => {
      const t = setup();
      t.runner.run.mockResolvedValue(ended({ completed: false, output: null }));
      const result = await t.call(exchange());
      expect(failureOf(result)).toMatchObject({
        errorClass: 'unknown_outcome',
        sourceCode: 'SUB_WORKFLOW_FAILED',
      });
      expect(result.calls[0].code).toBe('SUB_WORKFLOW_FAILED');
      expect(t.ledger.finish).toHaveBeenCalledWith('l-1', 'unknown', {
        errorCode: 'SOP_TOOL_UNKNOWN_OUTCOME',
      });
    });

    it.each([
      [
        '시한',
        () => new DOMException('timed out', 'TimeoutError'),
        'CALLER_WAIT_TIMEOUT',
        'SOP_TOOL_TIMEOUT',
      ],
      [
        '노드 취소',
        () => new Error('stopped'),
        'CALLER_ENDED',
        'SOP_TOOL_UNAVAILABLE',
      ],
      // 사용자가 부른 실행을 취소하면 자식에 에러 코드가 없다.
      [
        '사용자 취소',
        () => new Error('stopped'),
        undefined,
        'SOP_TOOL_UNAVAILABLE',
      ],
    ] as const)(
      '%s 으로 끊긴 자식은 던지지 않고 결과와 기록을 남긴다',
      async (_name, reason, errorCode, readCode) => {
        const stopping = (t: ReturnType<typeof setup>) => {
          const controller = new AbortController();
          t.runner.run.mockImplementation(() => {
            controller.abort(reason());
            return Promise.resolve(
              ended({
                completed: false,
                output: null,
                callerStopped: true,
                ...(errorCode ? { errorCode } : {}),
              }),
            );
          });
          return controller.signal;
        };
        const reading = setup();
        const read = await reading.call({
          contractId: 'address.checkOwn',
          signal: stopping(reading),
        });
        expect(failureOf(read).code).toBe(readCode);

        const writing = setup();
        const written = await writing.call(
          exchange({ signal: stopping(writing) }),
        );
        expect(failureOf(written).errorClass).toBe('unknown_outcome');
        expect(written.calls[0].childExecutionId).toBe('child-1');
        expect(writing.ledger.finish).toHaveBeenCalledWith('l-1', 'unknown', {
          errorCode: 'SOP_TOOL_UNKNOWN_OUTCOME',
        });
      },
    );

    it('시작 기록 뒤 부르기 전에 시한이 지났으면 자식을 만들지 않는다', async () => {
      const t = setup();
      const controller = new AbortController();
      t.ledger.start.mockImplementation(() => {
        controller.abort(new DOMException('timed out', 'TimeoutError'));
        return Promise.resolve({ kind: 'started', id: 'l-1' });
      });
      const result = await t.call(exchange({ signal: controller.signal }));
      expect(failureOf(result).code).toBe('SOP_TOOL_TIMEOUT');
      expect(t.runner.run).not.toHaveBeenCalled();
      expect(t.ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
        errorCode: 'SOP_TOOL_TIMEOUT',
      });
    });

    it('이미 지난 시한이면 아무것도 부르지 않는다', async () => {
      const t = setup();
      const result = await t.call({ signal: timedOut() });
      expect(failureOf(result).code).toBe('SOP_TOOL_TIMEOUT');
      expect(t.runner.run).not.toHaveBeenCalled();
    });

    it('자식이 끝난 쓰기의 응답이 규격과 다르면 기록은 unknown 이다', async () => {
      const t = setup();
      t.runner.run.mockResolvedValue(ended({ output: { other: 1 } }));
      const result = await t.call(exchange());
      expect(failureOf(result).code).toBe('SOP_TOOL_OUTPUT_MISMATCH');
      expect(t.ledger.finish).toHaveBeenCalledWith('l-1', 'unknown', {
        errorCode: 'SOP_TOOL_OUTPUT_MISMATCH',
      });
    });
  });

  describe('dry-run', () => {
    it.each(['address.check', 'exchange.createOwn'])(
      '%s 는 자식을 만들지 않고 모의 응답으로 끝난다',
      async (contractId) => {
        const t = setup();
        // 부르는 함수를 주지 않아도 된다.
        const result = await t.executor.call(
          makeCall({ contractId, dryRun: true }),
        );
        expect(result).toMatchObject({ ok: true, dryRun: true });
        expect(result.calls.map((c) => c.outcome)).toEqual(
          contractId === 'address.check' ? ['mocked'] : ['mocked', 'mocked'],
        );
        for (const record of result.calls) {
          expect(record).not.toHaveProperty('childExecutionId');
        }
        expect(t.ledger.start).not.toHaveBeenCalled();
      },
    );

    it('부르기 전 확인은 dry-run 에서도 본다', async () => {
      const t = setup();
      t.callable.waitsForUserInput.mockResolvedValue(true);
      const result = await t.call(exchange({ dryRun: true }));
      expect(failureOf(result).code).toBe('SOP_TOOL_WORKFLOW_NOT_CALLABLE');
    });
  });

  it('부르는 함수 없이 실제로 부르려 하면 기록을 남기기 전에 던진다', async () => {
    const t = setup();
    await expect(t.executor.call(makeCall(exchange()))).rejects.toThrow(
      'workflow runner',
    );
    expect(t.ledger.start).not.toHaveBeenCalled();
  });
});
