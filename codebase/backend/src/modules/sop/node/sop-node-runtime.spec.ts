import type { Repository } from 'typeorm';
import type { Integration } from '../../integrations/entities/integration.entity';
import { UNREADABLE_KEY } from '../../integrations/services/credentials-transformer';
import type { SopLlmAdapterFactory } from '../llm/sop-llm.adapter.factory';
import type { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import type { ProcedureBookVersion } from '../procedure-books/entities/procedure-book-version.entity';
import type { ProcedureBookPortFactory } from '../procedure-books/procedure-book-port';
import type { SopApprovalPortFactory } from '../approval/sop-approval-port';
import type { CallableWorkflowQuery } from '../../workflows/callable-workflow.query';
import {
  createInitialSopRunnerState,
  type SopRunnerPorts,
  type SopTurnContext,
  type SopTurnResult,
} from '../runner';
import type { SopToolExecutor } from '../tool/sop-tool-executor';
import type { SopToolCall } from '../tool/sop-tool.types';
import type { SopEmbeddingAdapter } from './sop-embedding.adapter';
import {
  type SopNodeCheckRequest,
  SopNodeRuntime,
  type SopRunTurnFn,
} from './sop-node-runtime';

// 근거: [SOP 노드 「첫 진입」 · 「턴 맥락」](CLE-NODE-SOP-EXEC)
const WS = 'ws-1';
const BOOK = '11111111-1111-4111-8111-111111111111';
const HTTP_ID = '22222222-2222-4222-8222-222222222222';
const CAFE24_ID = '33333333-3333-4333-8333-333333333333';
const EMAIL_ID = '44444444-4444-4444-8444-444444444444';
const WEBHOOK_ID = '55555555-5555-4555-8555-555555555555';
const MCP_ID = '66666666-6666-4666-8666-666666666666';
const WORKFLOW_ID = '77777777-7777-4777-8777-777777777777';
const OTHER_WORKFLOW_ID = '88888888-8888-4888-8888-888888888888';

interface Setup {
  runtime: SopNodeRuntime;
  books: { findOne: jest.Mock };
  versions: { findOne: jest.Mock };
  integrations: { find: jest.Mock; findOne: jest.Mock };
  runner: jest.Mock;
  llm: { create: jest.Mock };
  bookPorts: { forBook: jest.Mock };
  byVersion: jest.Mock;
  tools: { call: jest.Mock; principalRoles: jest.Mock };
  workflows: { findExistingIds: jest.Mock };
}

function setup(
  options: {
    services?: string[];
    rows?: Array<{ id: string; serviceType: string; mallId?: string | null }>;
    credentials?: Record<string, unknown> | null;
    noBook?: boolean;
    noVersion?: boolean;
    /** 최신 승인 버전의 워크플로우 바인딩 이름표 */
    labels?: string[];
    /** 이 워크스페이스에 있는 워크플로우 */
    existing?: string[];
    /** 버전 번호를 읽은 뒤 절차집이 지워졌다 */
    versionGone?: boolean;
  } = {},
): Setup {
  const books = {
    findOne: jest.fn().mockResolvedValue(options.noBook ? null : { id: BOOK }),
  };
  const versions = {
    findOne: jest
      .fn()
      .mockResolvedValue(
        options.noVersion
          ? null
          : { id: 'v-1', version: 4, services: options.services ?? [] },
      ),
  };
  const integrations = {
    find: jest.fn().mockResolvedValue(options.rows ?? []),
    findOne: jest.fn().mockResolvedValue({
      id: HTTP_ID,
      credentials:
        options.credentials === undefined
          ? { base_url: 'https://api.example.com' }
          : options.credentials,
    }),
  };
  const runner = jest.fn();
  const llm = { create: jest.fn().mockReturnValue({ kind: 'llm' }) };
  const byVersion = jest.fn().mockResolvedValue(
    options.versionGone
      ? null
      : {
          version: 4,
          book: {
            tools: [
              { id: 'http', binding: { service: 'http', operation: 'GET /' } },
              { id: 'none' },
              ...(options.labels ?? []).map((operation, index) => ({
                id: `wf-${index}`,
                binding: { service: 'workflow', operation },
              })),
            ],
          },
        },
  );
  const bookPorts = {
    forBook: jest.fn().mockReturnValue({ kind: 'book', byVersion }),
  };
  const tools = {
    call: jest.fn().mockResolvedValue({ kind: 'result' }),
    principalRoles: jest.fn().mockReturnValue(['customer']),
  };
  const workflows = {
    findExistingIds: jest
      .fn()
      .mockImplementation((ids: string[]) =>
        Promise.resolve(
          new Set(ids.filter((id) => options.existing?.includes(id))),
        ),
      ),
  };
  const approvals = {
    forExecution: jest
      .fn()
      .mockImplementation((executionId: string) => ({ executionId })),
  };
  const runtime = new SopNodeRuntime(
    books as unknown as Repository<ProcedureBook>,
    versions as unknown as Repository<ProcedureBookVersion>,
    integrations as unknown as Repository<Integration>,
    bookPorts as unknown as ProcedureBookPortFactory,
    tools as unknown as SopToolExecutor,
    llm as unknown as SopLlmAdapterFactory,
    { kind: 'embedding' } as unknown as SopEmbeddingAdapter,
    workflows as unknown as CallableWorkflowQuery,
    approvals as unknown as SopApprovalPortFactory,
    runner as unknown as SopRunTurnFn,
  );
  return {
    runtime,
    books,
    versions,
    integrations,
    runner,
    llm,
    bookPorts,
    byVersion,
    tools,
    workflows,
  };
}

describe('SopNodeRuntime.check', () => {
  it.each([
    ['비어 있음', undefined],
    ['UUID 모양이 아님', '{{ $input.bookId }}'],
  ])('절차집 ID 가 %s 면 조회 없이 SOP_BOOK_NOT_FOUND 다', async (_n, id) => {
    const s = setup();
    await expect(
      s.runtime.check({
        workspaceId: WS,
        procedureBookId: id,
        connections: {},
        workflows: {},
      }),
    ).resolves.toEqual({ ok: false, failure: { code: 'SOP_BOOK_NOT_FOUND' } });
    expect(s.books.findOne).not.toHaveBeenCalled();
  });

  it('워크스페이스에 없는 절차집은 SOP_BOOK_NOT_FOUND 다', async () => {
    const s = setup({ noBook: true });
    await expect(
      s.runtime.check({
        workspaceId: WS,
        procedureBookId: BOOK,
        connections: {},
        workflows: {},
      }),
    ).resolves.toEqual({ ok: false, failure: { code: 'SOP_BOOK_NOT_FOUND' } });
    expect(s.books.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: BOOK, workspaceId: WS } }),
    );
  });

  it('승인 버전이 없으면 SOP_BOOK_NOT_APPROVED 다', async () => {
    const s = setup({ noVersion: true });
    await expect(
      s.runtime.check({
        workspaceId: WS,
        procedureBookId: BOOK,
        connections: {},
        workflows: {},
      }),
    ).resolves.toEqual({
      ok: false,
      failure: { code: 'SOP_BOOK_NOT_APPROVED' },
    });
    expect(s.versions.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { procedureBookId: BOOK },
        order: { version: 'DESC' },
      }),
    );
  });

  it.each([
    ['not_set', { services: ['cafe24'], connections: {} }],
    [
      'not_found',
      { services: ['cafe24'], connections: { cafe24: CAFE24_ID }, rows: [] },
    ],
    [
      'type_mismatch',
      {
        services: ['cafe24'],
        connections: { cafe24: CAFE24_ID },
        rows: [{ id: CAFE24_ID, serviceType: 'makeshop' }],
      },
    ],
  ] as const)(
    '최신 승인 버전이 쓰는 서비스의 연결이 %s 면 SOP_CONNECTION_MISSING 이다',
    async (cause, opts) => {
      const s = setup({
        services: [...opts.services],
        rows: 'rows' in opts ? [...opts.rows] : [],
      });
      await expect(
        s.runtime.check({
          workspaceId: WS,
          procedureBookId: BOOK,
          connections: opts.connections,
          workflows: {},
        }),
      ).resolves.toEqual({
        ok: false,
        failure: { code: 'SOP_CONNECTION_MISSING', service: 'cafe24', cause },
      });
    },
  );

  it('HTTP 연결에 기준 URL 이 없으면 base_url_missing 이다', async () => {
    const s = setup({
      services: ['http'],
      rows: [{ id: HTTP_ID, serviceType: 'http' }],
      credentials: { base_url: '  ' },
    });
    await expect(
      s.runtime.check({
        workspaceId: WS,
        procedureBookId: BOOK,
        connections: { http: HTTP_ID },
        workflows: {},
      }),
    ).resolves.toEqual({
      ok: false,
      failure: {
        code: 'SOP_CONNECTION_MISSING',
        service: 'http',
        cause: 'base_url_missing',
      },
    });
  });

  it('복호화하지 못한 HTTP 자격 증명은 기준 URL 이 없다고 단정하지 않는다', async () => {
    const s = setup({
      services: ['http'],
      rows: [{ id: HTTP_ID, serviceType: 'http' }],
      credentials: { [UNREADABLE_KEY]: true },
    });
    await expect(
      s.runtime.check({
        workspaceId: WS,
        procedureBookId: BOOK,
        connections: { http: HTTP_ID },
        workflows: {},
      }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('확인을 통과하면 설정한 연결마다 턴 맥락 연결을 만들고 Cafe24 에 mallId 를 더한다', async () => {
    const s = setup({
      services: ['cafe24', 'http'],
      rows: [
        { id: CAFE24_ID, serviceType: 'cafe24', mallId: 'shop1' },
        { id: HTTP_ID, serviceType: 'http', mallId: null },
      ],
    });
    await expect(
      s.runtime.check({
        workspaceId: WS,
        procedureBookId: BOOK,
        connections: { cafe24: CAFE24_ID, http: HTTP_ID, makeshop: '' },
        workflows: {},
      }),
    ).resolves.toEqual({
      ok: true,
      version: 4,
      workflows: {},
      connections: {
        cafe24: {
          integrationId: CAFE24_ID,
          fromExpression: false,
          mallId: 'shop1',
        },
        http: { integrationId: HTTP_ID, fromExpression: false },
      },
    });
    // 연결 행은 워크스페이스 안에서 ID · 유형 · mall_id 만 읽는다.
    expect(s.integrations.find).toHaveBeenCalledWith({
      where: expect.objectContaining({ workspaceId: WS }),
      select: { id: true, serviceType: true, mallId: true },
    });
  });

  it('이메일 · 웹훅 · MCP 연결도 턴 맥락에 넘기고 기준 URL 을 찾지 않는다', async () => {
    const s = setup({
      services: ['email', 'webhook', 'mcp'],
      rows: [
        { id: EMAIL_ID, serviceType: 'email' },
        { id: WEBHOOK_ID, serviceType: 'webhook' },
        { id: MCP_ID, serviceType: 'mcp' },
      ],
    });
    await expect(
      s.runtime.check({
        workspaceId: WS,
        procedureBookId: BOOK,
        connections: { email: EMAIL_ID, webhook: WEBHOOK_ID, mcp: MCP_ID },
        workflows: {},
      }),
    ).resolves.toEqual({
      ok: true,
      version: 4,
      workflows: {},
      connections: {
        email: { integrationId: EMAIL_ID, fromExpression: false },
        webhook: { integrationId: WEBHOOK_ID, fromExpression: false },
        mcp: { integrationId: MCP_ID, fromExpression: false },
      },
    });
    // 자격 증명은 HTTP 연결의 기준 URL 을 볼 때만 읽는다.
    expect(s.integrations.findOne).not.toHaveBeenCalled();
  });

  it.each([
    ['email', EMAIL_ID, 'webhook'],
    ['webhook', WEBHOOK_ID, 'http'],
    ['mcp', MCP_ID, 'webhook'],
  ] as const)(
    '%s 칸에 다른 유형의 통합을 고르면 type_mismatch 다',
    async (service, id, serviceType) => {
      const s = setup({ services: [service], rows: [{ id, serviceType }] });
      await expect(
        s.runtime.check({
          workspaceId: WS,
          procedureBookId: BOOK,
          connections: { [service]: id },
          workflows: {},
        }),
      ).resolves.toEqual({
        ok: false,
        failure: {
          code: 'SOP_CONNECTION_MISSING',
          service,
          cause: 'type_mismatch',
        },
      });
    },
  );

  it('승인 버전이 쓰지 않는 서비스는 연결이 깨져도 막지 않는다', async () => {
    const s = setup({ services: [], rows: [] });
    await expect(
      s.runtime.check({
        workspaceId: WS,
        procedureBookId: BOOK,
        connections: { cafe24: CAFE24_ID },
        workflows: {},
      }),
    ).resolves.toMatchObject({ ok: true });
  });
});

describe('SopNodeRuntime.runTurn', () => {
  it('runner 포트를 조립해 턴 하나를 돌린다', async () => {
    const s = setup();
    const result = { outcome: 'asking' } as unknown as SopTurnResult;
    s.runner.mockResolvedValue(result);
    // 승인을 기다리지 않는 설정(`approvalWait` 없음)이어도 승인 포트는 넘긴다.
    const ctx = { workspaceId: WS, executionId: 'exec-1' } as SopTurnContext;
    const onCallRecord = jest.fn();
    const state = createInitialSopRunnerState();

    await expect(
      s.runtime.runTurn({
        procedureBookId: BOOK,
        state,
        input: { kind: 'message', text: 'x' },
        ctx,
        models: {
          judgment: { llmConfigId: 'llm-1', model: 'm' },
          reply: null,
        },
        onCallRecord,
        workflowRunner: undefined,
      }),
    ).resolves.toBe(result);

    expect(s.llm.create).toHaveBeenCalledWith({
      judgment: { llmConfigId: 'llm-1', model: 'm' },
      reply: null,
      onCallRecord,
    });
    expect(s.bookPorts.forBook).toHaveBeenCalledWith(WS, BOOK);
    const [passedState, input, passedCtx, ports] = s.runner.mock.calls[0];
    expect(passedState).toBe(state);
    expect(input).toEqual({ kind: 'message', text: 'x' });
    expect(passedCtx).toBe(ctx);
    expect(ports).toMatchObject({
      llm: { kind: 'llm' },
      book: { kind: 'book' },
      embedding: { kind: 'embedding' },
      approvals: { executionId: 'exec-1' },
    });
    expect(typeof ports.clock.now).toBe('function');
    expect(typeof ports.clock.monotonicMs).toBe('function');
  });

  // 근거: [워크플로우 바인딩 「부르기 전」](CLE-SOP-TOOL-SERVICE-WF). 자식을 만드는 함수는 턴마다 받는다.
  it.each([
    ['받은 함수를', { run: jest.fn() }],
    ['받지 않았으면 undefined 를', undefined],
  ])(
    '도구를 부를 때마다 %s 실행기에 함께 넘긴다',
    async (_, workflowRunner) => {
      const s = setup();
      s.runner.mockResolvedValue({ outcome: 'asking' });
      await s.runtime.runTurn({
        procedureBookId: BOOK,
        state: createInitialSopRunnerState(),
        input: { kind: 'message', text: 'x' },
        ctx: { workspaceId: WS } as SopTurnContext,
        models: { judgment: { llmConfigId: 'l', model: 'm' }, reply: null },
        workflowRunner,
      });
      const ports = s.runner.mock.calls[0][3] as SopRunnerPorts;
      const call = { contractId: 'orders.get' } as SopToolCall;

      await expect(ports.tools.call(call)).resolves.toEqual({
        kind: 'result',
      });
      expect(s.tools.call).toHaveBeenCalledWith(call, workflowRunner);
      expect(ports.tools.principalRoles(null)).toEqual(['customer']);
    },
  );
});

// 근거: [SOP 에이전트 노드 — 워크플로우 「실행할 때의 확인」](CLE-NODE-SOP-WF)
describe('SopNodeRuntime.check 의 워크플로우', () => {
  const check = (
    s: Setup,
    workflows: SopNodeCheckRequest['workflows'],
    connections: SopNodeCheckRequest['connections'] = {},
  ) =>
    s.runtime.check({
      workspaceId: WS,
      procedureBookId: BOOK,
      connections,
      workflows,
    });

  it('이름표마다 고른 워크플로우가 있으면 턴 맥락에 넣을 맵을 돌려준다 (REQ-SOPNODE-054)', async () => {
    const s = setup({ labels: ['교환 접수'], existing: [WORKFLOW_ID] });
    await expect(check(s, { '교환 접수': WORKFLOW_ID })).resolves.toEqual({
      ok: true,
      connections: {},
      workflows: { '교환 접수': WORKFLOW_ID },
      version: 4,
    });
    expect(s.workflows.findExistingIds).toHaveBeenCalledWith([WORKFLOW_ID], WS);
    // 번호를 읽은 그 버전의 도구 계약을 본다. 그 사이 새 버전이 승인돼도 섞이지 않는다.
    expect(s.bookPorts.forBook).toHaveBeenCalledWith(WS, BOOK);
    expect(s.byVersion).toHaveBeenCalledWith(4);
  });

  it('승인 버전에 없는 이름표의 값은 찾지도 넘기지도 않는다', async () => {
    const s = setup({ labels: ['교환 접수'], existing: [WORKFLOW_ID] });
    const result = await check(s, {
      '옛 이름표': OTHER_WORKFLOW_ID,
      '교환 접수': WORKFLOW_ID,
    });
    expect(result).toMatchObject({
      ok: true,
      workflows: { '교환 접수': WORKFLOW_ID },
    });
    expect(result).not.toHaveProperty(['workflows', '옛 이름표']);
    expect(s.workflows.findExistingIds).toHaveBeenCalledWith([WORKFLOW_ID], WS);
  });

  it('워크플로우 바인딩이 없으면 워크플로우를 찾지 않는다', async () => {
    const s = setup();
    await expect(check(s, { '옛 이름표': WORKFLOW_ID })).resolves.toMatchObject(
      { ok: true, workflows: {} },
    );
    expect(s.workflows.findExistingIds).not.toHaveBeenCalled();
  });

  it.each([
    ['설정이 없음', undefined],
    ['설정이 null', null],
    ['이름표가 없음', {}],
    ['값이 null', { '교환 접수': null }],
    ['값이 빈 문자열', { '교환 접수': '' }],
    ['값이 UUID 모양이 아님', { '교환 접수': '{{ $vars.wf }}' }],
  ])('고르지 않았으면 not_set 이다: %s', async (_, workflows) => {
    const s = setup({ labels: ['교환 접수'], existing: [WORKFLOW_ID] });
    await expect(check(s, workflows)).resolves.toEqual({
      ok: false,
      failure: {
        code: 'SOP_WORKFLOW_MISSING',
        workflow: '교환 접수',
        cause: 'not_set',
      },
    });
  });

  it('이 워크스페이스에서 찾을 수 없으면 not_found 다', async () => {
    const s = setup({ labels: ['교환 접수'], existing: [] });
    await expect(check(s, { '교환 접수': WORKFLOW_ID })).resolves.toEqual({
      ok: false,
      failure: {
        code: 'SOP_WORKFLOW_MISSING',
        workflow: '교환 접수',
        cause: 'not_found',
      },
    });
  });

  it('여럿 빠졌으면 절차집에 먼저 나오는 것 하나만 알린다', async () => {
    const s = setup({ labels: ['나 접수', '가 접수'], existing: [] });
    await expect(check(s, { '나 접수': WORKFLOW_ID })).resolves.toMatchObject({
      failure: { workflow: '나 접수', cause: 'not_found' },
    });
  });

  it('연결과 함께 빠졌으면 연결부터 알린다', async () => {
    const s = setup({ services: ['cafe24'], labels: ['교환 접수'] });
    await expect(check(s, {})).resolves.toMatchObject({
      failure: { code: 'SOP_CONNECTION_MISSING', service: 'cafe24' },
    });
  });

  it('이름표가 물려받은 속성의 이름이어도 고르지 않은 것으로 본다', async () => {
    const s = setup({ labels: ['constructor'] });
    await expect(check(s, {})).resolves.toMatchObject({
      failure: { workflow: 'constructor', cause: 'not_set' },
    });
  });

  it('그 사이 절차집이 지워졌으면 절차집이 없는 것으로 끝낸다', async () => {
    const s = setup({ versionGone: true });
    await expect(check(s, {})).resolves.toEqual({
      ok: false,
      failure: { code: 'SOP_BOOK_NOT_FOUND' },
    });
  });
});
