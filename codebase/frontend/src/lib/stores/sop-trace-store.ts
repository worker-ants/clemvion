import { create } from "zustand";
import {
  maxSopTraceEventId,
  mergeSopTraceEvents,
  type SopTraceEvent,
} from "@/lib/sop-trace/sop-trace-events";

/**
 * SOP 절차 추적 이벤트 저장소. 실행마다 이벤트를 id 오름차순으로 모은다.
 *
 * - WebSocket `execution.sop_trace` 핸들러와 「절차 추적」 탭의 조회 결과가 같은 목록에 합쳐진다.
 *   겹친 이벤트 ID 는 한 번만 남는다(NERV `CLE-NODE-SOP-OUTPUT` 「절차 추적 탭」 「데이터」).
 * - 실행 채널을 다시 구독하거나 `execution.snapshot` 을 받으면 WebSocket 핸들러가 `requestResync` 를
 *   부른다. 그 순간의 마지막 이벤트 ID 를 기억해 두고 탭이 `afterId` 로 빠진 이벤트를 다시 읽는다
 *   (`CLE-SOP-EVAL-TRACE` 「실시간 전달」). 보충 요청 뒤에 온 이벤트로 afterId 를 올리면 그 사이 빠진
 *   이벤트를 놓치므로 요청 시점 값을 쓴다.
 * - 에디터에서 실행을 여러 번 돌려도 메모리가 늘지 않도록 최근 실행만 남긴다.
 */
export const SOP_TRACE_STORE_MAX_EXECUTIONS = 5;

export interface SopTraceResync {
  /** 보충 요청 차수. 탭이 마지막으로 처리한 차수와 다르면 다시 읽는다. */
  seq: number;
  /** 보충 요청 순간에 가진 가장 큰 이벤트 ID. 없으면 null(처음부터 읽는다). */
  afterId: number | null;
}

interface SopTraceState {
  eventsByExecution: Record<string, SopTraceEvent[]>;
  resyncByExecution: Record<string, SopTraceResync>;
  append: (executionId: string, events: readonly SopTraceEvent[]) => void;
  requestResync: (executionId: string) => void;
  reset: () => void;
}

/** 새 실행을 더할 때 오래된 실행부터 지운다. 객체 키 순서가 넣은 순서다. */
function evictOldest<T>(
  map: Record<string, T>,
  keepKey: string,
): Record<string, T> {
  const keys = Object.keys(map);
  if (keys.length <= SOP_TRACE_STORE_MAX_EXECUTIONS) return map;
  const next: Record<string, T> = {};
  const keep = keys
    .filter((k) => k !== keepKey)
    .slice(-(SOP_TRACE_STORE_MAX_EXECUTIONS - 1));
  for (const k of keep) next[k] = map[k];
  next[keepKey] = map[keepKey];
  return next;
}

export const useSopTraceStore = create<SopTraceState>((set) => ({
  eventsByExecution: {},
  resyncByExecution: {},
  append: (executionId, events) =>
    set((state) => {
      const existing = state.eventsByExecution[executionId] ?? [];
      const merged = mergeSopTraceEvents(existing, events);
      if (merged === existing && executionId in state.eventsByExecution) {
        return state;
      }
      const eventsByExecution = evictOldest(
        { ...state.eventsByExecution, [executionId]: merged },
        executionId,
      );
      // 지운 실행의 보충 요청도 함께 지운다. 이벤트가 아직 없는 실행의 보충 요청은 남긴다.
      const evicted = Object.keys(state.eventsByExecution).filter(
        (k) => !(k in eventsByExecution),
      );
      if (evicted.length === 0) return { eventsByExecution };
      const resyncByExecution = { ...state.resyncByExecution };
      for (const k of evicted) delete resyncByExecution[k];
      return { eventsByExecution, resyncByExecution };
    }),
  requestResync: (executionId) =>
    set((state) => {
      const prev = state.resyncByExecution[executionId];
      return {
        resyncByExecution: {
          ...state.resyncByExecution,
          [executionId]: {
            seq: (prev?.seq ?? 0) + 1,
            afterId: maxSopTraceEventId(
              state.eventsByExecution[executionId] ?? [],
            ),
          },
        },
      };
    }),
  reset: () => set({ eventsByExecution: {}, resyncByExecution: {} }),
}));
