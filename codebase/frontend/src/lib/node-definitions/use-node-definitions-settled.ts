"use client";

import { useEffect, useState } from "react";
import { loadNodeDefinitions } from "@/lib/node-definitions";

/** 노드 정의를 기다리는 한도. API 클라이언트에 시간 한도가 없어 응답이 오지 않으면 끝없이 기다리게 된다. */
export const NODE_DEFINITIONS_WAIT_MS = 5_000;

export interface NodeDefinitionsWait {
  /** 기다리기를 마쳤는지. 정의를 받았거나, 받지 못했거나, 한도를 넘겼다. */
  settled: boolean;
  /** 한도를 넘긴 뒤에 정의가 왔는지. 그사이 정의 없이 처리한 상태를 다시 반영해야 한다. */
  arrivedLate: boolean;
}

/**
 * 노드 정의를 불러오고 기다리기를 마쳤는지와 정의가 한도 뒤에 왔는지를 돌려준다. 받지 못하거나 {@link NODE_DEFINITIONS_WAIT_MS} 안에 응답이
 * 없어도 `settled` 가 된다. 정의가 없으면 화면은 대화 노드를 알아보지 못할 뿐이라 실행 상태를 보이는 일까지 막지
 * 않는다(CLE-EXEC-PREVIEW-STORE).
 */
export function useNodeDefinitionsSettled(): NodeDefinitionsWait {
  const [wait, setWait] = useState<NodeDefinitionsWait>({
    settled: false,
    arrivedLate: false,
  });
  useEffect(() => {
    let active = true;
    const stopWaiting = () => {
      clearTimeout(timer);
      if (active) setWait((prev) => ({ ...prev, settled: true }));
    };
    const timer = setTimeout(stopWaiting, NODE_DEFINITIONS_WAIT_MS);
    loadNodeDefinitions().then(() => {
      clearTimeout(timer);
      if (active) {
        setWait((prev) => ({ settled: true, arrivedLate: prev.settled }));
      }
    }, stopWaiting);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
  return wait;
}
