import { isDeepStrictEqual } from 'node:util';
import {
  BadGatewayException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { isUuidShaped } from '../../../common/utils/uuid';
import {
  extractRetryAfterMs,
  RETRY_AFTER_MAX_WAIT_MS,
} from '../../../shared/utils/retry-after';
import { LlmService } from '../../llm/llm.service';
import { describeSearchError } from './describe-search-error.util';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import { ModelConfigService } from '../../model-config/model-config.service';
import {
  RerankService,
  RerankDiagnostics,
  RerankCandidate,
} from './rerank.service';
import {
  SearchResult,
  RagContext,
  GraphTraversalSummary,
} from './search-result.interface';
import {
  SUPPORTED_EMBEDDING_DIMS,
  getEmbeddingCastType,
} from '../embedding/embedding-dimensions.const';
import { retryWithBackoff } from '../../../shared/utils/retry-with-backoff.util';
import {
  applyDynamicCut,
  hnswEfSearchFor,
  RAG_RECALL_K,
  RAG_INJECT_TOKEN_BUDGET,
  RAG_MAX_INJECT_COUNT,
} from './dynamic-cut.util';

/**
 * 그룹 키에서 NULL 값을 대체하는 sentinel 문자열.
 * 실제 UUID 나 모델 이름과 충돌하지 않는 값으로 고정한다.
 */
const NULL_KEY = 'null';

/** 중단 신호가 있는 검색에서 일시 오류로 실패한 검색어 임베딩을 다시 부르는 횟수와 첫 대기 시간. */
const QUERY_EMBED_MAX_RETRIES = 2;
const QUERY_EMBED_RETRY_BASE_DELAY_MS = 1000;

/**
 * 지식 저장소를 검색하지 못하는 사유. 도구 결과의 `reason` 에 그대로 실린다(CLE-KB-SEARCH-TOOL 「도구 결과 형식」).
 * - `reembedding_in_progress`: `embedding_dimension` 이 NULL 이고 재임베딩하는 중이다
 * - `reembedding_required`: `embedding_dimension` 이 NULL 이고 재임베딩하고 있지 않다
 * - `dimension_unsupported`: 저장소의 벡터 길이를 지원하지 않는다
 * - `dimension_mismatch`: 검색어 벡터의 길이가 저장소와 다르다
 */
export type KbUnsearchableReason =
  | 'reembedding_in_progress'
  | 'reembedding_required'
  | 'dimension_unsupported'
  | 'dimension_mismatch';

/** 검색에서 빠진 지식 저장소와 그 사유. */
export interface UnsearchableKb {
  kbId: string;
  reason: KbUnsearchableReason;
}

/**
 * `searchWithMeta` 반환 타입.
 *
 * `rerank` 는 리랭크 모드(cross_encoder / cross_encoder_llm) 경로에서만 존재한다.
 * off 경로(vector/graph 직접 컷)에서는 undefined. 호출부는 존재 여부로 경로를 판별한다.
 * rerank 경로임이 보장된 내부 경로는 `searchWithRerank` 반환(rerank: RerankDiagnostics, NonNullable)을 사용한다.
 */
export type SearchWithMetaResult = {
  results: SearchResult[];
  graphTraversal?: GraphTraversalSummary;
  rerank?: RerankDiagnostics;
  /**
   * 검색에서 빠진 저장소들. 없으면 필드도 없다. 자료가 없는 것과 구분할 수 있게 알린다. `KbToolProvider` 는 이것을
   * `status:"not_searchable"` 로 바꾼다.
   */
  unsearchable?: UnsearchableKb[];
};

/** `searchOne` 의 입력. */
export interface SearchOneRequest {
  query: string;
  knowledgeBaseId: string;
  workspaceId: string;
  /** 돌려줄 청크 수의 상한. */
  topK: number;
  /** 점수 하한(0~1). 0 이면 유사도가 0 이상인 청크를 모두 쓴다. */
  threshold: number;
  /** 끊기면 다음 단계를 시작하지 않는다. */
  signal: AbortSignal;
}

/**
 * `searchOne` 이 찾지 못한 이유.
 * - `KbUnsearchableReason`: 그 타입의 설명과 같다
 * - `not_found`: 이 워크스페이스에 그 저장소가 없다. 다른 워크스페이스의 저장소도 같다
 * - `embedding_unusable`: 저장소의 임베딩 설정을 찾을 수 없다
 * - `failed`: 임베딩 호출이나 DB 조회가 실패했다
 */
export type SearchOneFailureReason =
  KbUnsearchableReason | 'not_found' | 'embedding_unusable' | 'failed';

export type SearchOneResult =
  | {
      ok: true;
      knowledgeBase: { id: string; name: string };
      results: SearchResult[];
      /** 리랭킹을 켠 저장소에서만 있다. */
      rerank?: RerankDiagnostics;
    }
  | { ok: false; reason: SearchOneFailureReason };

/** 저장소를 찾지 못할 문제. `searchOne` 의 흐름에서만 던진다. */
class SearchSkippedError extends Error {
  constructor(
    readonly reason: Extract<
      SearchOneFailureReason,
      'dimension_mismatch' | 'embedding_unusable'
    >,
  ) {
    super(reason);
  }
}

/** 검색 흐름의 단계가 함께 쓰는 값. */
interface SearchRun {
  query: string;
  workspaceId: string;
  threshold: number;
  injectCap: number;
  /**
   * 찾다가 건너뛴 저장소를 담는 목록. 있으면 여기에 담고 나머지 저장소를 계속 찾는다(`searchWithMeta`).
   * 없으면 `SearchSkippedError` 를 던진다(`searchOne`).
   */
  skipped?: UnsearchableKb[];
  /** 호출자의 중단 신호. 있으면 단계 사이에서 확인한다. */
  signal?: AbortSignal;
  /** 검색어 임베딩 호출의 오류를 바꿔 던질 오류로 만든다. 없으면 원래 오류를 던진다. */
  toEmbedError?: (err: unknown) => Error;
}

interface SearchOptions {
  topK?: number;
  threshold?: number;
}

/**
 * 502 `KB_SEARCH_EMBEDDING_FAILED`. 문장은 서버 로그에만 남고 응답에서는 공용 예외 필터가 고정 문구로 바꾼다.
 * 근거: NERV `CLE-KB-MANAGE` 「검색 디버그의 임베딩 실패를 502 로 답한다」.
 */
function queryEmbeddingFailed(err: unknown): BadGatewayException {
  return new BadGatewayException({
    code: 'KB_SEARCH_EMBEDDING_FAILED',
    message: `Query embedding failed: ${describeSearchError(err)}`,
  });
}

interface KbRow {
  id: string;
  name: string;
  embeddingDimension: number | null;
  embeddingModelConfigId: string | null;
  ragMode: 'vector' | 'graph';
  maxHops: number;
  vectorSeedTopK: number;
  expandedChunkLimit: number;
  // KB 전체 재임베딩 잠금 상태. embedding_dimension NULL 시 검색 불가 사유 변형에 사용.
  reembedStatus: 'idle' | 'in_progress';
  // 검색 후처리(리랭킹) — spec/5-system/9-rag-search.md §3.3
  rerankMode: 'off' | 'cross_encoder' | 'cross_encoder_llm';
  rerankConfigId: string | null;
  rerankCandidateK: number;
  rerankScoreThreshold: number | null;
  rerankLlmConfigId: string | null;
}

/** 임베딩이 끝났고 벡터 길이를 지원하는 저장소. */
type SearchableKbRow = KbRow & { embeddingDimension: number };

type RawSearchRow = {
  chunkId: string;
  documentId: string;
  documentName: string;
  content: string;
  score: string;
  metadata: Record<string, unknown>;
  origin?: string;
};

interface VectorGroup {
  dim: number;
  // 임베딩 해석 키. 1급 embedding config(kind=embedding) id. null 이면 워크스페이스 default
  // kind=embedding 으로 resolve (resolveEmbedding step-2). 같은 (embeddingModelConfigId, dim)
  // 이어야 같은 query 임베딩을 공유할 수 있어 한 그룹으로 묶는다.
  embeddingModelConfigId: string | null;
  kbIds: string[];
}

interface GraphGroupResult {
  rows: SearchResult[];
  seedChunkCount: number;
  traversedEntityCount: number;
  expandedChunkCount: number;
  maxDepthUsed: number;
}

/** 후보를 리랭킹하는 데 쓰는 저장소 설정. */
interface RerankSettings {
  mode: RerankDiagnostics['mode'];
  configId: string | null;
  candidateK: number;
  scoreThreshold: number | null;
  /** LLM 그레이딩에 쓸 모델 설정. `cross_encoder` 에서는 쓰지 않으므로 null 이다. */
  llmConfigId: string | null;
}

function rerankSettingsOf(kb: SearchableKbRow): RerankSettings | null {
  const mode = kb.rerankMode;
  if (mode !== 'cross_encoder' && mode !== 'cross_encoder_llm') return null;
  return {
    mode,
    configId: kb.rerankConfigId,
    candidateK: kb.rerankCandidateK ?? 50,
    scoreThreshold: kb.rerankScoreThreshold,
    llmConfigId: mode === 'cross_encoder_llm' ? kb.rerankLlmConfigId : null,
  };
}

/**
 * 모든 저장소가 같은 설정으로 리랭킹을 켰으면 그 설정을 돌려준다. 하나라도 끄거나 다르면 null 이다. 리랭커가 다르면
 * 점수를 서로 비교할 수 없어 합친 후보를 한 번에 리랭킹할 수 없다.
 */
function sharedRerankSettings(kbs: SearchableKbRow[]): RerankSettings | null {
  const [first, ...rest] = kbs.map(rerankSettingsOf);
  return first && rest.every((other) => isDeepStrictEqual(other, first))
    ? first
    : null;
}

/** 목록들에서 순위대로 하나씩 번갈아 뽑아 `limit` 개까지 모은다. */
function interleave<T>(lists: T[][], limit: number): T[] {
  const picked: T[] = [];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  for (let rank = 0; rank < longest; rank++) {
    for (const list of lists) {
      if (picked.length >= limit) return picked;
      if (rank < list.length) picked.push(list[rank]);
    }
  }
  return picked;
}

/** 그래프 저장소마다의 순회 결과를 한 요약으로 합친다. 그래프 저장소가 없으면 undefined. */
function summarizeGraphTraversal(
  groups: GraphGroupResult[],
): GraphTraversalSummary | undefined {
  if (groups.length === 0) return undefined;
  const sum = (pick: (g: GraphGroupResult) => number) =>
    groups.reduce((acc, g) => acc + pick(g), 0);
  return {
    mode: 'graph',
    seedChunkCount: sum((g) => g.seedChunkCount),
    traversedEntityCount: sum((g) => g.traversedEntityCount),
    maxDepth: Math.max(...groups.map((g) => g.maxDepthUsed)),
    expandedChunkCount: sum((g) => g.expandedChunkCount),
  };
}

@Injectable()
export class RagSearchService {
  private readonly logger = new Logger(RagSearchService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly llmService: LlmService,
    private readonly modelConfigService: ModelConfigService,
    private readonly rerankService: RerankService,
  ) {}

  /**
   * 디버그 검색 API 가 쓴다. 검색어 임베딩 호출이 실패하면 502 를 던진다. 이 앱이 만든 오류(임베딩 설정이 없다는
   * 404 등)는 그대로 던지고 DB 실패를 비롯한 나머지는 상태가 없는 오류로 바꾼다.
   * 공용 예외 필터는 오류의 `status` 를 응답 상태로 쓰므로 제공자 SDK 의 오류를 그대로 던지면 제공자가 준 401 이
   * 이 API 의 401 이 된다. 문장은 서버 로그에 남으므로 원문을 싣지 않는다.
   */
  async search(
    query: string,
    knowledgeBaseIds: string[],
    workspaceId: string,
    options?: SearchOptions,
  ): Promise<SearchResult[]> {
    try {
      const { results } = await this.searchAll(
        query,
        knowledgeBaseIds,
        workspaceId,
        options,
        queryEmbeddingFailed,
      );
      return results;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      // `cause` 를 붙이면 제공자의 원문과 상태가 오류에 그대로 남는다.
      // eslint-disable-next-line preserve-caught-error -- 위 주석. 사유는 describeSearchError 가 정리해 싣는다
      throw new Error(`RAG search failed: ${describeSearchError(err)}`);
    }
  }

  // graph 모드 KB 가 검색에 한 번이라도 참여했다면 graphTraversal 메타를 함께 반환.
  // 호출부 (AI Agent 등) 가 응답 metadata 에 노출할 수 있다.
  // rerank 필드는 리랭크 모드 경로에서만 존재(off 경로는 undefined). SearchWithMetaResult 참조.
  // 임베딩이나 조회가 실패하면 빈 결과로 바꾸지 않고 원래 오류를 던진다. 문장을 밖에 싣기 전에 부르는 쪽이 정리한다.
  async searchWithMeta(
    query: string,
    knowledgeBaseIds: string[],
    workspaceId: string,
    options?: SearchOptions,
  ): Promise<SearchWithMetaResult> {
    return this.searchAll(query, knowledgeBaseIds, workspaceId, options);
  }

  /** `search` 와 `searchWithMeta` 의 본체. `toEmbedError` 는 `SearchRun` 의 같은 필드로 넘긴다. */
  private async searchAll(
    query: string,
    knowledgeBaseIds: string[],
    workspaceId: string,
    options?: SearchOptions,
    toEmbedError?: SearchRun['toEmbedError'],
  ): Promise<SearchWithMetaResult> {
    if (!knowledgeBaseIds?.length || !query.trim()) {
      return { results: [] };
    }

    // 주입 ceiling(inject-cap): 명시 top_k(노드 ragTopK 또는 LLM arg) 있으면 그 값,
    // 미지정 시 내부 상수 RAG_MAX_INJECT_COUNT 까지 동적 컷이 결정한다.
    const injectCap = options?.topK ?? RAG_MAX_INJECT_COUNT;
    const threshold = options?.threshold ?? 0.7;

    const kbs = await this.loadKbs(knowledgeBaseIds, workspaceId);
    if (kbs.length === 0) return { results: [] };

    // 찾을 수 없는 저장소는 쿼리를 보내지 않고 사유만 모은다.
    const unsearchable: UnsearchableKb[] = [];
    const searchableKbs: SearchableKbRow[] = [];
    for (const kb of kbs) {
      if (this.isSearchable(kb)) searchableKbs.push(kb);
      else unsearchable.push({ kbId: kb.id, reason: this.blockedReason(kb) });
    }
    const found = searchableKbs.length
      ? await this.searchKbs(searchableKbs, {
          query,
          workspaceId,
          threshold,
          injectCap,
          skipped: unsearchable,
          toEmbedError,
        })
      : { results: [] };
    return unsearchable.length ? { ...found, unsearchable } : found;
  }

  /**
   * 저장소 하나를 찾는다. 흐름은 `searchWithMeta` 와 같고 실패를 던지지 않고 사유로 돌려준다. SOP 도구 실행기가 쓴다
   * (REQ-RAG-043). 하한을 넘는 청크가 없는 것은 실패가 아니다.
   *
   * 리랭킹이 실패하면 유사도 순서로 대신하고 이때는 하한이 걸리지 않는다. 대신했는지는 `isRerankFallback(rerank)` 로 안다.
   *
   * @throws 신호가 끊기면 그 중단 이유.
   */
  async searchOne(request: SearchOneRequest): Promise<SearchOneResult> {
    const { knowledgeBaseId, workspaceId, signal } = request;
    signal.throwIfAborted();
    // UUID 모양이 아니면 쿼리의 캐스트가 실패한다. 그런 저장소는 없으므로 조회하지 않는다.
    if (!isUuidShaped(knowledgeBaseId)) {
      return { ok: false, reason: 'not_found' };
    }
    try {
      const [kb] = await this.loadKbs([knowledgeBaseId], workspaceId);
      signal.throwIfAborted();
      if (!kb) return { ok: false, reason: 'not_found' };
      if (!this.isSearchable(kb)) {
        return { ok: false, reason: this.blockedReason(kb) };
      }
      const knowledgeBase = { id: kb.id, name: kb.name };
      if (!request.query.trim()) {
        return { ok: true, knowledgeBase, results: [] };
      }
      const { results, rerank } = await this.searchKbs([kb], {
        query: request.query,
        workspaceId,
        threshold: request.threshold,
        injectCap: request.topK,
        signal,
      });
      return { ok: true, knowledgeBase, results, rerank };
    } catch (err) {
      signal.throwIfAborted();
      if (err instanceof SearchSkippedError) {
        return { ok: false, reason: err.reason };
      }
      // 제공자 에러 문장에는 검색어나 키가 섞일 수 있어 정리한 문장만 남긴다.
      this.logger.warn(
        `Knowledge base search failed: kb=${knowledgeBaseId} ${describeSearchError(err)}`,
      );
      return { ok: false, reason: 'failed' };
    }
  }

  private loadKbs(ids: string[], workspaceId: string): Promise<KbRow[]> {
    // 넘긴 순서를 지킨다. 여러 저장소를 함께 리랭킹할 때 이 순서대로 후보를 번갈아 뽑는다.
    return this.dataSource.query<KbRow[]>(
      `SELECT id,
              name,
              embedding_dimension AS "embeddingDimension",
              embedding_model_config_id AS "embeddingModelConfigId",
              rag_mode AS "ragMode",
              max_hops AS "maxHops",
              vector_seed_top_k AS "vectorSeedTopK",
              expanded_chunk_limit AS "expandedChunkLimit",
              reembed_status AS "reembedStatus",
              rerank_mode AS "rerankMode",
              rerank_config_id AS "rerankConfigId",
              rerank_candidate_k AS "rerankCandidateK",
              rerank_score_threshold AS "rerankScoreThreshold",
              rerank_llm_config_id AS "rerankLlmConfigId"
       FROM knowledge_base
       WHERE id = ANY($1::uuid[]) AND workspace_id = $2
       ORDER BY array_position($1::uuid[], id)`,
      [ids, workspaceId],
    );
  }

  private isSearchable(kb: KbRow): kb is SearchableKbRow {
    return (
      kb.embeddingDimension != null &&
      SUPPORTED_EMBEDDING_DIMS.has(kb.embeddingDimension)
    );
  }

  /** `isSearchable` 이 아닌 저장소를 찾을 수 없는 이유. 지원하지 않는 벡터 길이는 서버 로그에도 남긴다. */
  private blockedReason(kb: KbRow): KbUnsearchableReason {
    if (kb.embeddingDimension == null) {
      return kb.reembedStatus === 'in_progress'
        ? 'reembedding_in_progress'
        : 'reembedding_required';
    }
    this.logger.error(
      `Skipping KB ${kb.id}: dimension ${kb.embeddingDimension} has no partial HNSW index. Add the dimension to SUPPORTED_EMBEDDING_DIMS and create a partial HNSW migration.`,
    );
    return 'dimension_unsupported';
  }

  /** 찾을 수 있는 저장소들을 찾아 동적 컷까지 건다. `searchWithMeta` 와 `searchOne` 이 함께 쓴다. */
  private async searchKbs(
    kbs: SearchableKbRow[],
    run: SearchRun,
  ): Promise<SearchWithMetaResult> {
    const rerank = sharedRerankSettings(kbs);
    if (rerank) return this.searchWithRerank(kbs, rerank, run);

    // θ(cosine) 게이트는 SQL 에서 걸고 LIMIT 은 RAG_RECALL_K 로 넓힌다. 주입 수는 아래 동적 컷이 정한다.
    const { lists, graphTraversal } = await this.recallCandidates(
      kbs,
      run,
      run.threshold,
      RAG_RECALL_K,
    );
    const merged = lists.flat();
    merged.sort((a, b) => b.score - a.score);
    // 동적 점수 컷: token-budget + inject-cap.
    const { kept } = applyDynamicCut(merged, {
      tokenBudget: RAG_INJECT_TOKEN_BUDGET,
      maxCount: run.injectCap,
    });
    return { results: kept, graphTraversal };
  }

  /**
   * 저장소들에서 후보를 가져온다. `lists` 는 점수를 서로 비교할 수 있는 단위로 나눈 목록이고 각 목록은 점수
   * 내림차순이다. 벡터 저장소는 (임베딩 설정, 차원) 묶음마다, 그래프 저장소는 저장소마다 목록이 하나다.
   * `limit` 은 벡터 묶음에만 건다. 그래프 저장소의 후보 수는 저장소 설정이 정한다.
   */
  private async recallCandidates(
    kbs: SearchableKbRow[],
    run: SearchRun,
    threshold: number,
    limit: number,
  ): Promise<{
    lists: SearchResult[][];
    graphTraversal?: GraphTraversalSummary;
  }> {
    // 청크를 임베딩한 설정으로 검색어도 임베딩해야 유사도가 맞으므로 묶음마다 따로 임베딩한다.
    const vectorGroups = this.groupVectorKbs(
      kbs.filter((kb) => kb.ragMode === 'vector'),
    );
    const graphKbs = kbs.filter((kb) => kb.ragMode === 'graph');

    const [vectorLists, graphGroups] = await Promise.all([
      Promise.all(
        Array.from(vectorGroups.values()).map((g) =>
          this.searchVectorGroup(g, run, threshold, limit),
        ),
      ),
      // maxHops/seedTopK 가 저장소마다 다를 수 있어 저장소 단위로 찾는다.
      Promise.all(graphKbs.map((kb) => this.searchGraphKb(kb, run, threshold))),
    ]);

    return {
      lists: [...vectorLists, ...graphGroups.map((g) => g.rows)],
      graphTraversal: summarizeGraphTraversal(graphGroups),
    };
  }

  /**
   * 청크 임베딩에 쓴 것과 같은 (config, model) 로 검색어를 임베딩한다. 벡터 길이가 `dim` 과 다르면 `kbIds` 를
   * `run.skipped` 에 담고 null 을 돌려준다. `run.skipped` 가 없으면 사유를 던진다.
   */
  private async embedQuery(
    run: SearchRun,
    { embeddingModelConfigId, dim, kbIds }: VectorGroup,
  ): Promise<number[] | null> {
    let resolved: { config: ModelConfig; model: string };
    try {
      resolved = await this.modelConfigService.resolveEmbedding({
        embeddingModelConfigId,
        workspaceId: run.workspaceId,
      });
    } catch (err) {
      if (!run.skipped && err instanceof NotFoundException) {
        throw new SearchSkippedError('embedding_unusable');
      }
      throw err;
    }
    run.signal?.throwIfAborted();
    let embeddings: number[][];
    try {
      embeddings = await this.requestQueryEmbedding(run, resolved);
    } catch (err) {
      throw run.toEmbedError ? run.toEmbedError(err) : err;
    }
    run.signal?.throwIfAborted();
    const queryEmbedding = embeddings[0];
    if (!queryEmbedding || queryEmbedding.length !== dim) {
      this.logger.warn(
        `Skipping KBs ${kbIds.join(', ')} model=${resolved.model} dim=${dim}: returned embedding has unexpected dimension ${queryEmbedding?.length}`,
      );
      if (!run.skipped) throw new SearchSkippedError('dimension_mismatch');
      for (const kbId of kbIds) {
        run.skipped.push({ kbId, reason: 'dimension_mismatch' });
      }
      return null;
    }
    return queryEmbedding;
  }

  /**
   * 검색어 임베딩을 요청한다. 중단 신호가 있으면 LLM 서비스와 SDK 의 재시도를 끄고 여기서 다시 불러,
   * 신호가 끊긴 뒤에는 새 요청을 보내지 않는다. 이미 보낸 요청은 끊지 않는다. 다시 부르기 전에는 LLM 서비스처럼
   * 지수 백오프와 제공자가 `Retry-After` 로 알린 시간 가운데 긴 쪽을 기다린다.
   */
  private requestQueryEmbedding(
    run: SearchRun,
    { config, model }: { config: ModelConfig; model: string },
  ): Promise<number[][]> {
    const { signal, query } = run;
    const embed = (opts?: { disableInnerRetry: true }) =>
      this.llmService.embed(config, [query], model, opts, 'query');
    if (!signal) return embed();
    return retryWithBackoff(() => embed({ disableInnerRetry: true }), {
      signal,
      maxRetries: QUERY_EMBED_MAX_RETRIES,
      baseDelayMs: QUERY_EMBED_RETRY_BASE_DELAY_MS,
      minDelayMs: (err) =>
        Math.min(extractRetryAfterMs(err) ?? 0, RETRY_AFTER_MAX_WAIT_MS),
    });
  }

  // cross_encoder/cross_encoder_llm 리랭크 경로:
  // wide 회수(cosine 임계 미적용) → RerankService → 동적 컷.
  // cross_encoder_llm 의 추가 listwise LLM grading 은 RerankService 안에서 한다.
  // `threshold` 는 런타임/LLM 이 보낸 관련도 컷(kb_* 의 threshold 인자 또는 노드 ragThreshold).
  // rerank 점수 컷은 `settings.scoreThreshold ?? threshold` 로 결정한다 — KB 설정이
  // 우선이고, 미설정(NULL)이면 런타임 threshold 로 fallback 한다 (신규 config 필드 증식 회피,
  // ragThreshold 를 rerank 점수 임계로 재해석).
  private async searchWithRerank(
    kbs: SearchableKbRow[],
    settings: RerankSettings,
    run: SearchRun,
  ): Promise<{
    results: SearchResult[];
    graphTraversal?: GraphTraversalSummary;
    rerank: RerankDiagnostics;
  }> {
    const { query, workspaceId } = run;
    const { mode, candidateK } = settings;

    const { lists, graphTraversal } = await this.recallCandidates(
      kbs,
      run,
      0,
      candidateK,
    );
    // 목록마다 점수의 척도가 달라 점수로 합치지 않는다. 순위는 리랭커가 다시 매긴다.
    const candidates = interleave(lists, candidateK);
    run.signal?.throwIfAborted();

    if (candidates.length === 0) {
      return {
        results: [],
        graphTraversal,
        rerank: {
          mode,
          candidateCount: 0,
          returnedCount: 0,
          llmGradingApplied: false,
          gradingNoGrounding: false,
          cutoffApplied: false,
          error: null,
        },
      };
    }

    const rerankCandidates: RerankCandidate[] = candidates.map((c) => ({
      chunkId: c.chunkId,
      content: c.content,
      score: c.score,
      documentId: c.documentId,
      documentName: c.documentName,
      metadata: c.metadata,
    }));

    const { results, diagnostics } = await this.rerankService.rerankCandidates({
      query,
      candidates: rerankCandidates,
      workspaceId,
      rerankConfigId: settings.configId,
      rerankLlmConfigId: settings.llmConfigId,
      // 동적 컷: inject-cap(명시 top_k 또는 내부 ceiling) + token-budget.
      injectCap: run.injectCap,
      tokenBudget: RAG_INJECT_TOKEN_BUDGET,
      // rerank 점수 컷: KB 설정 우선, 미설정(NULL)이면 런타임 threshold fallback.
      // out-of-box(KB 설정 없음)에서도 관련도 컷이 걸리게 한다.
      scoreThreshold: settings.scoreThreshold ?? run.threshold,
      mode,
      signal: run.signal,
    });

    const mapped: SearchResult[] = results.map((r) => ({
      chunkId: r.chunkId,
      documentId: r.documentId as string,
      documentName: r.documentName as string,
      content: r.content,
      score: r.score,
      metadata: (r.metadata as Record<string, unknown>) ?? {},
      origin: r.origin,
    }));

    return { results: mapped, graphTraversal, rerank: diagnostics };
  }

  private groupVectorKbs(kbs: SearchableKbRow[]): Map<string, VectorGroup> {
    const groups = new Map<string, VectorGroup>();
    for (const kb of kbs) {
      // (embeddingModelConfigId, dim) 조합으로 그룹 결정. 1급 config id 가 같으면 같은 모델·차원이라
      // query 임베딩을 공유할 수 있다. embeddingModelConfigId == null 인 KB 는 워크스페이스 default
      // kind=embedding 으로 동일하게 resolve 되므로 dim 만으로 묶는다.
      const cfgKey = kb.embeddingModelConfigId ?? NULL_KEY;
      const key = `${cfgKey}::${kb.embeddingDimension}`;
      const existing = groups.get(key);
      if (existing) {
        existing.kbIds.push(kb.id);
      } else {
        groups.set(key, {
          dim: kb.embeddingDimension,
          embeddingModelConfigId: kb.embeddingModelConfigId,
          kbIds: [kb.id],
        });
      }
    }
    return groups;
  }

  private async searchVectorGroup(
    group: VectorGroup,
    run: SearchRun,
    threshold: number,
    topK: number,
  ): Promise<SearchResult[]> {
    const { dim, kbIds } = group;
    const queryEmbedding = await this.embedQuery(run, group);
    if (!queryEmbedding) return [];
    const vectorStr = `[${queryEmbedding.join(',')}]`;
    const cast = getEmbeddingCastType(dim);
    const castExpr = `${cast}(${dim})`;

    // wide 회수의 recall 보전: HNSW `ef_search`(기본 40)가 LIMIT 미만이면
    // recall@LIMIT 가 저하된다. D1 이 회수폭을 넓혔으므로(RAG_RECALL_K=50 > 40, rerank
    // candidateK 는 최대 200) LIMIT 에 비례해 ef_search 를 상향한다. `SET LOCAL` 이라
    // 트랜잭션 스코프 — 풀 커넥션 오염 없음. (pgvector 표준 GUC — 전 매니지드 동작)
    // efSearch 는 hnswEfSearchFor 가 [40,1000] 정수로 clamp 보장 — SET LOCAL GUC 는
    // 파라미터 바인딩($n)이 불가하므로 직접 보간하되 정수·범위 보장이 인젝션 안전 근거.
    const efSearch = hnswEfSearchFor(topK);
    const rows = await this.dataSource.transaction(async (em) => {
      await em.query(`SET LOCAL hnsw.ef_search = ${efSearch}`);
      return em.query<RawSearchRow[]>(
        `SELECT
        dc.id AS "chunkId",
        dc.document_id AS "documentId",
        d.name AS "documentName",
        dc.content,
        dc.metadata,
        1 - (dc.embedding::${castExpr} <=> $1::${castExpr}) AS score
      FROM document_chunk dc
      JOIN document d ON d.id = dc.document_id
      JOIN knowledge_base kb ON kb.id = d.knowledge_base_id AND kb.workspace_id = $5
      WHERE vector_dims(dc.embedding) = ${dim}
        AND d.knowledge_base_id = ANY($2::uuid[])
        AND d.embedding_status = 'completed'
        AND dc.embedding IS NOT NULL
        AND 1 - (dc.embedding::${castExpr} <=> $1::${castExpr}) >= $3
      ORDER BY score DESC
      LIMIT $4`,
        [vectorStr, kbIds, threshold, topK, run.workspaceId],
      );
    });

    return rows.map((r) => ({
      chunkId: r.chunkId,
      documentId: r.documentId,
      documentName: r.documentName,
      content: r.content,
      score: parseFloat(r.score),
      metadata: r.metadata || {},
    }));
  }

  // graph 모드 KB 검색 — Hybrid 흐름:
  // 1) vector seed top-K 회수 (해당 KB 단독)
  // 2) seed chunk 가 언급한 entity 들에서 1~maxHops traversal (recursive CTE)
  // 3) expanded entity 들이 등장한 chunk 추가 회수 (expandedChunkLimit 상한)
  // 4) seed + expanded 통합. expanded 는 centrality 가중치를 적용.
  // entity_count = 0 (추출 미완료) 이면 자동으로 vector seed 만 회수되어 graceful fallback.
  private async searchGraphKb(
    kb: SearchableKbRow,
    run: SearchRun,
    threshold: number,
  ): Promise<GraphGroupResult> {
    const dim = kb.embeddingDimension;
    const queryEmbedding = await this.embedQuery(run, {
      dim,
      embeddingModelConfigId: kb.embeddingModelConfigId,
      kbIds: [kb.id],
    });
    if (!queryEmbedding) {
      return {
        rows: [],
        seedChunkCount: 0,
        traversedEntityCount: 0,
        expandedChunkCount: 0,
        maxDepthUsed: 0,
      };
    }
    const vectorStr = `[${queryEmbedding.join(',')}]`;
    const cast = getEmbeddingCastType(dim);
    const castExpr = `${cast}(${dim})`;
    const seedTopK = kb.vectorSeedTopK;
    const expandLimit = kb.expandedChunkLimit;
    const maxHops = kb.maxHops;

    // 참고: seed CTE 의 ANN LIMIT 는 seedTopK(기본 5) < HNSW_EF_SEARCH_DEFAULT(40) 라
    // 기본 ef_search 로 충분 → searchVectorGroup 과 달리 ef_search 미상향. seedTopK 를
    // 40 초과로 설정하는 시나리오를 지원하면 hnswEfSearchFor(seedTopK) 적용을 재검토한다.

    // 단일 SQL 로 seed + expansion + rerank 까지 처리.
    // seed CTE: vector top-K (threshold 적용)
    // seed_entities: chunk_entity 매핑으로 entity 집합 추출
    // expanded_entities: recursive CTE 로 maxHops 깊이까지 head/tail 양방향 traversal
    // expanded_chunks: expanded entity 들이 언급된 청크 (seed 제외) 상위 expandLimit 개
    // 최종: seed (origin='seed') + expanded (origin='expanded') 통합. expanded 는
    //       cosine score × log-scale centrality_weight 로 가중.
    // expanded_entities CTE 가 자기 자신을 참조하는 재귀 traversal 이므로 WITH 절에 RECURSIVE
    // 키워드가 반드시 필요하다. PostgreSQL 은 WITH RECURSIVE 가 없으면 self-reference 를
    // 외부 relation 으로 해석해 "relation 'expanded_entities' does not exist" 로 실패한다.
    const rows = await this.dataSource.query<RawSearchRow[]>(
      `WITH RECURSIVE seed AS (
         SELECT dc.id AS chunk_id, dc.document_id, d.name AS document_name, dc.content, dc.metadata,
                1 - (dc.embedding::${castExpr} <=> $1::${castExpr}) AS score
         FROM document_chunk dc
         JOIN document d ON d.id = dc.document_id
         JOIN knowledge_base kb ON kb.id = d.knowledge_base_id AND kb.workspace_id = $4
         WHERE kb.id = $2
           AND vector_dims(dc.embedding) = ${dim}
           AND d.embedding_status = 'completed'
           AND dc.embedding IS NOT NULL
           AND 1 - (dc.embedding::${castExpr} <=> $1::${castExpr}) >= $3
         ORDER BY score DESC
         LIMIT $5
       ),
       seed_entities AS (
         SELECT DISTINCT ce.entity_id
         FROM chunk_entity ce
         JOIN seed s ON s.chunk_id = ce.chunk_id
       ),
       expanded_entities AS (
         SELECT entity_id, 0 AS depth FROM seed_entities
         UNION
         SELECT
           CASE
             WHEN r.head_entity_id = e.entity_id THEN r.tail_entity_id
             ELSE r.head_entity_id
           END AS entity_id,
           e.depth + 1 AS depth
         FROM expanded_entities e
         JOIN relation r ON (r.head_entity_id = e.entity_id OR r.tail_entity_id = e.entity_id)
         WHERE e.depth < $6 AND r.knowledge_base_id = $2
       ),
       max_mention AS (
         SELECT GREATEST(COALESCE(MAX(mention_count), 1), 1) AS m
         FROM entity WHERE knowledge_base_id = $2
       ),
       expanded_chunks AS (
         SELECT DISTINCT ce.chunk_id,
                MAX(ent.mention_count) AS mention_count
         FROM chunk_entity ce
         JOIN expanded_entities ee ON ee.entity_id = ce.entity_id
         JOIN entity ent ON ent.id = ce.entity_id
         WHERE ce.chunk_id NOT IN (SELECT chunk_id FROM seed)
         GROUP BY ce.chunk_id
       )
       SELECT * FROM (
         SELECT s.chunk_id AS "chunkId",
                s.document_id AS "documentId",
                s.document_name AS "documentName",
                s.content,
                s.metadata,
                s.score,
                'seed' AS origin
         FROM seed s
         UNION ALL
         SELECT ec.chunk_id AS "chunkId",
                d.id AS "documentId",
                d.name AS "documentName",
                dc.content,
                dc.metadata,
                (1 - (dc.embedding::${castExpr} <=> $1::${castExpr}))
                  * (LOG(GREATEST(ec.mention_count, 1) + 1) / LOG((SELECT m FROM max_mention) + 1)) AS score,
                'expanded' AS origin
         FROM expanded_chunks ec
         JOIN document_chunk dc ON dc.id = ec.chunk_id
         JOIN document d ON d.id = dc.document_id
         WHERE d.embedding_status = 'completed'
           AND dc.embedding IS NOT NULL
           AND vector_dims(dc.embedding) = ${dim}
       ) t
       ORDER BY t.score DESC
       LIMIT $7`,
      [
        vectorStr,
        kb.id,
        threshold,
        run.workspaceId,
        seedTopK,
        maxHops,
        seedTopK + expandLimit,
      ],
    );

    // 점수가 높은 순서를 유지한다. seed 를 앞으로 모으면 후보를 자를 때 점수가 높은 확장 청크가 빠진다.
    const found = rows.map((r): SearchResult => ({
      chunkId: r.chunkId,
      documentId: r.documentId,
      documentName: r.documentName,
      content: r.content,
      score: parseFloat(r.score),
      metadata: r.metadata || {},
      origin: r.origin === 'seed' ? 'seed' : 'expanded',
    }));
    const seedRows = found.filter((r) => r.origin === 'seed');

    // 메타 추적: traversed entity 수는 별도 SQL 로 빠르게 조회 (위 CTE 안에서는 LIMIT 처리 후라 정확하지 않을 수 있음).
    let traversedEntityCount = 0;
    run.signal?.throwIfAborted();
    if (seedRows.length > 0) {
      // expanded CTE 가 자기 자신을 참조하는 재귀 traversal 이므로 WITH RECURSIVE 필수
      // (앞서 searchGraphKb 본 쿼리에서 동일 이슈로 "relation does not exist" 발생).
      const entRows = await this.dataSource.query<{ count: number }[]>(
        `WITH RECURSIVE seed_entities AS (
           SELECT DISTINCT ce.entity_id
           FROM chunk_entity ce
           WHERE ce.chunk_id = ANY($1::uuid[])
         ),
         expanded AS (
           SELECT entity_id, 0 AS depth FROM seed_entities
           UNION
           SELECT
             CASE
               WHEN r.head_entity_id = e.entity_id THEN r.tail_entity_id
               ELSE r.head_entity_id
             END AS entity_id,
             e.depth + 1 AS depth
           FROM expanded e
           JOIN relation r ON (r.head_entity_id = e.entity_id OR r.tail_entity_id = e.entity_id)
           WHERE e.depth < $2 AND r.knowledge_base_id = $3
         )
         SELECT COUNT(DISTINCT entity_id)::int AS count FROM expanded`,
        [seedRows.map((s) => s.chunkId), maxHops, kb.id],
      );
      traversedEntityCount = entRows[0]?.count ?? 0;
    }

    return {
      rows: found,
      seedChunkCount: seedRows.length,
      traversedEntityCount,
      expandedChunkCount: found.length - seedRows.length,
      maxDepthUsed: maxHops,
    };
  }

  buildContext(results: SearchResult[]): RagContext {
    if (results.length === 0) {
      return { context: '', sources: [] };
    }

    const lines = results.map(
      (r) =>
        `---\n[Source: ${r.documentName}] (relevance: ${r.score.toFixed(2)})\n${r.content}\n`,
    );

    const context = `\n### Relevant Knowledge\n\nThe following information was retrieved from the knowledge base. Use it to inform your response when relevant.\n\n${lines.join('\n')}---`;

    return {
      context,
      sources: results.map((r) => ({
        ...r,
        content:
          r.content.substring(0, 200) + (r.content.length > 200 ? '...' : ''),
      })),
    };
  }
}
