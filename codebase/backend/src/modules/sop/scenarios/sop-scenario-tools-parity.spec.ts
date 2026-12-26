/**
 * 시나리오의 도구 값 포트(`SopScenarioTools`)가 실행기(`SopToolExecutor`)와 같은 차례로 호출을 거절하는지 지키는
 * 패리티 시험. 실행기의 판정 차례가 바뀌면 이 표가 먼저 어긋난다.
 *
 * 실행기 쪽은 실제 `SopToolExecutor` 이고 의존성만 가짜다. 두 쪽 모두 성공할 값을 주므로 거절은 판정에서만 나온다.
 * 재현하지 않는 단계(바인딩 매핑 · 연결 · 회원 ID 출처 · 사전 조회 · 대상 잠금 · 재생)는 표에 넣지 않는다.
 */
import { Logger } from '@nestjs/common';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import type { Integration } from '../../integrations/entities/integration.entity';
import type { IntegrationsService } from '../../integrations/integrations.service';
import type { RagSearchService } from '../../knowledge-base/search/rag-search.service';
import { searchesKnowledgeBase } from '../book';
import type { CompiledProcedureBook, ProcedureBookTool } from '../book';
import type { SopToolCall } from '../runner/sop-runner.ports';
import { SopGuideSearch } from '../tool/sop-guide-search';
import { SopKnowledgeSearch } from '../tool/sop-knowledge-search';
import type { SopToolContracts } from '../tool/sop-tool-contracts';
import { SopToolExecutor } from '../tool/sop-tool-executor';
import type { SopToolWorkflows } from '../tool/sop-tool-workflows';
import type { SopToolLedger } from '../tool/sop-tool-ledger';
import type { SopScenarioToolValue } from './sop-scenario-definition';
import { SopScenarioTools } from './sop-scenario-tools';

function contract(overrides: Partial<ProcedureBookTool>): ProcedureBookTool {
  return {
    id: 'read',
    type: 'read',
    access: 'public',
    requiredRoles: [],
    input: {},
    output: {},
    returns: 'data',
    binding: { service: 'http', method: 'GET', path: '/x', output: {} },
    ...overrides,
  } as unknown as ProcedureBookTool;
}

const orderInput = {
  주문번호: { kind: 'string' as const },
  수량: { kind: 'number' as const, optional: true },
};

const book = {
  ontology: { classes: [{ id: 'order', identifier: '주문번호' }] },
  guides: [{ id: 'g1', title: '제목', body: '본문', acl: { roles: [] } }],
  tools: [
    contract({ id: 'read', input: orderInput }),
    contract({
      id: 'owner',
      access: 'owner',
      requiredRoles: ['staff'],
      input: orderInput,
      binding: {
        service: 'http',
        method: 'GET',
        path: '/x',
        owner: { path: 'member_id' },
        output: {},
      } as never,
    }),
    contract({
      id: 'uses-principal',
      input: orderInput,
      binding: {
        service: 'http',
        method: 'GET',
        path: '/x',
        params: { query: { member: '$principal.userId' } },
        output: {},
      } as never,
    }),
    contract({
      id: 'workflow',
      input: orderInput,
      binding: {
        service: 'workflow',
        operation: '주문 확인',
        params: { orderId: '$input.주문번호', member: '$principal.userId' },
        output: {},
      },
    }),
    contract({ id: 'staff', requiredRoles: ['staff'], input: orderInput }),
    contract({
      id: 'customer',
      requiredRoles: ['staff', 'customer'],
      input: orderInput,
    }),
    contract({
      id: 'write',
      type: 'update',
      access: 'role',
      requiredRoles: ['staff'],
      input: orderInput,
      binding: {
        service: 'http',
        method: 'POST',
        path: '/x',
        output: {},
      } as never,
    }),
    contract({
      id: 'guides',
      returns: 'guides',
      requiredRoles: ['staff'],
      binding: undefined,
    }),
    contract({
      id: 'knowledge',
      returns: 'guides',
      source: 'knowledge_base',
      binding: undefined,
    }),
  ],
} as unknown as CompiledProcedureBook;

const VALUES: Record<string, SopScenarioToolValue[]> = Object.fromEntries(
  book.tools.map((t) => [
    t.id,
    [
      searchesKnowledgeBase(t)
        ? { kind: 'documents', documents: [{ title: '제목', body: '본문' }] }
        : t.returns === 'guides'
          ? { kind: 'guides', guideIds: ['g1'] }
          : { kind: 'output', output: {} },
    ],
  ]),
);

const order = { 주문번호: { value: 'A1', source: 'user' as const } };
const member = { userId: 'member-1', source: null };
const actionKey = {
  executionId: 'e',
  nodeId: 'n',
  caseId: 'c1',
  pendingActionId: 'p1',
};

type Row = [
  name: string,
  call: Pick<SopToolCall, 'contractId'> & Partial<SopToolCall>,
  code: string | null,
];

const ROWS: Row[] = [
  ['모르는 계약', { contractId: 'nope' }, 'SOP_TOOL_CONTRACT_NOT_FOUND'],
  ['모두 맞는 조회', { contractId: 'read', args: order }, null],
  [
    '고객이 없는 공개 조회',
    { contractId: 'read', args: order, principal: null },
    null,
  ],
  ['필수 입력이 없다', { contractId: 'read' }, 'SOP_TOOL_INVALID_INPUT'],
  [
    '입력 종류가 다르다',
    {
      contractId: 'read',
      args: { ...order, 수량: { value: '2', source: 'user' } },
    },
    'SOP_TOOL_INVALID_INPUT',
  ],
  [
    '참조 필드를 모델이 지어냈다',
    {
      contractId: 'read',
      args: { 주문번호: { value: 'A1', source: 'llm-composed' } },
    },
    'SOP_TOOL_INVALID_INPUT',
  ],
  [
    '소유자 계약에 고객이 없다(역할과 입력도 틀리다)',
    { contractId: 'owner', principal: null },
    'SOP_TOOL_NOT_FOUND',
  ],
  [
    '회원 ID 가 빈 글자면 고객이 없는 것이다',
    {
      contractId: 'owner',
      args: order,
      principal: { userId: '', source: null },
    },
    'SOP_TOOL_NOT_FOUND',
  ],
  [
    '바인딩이 회원 ID 를 쓰는데 고객이 없다',
    { contractId: 'uses-principal', args: order, principal: null },
    'SOP_TOOL_NOT_FOUND',
  ],
  [
    '워크플로우 바인딩이 회원 ID 를 쓰는데 고객이 없다',
    { contractId: 'workflow', args: order, principal: null },
    'SOP_TOOL_NOT_FOUND',
  ],
  [
    '워크플로우 바인딩의 필수 입력이 없다',
    { contractId: 'workflow' },
    'SOP_TOOL_INVALID_INPUT',
  ],
  [
    '역할이 없고 입력도 틀리다',
    { contractId: 'staff' },
    'SOP_TOOL_ROLE_DENIED',
  ],
  ['역할 하나가 맞는다', { contractId: 'customer', args: order }, null],
  [
    '실행 키 없는 쓰기(역할과 입력도 틀리다)',
    { contractId: 'write' },
    'SOP_TOOL_CALL_INVALID',
  ],
  [
    '실행 키가 있는 쓰기는 역할을 본다',
    { contractId: 'write', actionKey },
    'SOP_TOOL_ROLE_DENIED',
  ],
  [
    '안내 문서 계약은 역할을 보지 않는다',
    {
      contractId: 'guides',
      principal: null,
      args: { query: { value: '반품', source: 'user' } },
    },
    null,
  ],
  [
    '안내 문서 검색어가 없다',
    { contractId: 'guides' },
    'SOP_TOOL_INVALID_INPUT',
  ],
  [
    '안내 문서 topK 가 범위 밖이다',
    {
      contractId: 'guides',
      args: {
        query: { value: '반품', source: 'user' },
        topK: { value: 11, source: 'default' },
      },
    },
    'SOP_TOOL_INVALID_INPUT',
  ],
  [
    '지식 저장소 검색은 고객이 없어도 된다',
    {
      contractId: 'knowledge',
      principal: null,
      args: { query: { value: '반품', source: 'user' } },
    },
    null,
  ],
  [
    '지식 저장소 검색어가 없다',
    { contractId: 'knowledge' },
    'SOP_TOOL_INVALID_INPUT',
  ],
];

function callOf(row: Row[1]): SopToolCall {
  return {
    workspaceId: 'ws',
    bookVersionId: 'v1',
    args: {},
    principal: member,
    connections: { http: { integrationId: 'int-1', fromExpression: false } },
    workflows: {},
    knowledgeBase: { id: 'kb-1', threshold: 0.7 },
    dryRun: false,
    signal: new AbortController().signal,
    nodeExecutionId: 'ne',
    executionId: 'e',
    recursionDepth: 0,
    workflowId: 'wf',
    nodeId: 'n',
    ...row,
  };
}

/** 실제 실행기. 상대는 회원 ID 가 든 빈 응답을 늘 돌려준다. */
function executor(): SopToolExecutor {
  const realOps = new IntegrationOps();
  const search = new SopGuideSearch(
    {
      find: jest.fn().mockResolvedValue({
        configId: 'c',
        model: 'm',
        vectors: { g1: [1, 0] },
      }),
    } as never,
    {
      embed: jest.fn().mockResolvedValue({ ok: true, vector: [1, 0] }),
    } as never,
  );
  const knowledge = new SopKnowledgeSearch({
    searchOne: jest.fn().mockResolvedValue({
      ok: true,
      knowledgeBase: { id: 'kb-1', name: '저장소' },
      results: [],
    }),
  } as unknown as RagSearchService);
  return new SopToolExecutor(
    { find: jest.fn().mockResolvedValue(book) } as unknown as SopToolContracts,
    {
      run: jest.fn().mockResolvedValue({
        kind: 'response',
        status: 200,
        body: { member_id: 'member-1' },
        meta: {},
        durationMs: 1,
      }),
      describe: realOps.describe.bind(realOps),
      scopeStatus: realOps.scopeStatus.bind(realOps),
    } as unknown as IntegrationOps,
    {
      getForExecution: jest
        .fn()
        .mockResolvedValue({ id: 'int-1', serviceType: 'http' } as Integration),
    } as unknown as IntegrationsService,
    {
      start: jest.fn().mockResolvedValue({ kind: 'started', id: 'l1' }),
      finish: jest.fn().mockResolvedValue(undefined),
    } as unknown as SopToolLedger,
    search,
    knowledge,
    { check: jest.fn() } as unknown as SopToolWorkflows,
  );
}

describe('시나리오의 도구 값 포트와 실행기', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each(ROWS)('%s', async (_, row, code) => {
    const workflowRunner = { run: jest.fn() };
    const real = await executor().call(callOf(row) as never, workflowRunner);
    expect(workflowRunner.run).not.toHaveBeenCalled();
    const scenario = await new SopScenarioTools(book, VALUES).call(callOf(row));
    const view = (result: typeof scenario) => ({
      ok: result.ok,
      effect: result.effect,
      ownerRequired: result.owner.required,
      noPrincipal: result.owner.result === 'no_principal',
      ...(result.ok
        ? {}
        : {
            errorClass: result.errorClass,
            code: result.code,
            message: result.message,
          }),
    });
    expect(view(scenario)).toEqual(view(real as typeof scenario));
    expect(real.ok ? null : real.code).toBe(code);
  });

  it.each([null, member, { userId: '', source: null }])(
    '고객의 역할이 같다: %j',
    (principal) => {
      expect(
        new SopScenarioTools(book, VALUES).principalRoles(principal),
      ).toEqual(executor().principalRoles(principal));
    },
  );
});
