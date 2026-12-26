import { Logger, NotFoundException } from '@nestjs/common';
import { IntegrationError } from '../../../nodes/integration/_base/integration-error';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import {
  isOpFailure,
  type OpFailure,
} from '../../../nodes/integration/_ops/integration-ops.types';
import type { Integration } from '../../integrations/entities/integration.entity';
import type { IntegrationsService } from '../../integrations/integrations.service';
import type {
  CompiledProcedureBook,
  ProcedureBookBinding,
  ProcedureBookTool,
} from '../book';
import { args, makeTool } from './__test-utils__/tool-fixtures';
import type { SopGuideSearch } from './sop-guide-search';
import type { SopKnowledgeSearch } from './sop-knowledge-search';
import { CAFE24_CLAIM_CREATE_OPERATIONS } from './sop-tool-claim-state';
import { sopToolFailure } from './sop-tool-codes';
import type { SopToolContracts } from './sop-tool-contracts';
import { SopToolExecutor } from './sop-tool-executor';
import type { SopToolWorkflows } from './sop-tool-workflows';
import { idempotencyKeyOf } from './sop-tool-keys';
import type { SopToolLedger } from './sop-tool-ledger';
import type { SopToolCall, SopToolResult } from './sop-tool.types';

const actionKey = {
  executionId: 'e-1',
  nodeId: 'n-1',
  caseId: 'c-1',
  pendingActionId: 'p-1',
};

const lookupTool = makeTool({
  id: 'order_lookup',
  input: { orderId: { kind: 'string' } },
  output: { status: { kind: 'enum', values: ['paid', 'shipped'] } },
  binding: {
    service: 'http',
    method: 'GET',
    path: '/orders/{id}',
    params: { path: { id: '$input.orderId' } },
    output: { status: 'order.status' },
  },
} as Partial<ProcedureBookTool>);

const returnTool = makeTool({
  id: 'return_request',
  type: 'create',
  input: { orderId: { kind: 'string' } },
  output: { returnId: { kind: 'string' } },
  binding: {
    service: 'http',
    method: 'POST',
    path: '/orders/{id}/returns',
    params: { path: { id: '$input.orderId' }, body: { reason: 'broken' } },
    output: { returnId: 'id' },
  },
} as Partial<ProcedureBookTool>);

const integration = {
  id: 'int-1',
  name: 'Shop',
  serviceType: 'http',
  status: 'connected',
} as Integration;

function setup(tools: ProcedureBookTool[] = [lookupTool, returnTool]) {
  const compiled = {
    tools,
    ontology: { classes: [{ identifier: 'orderId' }] },
    guides: [
      { id: 'return-policy', title: 'T', body: 'B', acl: { roles: [] } },
    ],
  } as unknown as CompiledProcedureBook;
  const contracts = { find: jest.fn().mockResolvedValue(compiled) };
  // operation 메타데이터 · 권한 범위 판정은 실제 실행 층 것을 쓴다. 보내기(`run`)만 가짜다.
  const realOps = new IntegrationOps();
  const ops = {
    run: jest.fn(),
    describe: jest.fn(realOps.describe.bind(realOps)),
    scopeStatus: jest.fn(realOps.scopeStatus.bind(realOps)),
  };
  const integrations = {
    getForExecution: jest.fn().mockResolvedValue(integration),
  };
  const ledger = {
    start: jest.fn().mockResolvedValue({ kind: 'started', id: 'l-1' }),
    finish: jest.fn().mockResolvedValue(undefined),
  };
  const guides = { search: jest.fn() };
  const knowledge = { search: jest.fn() };
  const executor = new SopToolExecutor(
    contracts as unknown as SopToolContracts,
    ops as unknown as IntegrationOps,
    integrations as unknown as IntegrationsService,
    ledger as unknown as SopToolLedger,
    guides as unknown as SopGuideSearch,
    knowledge as unknown as SopKnowledgeSearch,
    { check: jest.fn() } as unknown as SopToolWorkflows,
  );
  return {
    executor,
    contracts,
    ops,
    integrations,
    ledger,
    guides,
    knowledge,
    compiled,
  };
}

function call(overrides: Partial<SopToolCall> = {}): SopToolCall {
  return {
    workspaceId: 'ws-1',
    bookVersionId: 'v-1',
    contractId: 'order_lookup',
    args: args({ orderId: 'A-1' }),
    principal: { userId: 'member-1', source: null },
    connections: {
      http: { integrationId: 'int-1', fromExpression: false },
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
    ...overrides,
  };
}

function respond(body: unknown, status = 200) {
  return {
    kind: 'response',
    status,
    body: typeof body === 'string' ? body : JSON.stringify(body),
    meta: {},
    durationMs: 1,
  };
}

/** 실패 결과에서 분류 · 코드만. */
function failureOf(result: SopToolResult) {
  if (result.ok) throw new Error('expected a failure');
  return { errorClass: result.errorClass, code: result.code };
}

describe('SopToolExecutor — step 1 to 3 failures', () => {
  it('returns CONTRACT_NOT_FOUND when the version is not the workspace one', async () => {
    const { executor, contracts, ops } = setup();
    contracts.find.mockResolvedValue(null);
    const result = await executor.call(call());
    expect(failureOf(result)).toEqual({
      errorClass: 'auth',
      code: 'SOP_TOOL_CONTRACT_NOT_FOUND',
    });
    expect(contracts.find).toHaveBeenCalledWith('ws-1', 'v-1');
    expect(ops.run).not.toHaveBeenCalled();
  });

  it('returns CONTRACT_NOT_FOUND for an unknown contract id', async () => {
    const { executor } = setup();
    const result = await executor.call(call({ contractId: 'nope' }));
    expect(failureOf(result).code).toBe('SOP_TOOL_CONTRACT_NOT_FOUND');
  });

  it('returns UNAVAILABLE when the version cannot be read', async () => {
    const { executor, contracts } = setup();
    contracts.find.mockRejectedValue(new Error('db down'));
    expect(failureOf(await executor.call(call()))).toEqual({
      errorClass: 'unavailable',
      code: 'SOP_TOOL_UNAVAILABLE',
    });
  });

  it('refuses a write contract without action key before anything else', async () => {
    const { executor, ops, ledger } = setup();
    const result = await executor.call(call({ contractId: 'return_request' }));
    expect(failureOf(result).code).toBe('SOP_TOOL_CALL_INVALID');
    expect(result.effect).toBe('create');
    expect(ops.run).not.toHaveBeenCalled();
    expect(ledger.start).not.toHaveBeenCalled();
  });

  it('returns BINDING_INVALID for a data contract without binding', async () => {
    const { executor } = setup([makeTool({ id: 'x' })]);
    expect(failureOf(await executor.call(call({ contractId: 'x' }))).code).toBe(
      'SOP_TOOL_BINDING_INVALID',
    );
  });

  it('returns NO_CONNECTION when the binding service has no connection', async () => {
    const { executor, ops } = setup();
    const result = await executor.call(call({ connections: {} }));
    expect(failureOf(result).code).toBe('SOP_TOOL_NO_CONNECTION');
    expect(ops.run).not.toHaveBeenCalled();
  });

  it('answers not_found without principal when the binding uses the principal', async () => {
    const tool = makeTool({
      ...lookupTool,
      binding: {
        ...lookupTool.binding,
        params: {
          path: { id: '$input.orderId' },
          query: { member: '$principal.userId' },
        },
      },
    } as Partial<ProcedureBookTool>);
    const { executor, ops } = setup([tool]);
    const result = await executor.call(call({ principal: null }));
    expect(result).toMatchObject({
      ...sopToolFailure('SOP_TOOL_NOT_FOUND'),
      owner: { required: false, method: null, result: 'no_principal' },
      calls: [],
    });
    expect(ops.run).not.toHaveBeenCalled();
  });

  it('denies a role the caller does not have', async () => {
    const tool = makeTool({ ...lookupTool, requiredRoles: ['staff'] });
    const { executor } = setup([tool]);
    expect(failureOf(await executor.call(call())).code).toBe(
      'SOP_TOOL_ROLE_DENIED',
    );
  });

  it('lets customer roles pass only with a principal', async () => {
    const tool = makeTool({ ...lookupTool, requiredRoles: ['customer'] });
    const { executor, ops } = setup([tool]);
    ops.run.mockResolvedValue(respond({ order: { status: 'paid' } }));
    expect((await executor.call(call())).ok).toBe(true);
    expect(failureOf(await executor.call(call({ principal: null }))).code).toBe(
      'SOP_TOOL_ROLE_DENIED',
    );
  });

  it('gives runner the same roles it checks: customer for a principal, none otherwise', () => {
    const { executor } = setup();
    expect(executor.principalRoles({ userId: 'm_1', source: null })).toEqual([
      'customer',
    ]);
    expect(executor.principalRoles({ userId: '', source: null })).toEqual([]);
    expect(executor.principalRoles(null)).toEqual([]);
  });

  it('blocks owner contracts whose binding has no owner', async () => {
    const owned = makeTool({ ...lookupTool, access: 'owner' });
    const { executor, ops } = setup([owned]);
    const result = await executor.call(call());
    expect(result).toMatchObject({
      code: 'SOP_TOOL_BINDING_INVALID',
      owner: { required: true, method: null, result: null },
    });
    expect(ops.run).not.toHaveBeenCalled();
  });

  it('blocks owner contracts without principal as not_found', async () => {
    const owned = makeTool({ ...lookupTool, access: 'owner' });
    const { executor } = setup([owned]);
    expect(await executor.call(call({ principal: null }))).toMatchObject({
      code: 'SOP_TOOL_NOT_FOUND',
      owner: { required: true, result: 'no_principal' },
    });
  });

  it('returns BINDING_INVALID for an operation the exec layer does not know', async () => {
    const tool = makeTool({
      id: 'c',
      binding: { service: 'cafe24', operation: 'no_such_operation' },
    } as Partial<ProcedureBookTool>);
    const { executor, ops } = setup([tool]);
    const result = await executor.call(
      call({
        contractId: 'c',
        connections: {
          cafe24: { integrationId: 'i', fromExpression: false, mallId: 'm' },
        },
      }),
    );
    expect(failureOf(result).code).toBe('SOP_TOOL_BINDING_INVALID');
    expect(ops.run).not.toHaveBeenCalled();
  });

  it('returns INVALID_INPUT for input that does not match the contract', async () => {
    const { executor, ops } = setup();
    expect(
      failureOf(await executor.call(call({ args: args({ orderId: 3 }) }))),
    ).toEqual({ errorClass: 'invalid_input', code: 'SOP_TOOL_INVALID_INPUT' });
    expect(
      failureOf(
        await executor.call(
          call({ args: args({ orderId: 'A-1' }, 'llm-composed') }),
        ),
      ).code,
    ).toBe('SOP_TOOL_INVALID_INPUT');
    expect(ops.run).not.toHaveBeenCalled();
  });

  it('returns INVALID_INPUT for a .. placeholder value', async () => {
    const { executor, ops } = setup();
    expect(
      failureOf(await executor.call(call({ args: args({ orderId: '..' }) })))
        .code,
    ).toBe('SOP_TOOL_INVALID_INPUT');
    expect(ops.run).not.toHaveBeenCalled();
  });

  describe('order of the checks', () => {
    const unknownOperation = {
      binding: { service: 'cafe24', operation: 'no_such_operation' },
    } as Partial<ProcedureBookTool>;
    const cafe24 = {
      cafe24: { integrationId: 'i', fromExpression: false, mallId: 'm' },
    };

    it('reports a missing action key before a missing binding', async () => {
      const { executor } = setup([makeTool({ id: 'x', type: 'create' })]);
      expect(
        failureOf(await executor.call(call({ contractId: 'x' }))).code,
      ).toBe('SOP_TOOL_CALL_INVALID');
    });

    it.each<[string, Partial<ProcedureBookTool>]>([
      ['an unknown operation', unknownOperation],
      ['an unusable combination', { access: 'owner' }],
    ])('reports a denied role before %s', async (_label, overrides) => {
      const tool = makeTool({
        ...lookupTool,
        requiredRoles: ['staff'],
        ...overrides,
      });
      const { executor } = setup([tool]);
      const result = await executor.call(
        call({ connections: { ...call().connections, ...cafe24 } }),
      );
      expect(failureOf(result).code).toBe('SOP_TOOL_ROLE_DENIED');
    });

    it('reports an unknown operation before an input that does not match', async () => {
      const { executor } = setup([
        makeTool({ ...lookupTool, ...unknownOperation }),
      ]);
      const result = await executor.call(
        call({ args: args({ orderId: 3 }), connections: cafe24 }),
      );
      expect(failureOf(result).code).toBe('SOP_TOOL_BINDING_INVALID');
    });
  });
});

describe('SopToolExecutor — read calls', () => {
  it('calls the exec layer once and keeps only mapped output', async () => {
    const { executor, ops, ledger } = setup();
    ops.run.mockResolvedValue(
      respond({ order: { status: 'paid', secret: 'x' } }),
    );
    const result = await executor.call(call());
    expect(result).toMatchObject({
      ok: true,
      output: { status: 'paid' },
      replayed: false,
      droppedRows: 0,
      effect: 'read',
      dryRun: false,
      owner: { required: false, method: null, result: null },
      calls: [
        {
          purpose: 'main',
          contractId: 'order_lookup',
          service: 'http',
          operation: 'GET /orders/{id}',
          outcome: 'response',
          status: 200,
        },
      ],
    });
    expect(ops.run).toHaveBeenCalledTimes(1);
    const [target, ctx] = ops.run.mock.calls[0];
    expect(target).toEqual({
      service: 'http',
      baseUrlOnly: true,
      request: {
        method: 'GET',
        url: '/orders/A-1',
        headers: { Accept: 'application/json' },
        responseType: 'text',
      },
    });
    expect(ctx).toMatchObject({
      nodeExecutionId: 'ne-1',
      workflowId: 'wf-1',
      nodeId: 'n-1',
      dryRun: 'off',
    });
    expect(ledger.start).not.toHaveBeenCalled();
  });

  it('acquires the connection with the node id and fromExpression', async () => {
    const { executor, ops, integrations } = setup();
    ops.run.mockImplementation(
      async (_t: unknown, _c: unknown, acquire: () => Promise<unknown>) => {
        expect(await acquire()).toBe(integration);
        return respond({ order: { status: 'paid' } });
      },
    );
    await executor.call(
      call({
        connections: { http: { integrationId: 'int-1', fromExpression: true } },
      }),
    );
    expect(integrations.getForExecution).toHaveBeenCalledWith('int-1', 'ws-1', {
      nodeId: 'n-1',
      fromExpression: true,
    });
  });

  it.each([
    [
      new NotFoundException({ code: 'RESOURCE_NOT_FOUND' }),
      'RESOURCE_NOT_FOUND',
    ],
    [new Error('boom'), 'INTEGRATION_CALL_FAILED'],
    [
      new IntegrationError('INTEGRATION_NOT_CONNECTED', 'disconnected'),
      'INTEGRATION_NOT_CONNECTED',
    ],
    [null, 'INTEGRATION_TYPE_MISMATCH'],
  ])(
    'turns acquire failure %p into auth with sourceCode',
    async (thrown, source) => {
      const { executor, ops, integrations } = setup();
      if (thrown === null) {
        integrations.getForExecution.mockResolvedValue({
          ...integration,
          serviceType: 'cafe24',
        });
      } else {
        integrations.getForExecution.mockRejectedValue(thrown);
      }
      ops.run.mockImplementation(
        async (_t: unknown, _c: unknown, acquire: () => Promise<unknown>) =>
          (await acquire()) as OpFailure,
      );
      const result = await executor.call(call());
      expect(result).toMatchObject({
        ok: false,
        errorClass: 'auth',
        code: 'SOP_TOOL_AUTH_FAILED',
        sourceCode: source,
      });
      expect(result.calls).toEqual([
        expect.objectContaining({ outcome: 'failed', code: source }),
      ]);
    },
  );

  it('rethrows an abort while acquiring so that the exec layer judges it', async () => {
    const { executor, ops, integrations } = setup();
    const aborted = new DOMException('cancel', 'AbortError');
    integrations.getForExecution.mockRejectedValue(aborted);
    ops.run.mockImplementation(
      async (_t: unknown, _c: unknown, acquire: () => Promise<unknown>) =>
        (await acquire()) as OpFailure,
    );
    await expect(executor.call(call())).rejects.toBe(aborted);
  });

  it('reads no body for a HEAD binding', async () => {
    const tool = makeTool({
      ...lookupTool,
      output: {},
      binding: { ...lookupTool.binding, method: 'HEAD', output: {} },
    } as Partial<ProcedureBookTool>);
    const { executor, ops } = setup([tool]);
    ops.run.mockResolvedValue(respond('<html>'));
    expect(await executor.call(call())).toMatchObject({ ok: true, output: {} });
  });

  it('maps a 404 to not_found without sourceCode', async () => {
    const { executor, ops } = setup();
    ops.run.mockResolvedValue({
      kind: 'failed',
      code: 'HTTP_4XX',
      message: 'HTTP 404',
      requestSent: true,
      status: 404,
    });
    const result = await executor.call(call());
    expect(result).toMatchObject(sopToolFailure('SOP_TOOL_NOT_FOUND'));
    expect(result).not.toHaveProperty('sourceCode');
    expect(result.calls[0]).toMatchObject({ outcome: 'failed', status: 404 });
  });

  it.each([
    ['<html>'],
    [JSON.stringify({ order: { status: 'lost' } })],
    [JSON.stringify({ order: {} })],
  ])('returns OUTPUT_MISMATCH for body %p', async (body) => {
    const { executor, ops } = setup();
    ops.run.mockResolvedValue(respond(body));
    expect(failureOf(await executor.call(call()))).toEqual({
      errorClass: 'output_mismatch',
      code: 'SOP_TOOL_OUTPUT_MISMATCH',
    });
  });

  it('returns TIMEOUT when the deadline passed before the call', async () => {
    const { executor, ops } = setup();
    const signal = AbortSignal.abort(
      new DOMException('deadline', 'TimeoutError'),
    );
    expect(failureOf(await executor.call(call({ signal })))).toEqual({
      errorClass: 'unavailable',
      code: 'SOP_TOOL_TIMEOUT',
    });
    expect(ops.run).not.toHaveBeenCalled();
  });

  it('rethrows a cancellation', async () => {
    const { executor } = setup();
    const reason = new DOMException('cancel', 'AbortError');
    await expect(
      executor.call(call({ signal: AbortSignal.abort(reason) })),
    ).rejects.toBe(reason);
  });

  it('rethrows a cancellation the exec layer threw', async () => {
    const { executor, ops } = setup();
    const err = new DOMException('cancel', 'AbortError');
    ops.run.mockRejectedValue(err);
    await expect(executor.call(call())).rejects.toBe(err);
  });
});

describe('SopToolExecutor — write calls', () => {
  const writeCall = (overrides: Partial<SopToolCall> = {}) =>
    call({ contractId: 'return_request', actionKey, ...overrides });

  it('records the call, sends once with Idempotency-Key and finishes succeeded', async () => {
    const { executor, ops, ledger } = setup();
    ops.run.mockResolvedValue(respond({ id: 'r-1' }, 201));
    const result = await executor.call(writeCall({ targetKey: ['A-1'] }));
    expect(result).toMatchObject({
      ok: true,
      output: { returnId: 'r-1' },
      replayed: false,
      effect: 'create',
    });
    expect(ledger.start).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      executionId: 'e-1',
      actionKey: '["e-1","n-1","c-1","p-1"]',
      targetKey: '["int-1","POST /orders/{id}/returns","A-1"]',
      contractId: 'return_request',
      service: 'http',
      operation: 'POST /orders/{id}/returns',
      integrationId: 'int-1',
      calledWorkflowId: null,
    });
    const [target] = ops.run.mock.calls[0];
    expect(target).toMatchObject({
      declaredEffect: 'write',
      request: {
        method: 'POST',
        url: '/orders/A-1/returns',
        body: { reason: 'broken' },
        headers: { 'Idempotency-Key': idempotencyKeyOf(actionKey) },
      },
    });
    expect(ledger.finish).toHaveBeenCalledWith('l-1', 'succeeded', {
      output: { returnId: 'r-1' },
    });
  });

  it('replays a succeeded record without sending', async () => {
    const { executor, ops, ledger } = setup();
    ledger.start.mockResolvedValue({
      kind: 'replay',
      output: { returnId: 'r-1' },
    });
    const result = await executor.call(writeCall());
    expect(result).toMatchObject({
      ok: true,
      output: { returnId: 'r-1' },
      replayed: true,
      calls: [],
    });
    expect(ops.run).not.toHaveBeenCalled();
    expect(ledger.finish).not.toHaveBeenCalled();
  });

  it.each([
    ['already_started', 'unknown_outcome', 'SOP_TOOL_ALREADY_STARTED'],
    ['unavailable', 'unavailable', 'SOP_TOOL_LEDGER_UNAVAILABLE'],
    ['target_busy', 'unavailable', 'SOP_TOOL_TARGET_BUSY'],
  ])('stops on ledger %s', async (kind, errorClass, code) => {
    const { executor, ops, ledger } = setup();
    ledger.start.mockResolvedValue({ kind });
    expect(failureOf(await executor.call(writeCall()))).toEqual({
      errorClass,
      code,
    });
    expect(ops.run).not.toHaveBeenCalled();
    expect(ledger.finish).not.toHaveBeenCalled();
  });

  it.each([
    [
      {
        kind: 'failed',
        code: 'HTTP_5XX',
        message: 'm',
        requestSent: true,
        status: 502,
      },
      'unknown',
      'SOP_TOOL_UNKNOWN_OUTCOME',
    ],
    [
      {
        kind: 'failed',
        code: 'HTTP_4XX',
        message: 'm',
        requestSent: true,
        status: 409,
      },
      'not_executed',
      'SOP_TOOL_REJECTED',
    ],
    [
      {
        kind: 'failed',
        code: 'HTTP_TRANSPORT_FAILED',
        message: 'm',
        requestSent: true,
        timedOut: true,
      },
      'unknown',
      'SOP_TOOL_UNKNOWN_OUTCOME',
    ],
    [
      {
        kind: 'failed',
        code: 'HTTP_TRANSPORT_FAILED',
        message: 'm',
        requestSent: false,
      },
      'not_executed',
      'SOP_TOOL_UNAVAILABLE',
    ],
    [respond({ unexpected: true }, 201), 'unknown', 'SOP_TOOL_OUTPUT_MISMATCH'],
  ])('finishes the record by outcome %#', async (opResult, state, code) => {
    const { executor, ops, ledger } = setup();
    ops.run.mockResolvedValue(opResult);
    expect(failureOf(await executor.call(writeCall())).code).toBe(code);
    expect(ledger.finish).toHaveBeenCalledWith('l-1', state, {
      errorCode: code,
    });
  });

  it('finishes unknown when the response mapping fails after a success response', async () => {
    const malformed = makeTool({
      ...returnTool,
      binding: { ...returnTool.binding!, output: { returnId: 'items[' } },
    });
    const { executor, ops, ledger } = setup([lookupTool, malformed]);
    ops.run.mockResolvedValue(respond({ id: 'r-1' }, 201));
    expect(failureOf(await executor.call(writeCall())).code).toBe(
      'SOP_TOOL_BINDING_INVALID',
    );
    expect(ledger.finish).toHaveBeenCalledWith('l-1', 'unknown', {
      errorCode: 'SOP_TOOL_BINDING_INVALID',
    });
  });

  it.each([
    [{ kind: 'target_busy' }],
    [{ kind: 'already_started' }],
    [{ kind: 'unavailable' }],
    [{ kind: 'replay', output: { returnId: 'r-1' } }],
  ])(
    'answers TIMEOUT when the deadline passed while the ledger answered %o',
    async (answer) => {
      const { executor, ops, ledger } = setup();
      const controller = new AbortController();
      ledger.start.mockImplementation(async () => {
        controller.abort(new DOMException('deadline', 'TimeoutError'));
        return answer;
      });
      const result = await executor.call(
        writeCall({ signal: controller.signal }),
      );
      expect(failureOf(result)).toEqual({
        errorClass: 'unavailable',
        code: 'SOP_TOOL_TIMEOUT',
      });
      expect(ops.run).not.toHaveBeenCalled();
      expect(ledger.finish).not.toHaveBeenCalled();
    },
  );

  it('rethrows an engine cancellation that came while the ledger answered', async () => {
    const { executor, ledger } = setup();
    const controller = new AbortController();
    ledger.start.mockImplementation(async () => {
      controller.abort(new DOMException('cancel', 'AbortError'));
      return { kind: 'target_busy' };
    });
    await expect(
      executor.call(writeCall({ signal: controller.signal })),
    ).rejects.toThrow('cancel');
  });

  it('leaves the record started when the exec layer throws a cancellation', async () => {
    const { executor, ops, ledger } = setup();
    ops.run.mockRejectedValue(new DOMException('cancel', 'AbortError'));
    await expect(executor.call(writeCall())).rejects.toThrow('cancel');
    expect(ledger.finish).not.toHaveBeenCalled();
  });

  it('marks not_executed when the signal ended after recording but before sending', async () => {
    const { executor, ops, ledger } = setup();
    const controller = new AbortController();
    ledger.start.mockImplementation(async () => {
      controller.abort(new DOMException('deadline', 'TimeoutError'));
      return { kind: 'started', id: 'l-1' };
    });
    const result = await executor.call(
      writeCall({ signal: controller.signal }),
    );
    expect(failureOf(result).code).toBe('SOP_TOOL_TIMEOUT');
    expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
      errorCode: 'SOP_TOOL_TIMEOUT',
    });
    expect(ops.run).not.toHaveBeenCalled();
  });

  it('marks not_executed without an error code when an engine cancellation came before sending', async () => {
    const { executor, ops, ledger } = setup();
    const controller = new AbortController();
    const reason = new DOMException('cancel', 'AbortError');
    ledger.start.mockImplementation(async () => {
      controller.abort(reason);
      return { kind: 'started', id: 'l-1' };
    });
    await expect(
      executor.call(writeCall({ signal: controller.signal })),
    ).rejects.toBe(reason);
    expect(ledger.finish).toHaveBeenCalledTimes(1);
    expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {});
    expect(ops.run).not.toHaveBeenCalled();
  });

  it('passes dry-run to the exec layer and returns the mock output without a record', async () => {
    const { executor, ops, ledger } = setup();
    ops.run.mockResolvedValue({ kind: 'mocked', wouldHaveCalled: {} });
    const result = await executor.call(writeCall({ dryRun: true }));
    expect(result).toMatchObject({
      ok: true,
      output: { returnId: 'dry-run' },
      dryRun: true,
      calls: [expect.objectContaining({ outcome: 'mocked' })],
    });
    expect(ops.run.mock.calls[0][1]).toMatchObject({ dryRun: 'writes' });
    expect(ledger.start).not.toHaveBeenCalled();
  });
});

/**
 * `returns: guides` 계약은 바인딩 · 연결 · 2단계를 보지 않고 안내 문서 검색으로 간다(`CLE-SOP-TOOL-STEPS` 「승인 버전과
 * 계약」 4번). 검색 자체는 `sop-guide-search.spec.ts` 가 본다.
 */
describe('SopToolExecutor — guide search contracts', () => {
  const searchTool = makeTool({
    id: 'guide_search',
    input: { query: { kind: 'string' } },
    returns: 'guides',
  } as Partial<ProcedureBookTool>);
  const rows = [{ docId: 'return-policy', title: 'T', body: 'B', score: 0.5 }];

  it('hands the call and the version guides to the search and wraps the rows', async () => {
    const { executor, guides, compiled, ops, integrations, ledger } = setup([
      searchTool,
    ]);
    guides.search.mockResolvedValue({ ok: true, rows });
    const searchCall = call({
      contractId: 'guide_search',
      args: args({ query: '반품하고 싶어요' }),
      connections: {},
    });
    const result = await executor.call(searchCall);
    expect(guides.search).toHaveBeenCalledWith(searchCall, compiled.guides);
    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        output: { rows },
        replayed: false,
        droppedRows: 0,
        effect: 'read',
        owner: { required: false, method: null, result: null },
        dryRun: false,
        calls: [],
      }),
    );
    expect(ops.run).not.toHaveBeenCalled();
    expect(integrations.getForExecution).not.toHaveBeenCalled();
    expect(ledger.start).not.toHaveBeenCalled();
  });

  it('reports effect read and needs no action key even for a write-typed search contract', async () => {
    const { executor, guides } = setup([
      makeTool({ ...searchTool, type: 'create' }),
    ]);
    guides.search.mockResolvedValue({ ok: true, rows: [] });
    const result = await executor.call(
      call({ contractId: 'guide_search', args: args({ query: 'q' }) }),
    );
    expect(result.ok).toBe(true);
    expect(result.effect).toBe('read');
  });

  it('searches the same way in dry-run', async () => {
    const { executor, guides } = setup([searchTool]);
    guides.search.mockResolvedValue({ ok: true, rows });
    const result = await executor.call(
      call({
        contractId: 'guide_search',
        args: args({ query: 'q' }),
        dryRun: true,
      }),
    );
    expect(guides.search).toHaveBeenCalledTimes(1);
    expect(result).toEqual(
      expect.objectContaining({ ok: true, output: { rows }, dryRun: false }),
    );
  });

  it('passes a search failure through with the common fields', async () => {
    const { executor, guides } = setup([searchTool]);
    guides.search.mockResolvedValue({
      ok: false,
      failure: sopToolFailure('SOP_TOOL_SEARCH_UNAVAILABLE'),
    });
    const result = await executor.call(
      call({ contractId: 'guide_search', args: args({ query: 'q' }) }),
    );
    expect(failureOf(result)).toEqual({
      errorClass: 'unavailable',
      code: 'SOP_TOOL_SEARCH_UNAVAILABLE',
    });
    expect(result.effect).toBe('read');
    expect(result.calls).toEqual([]);
  });

  it('rethrows what the search throws on a non-deadline abort', async () => {
    const { executor, guides } = setup([searchTool]);
    const reason = new Error('cancelled');
    guides.search.mockRejectedValue(reason);
    await expect(
      executor.call(
        call({ contractId: 'guide_search', args: args({ query: 'q' }) }),
      ),
    ).rejects.toBe(reason);
  });

  it('does not search when the deadline passed before the contract was found', async () => {
    const { executor, guides } = setup([searchTool]);
    const controller = new AbortController();
    controller.abort(new DOMException('deadline', 'TimeoutError'));
    const result = await executor.call(
      call({
        contractId: 'guide_search',
        args: args({ query: 'q' }),
        signal: controller.signal,
      }),
    );
    expect(failureOf(result).code).toBe('SOP_TOOL_TIMEOUT');
    expect(guides.search).not.toHaveBeenCalled();
  });
});

/**
 * `source: knowledge_base` 계약은 절차집 안이 아니라 노드가 고른 지식 저장소에서 찾는다
 * (`CLE-SOP-TOOL-SERVICE-KB`). 검색 자체는 `sop-knowledge-search.spec.ts` 가 본다.
 */
describe('SopToolExecutor — knowledge base search contracts', () => {
  const searchTool = makeTool({
    id: 'kb_search',
    input: { query: { kind: 'string' } },
    returns: 'guides',
    source: 'knowledge_base',
  } as Partial<ProcedureBookTool>);
  const rows = [
    { docId: 'd-1', title: 'T', body: 'B', score: 0.8, chunkId: 'c-1' },
  ];
  const knowledgeBase = { id: 'kb-1', name: '고객 안내' };

  it('hands the call to the knowledge base search and returns the rows with the knowledge base', async () => {
    const { executor, guides, knowledge, ops, integrations, ledger } = setup([
      searchTool,
    ]);
    knowledge.search.mockResolvedValue({ ok: true, rows, knowledgeBase });
    const searchCall = call({
      contractId: 'kb_search',
      args: args({ query: '배송 기간' }),
      connections: {},
      knowledgeBase: { id: 'kb-1', threshold: 0.7 },
    });
    const result = await executor.call(searchCall);
    expect(knowledge.search).toHaveBeenCalledWith(searchCall);
    expect(guides.search).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        output: { rows, knowledgeBase },
        replayed: false,
        droppedRows: 0,
        effect: 'read',
        owner: { required: false, method: null, result: null },
        dryRun: false,
        calls: [],
      }),
    );
    expect(ops.run).not.toHaveBeenCalled();
    expect(integrations.getForExecution).not.toHaveBeenCalled();
    expect(ledger.start).not.toHaveBeenCalled();
  });

  it('searches the same way in dry-run', async () => {
    const { executor, knowledge } = setup([searchTool]);
    knowledge.search.mockResolvedValue({ ok: true, rows, knowledgeBase });
    const result = await executor.call(
      call({
        contractId: 'kb_search',
        args: args({ query: 'q' }),
        dryRun: true,
      }),
    );
    expect(knowledge.search).toHaveBeenCalledTimes(1);
    expect(result).toEqual(
      expect.objectContaining({ ok: true, dryRun: false }),
    );
  });

  it('passes a search failure through with the common fields', async () => {
    const { executor, knowledge } = setup([searchTool]);
    knowledge.search.mockResolvedValue({
      ok: false,
      failure: sopToolFailure('SOP_TOOL_SEARCH_NOT_CONFIGURED'),
    });
    const result = await executor.call(
      call({ contractId: 'kb_search', args: args({ query: 'q' }) }),
    );
    expect(failureOf(result)).toEqual({
      errorClass: 'auth',
      code: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
    });
    expect(result.effect).toBe('read');
    expect(result.calls).toEqual([]);
  });

  it('rethrows what the search throws on a non-deadline abort', async () => {
    const { executor, knowledge } = setup([searchTool]);
    const reason = new Error('cancelled');
    knowledge.search.mockRejectedValue(reason);
    await expect(
      executor.call(
        call({ contractId: 'kb_search', args: args({ query: 'q' }) }),
      ),
    ).rejects.toBe(reason);
  });
});

/**
 * dry-run 에서 무엇을 보내는지는 실제 실행 층의 판정으로 본다(`CLE-SOP-TOOL-STEPS` 「4단계 dry-run」,
 * `CLE-EXEC-RERUN-DRYRUN` 「부수효과 판정」). 연결 얻기를 실패시켜 실제로 보내려 한 호출은 `acquire` 를 부르고 실패로
 * 끝나게 한다. 모의 응답으로 대신한 호출은 연결을 얻지 않는다.
 */
describe('SopToolExecutor — dry-run judgment by the exec layer', () => {
  function realOpsSetup(tool: ProcedureBookTool) {
    const base = setup([tool]);
    base.integrations.getForExecution.mockRejectedValue(
      new NotFoundException('integration missing'),
    );
    const executor = new SopToolExecutor(
      base.contracts as unknown as SopToolContracts,
      new IntegrationOps(),
      base.integrations as unknown as IntegrationsService,
      base.ledger as unknown as SopToolLedger,
      base.guides as unknown as SopGuideSearch,
      base.knowledge as unknown as SopKnowledgeSearch,
      { check: jest.fn() } as unknown as SopToolWorkflows,
    );
    return { ...base, executor };
  }

  function readTool(method: string) {
    return makeTool({
      ...lookupTool,
      binding: { ...lookupTool.binding!, method },
    } as Partial<ProcedureBookTool>);
  }

  it.each(['GET', 'HEAD'])(
    'tries to send a read contract bound to %s',
    async (method) => {
      const { executor, integrations } = realOpsSetup(readTool(method));
      const result = await executor.call(call({ dryRun: true }));
      expect(result.ok).toBe(false);
      expect(result.dryRun).toBe(false);
      expect(result.calls).toEqual([
        expect.objectContaining({ purpose: 'main', outcome: 'failed' }),
      ]);
      expect(integrations.getForExecution).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'answers a read contract bound to %s with the mock output',
    async (method) => {
      const { executor, integrations } = realOpsSetup(readTool(method));
      const result = await executor.call(call({ dryRun: true }));
      expect(result).toMatchObject({
        ok: true,
        dryRun: true,
        output: { status: 'paid' },
        calls: [expect.objectContaining({ outcome: 'mocked' })],
      });
      expect(integrations.getForExecution).not.toHaveBeenCalled();
    },
  );

  it('marks a read answered by the shop in a dry-run as not mocked', async () => {
    const { executor, ops } = setup();
    ops.run.mockResolvedValue(respond({ order: { status: 'shipped' } }));
    const result = await executor.call(call({ dryRun: true }));
    expect(result).toMatchObject({
      ok: true,
      dryRun: false,
      output: { status: 'shipped' },
      calls: [expect.objectContaining({ outcome: 'response' })],
    });
    expect(ops.run.mock.calls[0][1]).toMatchObject({ dryRun: 'writes' });
  });

  it('tries to send a read contract bound to POST when dry-run is off', async () => {
    const { executor, integrations } = realOpsSetup(readTool('POST'));
    const result = await executor.call(call());
    expect(result.ok).toBe(false);
    expect(integrations.getForExecution).toHaveBeenCalledTimes(1);
  });

  it('answers a write contract bound to GET with the mock output and no record', async () => {
    const getWrite = makeTool({
      ...returnTool,
      binding: {
        ...returnTool.binding!,
        method: 'GET',
        params: { path: { id: '$input.orderId' } },
      },
    } as Partial<ProcedureBookTool>);
    const { executor, integrations, ledger } = realOpsSetup(getWrite);
    const result = await executor.call(
      call({
        contractId: 'return_request',
        actionKey,
        targetKey: ['A-1'],
        dryRun: true,
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      dryRun: true,
      output: { returnId: 'dry-run' },
      calls: [expect.objectContaining({ outcome: 'mocked' })],
    });
    expect(integrations.getForExecution).not.toHaveBeenCalled();
    expect(ledger.start).not.toHaveBeenCalled();
  });
});

describe('SopToolExecutor — ownership', () => {
  const httpGetOrder = {
    service: 'http',
    method: 'GET',
    path: '/orders/{id}',
    params: { path: { id: '$input.orderId' } },
    output: { status: 'order.status' },
  };

  const ownedLookup = makeTool({
    id: 'orders.get',
    access: 'owner',
    input: { orderId: { kind: 'string' } },
    output: { status: { kind: 'enum', values: ['paid', 'shipped'] } },
    binding: { ...httpGetOrder, owner: { path: 'order.member' } },
  } as Partial<ProcedureBookTool>);

  const returnWithCheck = (
    owner: unknown = {
      check: 'orders.get',
      params: { orderId: '$input.orderNo' },
    },
  ) =>
    makeTool({
      id: 'orders.createReturn',
      type: 'create',
      access: 'owner',
      input: { orderNo: { kind: 'string' } },
      output: { returnId: { kind: 'string' } },
      binding: {
        service: 'http',
        method: 'POST',
        path: '/orders/{id}/returns',
        params: { path: { id: '$input.orderNo' }, body: { reason: 'broken' } },
        output: { returnId: 'id' },
        owner,
      },
    } as Partial<ProcedureBookTool>);

  const ownedList = makeTool({
    id: 'orders.list',
    access: 'owner',
    input: {},
    output: {},
    rows: { orderId: { kind: 'string' } },
    binding: {
      service: 'http',
      method: 'GET',
      path: '/orders',
      output: {},
      rows: { path: 'orders', fields: { orderId: 'id' } },
      owner: { path: 'member' },
    },
  } as Partial<ProcedureBookTool>);

  const lookupCall = (overrides: Partial<SopToolCall> = {}) =>
    call({ contractId: 'orders.get', ...overrides });
  const returnCall = (overrides: Partial<SopToolCall> = {}) =>
    call({
      contractId: 'orders.createReturn',
      args: args({ orderNo: 'A-1' }),
      actionKey,
      ...overrides,
    });
  const notFound404 = {
    kind: 'failed',
    code: 'HTTP_4XX',
    message: 'HTTP 404',
    requestSent: true,
    status: 404,
  };

  /** 실패 결과에서 고객 쪽으로 나가는 부분만. */
  function failurePart(result: SopToolResult) {
    if (result.ok) throw new Error('expected a failure');
    const { ok, errorClass, code, message, sourceCode, retryAfterMs } = result;
    return { ok, errorClass, code, message, sourceCode, retryAfterMs };
  }

  describe('owner.path on a single response', () => {
    it('answers when the owner matches and keeps the owner field out of the output', async () => {
      const { executor, ops } = setup([ownedLookup]);
      ops.run.mockResolvedValue(
        respond({ order: { status: 'paid', member: 'member-1' } }),
      );
      const result = await executor.call(lookupCall());
      expect(result).toMatchObject({
        ok: true,
        output: { status: 'paid' },
        owner: { required: true, method: 'path', result: 'matched' },
        calls: [{ purpose: 'main', outcome: 'response', status: 200 }],
      });
      expect(JSON.stringify(result)).not.toContain('member-1');
    });

    it('matches an integer owner value by its decimal text', async () => {
      const { executor, ops } = setup([ownedLookup]);
      ops.run.mockResolvedValue(
        respond({ order: { status: 'paid', member: 1001 } }),
      );
      const result = await executor.call(
        lookupCall({ principal: { userId: '1001', source: null } }),
      );
      expect(result).toMatchObject({ ok: true, owner: { result: 'matched' } });
    });

    it("answers another member's order exactly like a missing one", async () => {
      const { executor, ops } = setup([ownedLookup]);
      ops.run.mockResolvedValueOnce(
        respond({ order: { status: 'paid', member: 'member-2' } }),
      );
      const other = await executor.call(lookupCall());
      ops.run.mockResolvedValueOnce(notFound404);
      const missing = await executor.call(lookupCall());
      expect(other).toMatchObject({
        owner: { required: true, method: 'path', result: 'mismatched' },
        calls: [{ purpose: 'main', outcome: 'response', status: 200 }],
      });
      expect(other).not.toHaveProperty('output');
      expect(failurePart(other)).toEqual(failurePart(missing));
      expect(failurePart(other)).toEqual({
        ...sopToolFailure('SOP_TOOL_NOT_FOUND'),
        sourceCode: undefined,
        retryAfterMs: undefined,
      });
    });

    it.each([
      ['an empty owner value', ''],
      ['a different case', 'Member-1'],
      ['surrounding spaces', ' member-1 '],
      ['a missing owner field', undefined],
    ])('refuses %s', async (_label, member) => {
      const { executor, ops } = setup([ownedLookup]);
      ops.run.mockResolvedValue(respond({ order: { status: 'paid', member } }));
      expect(await executor.call(lookupCall())).toMatchObject({
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { result: 'mismatched' },
      });
    });

    it('treats an empty user id as no principal and sends nothing', async () => {
      const { executor, ops } = setup([ownedLookup]);
      const result = await executor.call(
        lookupCall({ principal: { userId: '', source: null } }),
      );
      expect(result).toMatchObject({
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { required: true, method: 'path', result: 'no_principal' },
        calls: [],
      });
      expect(ops.run).not.toHaveBeenCalled();
    });

    it('checks owner.path on a contract that is not an owner contract too', async () => {
      const publicLookup = makeTool({ ...ownedLookup, access: 'public' });
      const { executor, ops } = setup([publicLookup]);
      ops.run.mockResolvedValue(
        respond({ order: { status: 'paid', member: 'member-2' } }),
      );
      expect(await executor.call(lookupCall())).toMatchObject({
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { required: false, method: 'path', result: 'mismatched' },
      });
    });

    it('returns BINDING_INVALID for a malformed owner path', async () => {
      const broken = makeTool({
        ...ownedLookup,
        binding: { ...httpGetOrder, owner: { path: 'order..member' } },
      } as Partial<ProcedureBookTool>);
      const { executor, ops } = setup([broken]);
      ops.run.mockResolvedValue(
        respond({ order: { status: 'paid', member: 'member-1' } }),
      );
      expect(failureOf(await executor.call(lookupCall())).code).toBe(
        'SOP_TOOL_BINDING_INVALID',
      );
    });
  });

  describe('owner.path on list rows', () => {
    const listCall = () => call({ contractId: 'orders.list', args: {} });

    it('drops rows of other members and counts them', async () => {
      const { executor, ops } = setup([ownedList]);
      ops.run.mockResolvedValue(
        respond({
          orders: [
            { id: 'A-1', member: 'member-1' },
            // 남의 행은 규격(orderId 문자열)에 맞지 않아도 빼므로 output_mismatch 가 되지 않는다.
            { id: 7, member: 'member-2' },
            { id: 'A-2', member: 'member-1' },
          ],
        }),
      );
      expect(await executor.call(listCall())).toMatchObject({
        ok: true,
        output: { rows: [{ orderId: 'A-1' }, { orderId: 'A-2' }] },
        droppedRows: 1,
        owner: { method: 'path', result: 'mismatched' },
      });
    });

    it('answers an empty list when every row belongs to someone else', async () => {
      const { executor, ops } = setup([ownedList]);
      ops.run.mockResolvedValue(
        respond({ orders: [{ id: 'B-1', member: 'member-2' }, { id: 'B-2' }] }),
      );
      expect(await executor.call(listCall())).toMatchObject({
        ok: true,
        output: { rows: [] },
        droppedRows: 2,
        owner: { result: 'mismatched' },
      });
    });

    it.each([
      [[{ id: 'A-1', member: 'member-1' }], 'matched'],
      [[], null],
    ])('reports %j as %s', async (orders, ownerResult) => {
      const { executor, ops } = setup([ownedList]);
      ops.run.mockResolvedValue(respond({ orders }));
      expect(await executor.call(listCall())).toMatchObject({
        ok: true,
        droppedRows: 0,
        owner: { result: ownerResult },
      });
    });

    it('still fails a kept row that does not match the row spec', async () => {
      const { executor, ops } = setup([ownedList]);
      ops.run.mockResolvedValue(
        respond({ orders: [{ id: 7, member: 'member-1' }] }),
      );
      expect(failureOf(await executor.call(listCall())).code).toBe(
        'SOP_TOOL_OUTPUT_MISMATCH',
      );
    });
  });

  describe('owner.check', () => {
    it('reads the order first and sends the write only when it is the caller’s', async () => {
      const { executor, ops, ledger } = setup([ownedLookup, returnWithCheck()]);
      ops.run
        .mockResolvedValueOnce(
          respond({ order: { status: 'paid', member: 'member-1' } }),
        )
        .mockResolvedValueOnce(respond({ id: 'r-1' }, 201));
      const result = await executor.call(returnCall());
      expect(result).toMatchObject({
        ok: true,
        output: { returnId: 'r-1' },
        effect: 'create',
        owner: { required: true, method: 'check', result: 'matched' },
        calls: [
          {
            purpose: 'owner_check',
            contractId: 'orders.get',
            operation: 'GET /orders/{id}',
            outcome: 'response',
            status: 200,
          },
          {
            purpose: 'main',
            contractId: 'orders.createReturn',
            operation: 'POST /orders/{id}/returns',
            outcome: 'response',
            status: 201,
          },
        ],
      });
      expect(JSON.stringify(result)).not.toContain('paid');
      const [lookupTarget, lookupCtx] = ops.run.mock.calls[0];
      expect(lookupTarget).toEqual({
        service: 'http',
        baseUrlOnly: true,
        request: {
          method: 'GET',
          url: '/orders/A-1',
          headers: { Accept: 'application/json' },
          responseType: 'text',
        },
      });
      expect(lookupCtx).toMatchObject({ dryRun: 'off', nodeId: 'n-1' });
      // 호출 기록은 사전 조회가 끝난 뒤에 만든다.
      expect(ops.run.mock.invocationCallOrder[0]).toBeLessThan(
        ledger.start.mock.invocationCallOrder[0],
      );
      expect(ledger.finish).toHaveBeenCalledWith('l-1', 'succeeded', {
        output: { returnId: 'r-1' },
      });
    });

    it("does not send the write for another member's order and leaves no record", async () => {
      const { executor, ops, ledger } = setup([ownedLookup, returnWithCheck()]);
      ops.run.mockResolvedValue(
        respond({ order: { status: 'paid', member: 'member-2' } }),
      );
      const result = await executor.call(returnCall());
      expect(result).toMatchObject({
        ...sopToolFailure('SOP_TOOL_NOT_FOUND'),
        owner: { required: true, method: 'check', result: 'mismatched' },
        calls: [{ purpose: 'owner_check', outcome: 'response' }],
      });
      expect(result).not.toHaveProperty('sourceCode');
      expect(ops.run).toHaveBeenCalledTimes(1);
      expect(ledger.start).not.toHaveBeenCalled();
    });

    it('sends the write after a list lookup only when every row is the caller’s', async () => {
      const listCheck = returnWithCheck({ check: 'orders.list', params: {} });
      const { executor, ops, ledger } = setup([ownedList, listCheck]);
      ops.run
        .mockResolvedValueOnce(
          respond({ orders: [{ id: 'A-1', member: 'member-1' }] }),
        )
        .mockResolvedValueOnce(respond({ id: 'r-1' }, 201));
      const result = await executor.call(returnCall());
      expect(result).toMatchObject({
        ok: true,
        owner: { method: 'check', result: 'matched' },
        calls: [{ purpose: 'owner_check' }, { purpose: 'main' }],
      });
      expect(ledger.start).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'drops a row',
        {
          orders: [
            { id: 'A-1', member: 'member-1' },
            { id: 'B-1', member: 'member-2' },
          ],
        },
        'mismatched',
      ],
      ['is empty', { orders: [] }, null],
    ])(
      'answers not_found and sends no write when the list lookup %s',
      async (_case, body, ownerResult) => {
        const listCheck = returnWithCheck({ check: 'orders.list', params: {} });
        const { executor, ops, ledger } = setup([ownedList, listCheck]);
        ops.run.mockResolvedValue(respond(body));
        const result = await executor.call(returnCall());
        expect(result).toMatchObject({
          ...sopToolFailure('SOP_TOOL_NOT_FOUND'),
          owner: { method: 'check', result: ownerResult },
          calls: [{ purpose: 'owner_check', outcome: 'response' }],
        });
        expect(result).not.toHaveProperty('sourceCode');
        expect(ops.run).toHaveBeenCalledTimes(1);
        expect(ledger.start).not.toHaveBeenCalled();
      },
    );

    it('answers a missing order like another member’s', async () => {
      const { executor, ops, ledger } = setup([ownedLookup, returnWithCheck()]);
      ops.run.mockResolvedValue(notFound404);
      const result = await executor.call(returnCall());
      expect(result).toMatchObject({
        ...sopToolFailure('SOP_TOOL_NOT_FOUND'),
        owner: { method: 'check', result: null },
        calls: [{ purpose: 'owner_check', outcome: 'failed', status: 404 }],
      });
      expect(result).not.toHaveProperty('sourceCode');
      expect(ledger.start).not.toHaveBeenCalled();
    });

    it('passes any other lookup failure through and keeps the write retryable', async () => {
      const failure503 = {
        kind: 'failed',
        code: 'HTTP_5XX',
        message: 'HTTP 503',
        requestSent: true,
        status: 503,
      };
      const direct = setup([ownedLookup, returnWithCheck()]);
      direct.ops.run.mockResolvedValue(failure503);
      const expected = failurePart(await direct.executor.call(lookupCall()));

      const { executor, ops, ledger } = setup([ownedLookup, returnWithCheck()]);
      ops.run.mockResolvedValue(failure503);
      const result = await executor.call(returnCall());
      expect(failurePart(result)).toEqual(expected);
      expect(expected.errorClass).toBe('unavailable');
      expect(result).toMatchObject({
        effect: 'create',
        calls: [{ purpose: 'owner_check', outcome: 'failed', status: 503 }],
      });
      expect(ledger.start).not.toHaveBeenCalled();
    });

    it('keeps the wait time of a lookup the shop rate-limited', async () => {
      const { executor, ops } = setup([ownedLookup, returnWithCheck()]);
      ops.run.mockResolvedValue({
        kind: 'failed',
        code: 'HTTP_4XX',
        message: 'HTTP 429',
        requestSent: true,
        status: 429,
        retryAfterMs: 2000,
      });
      expect(await executor.call(returnCall())).toMatchObject({
        ok: false,
        errorClass: 'unavailable',
        retryAfterMs: 2000,
      });
    });

    it('reads the version once for the write and its lookup', async () => {
      const { executor, ops, contracts } = setup([
        ownedLookup,
        returnWithCheck(),
      ]);
      ops.run
        .mockResolvedValueOnce(
          respond({ order: { status: 'paid', member: 'member-1' } }),
        )
        .mockResolvedValueOnce(respond({ id: 'r-1' }, 201));
      expect((await executor.call(returnCall())).ok).toBe(true);
      expect(contracts.find).toHaveBeenCalledTimes(1);
    });

    it('looks the owner up before it checks the write input', async () => {
      const base = returnWithCheck();
      const withReason = makeTool({
        ...base,
        input: { ...base.input, reason: { kind: 'string' } },
      });
      const { executor, ops, ledger } = setup([ownedLookup, withReason]);
      ops.run.mockResolvedValue(
        respond({ order: { status: 'paid', member: 'member-1' } }),
      );
      const result = await executor.call(
        returnCall({ args: args({ orderNo: 'A-1', reason: 3 }) }),
      );
      expect(result).toMatchObject({
        code: 'SOP_TOOL_INVALID_INPUT',
        owner: { method: 'check', result: 'matched' },
        calls: [{ purpose: 'owner_check', outcome: 'response' }],
      });
      expect(ledger.start).not.toHaveBeenCalled();
    });

    it('carries the source of $input arguments into the lookup', async () => {
      const { executor, ops } = setup([ownedLookup, returnWithCheck()]);
      const result = await executor.call(
        returnCall({ args: args({ orderNo: 'A-1' }, 'llm-composed') }),
      );
      // 조회 계약의 orderId 는 참조 필드라서 주 인자의 출처(llm-composed)로 막힌다.
      expect(failureOf(result)).toEqual({
        errorClass: 'invalid_input',
        code: 'SOP_TOOL_INVALID_INPUT',
      });
      expect(ops.run).not.toHaveBeenCalled();
    });

    it('does not check the source of literal and principal arguments', async () => {
      const byLiteral = returnWithCheck({
        check: 'orders.get',
        params: { orderId: 'A-1' },
      });
      const { executor, ops } = setup([ownedLookup, byLiteral]);
      ops.run
        .mockResolvedValueOnce(
          respond({ order: { status: 'paid', member: 'member-1' } }),
        )
        .mockResolvedValueOnce(respond({ id: 'r-1' }, 201));
      expect(
        await executor.call(
          returnCall({ args: args({ orderNo: 'A-1' }, 'user-classified') }),
        ),
      ).toMatchObject({ ok: true, owner: { result: 'matched' } });
      expect(ops.run.mock.calls[0][0].request.url).toBe('/orders/A-1');
    });

    it('sends the lookup for real in dry-run and mocks only the write', async () => {
      const { executor, ops, ledger } = setup([ownedLookup, returnWithCheck()]);
      ops.run
        .mockResolvedValueOnce(
          respond({ order: { status: 'paid', member: 'member-1' } }),
        )
        .mockResolvedValueOnce({ kind: 'mocked', wouldHaveCalled: {} });
      const result = await executor.call(returnCall({ dryRun: true }));
      expect(result).toMatchObject({
        ok: true,
        output: { returnId: 'dry-run' },
        dryRun: true,
        calls: [
          { purpose: 'owner_check', outcome: 'response' },
          { purpose: 'main', outcome: 'mocked' },
        ],
      });
      expect(ops.run.mock.calls[0][0].request.method).toBe('GET');
      expect(ops.run.mock.calls[0][1]).toMatchObject({ dryRun: 'writes' });
      expect(ledger.start).not.toHaveBeenCalled();
    });

    it('runs the lookup again before replaying a recorded write', async () => {
      const { executor, ops, ledger } = setup([ownedLookup, returnWithCheck()]);
      ledger.start.mockResolvedValue({
        kind: 'replay',
        output: { returnId: 'r-1' },
      });
      ops.run.mockResolvedValue(
        respond({ order: { status: 'paid', member: 'member-1' } }),
      );
      expect(await executor.call(returnCall())).toMatchObject({
        ok: true,
        replayed: true,
        calls: [{ purpose: 'owner_check' }],
      });
      expect(ops.run).toHaveBeenCalledTimes(1);
    });

    it('stops a lookup that runs into the deadline as TIMEOUT and keeps its calls', async () => {
      const { executor, ops, ledger } = setup([ownedLookup, returnWithCheck()]);
      const controller = new AbortController();
      ops.run.mockImplementation(async () => {
        controller.abort(new DOMException('deadline', 'TimeoutError'));
        return respond({ order: { status: 'paid', member: 'member-1' } });
      });
      const result = await executor.call(
        returnCall({ signal: controller.signal }),
      );
      expect(result).toMatchObject({
        code: 'SOP_TOOL_TIMEOUT',
        calls: [{ purpose: 'owner_check', outcome: 'response' }],
      });
      expect(ops.run).toHaveBeenCalledTimes(1);
      expect(ledger.start).not.toHaveBeenCalled();
    });
  });

  describe('combinations that cannot be used', () => {
    const plainRead = makeTool({
      id: 'plain.read',
      input: { orderId: { kind: 'string' } },
      binding: { ...httpGetOrder },
    } as Partial<ProcedureBookTool>);
    const nestedRead = makeTool({
      id: 'nested.read',
      input: { orderId: { kind: 'string' } },
      binding: { ...httpGetOrder, owner: { check: 'orders.get' } },
    } as Partial<ProcedureBookTool>);

    it.each([
      ['a write that checks by owner.path', { path: 'member' }],
      ['owner.check against a missing contract', { check: 'nope' }],
      ['owner.check against itself', { check: 'orders.createReturn' }],
      ['owner.check against a write', { check: 'return_request' }],
      [
        'owner.check against a read without owner.path',
        { check: 'plain.read' },
      ],
      ['owner.check two levels deep', { check: 'nested.read' }],
    ])('refuses %s without sending', async (_label, owner) => {
      const { executor, ops, ledger } = setup([
        ownedLookup,
        returnTool,
        plainRead,
        nestedRead,
        returnWithCheck(owner),
      ]);
      expect(await executor.call(returnCall())).toMatchObject({
        code: 'SOP_TOOL_BINDING_INVALID',
        owner: { required: true },
        calls: [],
      });
      expect(ops.run).not.toHaveBeenCalled();
      expect(ledger.start).not.toHaveBeenCalled();
    });

    it('refuses owner.path on a write that is not an owner contract', async () => {
      const publicWrite = makeTool({
        ...returnWithCheck({ path: 'member' }),
        access: 'public',
      });
      const { executor, ops } = setup([publicWrite]);
      expect(failureOf(await executor.call(returnCall())).code).toBe(
        'SOP_TOOL_BINDING_INVALID',
      );
      expect(ops.run).not.toHaveBeenCalled();
    });

    it('checks principal before the combination', async () => {
      const { executor } = setup([returnWithCheck({ path: 'member' })]);
      expect(
        await executor.call(returnCall({ principal: null })),
      ).toMatchObject({
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { result: 'no_principal' },
      });
    });
  });
});

describe('SopToolExecutor — Cafe24 and MakeShop bindings', () => {
  const cafe24Integration = {
    id: 'int-c',
    name: 'Mall',
    serviceType: 'cafe24',
    status: 'connected',
    credentials: { scopes: ['mall.read_product'] },
  } as unknown as Integration;

  const makeshopIntegration = {
    id: 'int-m',
    name: 'Shop',
    serviceType: 'makeshop',
    status: 'connected',
    // MakeShop 은 권한 범위를 보지 않는다. 빈 목록이어도 보낸다.
    credentials: { scopes: [] },
  } as unknown as Integration;

  const productLookup = makeTool({
    id: 'product_lookup',
    input: { productNo: { kind: 'string' } },
    output: { name: { kind: 'string' } },
    binding: {
      service: 'cafe24',
      operation: 'product_get',
      params: { product_no: '$input.productNo' },
      output: { name: 'product.product_name' },
    },
  } as Partial<ProcedureBookTool>);

  const makeshopProducts = makeTool({
    id: 'makeshop_products',
    input: {
      productId: { kind: 'string' },
      extraId: { kind: 'string', optional: true },
    },
    output: { count: { kind: 'string' } },
    binding: {
      service: 'makeshop',
      operation: 'get-product',
      params: { uids: ['$input.productId', '$input.extraId'] },
      output: { count: 'count' },
    },
  } as Partial<ProcedureBookTool>);

  const connections = {
    cafe24: { integrationId: 'int-c', fromExpression: false, mallId: 'mall' },
    makeshop: { integrationId: 'int-m', fromExpression: false },
  };

  /** 실행 층이 돌려준 Cafe24 · MakeShop 응답. 본문은 클라이언트가 읽은 값 그대로다. */
  function respondData(body: unknown, status = 200) {
    return { kind: 'response', status, body, meta: {}, durationMs: 1 };
  }

  /** `acquire` 를 부르고 연결을 얻으면 `body` 로 응답하는 실행 층. */
  function sendAfterAcquire(body: unknown) {
    return async (
      _t: unknown,
      _c: unknown,
      acquire: () => Promise<unknown>,
    ) => {
      const got = await acquire();
      if (isOpFailure(got)) return got;
      return respondData(body);
    };
  }

  function shopSetup(tools: ProcedureBookTool[], target: Integration) {
    const ctx = setup(tools);
    ctx.integrations.getForExecution.mockResolvedValue(target);
    return ctx;
  }

  it('sends a Cafe24 read as an operation call and maps the response body', async () => {
    const { executor, ops } = shopSetup([productLookup], cafe24Integration);
    ops.run.mockImplementation(
      sendAfterAcquire({ product: { product_name: 'Mug', price: '10.00' } }),
    );
    const result = await executor.call(
      call({
        contractId: 'product_lookup',
        args: args({ productNo: '7' }),
        connections,
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      output: { name: 'Mug' },
      effect: 'read',
      calls: [
        {
          purpose: 'main',
          contractId: 'product_lookup',
          service: 'cafe24',
          operation: 'product_get',
          outcome: 'response',
          status: 200,
        },
      ],
    });
    expect(ops.run).toHaveBeenCalledTimes(1);
    // 페이지 인자를 넣지 않는다. 쓰기 선언도 없다.
    expect(ops.run.mock.calls[0][0]).toEqual({
      service: 'cafe24',
      operationId: 'product_get',
      params: { product_no: '7' },
    });
    expect(ops.scopeStatus).toHaveBeenCalledWith(
      cafe24Integration,
      'cafe24',
      'product_get',
    );
  });

  it('sends a Cafe24 call when the connection has no scope list', async () => {
    const { executor, ops } = shopSetup([productLookup], {
      ...cafe24Integration,
      credentials: {},
    } as unknown as Integration);
    ops.run.mockImplementation(
      sendAfterAcquire({ product: { product_name: 'Mug' } }),
    );
    const result = await executor.call(
      call({
        contractId: 'product_lookup',
        args: args({ productNo: '7' }),
        connections,
      }),
    );
    expect(result).toMatchObject({ ok: true, output: { name: 'Mug' } });
  });

  it('stops a Cafe24 call whose scope is missing with SCOPE_MISSING and no sourceCode', async () => {
    const { executor, ops, ledger } = shopSetup([productLookup], {
      ...cafe24Integration,
      credentials: { scopes: ['mall.read_order'] },
    } as unknown as Integration);
    const sent = jest.fn();
    ops.run.mockImplementation(
      async (_t: unknown, _c: unknown, acquire: () => Promise<unknown>) => {
        const got = await acquire();
        if (isOpFailure(got)) return got;
        sent();
        return respondData({});
      },
    );
    const result = await executor.call(
      call({
        contractId: 'product_lookup',
        args: args({ productNo: '7' }),
        connections,
      }),
    );
    expect(result).toMatchObject({
      ok: false,
      errorClass: 'auth',
      code: 'SOP_TOOL_SCOPE_MISSING',
    });
    expect(result).not.toHaveProperty('sourceCode');
    expect(sent).not.toHaveBeenCalled();
    // 읽기 호출이라 호출 기록을 만들지 않는다.
    expect(ledger.start).not.toHaveBeenCalled();
    expect(result.calls).toEqual([
      expect.objectContaining({
        outcome: 'failed',
        code: 'SOP_TOOL_SCOPE_MISSING',
      }),
    ]);
  });

  it('resolves array inputs per leaf and does not check MakeShop scopes', async () => {
    const { executor, ops } = shopSetup(
      [makeshopProducts],
      makeshopIntegration,
    );
    ops.run.mockImplementation(sendAfterAcquire({ count: '1', list: [] }));
    const result = await executor.call(
      call({
        contractId: 'makeshop_products',
        args: args({ productId: 'P-1' }),
        connections,
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      output: { count: '1' },
      calls: [
        expect.objectContaining({
          service: 'makeshop',
          operation: 'get-product',
        }),
      ],
    });
    expect(ops.run.mock.calls[0][0]).toEqual({
      service: 'makeshop',
      operationId: 'get-product',
      params: { uids: ['P-1'] },
    });
    expect(ops.scopeStatus).not.toHaveBeenCalled();
  });

  it('maps an empty operation body from an empty object', async () => {
    const tool = makeTool({
      ...productLookup,
      output: { name: { kind: 'string', optional: true } },
    } as Partial<ProcedureBookTool>);
    const { executor, ops } = shopSetup([tool], cafe24Integration);
    ops.run.mockImplementation(sendAfterAcquire(null));
    const result = await executor.call(
      call({
        contractId: 'product_lookup',
        args: args({ productNo: '7' }),
        connections,
      }),
    );
    expect(result).toMatchObject({ ok: true, output: {} });
  });

  it('returns BINDING_INVALID without a call for a kind mismatch on an array input', async () => {
    const tool = makeTool({
      ...makeshopProducts,
      binding: {
        service: 'makeshop',
        operation: 'get-product',
        params: { uids: '$input.productId' },
        output: { count: 'count' },
      },
    } as Partial<ProcedureBookTool>);
    const { executor, ops } = shopSetup([tool], makeshopIntegration);
    const result = await executor.call(
      call({
        contractId: 'makeshop_products',
        args: args({ productId: 'P-1' }),
        connections,
      }),
    );
    expect(failureOf(result)).toEqual({
      errorClass: 'auth',
      code: 'SOP_TOOL_BINDING_INVALID',
    });
    expect(ops.run).not.toHaveBeenCalled();
  });

  it('turns an exec-layer missing field into INVALID_INPUT', async () => {
    const { executor, ops } = shopSetup([productLookup], cafe24Integration);
    ops.run.mockResolvedValue({
      kind: 'failed',
      code: 'CAFE24_MISSING_FIELDS',
      message: 'missing product_no',
      requestSent: false,
      timedOut: false,
    });
    const result = await executor.call(
      call({
        contractId: 'product_lookup',
        args: args({}),
        connections,
      }),
    );
    expect(failureOf(result).code).toBe('SOP_TOOL_INVALID_INPUT');
  });

  // REQ-SOPTOOL-046 · `CLE-SOP-TOOL-SERVICE` 「Cafe24 쓰기 계약」 · `CLE-SOP-TOOL-CALL` 「Cafe24 쓰기의 429」
  describe('Cafe24 writes', () => {
    const writeIntegration = {
      ...cafe24Integration,
      credentials: { scopes: ['mall.read_order', 'mall.write_order'] },
    } as unknown as Integration;

    const memoAdd = makeTool({
      id: 'order_memo_add',
      type: 'create',
      input: { orderId: { kind: 'string' }, content: { kind: 'string' } },
      output: { memoNo: { kind: 'number' } },
      binding: {
        service: 'cafe24',
        operation: 'order_memos_create',
        params: { order_id: '$input.orderId', content: '$input.content' },
        output: { memoNo: 'memo.memo_no' },
      },
    } as Partial<ProcedureBookTool>);

    const memoCall = (overrides: Partial<SopToolCall> = {}) =>
      call({
        contractId: 'order_memo_add',
        args: args({ orderId: 'O-1', content: 'gift wrap' }),
        connections,
        actionKey,
        ...overrides,
      });

    it("sends the main call of a Cafe24 write with rateLimitRetry 'off' and records it", async () => {
      const { executor, ops, ledger } = shopSetup([memoAdd], writeIntegration);
      ops.run.mockImplementation(sendAfterAcquire({ memo: { memo_no: 11 } }));
      const result = await executor.call(memoCall());
      expect(result).toMatchObject({
        ok: true,
        output: { memoNo: 11 },
        effect: 'create',
      });
      expect(ops.run).toHaveBeenCalledTimes(1);
      const [target, ctx] = ops.run.mock.calls[0];
      expect(target).toEqual({
        service: 'cafe24',
        operationId: 'order_memos_create',
        params: { order_id: 'O-1', content: 'gift wrap' },
        declaredEffect: 'write',
      });
      expect(ctx).toMatchObject({ rateLimitRetry: 'off', dryRun: 'off' });
      // 쓰기 operation 도 권한 범위는 이름 그대로 대조한다(`mall.write_order`).
      expect(ops.scopeStatus).toHaveBeenCalledWith(
        writeIntegration,
        'cafe24',
        'order_memos_create',
      );
      expect(ledger.start).toHaveBeenCalledWith(
        expect.objectContaining({
          contractId: 'order_memo_add',
          service: 'cafe24',
          operation: 'order_memos_create',
          integrationId: 'int-c',
        }),
      );
      expect(ledger.finish).toHaveBeenCalledWith('l-1', 'succeeded', {
        output: { memoNo: 11 },
      });
    });

    it('stops a Cafe24 write whose write scope is missing before sending', async () => {
      const { executor, ops, ledger } = shopSetup([memoAdd], {
        ...cafe24Integration,
        credentials: { scopes: ['mall.read_order'] },
      } as unknown as Integration);
      const sent = jest.fn();
      ops.run.mockImplementation(
        async (_t: unknown, _c: unknown, acquire: () => Promise<unknown>) => {
          const got = await acquire();
          if (isOpFailure(got)) return got;
          sent();
          return respondData({});
        },
      );
      const result = await executor.call(memoCall());
      expect(failureOf(result)).toEqual({
        errorClass: 'auth',
        code: 'SOP_TOOL_SCOPE_MISSING',
      });
      expect(sent).not.toHaveBeenCalled();
      expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
        errorCode: 'SOP_TOOL_SCOPE_MISSING',
      });
    });

    it('returns a 429 as unavailable with retryAfterMs and leaves the record not_executed', async () => {
      const { executor, ops, ledger } = shopSetup([memoAdd], writeIntegration);
      ops.run.mockResolvedValue({
        kind: 'failed',
        code: 'CAFE24_RATE_LIMITED',
        message: 'rate limited',
        requestSent: true,
        status: 429,
        retryAfterMs: 3000,
        details: { mallId: 'mall', retries: 0 },
      } satisfies OpFailure);
      const result = await executor.call(memoCall());
      expect(result).toMatchObject({
        ok: false,
        errorClass: 'unavailable',
        code: 'SOP_TOOL_UNAVAILABLE',
        sourceCode: 'CAFE24_RATE_LIMITED',
        retryAfterMs: 3000,
        calls: [
          expect.objectContaining({
            purpose: 'main',
            outcome: 'failed',
            status: 429,
            code: 'CAFE24_RATE_LIMITED',
          }),
        ],
      });
      // 실행기는 기다렸다가 다시 보내지 않는다.
      expect(ops.run).toHaveBeenCalledTimes(1);
      expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
        errorCode: 'SOP_TOOL_UNAVAILABLE',
      });
    });

    it("passes rateLimitRetry 'off' for a read contract on a write operation", async () => {
      const readOnWrite = makeTool({
        ...memoAdd,
        type: 'read',
      } as Partial<ProcedureBookTool>);
      const { executor, ops, ledger } = shopSetup(
        [readOnWrite],
        writeIntegration,
      );
      ops.run.mockImplementation(sendAfterAcquire({ memo: { memo_no: 11 } }));
      await executor.call(memoCall({ actionKey: undefined }));
      expect(ops.run.mock.calls[0][1]).toMatchObject({ rateLimitRetry: 'off' });
      // 읽기 계약이라 호출 기록은 만들지 않는다.
      expect(ledger.start).not.toHaveBeenCalled();
    });

    it.each<[string, ProcedureBookTool, Integration, Partial<SopToolCall>]>([
      [
        'a Cafe24 read',
        productLookup,
        cafe24Integration,
        { contractId: 'product_lookup', args: args({ productNo: '7' }) },
      ],
      [
        'a MakeShop read',
        makeshopProducts,
        makeshopIntegration,
        { contractId: 'makeshop_products', args: args({ productId: 'P-1' }) },
      ],
    ])('leaves rateLimitRetry unset for %s', async (_l, tool, target, over) => {
      const { executor, ops } = shopSetup([tool], target);
      ops.run.mockImplementation(sendAfterAcquire({ count: '1' }));
      await executor.call(call({ connections, ...over }));
      expect(ops.run.mock.calls[0][1]).not.toHaveProperty('rateLimitRetry');
    });

    it('leaves rateLimitRetry unset for an HTTP write', async () => {
      const { executor, ops } = setup();
      ops.run.mockResolvedValue(respond({ id: 'r-1' }, 201));
      await executor.call(call({ contractId: 'return_request', actionKey }));
      expect(ops.run.mock.calls[0][1]).not.toHaveProperty('rateLimitRetry');
    });
  });

  // REQ-SOPTOOL-045 · `CLE-SOP-TOOL-SERVICE` 「Cafe24 소유자 도구」 · `CLE-SOP-TOOL-OWNER` 「회원 ID 출처 확인」
  describe('Cafe24 owner tools', () => {
    const orderIntegration = {
      ...cafe24Integration,
      credentials: {
        scopes: ['mall.read_product', 'mall.read_order', 'mall.write_order'],
      },
    } as unknown as Integration;

    /** 트리거가 확인한 회원. 쇼핑몰이 연결 맵의 Cafe24 연결(`mall`)과 같다. */
    const member = {
      userId: 'member-1',
      source: { service: 'cafe24' as const, mallId: 'mall' },
    };

    const orderGet = makeTool({
      id: 'order_get',
      access: 'owner',
      input: { orderId: { kind: 'string' } },
      output: { status: { kind: 'string' } },
      binding: {
        service: 'cafe24',
        operation: 'order_get',
        params: { order_id: '$input.orderId' },
        output: { status: 'order.order_status' },
        owner: { path: 'order.member_id' },
      },
    } as Partial<ProcedureBookTool>);

    const orderList = makeTool({
      id: 'order_list',
      access: 'owner',
      input: { startDate: { kind: 'string' }, endDate: { kind: 'string' } },
      output: {},
      rows: { orderId: { kind: 'string' } },
      binding: {
        service: 'cafe24',
        operation: 'order_list',
        params: {
          shop_no: 1,
          start_date: '$input.startDate',
          end_date: '$input.endDate',
          member_id: '$principal.userId',
        },
        output: {},
        rows: { path: 'orders', fields: { orderId: 'order_id' } },
        owner: { path: 'member_id' },
      },
    } as Partial<ProcedureBookTool>);

    const withOrderCheck = (id: string, operation: string) =>
      makeTool({
        id,
        access: 'owner',
        input: { orderId: { kind: 'string' } },
        output: {},
        rows: { itemCode: { kind: 'string' } },
        binding: {
          service: 'cafe24',
          operation,
          params: { order_id: '$input.orderId' },
          output: {},
          rows: { path: 'items', fields: { itemCode: 'order_item_code' } },
          owner: { check: 'order_get', params: { orderId: '$input.orderId' } },
        },
      } as Partial<ProcedureBookTool>);

    const orderItems = withOrderCheck('order_items', 'order_items_list');
    const orderShipments = withOrderCheck(
      'order_shipments',
      'order_shipments_list',
    );

    const memoAdd = makeTool({
      id: 'order_memo_add',
      type: 'create',
      access: 'owner',
      input: { orderId: { kind: 'string' }, content: { kind: 'string' } },
      output: { memoNo: { kind: 'number' } },
      binding: {
        service: 'cafe24',
        operation: 'order_memos_create',
        params: { order_id: '$input.orderId', content: '$input.content' },
        output: { memoNo: 'memo.memo_no' },
        owner: { check: 'order_get', params: { orderId: '$input.orderId' } },
      },
    } as Partial<ProcedureBookTool>);

    const orderCall = (overrides: Partial<SopToolCall> = {}) =>
      call({
        contractId: 'order_get',
        args: args({ orderId: 'O-1' }),
        principal: member,
        connections,
        ...overrides,
      });

    const ownerSetup = (tools: ProcedureBookTool[]) =>
      shopSetup(tools, orderIntegration);

    describe('order_get with owner.path', () => {
      it("returns the caller's own order", async () => {
        const { executor, ops } = ownerSetup([orderGet]);
        ops.run.mockImplementation(
          sendAfterAcquire({
            order: { member_id: 'member-1', order_status: 'N10' },
          }),
        );
        const result = await executor.call(orderCall());
        expect(result).toMatchObject({
          ok: true,
          output: { status: 'N10' },
          owner: { required: true, method: 'path', result: 'matched' },
          calls: [{ purpose: 'main', operation: 'order_get', status: 200 }],
        });
        expect(ops.run.mock.calls[0][0]).toEqual({
          service: 'cafe24',
          operationId: 'order_get',
          params: { order_id: 'O-1' },
        });
      });

      it.each([
        ["another member's order", { member_id: 'member-2' }],
        // 비회원 주문(`member_type` 3)은 회원 ID 가 비어 있다. principal 과 맞을 수 없다.
        ['a non-member order', { member_type: '3', member_id: '' }],
        ['a non-member order without member_id', { member_type: '3' }],
      ])('answers %s as not found', async (_label, owner) => {
        const { executor, ops, ledger } = ownerSetup([orderGet]);
        ops.run.mockImplementation(
          sendAfterAcquire({ order: { ...owner, order_status: 'N10' } }),
        );
        const result = await executor.call(orderCall());
        expect(result).toMatchObject({
          ...sopToolFailure('SOP_TOOL_NOT_FOUND'),
          owner: { required: true, method: 'path', result: 'mismatched' },
        });
        expect(result).not.toHaveProperty('sourceCode');
        expect(JSON.stringify(result)).not.toContain('N10');
        expect(ledger.start).not.toHaveBeenCalled();
      });
    });

    describe('order_list with a member filter', () => {
      const listCall = (overrides: Partial<SopToolCall> = {}) =>
        orderCall({
          contractId: 'order_list',
          args: args({ startDate: '2026-12-01', endDate: '2026-12-12' }),
          ...overrides,
        });

      it("sends the caller's member ID as the filter and drops rows that are not the caller's", async () => {
        const { executor, ops } = ownerSetup([orderList]);
        ops.run.mockImplementation(
          sendAfterAcquire({
            orders: [
              { order_id: 'O-1', member_id: 'member-1' },
              { order_id: 'O-2', member_id: 'member-2' },
              { order_id: 'O-3', member_type: '3', member_id: '' },
              { order_id: 'O-4', member_id: 'member-1' },
            ],
          }),
        );
        const result = await executor.call(listCall());
        expect(result).toMatchObject({
          ok: true,
          output: { rows: [{ orderId: 'O-1' }, { orderId: 'O-4' }] },
          owner: { required: true, method: 'path', result: 'mismatched' },
        });
        expect(ops.run.mock.calls[0][0]).toEqual({
          service: 'cafe24',
          operationId: 'order_list',
          params: {
            shop_no: 1,
            start_date: '2026-12-01',
            end_date: '2026-12-12',
            member_id: 'member-1',
          },
        });
      });

      it('answers an empty list as an empty result, not as not found', async () => {
        const { executor, ops } = ownerSetup([orderList]);
        ops.run.mockImplementation(sendAfterAcquire({ orders: [] }));
        const result = await executor.call(listCall());
        expect(result).toMatchObject({
          ok: true,
          output: { rows: [] },
          owner: { result: null },
        });
      });
    });

    describe.each([
      ['order_items_list', orderItems],
      ['order_shipments_list', orderShipments],
    ])('%s with owner.check to order_get', (operation, tool) => {
      it("reads the order first and lists only for the caller's order", async () => {
        const { executor, ops } = ownerSetup([orderGet, tool]);
        ops.run
          .mockImplementationOnce(
            sendAfterAcquire({
              order: { member_id: 'member-1', order_status: 'N10' },
            }),
          )
          .mockImplementationOnce(
            sendAfterAcquire({ items: [{ order_item_code: 'O-1-1' }] }),
          );
        const result = await executor.call(orderCall({ contractId: tool.id }));
        expect(result).toMatchObject({
          ok: true,
          output: { rows: [{ itemCode: 'O-1-1' }] },
          owner: { required: true, method: 'check', result: 'matched' },
          calls: [
            { purpose: 'owner_check', operation: 'order_get' },
            { purpose: 'main', operation },
          ],
        });
        expect(ops.run.mock.calls[1][0]).toEqual({
          service: 'cafe24',
          operationId: operation,
          params: { order_id: 'O-1' },
        });
      });

      it("does not list for another member's or a non-member order", async () => {
        const { executor, ops } = ownerSetup([orderGet, tool]);
        ops.run.mockImplementation(
          sendAfterAcquire({
            order: { member_type: '3', order_status: 'N10' },
          }),
        );
        const result = await executor.call(orderCall({ contractId: tool.id }));
        expect(result).toMatchObject({
          ...sopToolFailure('SOP_TOOL_NOT_FOUND'),
          owner: { method: 'check', result: 'mismatched' },
          calls: [{ purpose: 'owner_check' }],
        });
        expect(ops.run).toHaveBeenCalledTimes(1);
      });
    });

    it("sends a Cafe24 write with owner.check only for the caller's order", async () => {
      const { executor, ops, ledger } = ownerSetup([orderGet, memoAdd]);
      ops.run
        .mockImplementationOnce(
          sendAfterAcquire({
            order: { member_id: 'member-1', order_status: 'N10' },
          }),
        )
        .mockImplementationOnce(sendAfterAcquire({ memo: { memo_no: 11 } }));
      const result = await executor.call(
        orderCall({
          contractId: 'order_memo_add',
          args: args({ orderId: 'O-1', content: 'gift wrap' }),
          actionKey,
        }),
      );
      expect(result).toMatchObject({
        ok: true,
        output: { memoNo: 11 },
        effect: 'create',
        owner: { method: 'check', result: 'matched' },
      });
      // 사전 조회는 읽기다. 429 재전송 끄기는 쓰기 주 호출에만 넘긴다.
      expect(ops.run.mock.calls[0][1]).not.toHaveProperty('rateLimitRetry');
      expect(ops.run.mock.calls[1][1]).toMatchObject({ rateLimitRetry: 'off' });
      expect(ledger.start).toHaveBeenCalledTimes(1);
    });

    it('leaves rateLimitRetry unset for a lookup bound to a write operation', async () => {
      const lookupOnWrite = makeTool({
        ...orderGet,
        input: { orderId: { kind: 'string' } },
        output: {},
        binding: {
          service: 'cafe24',
          operation: 'order_memos_create',
          params: { order_id: '$input.orderId', content: 'x' },
          output: {},
          owner: { path: 'order.member_id' },
        },
      } as Partial<ProcedureBookTool>);
      const { executor, ops } = ownerSetup([lookupOnWrite, memoAdd]);
      ops.run
        .mockImplementationOnce(
          sendAfterAcquire({ order: { member_id: 'member-1' } }),
        )
        .mockImplementationOnce(sendAfterAcquire({ memo: { memo_no: 11 } }));
      const result = await executor.call(
        orderCall({
          contractId: 'order_memo_add',
          args: args({ orderId: 'O-1', content: 'gift wrap' }),
          actionKey,
        }),
      );
      expect(result.ok).toBe(true);
      expect(ops.run.mock.calls[0][0]).toMatchObject({
        operationId: 'order_memos_create',
      });
      expect(ops.run.mock.calls[0][1]).not.toHaveProperty('rateLimitRetry');
      expect(ops.run.mock.calls[1][1]).toMatchObject({ rateLimitRetry: 'off' });
    });

    describe('member ID source check', () => {
      const sourceMismatch = {
        errorClass: 'auth',
        code: 'SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH',
      };

      it.each<[string, string, Partial<SopToolCall>]>([
        [
          'the principal has no source',
          'source-missing',
          { principal: { userId: 'member-1', source: null } },
        ],
        [
          'the source is not Cafe24',
          'source-service',
          {
            principal: {
              userId: 'member-1',
              source: { service: 'makeshop', mallId: 'mall' },
            } as unknown as SopToolCall['principal'],
          },
        ],
        [
          'the Cafe24 connection has no mall ID',
          'connection-mall-missing',
          {
            connections: {
              cafe24: { integrationId: 'int-c', fromExpression: false },
            },
          },
        ],
        [
          'the source mall differs from the connection',
          'mall-differs',
          {
            principal: {
              ...member,
              source: { service: 'cafe24', mallId: 'other-mall' },
            },
          },
        ],
      ])(
        'refuses before any call when %s',
        async (_label, reason, overrides) => {
          const warn = jest
            .spyOn(Logger.prototype, 'warn')
            .mockImplementation(() => undefined);
          const { executor, ops, integrations, ledger } = ownerSetup([
            orderGet,
          ]);
          const result = await executor.call(orderCall(overrides));
          expect(failureOf(result)).toEqual(sourceMismatch);
          expect(result).toMatchObject({
            message:
              'The customer identity does not belong to the connected shop.',
            owner: { required: true, method: 'path', result: null },
            calls: [],
          });
          expect(result).not.toHaveProperty('sourceCode');
          expect(ops.run).not.toHaveBeenCalled();
          expect(integrations.getForExecution).not.toHaveBeenCalled();
          expect(ledger.start).not.toHaveBeenCalled();
          // 결과 코드는 네 까닭이 같아서 운영에서 원인을 가르는 단서는 이 로그뿐이다.
          const logs = warn.mock.calls.map(([message]) => String(message));
          warn.mockRestore();
          expect(logs).toEqual([
            `sop tool principal source mismatch: contract=order_get reason=${reason}`,
          ]);
          // 회원 ID 와 mall ID 값은 로그에 남기지 않는다.
          for (const value of ['member-1', 'other-mall']) {
            expect(logs.join('\n')).not.toContain(value);
          }
        },
      );

      it('checks the source in a dry run too, without acquiring the connection', async () => {
        const { executor, ops, integrations } = ownerSetup([orderGet]);
        const result = await executor.call(
          orderCall({
            dryRun: true,
            principal: {
              ...member,
              source: { service: 'cafe24', mallId: 'other-mall' },
            },
          }),
        );
        expect(failureOf(result)).toEqual(sourceMismatch);
        expect(ops.run).not.toHaveBeenCalled();
        expect(integrations.getForExecution).not.toHaveBeenCalled();
      });

      it('checks $principal.userId in a public contract too', async () => {
        const tool = makeTool({
          ...orderList,
          access: 'public',
          binding: { ...orderList.binding, owner: undefined },
        } as Partial<ProcedureBookTool>);
        const { executor, ops } = ownerSetup([tool]);
        const result = await executor.call(
          orderCall({
            contractId: 'order_list',
            args: args({ startDate: '2026-12-01', endDate: '2026-12-12' }),
            principal: { userId: 'member-1', source: null },
          }),
        );
        expect(failureOf(result)).toEqual(sourceMismatch);
        expect(ops.run).not.toHaveBeenCalled();
      });

      it('does not check the source of a Cafe24 read without owner or $principal.userId', async () => {
        const { executor, ops } = ownerSetup([productLookup]);
        ops.run.mockImplementation(
          sendAfterAcquire({ product: { product_name: 'Mug' } }),
        );
        const result = await executor.call(
          call({
            contractId: 'product_lookup',
            args: args({ productNo: '7' }),
            principal: { userId: 'member-1', source: null },
            connections,
          }),
        );
        expect(result).toMatchObject({ ok: true, output: { name: 'Mug' } });
      });

      it('reports a missing principal before the source', async () => {
        const { executor } = ownerSetup([orderGet]);
        const result = await executor.call(orderCall({ principal: null }));
        expect(result).toMatchObject({
          ...sopToolFailure('SOP_TOOL_NOT_FOUND'),
          owner: { result: 'no_principal' },
        });
      });

      it('reports a missing Cafe24 connection before the source', async () => {
        const { executor } = ownerSetup([orderGet]);
        const result = await executor.call(
          orderCall({
            principal: { userId: 'member-1', source: null },
            connections: { makeshop: connections.makeshop },
          }),
        );
        expect(failureOf(result)).toEqual({
          errorClass: 'auth',
          code: 'SOP_TOOL_NO_CONNECTION',
        });
      });

      it('checks the source before roles and before unusable combinations', async () => {
        const staffOnly = makeTool({
          ...orderGet,
          requiredRoles: ['staff'],
        } as Partial<ProcedureBookTool>);
        const pathOnWrite = makeTool({
          ...memoAdd,
          id: 'order_get',
          binding: { ...memoAdd.binding, owner: { path: 'memo.member_id' } },
        } as Partial<ProcedureBookTool>);
        const otherMall = {
          ...member,
          source: { service: 'cafe24' as const, mallId: 'other-mall' },
        };
        for (const tool of [staffOnly, pathOnWrite]) {
          const { executor } = ownerSetup([tool]);
          const result = await executor.call(
            orderCall({
              principal: otherMall,
              args: args({ orderId: 'O-1', content: 'x' }),
              actionKey,
            }),
          );
          expect(failureOf(result)).toEqual(sourceMismatch);
        }
        // 출처가 맞으면 다음 단계의 실패가 나온다. 위 결과가 다른 이유로 막힌 빈 검증이 아니다.
        const { executor } = ownerSetup([staffOnly]);
        expect(failureOf(await executor.call(orderCall()))).toEqual({
          errorClass: 'auth',
          code: 'SOP_TOOL_ROLE_DENIED',
        });
        const second = ownerSetup([pathOnWrite]);
        expect(
          failureOf(
            await second.executor.call(
              orderCall({
                args: args({ orderId: 'O-1', content: 'x' }),
                actionKey,
              }),
            ),
          ),
        ).toEqual({ errorClass: 'auth', code: 'SOP_TOOL_BINDING_INVALID' });
      });

      it('stops an HTTP main call whose Cafe24 lookup has a foreign source', async () => {
        const httpReturn = makeTool({
          id: 'return_request',
          type: 'create',
          access: 'owner',
          input: { orderId: { kind: 'string' } },
          output: {},
          binding: {
            service: 'http',
            method: 'POST',
            path: '/orders/{id}/returns',
            params: { path: { id: '$input.orderId' } },
            output: {},
            owner: {
              check: 'order_get',
              params: { orderId: '$input.orderId' },
            },
          },
        } as Partial<ProcedureBookTool>);
        const { executor, ops, ledger } = ownerSetup([orderGet, httpReturn]);
        const result = await executor.call(
          orderCall({
            contractId: 'return_request',
            principal: { userId: 'member-1', source: null },
            connections: {
              ...connections,
              http: { integrationId: 'int-1', fromExpression: false },
            },
            actionKey,
          }),
        );
        expect(failureOf(result)).toEqual(sourceMismatch);
        expect(result).toMatchObject({
          owner: { method: 'check', result: null },
          calls: [],
        });
        expect(ops.run).not.toHaveBeenCalled();
        expect(ledger.start).not.toHaveBeenCalled();
      });
    });

    // REQ-SOPTOOL-047 · `CLE-SOP-TOOL-SERVICE` 「클레임 상태 확인」
    describe('Cafe24 claim state check', () => {
      /** 반품 요청. 품목 코드 입력을 비우면 items 원소에서 코드가 빠져 주문의 모든 품목이 대상이다. */
      const returnRequest = makeTool({
        id: 'return_request',
        type: 'create',
        access: 'owner',
        input: {
          orderId: { kind: 'string' },
          itemCode: { kind: 'string', optional: true },
        },
        output: {},
        binding: {
          service: 'cafe24',
          operation: 'returnrequests_create',
          params: {
            order_id: '$input.orderId',
            reason_type: 'A',
            reason: 'broken',
            request_pickup: 'F',
            items: [{ order_item_code: '$input.itemCode', quantity: 1 }],
          },
          output: {},
          owner: { check: 'order_get', params: { orderId: '$input.orderId' } },
        },
      } as Partial<ProcedureBookTool>);

      const ownOrder = {
        order: { member_id: 'member-1', order_status: 'N40' },
      };
      const item1Free = {
        order_item_code: 'O-1-1',
        claim_code: null,
        order_status: 'N40',
      };
      const item2Claimed = {
        order_item_code: 'O-1-2',
        claim_code: 'R2024-1',
        order_status: 'R10',
      };
      const item1Claimed = {
        ...item1Free,
        claim_code: 'R2024-1',
        order_status: 'R10',
      };
      const item2Free = {
        ...item2Claimed,
        claim_code: null,
        order_status: 'N40',
      };

      const returnCall = (
        values: Record<string, unknown> = { orderId: 'O-1', itemCode: 'O-1-1' },
        overrides: Partial<SopToolCall> = {},
      ) =>
        orderCall({
          contractId: 'return_request',
          args: args(values),
          actionKey,
          ...overrides,
        });

      /** 사전 조회 · 상태 확인 · 주 호출 순서로 답하는 실행 층. */
      function answerInOrder(items: unknown[], main: unknown = {}) {
        return (ops: ReturnType<typeof setup>['ops']) =>
          ops.run
            .mockImplementationOnce(sendAfterAcquire(ownOrder))
            .mockImplementationOnce(sendAfterAcquire({ items }))
            .mockImplementationOnce(sendAfterAcquire(main));
      }

      it('reads the order items after the start record and sends the main call when the target is free', async () => {
        const { executor, ops, ledger } = ownerSetup([orderGet, returnRequest]);
        answerInOrder([item1Free, item2Claimed], {
          returnrequests: [{ claim_code: 'R2024-9' }],
        })(ops);

        const result = await executor.call(returnCall());

        expect(result).toMatchObject({
          ok: true,
          effect: 'create',
          owner: { method: 'check', result: 'matched' },
          calls: [
            { purpose: 'owner_check', operation: 'order_get' },
            {
              purpose: 'state_check',
              contractId: 'return_request',
              service: 'cafe24',
              operation: 'order_items_list',
              outcome: 'response',
              status: 200,
            },
            { purpose: 'main', operation: 'returnrequests_create' },
          ],
        });
        expect(ops.run).toHaveBeenCalledTimes(3);
        const [stateTarget, stateCtx] = ops.run.mock.calls[1];
        expect(stateTarget).toEqual({
          service: 'cafe24',
          operationId: 'order_items_list',
          params: { order_id: 'O-1' },
        });
        // 상태 확인은 읽기다. 429 재전송 끄기는 쓰기 주 호출에만 넘기고 신호는 같다.
        expect(stateCtx).not.toHaveProperty('rateLimitRetry');
        expect(stateCtx).toMatchObject({
          dryRun: 'off',
          signal: expect.anything(),
        });
        expect(ops.run.mock.calls[2][1]).toMatchObject({
          rateLimitRetry: 'off',
        });
        expect(ops.run.mock.calls[2][1].signal).toBe(stateCtx.signal);
        // 시작 기록 뒤에 상태 확인을 보낸다. 대상 잠금이 확인부터 주 호출까지 이어진다.
        expect(ledger.start.mock.invocationCallOrder[0]).toBeLessThan(
          ops.run.mock.invocationCallOrder[1],
        );
        // 상태 확인도 권한 범위를 operation 이름 그대로 본다(`mall.read_order`).
        expect(ops.scopeStatus).toHaveBeenCalledWith(
          expect.anything(),
          'cafe24',
          'order_items_list',
        );
        expect(ledger.finish).toHaveBeenCalledTimes(1);
        expect(ledger.finish).toHaveBeenCalledWith('l-1', 'succeeded', {
          output: {},
        });
      });

      it('passes shop_no of the main call to the state check', async () => {
        const tool = makeTool({
          ...returnRequest,
          binding: {
            ...returnRequest.binding,
            params: {
              ...(returnRequest.binding as { params: object }).params,
              shop_no: 2,
            },
          },
        } as Partial<ProcedureBookTool>);
        const { executor, ops } = ownerSetup([orderGet, tool]);
        answerInOrder([item1Free])(ops);
        await executor.call(returnCall());
        expect(ops.run.mock.calls[1][0].params).toEqual({
          order_id: 'O-1',
          shop_no: 2,
        });
      });

      it('acquires the same connection for the lookup, the state check and the main call', async () => {
        const { executor, ops, integrations } = ownerSetup([
          orderGet,
          returnRequest,
        ]);
        answerInOrder([item1Free, item2Free])(ops);
        const fromExpression = {
          cafe24: { ...connections.cafe24, fromExpression: true },
        };
        const result = await executor.call(
          returnCall(undefined, { connections: fromExpression }),
        );
        expect(result.ok).toBe(true);
        expect(integrations.getForExecution.mock.calls).toEqual(
          Array.from({ length: 3 }, () => [
            'int-c',
            'ws-1',
            { nodeId: 'n-1', fromExpression: true },
          ]),
        );
      });

      it('refuses with ALREADY_APPLIED when a target item is already claimed', async () => {
        const { executor, ops, ledger } = ownerSetup([orderGet, returnRequest]);
        answerInOrder([item1Claimed, item2Free])(ops);

        const result = await executor.call(returnCall());

        expect(failureOf(result)).toEqual({
          errorClass: 'rejected',
          code: 'SOP_TOOL_ALREADY_APPLIED',
        });
        expect(result).toMatchObject({
          calls: [{ purpose: 'owner_check' }, { purpose: 'state_check' }],
        });
        expect(result.calls).toHaveLength(2);
        expect(ops.run).toHaveBeenCalledTimes(2);
        expect(ledger.finish).toHaveBeenCalledTimes(1);
        expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
          errorCode: 'SOP_TOOL_ALREADY_APPLIED',
        });
      });

      it('treats every item of the order as target when the main call names no item code', async () => {
        const { executor, ops, ledger } = ownerSetup([orderGet, returnRequest]);
        answerInOrder([item1Free, item2Claimed])(ops);

        const result = await executor.call(returnCall({ orderId: 'O-1' }));

        expect(failureOf(result).code).toBe('SOP_TOOL_ALREADY_APPLIED');
        expect(ops.run).toHaveBeenCalledTimes(2);
        expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
          errorCode: 'SOP_TOOL_ALREADY_APPLIED',
        });
      });

      it.each([...CAFE24_CLAIM_CREATE_OPERATIONS])(
        'opens %s and checks the item state before it',
        async (operation) => {
          const tool = makeTool({
            id: 'claim_tool',
            type: 'create',
            input: { orderId: { kind: 'string' } },
            output: {},
            binding: {
              service: 'cafe24',
              operation,
              params: {
                order_id: '$input.orderId',
                items: [{ order_item_code: 'O-1-1', quantity: 1 }],
              },
              output: {},
            },
          } as Partial<ProcedureBookTool>);
          const { executor, ops, ledger } = ownerSetup([tool]);
          ops.run
            .mockImplementationOnce(sendAfterAcquire({ items: [item1Free] }))
            .mockImplementationOnce(sendAfterAcquire({}));

          const result = await executor.call(
            returnCall({ orderId: 'O-1' }, { contractId: 'claim_tool' }),
          );

          expect(result.ok).toBe(true);
          expect(ops.run.mock.calls.map(([t]) => t.operationId)).toEqual([
            'order_items_list',
            operation,
          ]);
          expect(ledger.finish).toHaveBeenCalledWith('l-1', 'succeeded', {
            output: {},
          });
        },
      );

      describe('when the state check cannot answer', () => {
        /** 소유자 확인이 없는 반품 요청. 상태 확인이 첫 호출이다. */
        const plainReturn = makeTool({
          ...returnRequest,
          access: 'public',
          binding: { ...returnRequest.binding, owner: undefined },
        } as Partial<ProcedureBookTool>);

        const failed = (extra: Record<string, unknown>) => ({
          kind: 'failed',
          message: 'failed',
          requestSent: true,
          ...extra,
        });

        it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
          [
            '404',
            failed({ code: 'CAFE24_CALL_FAILED', status: 404 }),
            { errorClass: 'not_found', code: 'SOP_TOOL_NOT_FOUND' },
          ],
          [
            '500',
            failed({ code: 'CAFE24_CALL_FAILED', status: 500 }),
            {
              errorClass: 'unavailable',
              code: 'SOP_TOOL_UNAVAILABLE',
              sourceCode: 'CAFE24_CALL_FAILED',
            },
          ],
          [
            '429',
            failed({
              code: 'CAFE24_RATE_LIMITED',
              status: 429,
              retryAfterMs: 2000,
            }),
            {
              errorClass: 'unavailable',
              code: 'SOP_TOOL_UNAVAILABLE',
              sourceCode: 'CAFE24_RATE_LIMITED',
              retryAfterMs: 2000,
            },
          ],
          [
            'transport failure',
            failed({ code: 'CAFE24_TRANSPORT_FAILED' }),
            {
              errorClass: 'unavailable',
              code: 'SOP_TOOL_UNAVAILABLE',
              sourceCode: 'CAFE24_TRANSPORT_FAILED',
            },
          ],
          [
            'tool deadline',
            failed({ code: 'CAFE24_TRANSPORT_FAILED', timedOut: true }),
            {
              errorClass: 'unavailable',
              code: 'SOP_TOOL_TIMEOUT',
              sourceCode: 'CAFE24_TRANSPORT_FAILED',
            },
          ],
        ])(
          'classifies a %s like a read and leaves the record not_executed',
          async (_label, opFailure, expected) => {
            const { executor, ops, ledger } = ownerSetup([plainReturn]);
            ops.run.mockResolvedValueOnce(opFailure);

            const result = await executor.call(returnCall());

            expect(result).toMatchObject({ ok: false, ...expected });
            expect(result).toMatchObject({
              calls: [{ purpose: 'state_check', outcome: 'failed' }],
            });
            const { status } = opFailure;
            expect(result.calls).toEqual([
              expect.objectContaining({
                code: opFailure.code,
                ...(status !== undefined ? { status } : {}),
              }),
            ]);
            expect(ops.run).toHaveBeenCalledTimes(1);
            expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
              errorCode: expected.code,
            });
          },
        );

        it('stops when the connection lacks the read scope of the state check', async () => {
          const { executor, ops, ledger } = shopSetup([plainReturn], {
            ...cafe24Integration,
            credentials: { scopes: ['mall.write_order'] },
          } as unknown as Integration);
          const sent = jest.fn();
          ops.run.mockImplementation(
            async (
              _t: unknown,
              _c: unknown,
              acquire: () => Promise<unknown>,
            ) => {
              const got = await acquire();
              if (isOpFailure(got)) return got;
              sent();
              return respondData({ items: [] });
            },
          );

          const result = await executor.call(returnCall());

          expect(failureOf(result)).toEqual({
            errorClass: 'auth',
            code: 'SOP_TOOL_SCOPE_MISSING',
          });
          expect(sent).not.toHaveBeenCalled();
          expect(ops.run).toHaveBeenCalledTimes(1);
          expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
            errorCode: 'SOP_TOOL_SCOPE_MISSING',
          });
        });

        it.each<[string, unknown]>([
          ['items is missing', { order: {} }],
          ['an item is not an object', { items: [item1Free, 'O-1-2'] }],
        ])('refuses with OUTPUT_MISMATCH when %s', async (_label, body) => {
          const { executor, ops, ledger } = ownerSetup([plainReturn]);
          ops.run.mockImplementationOnce(sendAfterAcquire(body));

          const result = await executor.call(returnCall());

          expect(failureOf(result)).toEqual({
            errorClass: 'output_mismatch',
            code: 'SOP_TOOL_OUTPUT_MISMATCH',
          });
          expect(ops.run).toHaveBeenCalledTimes(1);
          expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
            errorCode: 'SOP_TOOL_OUTPUT_MISMATCH',
          });
        });

        it('refuses a mocked state check it cannot read', async () => {
          const { executor, ops, ledger } = ownerSetup([plainReturn]);
          ops.run.mockResolvedValueOnce({ kind: 'mocked', body: {} });

          const result = await executor.call(returnCall());

          expect(failureOf(result).code).toBe('SOP_TOOL_OUTPUT_MISMATCH');
          expect(result.dryRun).toBe(false);
          expect(result.calls).toEqual([
            expect.objectContaining({
              purpose: 'state_check',
              outcome: 'mocked',
            }),
          ]);
          expect(ops.run).toHaveBeenCalledTimes(1);
          expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
            errorCode: 'SOP_TOOL_OUTPUT_MISMATCH',
          });
        });

        it('answers TIMEOUT without any call when the deadline passed during the start record', async () => {
          const { executor, ops, ledger } = ownerSetup([plainReturn]);
          const controller = new AbortController();
          ledger.start.mockImplementation(async () => {
            controller.abort(new DOMException('deadline', 'TimeoutError'));
            return { kind: 'started', id: 'l-1' };
          });

          const result = await executor.call(
            returnCall(undefined, { signal: controller.signal }),
          );

          expect(failureOf(result)).toEqual({
            errorClass: 'unavailable',
            code: 'SOP_TOOL_TIMEOUT',
          });
          expect(ops.run).not.toHaveBeenCalled();
          expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
            errorCode: 'SOP_TOOL_TIMEOUT',
          });
        });

        it('rethrows a cancel during the start record and leaves the record not_executed', async () => {
          const { executor, ops, ledger } = ownerSetup([plainReturn]);
          const controller = new AbortController();
          const reason = new DOMException('cancel', 'AbortError');
          ledger.start.mockImplementation(async () => {
            controller.abort(reason);
            return { kind: 'started', id: 'l-1' };
          });

          await expect(
            executor.call(returnCall(undefined, { signal: controller.signal })),
          ).rejects.toBe(reason);
          expect(ops.run).not.toHaveBeenCalled();
          expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {});
        });

        it('rethrows a cancel thrown by the state check and leaves the record not_executed', async () => {
          const { executor, ops, ledger } = ownerSetup([plainReturn]);
          const reason = new DOMException('cancel', 'AbortError');
          ops.run.mockRejectedValueOnce(reason);

          await expect(executor.call(returnCall())).rejects.toBe(reason);
          expect(ops.run).toHaveBeenCalledTimes(1);
          expect(ledger.finish).toHaveBeenCalledTimes(1);
          expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {});
        });
      });

      it('skips the state check in a dry-run', async () => {
        const { executor, ops, ledger } = ownerSetup([orderGet, returnRequest]);
        ops.run
          .mockImplementationOnce(sendAfterAcquire(ownOrder))
          .mockResolvedValueOnce({ kind: 'mocked', body: {} });

        const result = await executor.call(
          returnCall(undefined, { dryRun: true }),
        );

        expect(result).toMatchObject({ ok: true, dryRun: true });
        expect(ops.run.mock.calls.map(([t]) => t.operationId)).toEqual([
          'order_get',
          'returnrequests_create',
        ]);
        expect(result.calls.map((record) => record.purpose)).toEqual([
          'owner_check',
          'main',
        ]);
        expect(ledger.start).not.toHaveBeenCalled();
      });
    });
  });

  describe('combinations the executor refuses before any call', () => {
    const makeshopRead = makeshopProducts.binding as ProcedureBookBinding;

    it.each<[string, Partial<ProcedureBookTool>]>([
      [
        'MakeShop with access: owner',
        { access: 'owner', binding: { ...makeshopRead, owner: { path: 'x' } } },
      ],
      [
        'MakeShop with owner.path on a public contract',
        { binding: { ...makeshopRead, owner: { path: 'list[0].userid' } } },
      ],
      [
        'MakeShop with $principal.userId',
        {
          binding: {
            service: 'makeshop',
            operation: 'get-user',
            params: { userids: ['$principal.userId'] },
            output: {},
          } as ProcedureBookBinding,
        },
      ],
      ['MakeShop write contract', { type: 'update', binding: makeshopRead }],
      [
        'MakeShop read contract on a state-changing GET',
        {
          binding: {
            service: 'makeshop',
            operation: 'get-cart_free_config-update',
            output: {},
          } as ProcedureBookBinding,
        },
      ],
    ])('%s', async (_label, overrides) => {
      const tool = makeTool({
        id: 'shop_tool',
        // 바인딩이 쓰는 입력을 모두 둔다. 다른 결함으로 막혀 조합 확인을 거치지 않으면 이 테스트가 빈 검증이 된다.
        input: {
          productNo: { kind: 'string' },
          productId: { kind: 'string' },
          extraId: { kind: 'string', optional: true },
        },
        output: {},
        ...overrides,
      } as Partial<ProcedureBookTool>);
      const { executor, ops, integrations, ledger } = shopSetup(
        [tool],
        cafe24Integration,
      );
      const result = await executor.call(
        call({
          contractId: 'shop_tool',
          args: args({ productNo: '7', productId: 'P-1' }),
          connections,
          actionKey,
        }),
      );
      expect(failureOf(result)).toEqual({
        errorClass: 'auth',
        code: 'SOP_TOOL_BINDING_INVALID',
      });
      expect(ops.run).not.toHaveBeenCalled();
      expect(integrations.getForExecution).not.toHaveBeenCalled();
      expect(ledger.start).not.toHaveBeenCalled();
    });

    it('reports a missing principal before the MakeShop combination', async () => {
      const tool = makeTool({
        ...makeshopProducts,
        binding: {
          service: 'makeshop',
          operation: 'get-user',
          params: { userids: ['$principal.userId'] },
          output: {},
        },
      } as Partial<ProcedureBookTool>);
      const { executor, ops } = shopSetup([tool], makeshopIntegration);
      const result = await executor.call(
        call({
          contractId: 'makeshop_products',
          args: args({ productId: 'P-1' }),
          principal: null,
          connections,
        }),
      );
      expect(result).toMatchObject({
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { result: 'no_principal' },
      });
      expect(ops.run).not.toHaveBeenCalled();
    });
  });
});
