import type { Repository } from 'typeorm';
import type { Integration } from '../../integrations/entities/integration.entity';
import { UNREADABLE_KEY } from '../../integrations/services/credentials-transformer';
import type { SopLlmAdapterFactory } from '../llm/sop-llm.adapter.factory';
import type { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import type { ProcedureBookVersion } from '../procedure-books/entities/procedure-book-version.entity';
import type { ProcedureBookPortFactory } from '../procedure-books/procedure-book-port';
import {
  createInitialSopRunnerState,
  type SopTurnContext,
  type SopTurnResult,
} from '../runner';
import type { SopToolExecutor } from '../tool/sop-tool-executor';
import type { SopEmbeddingAdapter } from './sop-embedding.adapter';
import { SopNodeRuntime, type SopRunTurnFn } from './sop-node-runtime';

// 근거: [SOP 노드 「첫 진입」 · 「턴 맥락」](CLE-NODE-SOP-EXEC)
const WS = 'ws-1';
const BOOK = '11111111-1111-4111-8111-111111111111';
const HTTP_ID = '22222222-2222-4222-8222-222222222222';
const CAFE24_ID = '33333333-3333-4333-8333-333333333333';
const EMAIL_ID = '44444444-4444-4444-8444-444444444444';
const WEBHOOK_ID = '55555555-5555-4555-8555-555555555555';
const MCP_ID = '66666666-6666-4666-8666-666666666666';

interface Setup {
  runtime: SopNodeRuntime;
  books: { findOne: jest.Mock };
  versions: { findOne: jest.Mock };
  integrations: { find: jest.Mock; findOne: jest.Mock };
  runner: jest.Mock;
  llm: { create: jest.Mock };
  bookPorts: { forBook: jest.Mock };
}

function setup(
  options: {
    services?: string[];
    rows?: Array<{ id: string; serviceType: string; mallId?: string | null }>;
    credentials?: Record<string, unknown> | null;
    noBook?: boolean;
    noVersion?: boolean;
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
  const bookPorts = { forBook: jest.fn().mockReturnValue({ kind: 'book' }) };
  const runtime = new SopNodeRuntime(
    books as unknown as Repository<ProcedureBook>,
    versions as unknown as Repository<ProcedureBookVersion>,
    integrations as unknown as Repository<Integration>,
    bookPorts as unknown as ProcedureBookPortFactory,
    { kind: 'tools' } as unknown as SopToolExecutor,
    llm as unknown as SopLlmAdapterFactory,
    { kind: 'embedding' } as unknown as SopEmbeddingAdapter,
    runner as unknown as SopRunTurnFn,
  );
  return { runtime, books, versions, integrations, runner, llm, bookPorts };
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
      }),
    ).resolves.toEqual({
      ok: true,
      version: 4,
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
      }),
    ).resolves.toEqual({
      ok: true,
      version: 4,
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
      }),
    ).resolves.toMatchObject({ ok: true });
  });
});

describe('SopNodeRuntime.runTurn', () => {
  it('runner 포트를 조립해 턴 하나를 돌린다', async () => {
    const s = setup();
    const result = { outcome: 'asking' } as unknown as SopTurnResult;
    s.runner.mockResolvedValue(result);
    const ctx = { workspaceId: WS } as SopTurnContext;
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
      tools: { kind: 'tools' },
      book: { kind: 'book' },
      embedding: { kind: 'embedding' },
    });
    expect(typeof ports.clock.now).toBe('function');
    expect(typeof ports.clock.monotonicMs).toBe('function');
  });
});
