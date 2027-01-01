"use client";

import { useEffect, useState } from "react";
import { loadNodeDefinitions } from "@/lib/node-definitions";

/** 노드 정의를 기다리는 한도. API 클라이언트에 시간 한도가 없어 응답이 오지 않으면 끝없이 기다리게 된다. */
export const NODE_DEFINITIONS_WAIT_MS = 5_000;

/**
 * 노드 정의를 불러오고 그 요청이 끝났는지 돌려준다. 받지 못하거나 {@link NODE_DEFINITIONS_WAIT_MS} 안에 응답이
 * 없어도 `true` 가 된다. 정의가 없으면 화면은 대화 노드를 알아보지 못할 뿐이라 실행 상태를 보이는 일까지 막지
 * 않는다(CLE-EXEC-PREVIEW-STORE).
 */
export function useNodeDefinitionsSettled(): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    let active = true;
    const settle = () => {
      clearTimeout(timer);
      if (active) setSettled(true);
    };
    const timer = setTimeout(settle, NODE_DEFINITIONS_WAIT_MS);
    loadNodeDefinitions().then(settle, settle);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
  return settled;
}
