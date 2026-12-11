"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { sopTraceApi, type SopTraceQuery } from "@/lib/api/sop-trace";
import { useSopTraceStore } from "@/lib/stores/sop-trace-store";
import type { SopTraceEvent } from "@/lib/sop-trace/sop-trace-events";

/**
 * 「절차 추적」 탭의 이벤트 읽기.
 *
 * - 탭을 처음 열면 조회 API 로 그 노드 실행의 대화(`sessionId`) 이벤트를 읽어 store 에 합친다.
 *   대화 ID 를 아직 모르면(실시간 대기 중 출력이 늦을 때) 노드 실행 ID 로 읽는다.
 * - 그 뒤의 이벤트는 WebSocket `execution.sop_trace` 핸들러가 같은 store 에 덧붙인다. 겹친 ID 는 store 가 버린다.
 * - 재구독 · 스냅샷 수신으로 store 의 보충 차수가 오르면 그때 기억한 마지막 ID 를 `afterId` 로 다시 읽는다.
 *
 * 근거: NERV `CLE-NODE-SOP-OUTPUT` 「절차 추적 탭」 「데이터」, `CLE-SOP-EVAL-TRACE` 「실시간 전달」.
 */

export type SopTraceLoadStatus = "idle" | "loading" | "ready" | "error";

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EMPTY: SopTraceEvent[] = [];

function uuidOrNull(value: string | null | undefined): string | null {
  return value && UUID_SHAPE.test(value) ? value : null;
}

export interface UseSopTraceParams {
  executionId: string | null;
  /** 노드 출력의 `output.result.sessionId`. */
  sessionId: string | null;
  nodeExecutionId: string | null;
}

export interface UseSopTraceResult {
  /** 이 대화의 이벤트. id 오름차순. */
  events: SopTraceEvent[];
  status: SopTraceLoadStatus;
  retry: () => void;
}

export function useSopTrace({
  executionId,
  sessionId,
  nodeExecutionId,
}: UseSopTraceParams): UseSopTraceResult {
  const allEvents = useSopTraceStore((s) =>
    executionId ? (s.eventsByExecution[executionId] ?? EMPTY) : EMPTY,
  );
  const resyncSeq = useSopTraceStore((s) =>
    executionId ? (s.resyncByExecution[executionId]?.seq ?? 0) : 0,
  );

  const querySessionId = uuidOrNull(sessionId);
  const queryNodeExecutionId = querySessionId
    ? null
    : uuidOrNull(nodeExecutionId);
  const [reloadToken, setReloadToken] = useState(0);
  const loadKey =
    executionId && (querySessionId || queryNodeExecutionId)
      ? `${executionId}|${querySessionId ?? ""}|${queryNodeExecutionId ?? ""}|${reloadToken}`
      : null;

  const [loaded, setLoaded] = useState<{ key: string; ok: boolean } | null>(
    null,
  );
  // 마지막으로 처리한 보충 차수. 처음 읽기를 시작할 때 그 시점 차수로 맞춘다.
  const handledSeqRef = useRef(0);

  useEffect(() => {
    if (!loadKey || !executionId) return;
    const query: SopTraceQuery = querySessionId
      ? { sessionId: querySessionId }
      : { nodeExecutionId: queryNodeExecutionId! };
    handledSeqRef.current =
      useSopTraceStore.getState().resyncByExecution[executionId]?.seq ?? 0;
    let cancelled = false;
    sopTraceApi.listAll(executionId, query).then(
      (events) => {
        if (cancelled) return;
        useSopTraceStore.getState().append(executionId, events);
        setLoaded({ key: loadKey, ok: true });
      },
      () => {
        if (!cancelled) setLoaded({ key: loadKey, ok: false });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [loadKey, executionId, querySessionId, queryNodeExecutionId]);

  const status: SopTraceLoadStatus = !loadKey
    ? "idle"
    : loaded?.key === loadKey
      ? loaded.ok
        ? "ready"
        : "error"
      : "loading";

  useEffect(() => {
    if (status !== "ready" || !executionId) return;
    if (resyncSeq === handledSeqRef.current) return;
    handledSeqRef.current = resyncSeq;
    const afterId =
      useSopTraceStore.getState().resyncByExecution[executionId]?.afterId ??
      null;
    const base: SopTraceQuery = querySessionId
      ? { sessionId: querySessionId }
      : { nodeExecutionId: queryNodeExecutionId! };
    const query = afterId === null ? base : { ...base, afterId };
    // 보충 읽기가 실패하면 받은 만큼만 보인다. 다음 재구독 · 스냅샷 때 다시 읽는다.
    sopTraceApi.listAll(executionId, query).then(
      (events) => useSopTraceStore.getState().append(executionId, events),
      () => undefined,
    );
  }, [status, resyncSeq, executionId, querySessionId, queryNodeExecutionId]);

  const events = useMemo(() => {
    // 대화 ID 를 아직 모르면 같은 노드 실행의 이벤트에서 찾는다. 재구동으로 노드 실행 행이 바뀌어도
    // 대화 ID 는 그대로라 대화 ID 로 거른다.
    const effectiveSessionId =
      querySessionId ??
      (nodeExecutionId
        ? (allEvents.find((e) => e.nodeExecutionId === nodeExecutionId)
            ?.sessionId ?? null)
        : null);
    if (!effectiveSessionId) return EMPTY;
    const filtered = allEvents.filter(
      (e) => e.sessionId === effectiveSessionId,
    );
    return filtered.length === allEvents.length ? allEvents : filtered;
  }, [allEvents, querySessionId, nodeExecutionId]);

  return {
    events,
    status,
    retry: () => setReloadToken((n) => n + 1),
  };
}
