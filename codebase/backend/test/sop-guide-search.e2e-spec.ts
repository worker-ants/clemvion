import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  jest,
} from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { ROOT_ENTITIES } from '../src/database/root-entities';
import type { LlmService } from '../src/modules/llm/llm.service';
import { ModelConfig } from '../src/modules/model-config/entities/model-config.entity';
import { ModelConfigService } from '../src/modules/model-config/model-config.service';
import { ProcedureBookVersion } from '../src/modules/sop/procedure-books/entities/procedure-book-version.entity';
import { SopToolLedgerEntry } from '../src/modules/sop/tool/sop-tool-call.entity';
import { SopGuideEmbeddings } from '../src/modules/sop/tool/sop-guide-embeddings';
import { SopGuideSearch } from '../src/modules/sop/tool/sop-guide-search';
import { SopQueryEmbedder } from '../src/modules/sop/tool/sop-query-embedder';
import { SopToolContracts } from '../src/modules/sop/tool/sop-tool-contracts';
import { SopToolExecutor } from '../src/modules/sop/tool/sop-tool-executor';
import { SopToolLedger } from '../src/modules/sop/tool/sop-tool-ledger';
import { SOP_TOOL_TARGET_LOCK_MS_DEFAULT } from '../src/modules/sop/tool/sop-tool.config';
import type {
  SopToolCall,
  SopToolResult,
} from '../src/modules/sop/tool/sop-tool.types';
import { IntegrationOps } from '../src/nodes/integration/_ops/integration-ops';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * SOP 도구 실행기의 안내 문서 검색(`returns: guides`)을 실제 Postgres 의 승인 버전 행과 실제 모델 설정 행으로 확인한다
 * (NERV Task CLE-T-WDW5KH, 스펙 CLE-SOP-TOOL-SERVICE 「안내 문서 검색」, REQ-SOPTOOL-042 · 043).
 *
 * 단위 스펙은 저장소 · 모델 설정을 mock 으로 바꾼다. 그래서 다음은 여기서만 본다.
 *
 * - 승인 버전 행의 `guide_embeddings` · `embedding_config_id` · `embedding_model` 을 실제로 읽어 순위를 매기는지.
 * - 모델 설정을 API 로 지우거나 모델을 바꾸면 검색이 `SOP_TOOL_SEARCH_NOT_CONFIGURED` 로 바뀌는지.
 * - 호출 기록(`sop_tool_call`) 행과 실행 층 호출이 생기지 않는지.
 *
 * 임베딩 모델 호출만 가짜다. e2e 백엔드의 스텁 모드는 늘 0 벡터를 돌려줘 순위를 가를 수 없다. 가짜는 검색어마다 정한
 * 벡터를 돌려주고 받은 설정 · 모델 · 입력 유형을 기록한다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const MODEL = 'text-embedding-3-small';

/** 정의 순서가 순위의 동점 규칙이다. `return-window` 와 `return-howto` 는 같은 벡터다. */
const GUIDES = [
  {
    id: 'shipping',
    title: '배송 안내',
    body: '평일 2일 안에 보냅니다.',
    acl: { roles: [] },
  },
  {
    id: 'return-window',
    title: '반품 기간',
    body: '받은 날부터 7일 안에 반품할 수 있습니다.',
    acl: { roles: [] },
  },
  {
    id: 'member-return',
    title: '회원 반품',
    body: '회원은 마이페이지에서 반품을 신청합니다.',
    acl: { roles: ['customer'] },
  },
  {
    id: 'return-howto',
    title: '반품 방법',
    body: '상자에 넣어 보내 주세요.',
    acl: { roles: [] },
  },
  {
    id: 'staff-only',
    title: '반품 처리 기준',
    body: '내부 기준입니다.',
    acl: { roles: ['staff'] },
  },
];

const GUIDE_VECTORS: Record<string, number[]> = {
  shipping: [0, 1, 0],
  'return-window': [0.8, 0.2, 0],
  'member-return': [1, 0, 0],
  'return-howto': [0.8, 0.2, 0],
  'staff-only': [1, 0, 0],
};

const SEARCH_TOOL = {
  id: 'guide_search',
  type: 'read',
  access: 'public',
  requiredRoles: [],
  input: {
    query: { kind: 'string' },
    topK: { kind: 'number', optional: true },
  },
  output: {},
  returns: 'guides',
};

/** 검색어 → 가짜 모델이 돌려줄 벡터. 없는 검색어는 반품 쪽 벡터다. */
const QUERY_VECTORS: Record<string, number[]> = {
  '배송 언제 와요?': [0, 1, 0],
};
const RETURN_QUERY = '반품하고 싶어요';

describe('SOP guide search (e2e, real Postgres · model config)', () => {
  let db: Client;
  let ds: DataSource;
  let token: string;
  let userId: string;
  let workspaceId: string;
  let configId: string;
  let executor: SopToolExecutor;
  let ops: IntegrationOps;
  const llmEmbed =
    jest.fn<
      (
        config: ModelConfig,
        texts: string[],
        model?: string,
        opts?: unknown,
        inputType?: string,
      ) => Promise<number[][]>
    >();

  const api = () => ({
    post: (path: string) =>
      request(BASE_URL)
        .post(path)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', workspaceId),
    patch: (path: string) =>
      request(BASE_URL)
        .patch(path)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', workspaceId),
    delete: (path: string) =>
      request(BASE_URL)
        .delete(path)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', workspaceId),
  });

  async function createEmbeddingConfig(isDefault: boolean): Promise<string> {
    const res = await api()
      .post('/api/model-configs')
      .send({
        kind: 'embedding',
        provider: 'openai',
        name: uniqueName('sgs-embed'),
        apiKey: 'sk-sgs-embed-key',
        defaultModel: MODEL,
        dimension: 3,
        isDefault,
      });
    if (res.status !== 201) {
      throw new Error(
        `model config ${res.status}: ${JSON.stringify(res.body)}`,
      );
    }
    return (res.body as { data: { id: string } }).data.id;
  }

  /** 승인 버전 행. 승인 API 대신 직접 넣어 문서 벡터를 정한다. */
  async function insertVersion(
    embeddingConfigId: string,
    guideEmbeddings: Record<string, number[]>,
  ): Promise<string> {
    const book = await db.query<{ id: string }>(
      `INSERT INTO procedure_book (workspace_id, name, draft, created_by, updated_by)
       VALUES ($1, $2, '{}'::jsonb, $3, $3) RETURNING id`,
      [workspaceId, uniqueName('sgs-book').slice(0, 90), userId],
    );
    const version = await db.query<{ id: string }>(
      `INSERT INTO procedure_book_version
         (procedure_book_id, version, definition, compiled, embedding_config_id, embedding_model,
          concept_embeddings, procedure_embeddings, guide_embeddings, source_revision, approved_by)
       VALUES ($1, 1, '{}'::jsonb, $2::jsonb, $3, $4, '{}'::jsonb, '{}'::jsonb, $5::jsonb, 1, $6)
       RETURNING id`,
      [
        book.rows[0].id,
        JSON.stringify({
          tools: [SEARCH_TOOL],
          guides: GUIDES,
          ontology: { classes: [] },
        }),
        embeddingConfigId,
        MODEL,
        JSON.stringify(guideEmbeddings),
        userId,
      ],
    );
    return version.rows[0].id;
  }

  function call(
    bookVersionId: string,
    overrides: Partial<SopToolCall> = {},
  ): SopToolCall {
    return {
      workspaceId,
      bookVersionId,
      contractId: 'guide_search',
      args: { query: { value: RETURN_QUERY, source: 'user' } },
      principal: { userId: 'member-1', source: null },
      connections: {},
      dryRun: false,
      signal: new AbortController().signal,
      nodeExecutionId: randomUUID(),
      workflowId: randomUUID(),
      nodeId: randomUUID(),
      ...overrides,
    };
  }

  function rowsOf(result: SopToolResult) {
    if (!result.ok) throw new Error(`expected rows: ${result.code}`);
    return (
      result.output as {
        rows: { docId: string; title: string; body: string; score: number }[];
      }
    ).rows;
  }

  function codeOf(result: SopToolResult) {
    if (result.ok) throw new Error('expected a failure');
    return { errorClass: result.errorClass, code: result.code };
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    ds = new DataSource({
      type: 'postgres',
      host: process.env.DB_HOST ?? 'postgres',
      port: Number(process.env.DB_PORT ?? '5432'),
      username: process.env.DB_USERNAME ?? 'clemvion',
      password: process.env.DB_PASSWORD ?? 'clemvion-e2e',
      database: process.env.DB_DATABASE ?? 'clemvion_e2e',
      entities: [...ROOT_ENTITIES],
      synchronize: false,
    });
    await ds.initialize();

    const owner = await registerAndLogin(BASE_URL, uniqueEmail('sgs'), db);
    token = owner.accessToken;
    userId = owner.userId;
    workspaceId = await createTeamWorkspace(BASE_URL, token, uniqueName('SGS'));
    configId = await createEmbeddingConfig(true);

    const stub = {} as never;
    const configs = new ModelConfigService(
      ds.getRepository(ModelConfig),
      { get: () => '' } as never,
      stub,
    );
    ops = new IntegrationOps();
    jest.spyOn(ops, 'run');
    executor = new SopToolExecutor(
      new SopToolContracts(ds.getRepository(ProcedureBookVersion)),
      ops,
      stub,
      new SopToolLedger(
        ds.getRepository(SopToolLedgerEntry),
        SOP_TOOL_TARGET_LOCK_MS_DEFAULT,
      ),
      new SopGuideSearch(
        new SopGuideEmbeddings(ds.getRepository(ProcedureBookVersion)),
        new SopQueryEmbedder(configs, {
          embed: llmEmbed,
        } as unknown as LlmService),
      ),
    );
  }, 60_000);

  afterAll(async () => {
    await ds.destroy();
    await db.end();
  });

  beforeEach(() => {
    llmEmbed.mockReset();
    llmEmbed.mockImplementation((_config, texts) =>
      Promise.resolve([QUERY_VECTORS[texts[0]] ?? [1, 0, 0]]),
    );
    jest.mocked(ops.run).mockClear();
  });

  it('A. ranks the guides stored on the approved version and leaves no call record (REQ-SOPTOOL-042 · 043)', async () => {
    const versionId = await insertVersion(configId, GUIDE_VECTORS);
    const result = await executor.call(
      call(versionId, {
        args: {
          query: { value: RETURN_QUERY, source: 'user' },
          topK: { value: 3, source: 'default' },
        },
      }),
    );

    const rows = rowsOf(result);
    expect(rows.map((row) => row.docId)).toEqual([
      'member-return',
      'return-window',
      'return-howto',
    ]);
    expect(rows[0]).toMatchObject({
      docId: 'member-return',
      title: '회원 반품',
      body: '회원은 마이페이지에서 반품을 신청합니다.',
    });
    expect(rows[0].score).toBeCloseTo(1, 6);
    expect(rows[1].score).toBe(rows[2].score);
    expect(result).toMatchObject({
      effect: 'read',
      owner: { required: false, method: null, result: null },
      dryRun: false,
      calls: [],
    });

    // 검색어 임베딩은 버전에 기록한 설정 · 모델로 질의 쪽 입력 유형이다.
    expect(llmEmbed).toHaveBeenCalledTimes(1);
    const [config, texts, model, , inputType] = llmEmbed.mock.calls[0];
    expect(config.id).toBe(configId);
    expect(texts).toEqual([RETURN_QUERY]);
    expect(model).toBe(MODEL);
    expect(inputType).toBe('query');

    expect(ops.run).not.toHaveBeenCalled();
    const ledger = await db.query<{ count: string }>(
      `SELECT count(*) FROM sop_tool_call WHERE workspace_id = $1`,
      [workspaceId],
    );
    expect(ledger.rows[0].count).toBe('0');
  });

  it('B. hides guides with roles from a call without principal and keeps the default topK of 3', async () => {
    const versionId = await insertVersion(configId, GUIDE_VECTORS);
    const result = await executor.call(call(versionId, { principal: null }));
    expect(rowsOf(result).map((row) => row.docId)).toEqual([
      'return-window',
      'return-howto',
      'shipping',
    ]);
  });

  it('C. searches the same way in dry-run', async () => {
    const versionId = await insertVersion(configId, GUIDE_VECTORS);
    const result = await executor.call(
      call(versionId, {
        dryRun: true,
        args: { query: { value: '배송 언제 와요?', source: 'user' } },
      }),
    );
    expect(rowsOf(result)[0].docId).toBe('shipping');
    expect(result.dryRun).toBe(false);
  });

  it('D. answers SEARCH_NOT_CONFIGURED for a version stored without guide embeddings', async () => {
    const versionId = await insertVersion(configId, {});
    expect(codeOf(await executor.call(call(versionId)))).toEqual({
      errorClass: 'auth',
      code: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
    });
    expect(llmEmbed).not.toHaveBeenCalled();
  });

  it('E. answers SEARCH_UNAVAILABLE when the query cannot be embedded', async () => {
    const versionId = await insertVersion(configId, GUIDE_VECTORS);
    llmEmbed.mockRejectedValue(new Error('provider 503'));
    expect(codeOf(await executor.call(call(versionId)))).toEqual({
      errorClass: 'unavailable',
      code: 'SOP_TOOL_SEARCH_UNAVAILABLE',
    });
  });

  it('F. answers SEARCH_NOT_CONFIGURED once the configuration uses another model', async () => {
    const versionId = await insertVersion(configId, GUIDE_VECTORS);
    const changed = await api()
      .patch(`/api/model-configs/${configId}`)
      .send({ defaultModel: 'text-embedding-3-large' });
    expect(changed.status).toBe(200);
    try {
      expect(codeOf(await executor.call(call(versionId))).code).toBe(
        'SOP_TOOL_SEARCH_NOT_CONFIGURED',
      );
      expect(llmEmbed).not.toHaveBeenCalled();
    } finally {
      await api()
        .patch(`/api/model-configs/${configId}`)
        .send({ defaultModel: MODEL });
    }
  });

  it('G. answers SEARCH_NOT_CONFIGURED once the configuration is deleted', async () => {
    const removableId = await createEmbeddingConfig(false);
    const versionId = await insertVersion(removableId, GUIDE_VECTORS);
    expect(rowsOf(await executor.call(call(versionId)))).toHaveLength(3);

    const removed = await api().delete(`/api/model-configs/${removableId}`);
    expect(removed.status).toBe(204);
    llmEmbed.mockClear();
    expect(codeOf(await executor.call(call(versionId)))).toEqual({
      errorClass: 'auth',
      code: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
    });
    expect(llmEmbed).not.toHaveBeenCalled();
  });
});
