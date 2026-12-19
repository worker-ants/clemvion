"use client";

import { useCallback, useMemo, useState } from "react";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import type { GraphPoint } from "./definition-graph-layout";
import {
  graphItemIds,
  remapGraphState,
  type GraphItemIds,
  type GraphItemKind,
  type GraphSelection,
  type GraphViewMode,
} from "./definition-graph-model";

function sameItemIds(a: GraphItemIds, b: GraphItemIds): boolean {
  return (["classes", "instances", "procedures"] as const).every(
    (key) => a[key].length === b[key].length && a[key].every((id, index) => id === b[key][index]),
  );
}

/**
 * 그래프 탭의 화면 상태(끌어 옮긴 위치 · 고른 항목 · 보기). 탭을 보는 동안만 두고 정의에 저장하지 않는다.
 *
 * 항목을 지우거나 더하면 위치로 정한 노드 키가 밀린다. 그때 화면 상태를 `remapGraphState` 로 새 키에 옮긴다.
 * 렌더 중에 상태를 맞추는 React 의 "props 가 바뀔 때 상태 조정" 패턴이다. `ids` 를 먼저 갱신하므로 정의가
 * 바뀐 렌더마다 한 번만 돌고 effect 처럼 한 프레임 낡은 키로 그리지 않는다. 새 상태는 이번 렌더의 상태
 * 하나에서 한꺼번에 계산하므로 setter 의 순서는 결과에 영향이 없다.
 */
export function useGraphViewState(definition: ProcedureBookDefinition) {
  const [selection, setSelection] = useState<GraphSelection | null>(null);
  const [dragged, setDragged] = useState<Map<string, GraphPoint>>(() => new Map());
  const [view, setView] = useState<GraphViewMode>({ mode: "all" });
  const [pendingAdd, setPendingAdd] = useState<GraphItemKind | null>(null);

  const [ids, setIds] = useState<GraphItemIds>(() => graphItemIds(definition));
  const nextIds = useMemo(() => graphItemIds(definition), [definition]);
  if (!sameItemIds(ids, nextIds)) {
    const next = remapGraphState({ dragged, selection, view, pendingAdd }, ids, nextIds);
    setIds(nextIds);
    setDragged(next.dragged);
    setSelection(next.selection);
    setView(next.view);
    setPendingAdd(next.pendingAdd);
  }

  /** 항목을 고른다. 중심 보기에서 노드를 고르면 그 노드가 새 중심이다. */
  const select = useCallback((next: GraphSelection | null) => {
    setSelection(next);
    if (next?.type === "node") {
      setView((current) => (current.mode === "center" ? { ...current, center: next.key } : current));
    }
  }, []);

  return { selection, setSelection, select, dragged, setDragged, view, setView, setPendingAdd };
}
