import { Injectable, Logger } from '@nestjs/common';
import { isDeadlineSignal } from '../../../nodes/integration/_ops/op-deadline';
import {
  RagSearchService,
  type SearchOneFailureReason,
  type SearchOneResult,
} from '../../knowledge-base/search/rag-search.service';
import { isRerankFallback } from '../../knowledge-base/search/rerank.service';
import {
  readGuideSearchInput,
  type SopGuideRow,
  truncateQuery,
} from './sop-guide-search';
import { untilAborted } from './sop-query-embedder';
import { type SopToolCode, sopToolFailure } from './sop-tool-codes';
import type { SopToolCall, SopToolFailure } from './sop-tool.types';

/** 결과 `rows` 의 한 줄. 찾는 단위가 청크라 한 문서의 행이 여럿일 수 있다. */
export interface SopKnowledgeRow extends SopGuideRow {
  chunkId: string;
}

export type SopKnowledgeSearchResult =
  | {
      ok: true;
      rows: SopKnowledgeRow[];
      /** 찾은 저장소. 추적에 쓴다. */
      knowledgeBase: { id: string; name: string };
    }
  | { ok: false; failure: SopToolFailure };

/** 저장소를 찾거나 검색할 수 없으면 `auth`, 검색이 실패했으면 `unavailable` 이다. */
const FAILURE_CODES: Record<SearchOneFailureReason, SopToolCode> = {
  not_found: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
  reembedding_in_progress: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
  reembedding_required: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
  dimension_unsupported: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
  dimension_mismatch: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
  embedding_unusable: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
  failed: 'SOP_TOOL_SEARCH_UNAVAILABLE',
};

/**
 * 노드가 고른 지식 저장소에서 찾는 검색(`returns: guides` · `source: knowledge_base` 계약). 근거: NERV
 * `CLE-SOP-TOOL-SERVICE-KB`, REQ-SOPTOOL-065 ~ 068(`CLE-SOP-TOOL`).
 *
 * 절차집 안을 찾는 `SopGuideSearch` 와 입력이 같고 호출 기록 · 활동 로그를 남기지 않는다. 저장소의 문서는 고객 역할로
 * 거르지 않는다. 결과의 공통 필드(`effect` · `owner` · `calls`)는 실행기가 붙인다.
 */
@Injectable()
export class SopKnowledgeSearch {
  private readonly logger = new Logger(SopKnowledgeSearch.name);

  constructor(private readonly rag: RagSearchService) {}

  /**
   * @throws 신호가 시한이 아닌 이유로 끊기면 그 중단 이유.
   */
  async search(call: SopToolCall): Promise<SopKnowledgeSearchResult> {
    const input = readGuideSearchInput(call.args);
    if (input === null) return failed('SOP_TOOL_INVALID_INPUT');
    const { knowledgeBase, signal } = call;
    if (knowledgeBase === null) {
      return this.refuse(call, 'not_chosen', 'SOP_TOOL_SEARCH_NOT_CONFIGURED');
    }

    let found: SearchOneResult | 'aborted';
    try {
      found = await untilAborted(
        this.rag.searchOne({
          query: truncateQuery(input.query),
          knowledgeBaseId: knowledgeBase.id,
          workspaceId: call.workspaceId,
          topK: input.topK,
          threshold: knowledgeBase.threshold,
          signal,
        }),
        signal,
      );
    } catch (err) {
      // 검색은 신호가 끊겼을 때만 던진다.
      if (!signal.aborted) throw err;
      found = 'aborted';
    }
    if (found === 'aborted') {
      if (isDeadlineSignal(signal)) return failed('SOP_TOOL_TIMEOUT');
      throw signal.reason;
    }
    if (!found.ok) {
      return this.refuse(call, found.reason, FAILURE_CODES[found.reason]);
    }

    // 리랭킹이 실패해 유사도 순서로 대신한 결과에는 하한이 걸리지 않았다.
    const results =
      found.rerank && isRerankFallback(found.rerank)
        ? found.results.filter((r) => r.score >= knowledgeBase.threshold)
        : found.results;
    return {
      ok: true,
      knowledgeBase: found.knowledgeBase,
      rows: results.map((r) => ({
        docId: r.documentId,
        title: r.documentName,
        body: r.content,
        score: r.score,
        chunkId: r.chunkId,
      })),
    };
  }

  /** 저장소의 상태는 결과에 싣지 않고 서버 로그에만 남긴다. 검색어는 남기지 않는다. */
  private refuse(
    call: SopToolCall,
    reason: string,
    code: SopToolCode,
  ): SopKnowledgeSearchResult {
    this.logger.warn(
      `knowledge base search refused: reason=${reason} kb=${call.knowledgeBase?.id ?? '-'} workflow=${call.workflowId} node=${call.nodeId}`,
    );
    return failed(code);
  }
}

function failed(code: SopToolCode): { ok: false; failure: SopToolFailure } {
  return { ok: false, failure: sopToolFailure(code) };
}
