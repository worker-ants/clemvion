import { apiClient } from "./client";
import { unwrap } from "./unwrap";
import {
  toSopTraceEvent,
  type SopTraceEvent,
} from "@/lib/sop-trace/sop-trace-events";

/**
 * SOP 절차 추적 조회 API 클라이언트.
 *
 * 근거: NERV `CLE-SOP-EVAL-TRACE` 「조회 API」. `GET /api/executions/:executionId/sop-trace` 는
 * id 오름차순으로 이벤트를 돌려주고 `nextCursor` 로 다음 쪽을 읽는다. 권한은 실행 상세 조회와 같다.
 */

export interface SopTraceQuery {
  sessionId?: string;
  nodeExecutionId?: string;
  /** 이 ID 보다 큰 이벤트만 읽는다(재구독 · 스냅샷 뒤 빠진 이벤트 보충). */
  afterId?: number;
  cursor?: string;
  limit?: number;
}

export interface SopTracePage {
  items: SopTraceEvent[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** 한 쪽에 읽는 이벤트 수. 서버 기본값과 같다(최대 2000). */
export const SOP_TRACE_PAGE_LIMIT = 500;

/** 커서를 따라 읽는 최대 쪽 수. 서버가 끝을 알리지 않아도 여기서 멈춘다. */
export const SOP_TRACE_MAX_PAGES = 20;

interface RawSopTracePage {
  items?: unknown;
  nextCursor?: unknown;
  hasMore?: unknown;
}

export const sopTraceApi = {
  list: async (
    executionId: string,
    query: SopTraceQuery,
  ): Promise<SopTracePage> => {
    const response = await apiClient.get(
      `/executions/${encodeURIComponent(executionId)}/sop-trace`,
      { params: query },
    );
    const body = (unwrap<RawSopTracePage>(response) ?? {}) as RawSopTracePage;
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const items: SopTraceEvent[] = [];
    for (const raw of rawItems) {
      const event = toSopTraceEvent(raw);
      if (event) items.push(event);
    }
    return {
      items,
      nextCursor: typeof body.nextCursor === "string" ? body.nextCursor : null,
      hasMore: body.hasMore === true,
    };
  },

  /** `hasMore` 가 false 가 될 때까지 커서를 따라 읽는다. 최대 `SOP_TRACE_MAX_PAGES` 쪽. */
  listAll: async (
    executionId: string,
    query: Omit<SopTraceQuery, "cursor" | "limit">,
  ): Promise<SopTraceEvent[]> => {
    const events: SopTraceEvent[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < SOP_TRACE_MAX_PAGES; page++) {
      // 커서가 있으면 서버가 afterId 보다 커서를 따른다.
      const result: SopTracePage = await sopTraceApi.list(
        executionId,
        cursor === null
          ? { ...query, limit: SOP_TRACE_PAGE_LIMIT }
          : { ...query, cursor, limit: SOP_TRACE_PAGE_LIMIT },
      );
      events.push(...result.items);
      if (!result.hasMore || result.nextCursor === null) break;
      cursor = result.nextCursor;
    }
    return events;
  },
};
