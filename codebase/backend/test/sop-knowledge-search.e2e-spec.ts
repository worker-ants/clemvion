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
import type { DataSource } from 'typeorm';

import { RagSearchService } from '../src/modules/knowledge-base/search/rag-search.service';
import { RerankService } from '../src/modules/knowledge-base/search/rerank.service';
import type { LlmService } from '../src/modules/llm/llm.service';
import { ModelConfig } from '../src/modules/model-config/entities/model-config.entity';
import { ModelConfigService } from '../src/modules/model-config/model-config.service';
import { SopKnowledgeSearch } from '../src/modules/sop/tool/sop-knowledge-search';
import type { SopToolExecutor } from '../src/modules/sop/tool/sop-tool-executor';
import type {
  SopToolCall,
  SopToolResult,
} from '../src/modules/sop/tool/sop-tool.types';
import type { IntegrationOps } from '../src/nodes/integration/_ops/integration-ops';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import {
  buildSopToolExecutor,
  openSopToolDataSource,
  unusedDependency,
} from './helpers/sop-tool-executor';

/**
 * SOP 도구 실행기의 지식 저장소 검색(`returns: guides` · `source: knowledge_base`)을 실제 Postgres 의 저장소 · 문서 ·
 * 청크 행으로 확인한다(NERV Task CLE-T-DJKTQ3, 스펙 CLE-SOP-TOOL-SERVICE-KB, REQ-SOPTOOL-065 ~ 068).
 *
 * 단위 스펙은 검색 엔진이나 DB 를 mock 으로 바꾼다. 그래서 다음은 여기서만 본다.
 *
 * - 저장소의 청크를 pgvector 거리로 찾고 점수 하한 · 가져올 수 · 임베딩을 마치지 않은 문서를 SQL 이 거르는지.
 * - 다른 워크스페이스의 저장소와 지워진 저장소가 없는 저장소와 똑같은 결과로 끝나는지.
 * - 호출 기록(`sop_tool_call`) 행과 실행 층 호출이 생기지 않는지.
 *
 * 임베딩 모델 호출만 가짜다. 검색어 벡터는 늘 [1, 0, …] 이고 청크 벡터는 그 벡터와의 유사도로 정한다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const DIMENSION = 384;
const QUERY = '배송은 며칠 걸려요?';

const SEARCH_TOOL = {
  id: 'kb_search',
  type: 'read',
  access: 'public',
  requiredRoles: [],
  input: {
    query: { kind: 'string' },
    topK: { kind: 'number', optional: true },
  },
  output: {},
  returns: 'guides',
  source: 'knowledge_base',
};

/** 검색어 벡터와의 코사인 유사도가 `score` 인 단위 벡터. */
function vectorOf(score: number, dimension = DIMENSION): number[] {
  const vector = new Array<number>(dimension).fill(0);
  vector[0] = score;
  vector[1] = Math.sqrt(1 - score * score);
  return vector;
}

interface SeedDocument {
  name: string;
  status?: string;
  chunks: { content: string; score: number }[];
}

const DOCUMENTS: SeedDocument[] = [
  {
    name: '배송 안내.md',
    chunks: [
      { content: '평일 2일 안에 보냅니다.', score: 0.95 },
      { content: '도서 산간은 5일 걸립니다.', score: 0.6 },
    ],
  },
  {
    name: '환불 안내.md',
    chunks: [
      { content: '받은 날부터 7일 안에 환불합니다.', score: 0.8 },
      { content: '배송과 무관한 글입니다.', score: -0.5 },
    ],
  },
  {
    name: '임베딩 중.md',
    status: 'processing',
    chunks: [{ content: '아직 찾을 수 없는 문서입니다.', score: 0.99 }],
  },
];

describe('SOP knowledge base search (e2e, real Postgres · pgvector)', () => {
  let db: Client;
  let ds: DataSource;
  let token: string;
  let userId: string;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let bookVersionId: string;
  let configId: string;
  let otherConfigId: string;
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

  async function createEmbeddingConfig(workspace: string): Promise<string> {
    const res = await request(BASE_URL)
      .post('/api/model-configs')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspace)
      .send({
        kind: 'embedding',
        provider: 'openai',
        name: uniqueName('skb-embed'),
        apiKey: 'sk-skb-embed-key',
        defaultModel: 'text-embedding-3-small',
        dimension: DIMENSION,
        isDefault: true,
      });
    if (res.status !== 201) {
      throw new Error(
        `model config ${res.status}: ${JSON.stringify(res.body)}`,
      );
    }
    return (res.body as { data: { id: string } }).data.id;
  }

  /** 승인 버전 행. 이 검색은 버전에서 도구 계약만 읽는다. */
  async function insertVersion(): Promise<string> {
    const book = await db.query<{ id: string }>(
      `INSERT INTO procedure_book (workspace_id, name, draft, created_by, updated_by)
       VALUES ($1, $2, '{}'::jsonb, $3, $3) RETURNING id`,
      [workspaceId, uniqueName('skb-book').slice(0, 90), userId],
    );
    const version = await db.query<{ id: string }>(
      `INSERT INTO procedure_book_version
         (procedure_book_id, version, definition, compiled, embedding_config_id, embedding_model,
          concept_embeddings, procedure_embeddings, guide_embeddings, source_revision, approved_by)
       VALUES ($1, 1, '{}'::jsonb, $2::jsonb, $3, 'text-embedding-3-small', '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 1, $4)
       RETURNING id`,
      [
        book.rows[0].id,
        JSON.stringify({
          tools: [SEARCH_TOOL],
          guides: [],
          ontology: { classes: [] },
        }),
        configId,
        userId,
      ],
    );
    return version.rows[0].id;
  }

  /** 문서와 청크를 넣은 저장소. 업로드는 S3 · 임베딩 큐를 거치므로 행을 직접 넣는다. */
  async function seedKnowledgeBase({
    workspace = workspaceId,
    embeddingConfigId = configId,
    dimension = DIMENSION as number | null,
    reembedStatus = 'idle',
    rerankMode = 'off',
  } = {}): Promise<{ id: string; name: string }> {
    const name = uniqueName('skb-kb');
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO knowledge_base
         (workspace_id, name, embedding_model_config_id, embedding_dimension, reembed_status, rerank_mode)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [
        workspace,
        name,
        embeddingConfigId,
        dimension,
        reembedStatus,
        rerankMode,
      ],
    );
    const id = rows[0].id;
    for (const { name: documentName, status, chunks } of DOCUMENTS) {
      const documentId = randomUUID();
      await db.query(
        `INSERT INTO document (id, knowledge_base_id, name, file_type, file_url, embedding_status)
         VALUES ($1, $2, $3, 'md', $4, $5)`,
        [
          documentId,
          id,
          documentName,
          `e2e/${documentId}.md`,
          status ?? 'completed',
        ],
      );
      for (const [index, { content, score }] of chunks.entries()) {
        await db.query(
          `INSERT INTO document_chunk (document_id, knowledge_base_id, content, chunk_index, embedding)
           VALUES ($1, $2, $3, $4, $5::vector)`,
          [documentId, id, content, index, JSON.stringify(vectorOf(score))],
        );
      }
    }
    return { id, name };
  }

  /**
   * 저장소를 그래프 방식으로 바꾼다. 시작 청크는 가장 가까운 하나이고 찾을 수 있는 나머지 청크는 같은 엔티티를 거쳐 넓혀서만
   * 찾는다. 엔티티가 하나라 넓힌 청크의 점수에 붙는 가중치는 1 이다.
   */
  async function linkAsGraph(knowledgeBaseId: string): Promise<void> {
    await db.query(
      `UPDATE knowledge_base
          SET rag_mode = 'graph', vector_seed_top_k = 1, max_hops = 1, expanded_chunk_limit = 10
        WHERE id = $1`,
      [knowledgeBaseId],
    );
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO entity (knowledge_base_id, name, display_name, type, mention_count)
       VALUES ($1, '배송', '배송', 'concept', 3) RETURNING id`,
      [knowledgeBaseId],
    );
    await db.query(
      `INSERT INTO chunk_entity (chunk_id, entity_id)
       SELECT id, $2 FROM document_chunk WHERE knowledge_base_id = $1`,
      [knowledgeBaseId, rows[0].id],
    );
  }

  function call(
    knowledgeBase: SopToolCall['knowledgeBase'],
    overrides: Partial<SopToolCall> = {},
  ): SopToolCall {
    return {
      workspaceId,
      bookVersionId,
      contractId: SEARCH_TOOL.id,
      args: { query: { value: QUERY, source: 'user' } },
      principal: null,
      connections: {},
      workflows: {},
      knowledgeBase,
      dryRun: false,
      signal: new AbortController().signal,
      nodeExecutionId: randomUUID(),
      executionId: randomUUID(),
      recursionDepth: 0,
      workflowId: randomUUID(),
      nodeId: randomUUID(),
      ...overrides,
    };
  }

  function outputOf(result: SopToolResult) {
    if (!result.ok) throw new Error(`expected rows: ${result.code}`);
    return result.output as {
      rows: {
        docId: string;
        title: string;
        body: string;
        score: number;
        chunkId: string;
      }[];
      knowledgeBase: { id: string; name: string };
    };
  }

  /** 찾은 청크를 유사도(소수 둘째 자리)로 적는다. */
  const scoresOf = (result: SopToolResult) =>
    outputOf(result).rows.map(({ score }) => Number(score.toFixed(2)));

  /** 실패 결과에서 부를 때마다 다른 소요 시간만 뺀 것. */
  function failureOf(result: SopToolResult) {
    if (result.ok) throw new Error('expected a failure');
    const { durationMs, ...rest } = result as SopToolResult & {
      durationMs?: number;
    };
    void durationMs;
    return rest;
  }

  const NOT_CONFIGURED = {
    ok: false,
    errorClass: 'auth',
    code: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
  };

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    ds = await openSopToolDataSource();

    const owner = await registerAndLogin(BASE_URL, uniqueEmail('skb'), db);
    token = owner.accessToken;
    userId = owner.userId;
    workspaceId = await createTeamWorkspace(BASE_URL, token, uniqueName('SKB'));
    otherWorkspaceId = await createTeamWorkspace(
      BASE_URL,
      token,
      uniqueName('SKB2'),
    );
    configId = await createEmbeddingConfig(workspaceId);
    otherConfigId = await createEmbeddingConfig(otherWorkspaceId);
    bookVersionId = await insertVersion();

    const configs = new ModelConfigService(
      ds.getRepository(ModelConfig),
      { get: () => '' } as never,
      unusedDependency('AuditLogsService'),
    );
    const llm = { embed: llmEmbed } as unknown as LlmService;
    ({ executor, ops } = buildSopToolExecutor(ds, {
      knowledge: new SopKnowledgeSearch(
        new RagSearchService(
          ds,
          llm,
          configs,
          new RerankService(
            configs,
            unusedDependency('RerankClientFactory'),
            llm,
          ),
        ),
      ),
    }));
    jest.spyOn(ops, 'run');
  }, 60_000);

  afterAll(async () => {
    await ds.destroy();
    await db.end();
  });

  beforeEach(() => {
    llmEmbed.mockReset();
    llmEmbed.mockResolvedValue([vectorOf(1)]);
    jest.mocked(ops.run).mockClear();
  });

  it('A. returns the chunks above the node threshold and leaves no call record (REQ-SOPTOOL-065)', async () => {
    const kb = await seedKnowledgeBase();
    const result = await executor.call(call({ id: kb.id, threshold: 0.7 }));

    const { rows, knowledgeBase } = outputOf(result);
    expect(knowledgeBase).toEqual(kb);
    expect(rows.map(({ title, body }) => ({ title, body }))).toEqual([
      { title: '배송 안내.md', body: '평일 2일 안에 보냅니다.' },
      { title: '환불 안내.md', body: '받은 날부터 7일 안에 환불합니다.' },
    ]);
    expect(rows[0].score).toBeCloseTo(0.95, 4);
    const stored = await db.query<{ id: string; document_id: string }>(
      `SELECT id, document_id FROM document_chunk WHERE id = ANY($1::uuid[])`,
      [rows.map((row) => row.chunkId)],
    );
    expect(
      new Map(stored.rows.map((row) => [row.id, row.document_id])),
    ).toEqual(new Map(rows.map((row) => [row.chunkId, row.docId])));
    expect(result).toMatchObject({
      effect: 'read',
      owner: { required: false, method: null, result: null },
      dryRun: false,
      calls: [],
    });

    // 검색어 임베딩은 저장소의 설정으로 질의 쪽 입력 유형이다.
    expect(llmEmbed).toHaveBeenCalledTimes(1);
    const [config, texts, , , inputType] = llmEmbed.mock.calls[0];
    expect(config.id).toBe(configId);
    expect(texts).toEqual([QUERY]);
    expect(inputType).toBe('query');

    expect(ops.run).not.toHaveBeenCalled();
    const ledger = await db.query<{ count: string }>(
      `SELECT count(*) FROM sop_tool_call WHERE workspace_id = $1`,
      [workspaceId],
    );
    expect(ledger.rows[0].count).toBe('0');
  });

  it('B. keeps a threshold of 0 and cuts by topK', async () => {
    const kb = await seedKnowledgeBase();
    const zero = { id: kb.id, threshold: 0 };
    expect(scoresOf(await executor.call(call(zero)))).toEqual([0.95, 0.8, 0.6]);
    const top1 = call(zero, {
      args: {
        query: { value: QUERY, source: 'user' },
        topK: { value: 1, source: 'default' },
      },
    });
    expect(scoresOf(await executor.call(top1))).toEqual([0.95]);
  });

  it('C. succeeds with no rows when nothing reaches the threshold, in dry-run too', async () => {
    const kb = await seedKnowledgeBase();
    const strict = { id: kb.id, threshold: 0.99 };
    for (const dryRun of [false, true]) {
      const result = await executor.call(call(strict, { dryRun }));
      expect(outputOf(result)).toEqual({ rows: [], knowledgeBase: kb });
      expect(result.dryRun).toBe(false);
    }
  });

  it('D. answers the same for a missing, a deleted and another workspace’s knowledge base', async () => {
    const deleted = await seedKnowledgeBase();
    const foreign = await seedKnowledgeBase({
      workspace: otherWorkspaceId,
      embeddingConfigId: otherConfigId,
    });
    const search = (id: string, workspace = workspaceId) =>
      executor.call(call({ id, threshold: 0 }, { workspaceId: workspace }));
    // 지우기 전에는 찾는다.
    expect(scoresOf(await search(deleted.id))).toHaveLength(3);
    const removed = await request(BASE_URL)
      .delete(`/api/knowledge-bases/${deleted.id}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(removed.status).toBe(204);
    llmEmbed.mockClear();

    const missing = failureOf(await search(randomUUID()));
    expect(missing).toMatchObject(NOT_CONFIGURED);
    expect(failureOf(await search(deleted.id))).toEqual(missing);
    expect(failureOf(await search(foreign.id))).toEqual(missing);
    // 고르지 않은 노드와도 같다.
    expect(failureOf(await executor.call(call(null)))).toEqual(missing);
    expect(llmEmbed).not.toHaveBeenCalled();
  });

  it('E. tells a knowledge base that cannot be searched from a failed search', async () => {
    const reembedding = await seedKnowledgeBase({
      dimension: null,
      reembedStatus: 'in_progress',
    });
    const required = await seedKnowledgeBase({ dimension: null });
    const unsupported = await seedKnowledgeBase({ dimension: 777 });
    const search = async (kb: { id: string }) =>
      failureOf(await executor.call(call({ id: kb.id, threshold: 0 })));
    for (const kb of [reembedding, required, unsupported]) {
      expect(await search(kb)).toMatchObject(NOT_CONFIGURED);
    }
    expect(llmEmbed).not.toHaveBeenCalled();

    const kb = await seedKnowledgeBase();
    llmEmbed.mockResolvedValue([vectorOf(1, 512)]);
    expect(await search(kb)).toMatchObject(NOT_CONFIGURED);
    llmEmbed.mockRejectedValue(new Error('provider 503'));
    expect(await search(kb)).toMatchObject({
      errorClass: 'unavailable',
      code: 'SOP_TOOL_SEARCH_UNAVAILABLE',
    });
  });

  it('F. applies the node threshold when reranking falls back to similarity order', async () => {
    // 워크스페이스에 리랭커 설정이 없어 리랭킹이 실패하고 유사도 순서로 대신한다.
    const kb = await seedKnowledgeBase({ rerankMode: 'cross_encoder' });
    const search = async (threshold: number) =>
      scoresOf(await executor.call(call({ id: kb.id, threshold })));
    expect(await search(0.7)).toEqual([0.95, 0.8]);
    expect(await search(0.5)).toEqual([0.95, 0.8, 0.6]);
  });

  it('G. cuts expanded graph chunks only when reranking falls back to similarity order', async () => {
    const plain = await seedKnowledgeBase();
    const reranked = await seedKnowledgeBase({ rerankMode: 'cross_encoder' });
    const search = async (id: string) =>
      scoresOf(
        await executor.call(
          call(
            { id, threshold: 0.7 },
            {
              args: {
                query: { value: QUERY, source: 'user' },
                topK: { value: 3, source: 'user' },
              },
            },
          ),
        ),
      );
    await linkAsGraph(plain.id);
    await linkAsGraph(reranked.id);

    // 리랭킹을 쓰지 않으면 하한은 시작 청크에만 걸리고 넓힌 청크는 그대로 온다.
    expect(await search(plain.id)).toEqual([0.95, 0.8, 0.6]);
    // 리랭킹이 실패하면 넓힌 청크에도 노드의 하한을 건다.
    expect(await search(reranked.id)).toEqual([0.95, 0.8]);
  });
});
