"use client";

import { useCallback, useLayoutEffect, useRef, type Dispatch } from "react";
import type { EiaClient } from "@/lib/eia-client";
import type { PendingInteraction, WidgetAction, WidgetPhase } from "@/lib/widget-state";
import type { SessionRef } from "./eia-session-helpers";
import type { BootMessage } from "./host-bridge";

/**
 * `useEiaSession` 이 소유자(`useWidget`)에게서 받는 것.
 *
 * 함수(`dispatch` · `sendHostEvent` · `onConfigChange`)는 참조가 렌더마다 바뀌어도 된다. 세션 훅은 마지막 렌더에
 * 받은 것을 ref 로 읽어 부른다. 소유자의 마운트 effect 가 첫 렌더의 부팅 진입점을 붙잡아도 최신 콜백이 불린다.
 */
export interface EiaSessionDeps {
  /** 지금 phase. 큐 flush · 즉시 전송 판정 · 대화 종료 명령 선택에 쓴다. */
  phase: WidgetPhase;
  /** 지금 대기 표면. 명령의 `nodeId` 와 텍스트 표면 판정에 쓴다. */
  pending: PendingInteraction | null;
  /**
   * 패널이 열려 있는가. 회원이 바뀌어 이전 대화를 정리한 뒤 새 대화를 바로 시작할지 정한다
   * (열려 있으면 바로, 접혀 있으면 다음에 열 때. CLE-WEBCHAT-IDENTITY 「회원이 바뀔 때」).
   */
  open: boolean;
  /** 위젯 리듀서 dispatch. */
  dispatch: Dispatch<WidgetAction>;
  /**
   * host 로 `wc:event` 를 보낸다(`conversationStarted` · `conversationEnded` · `message`). 브리지가 아직
   * 없으면 아무것도 하지 않아야 한다.
   */
  sendHostEvent: (name: string, data?: unknown) => void;
  /** config 가 확립되거나 바뀌면 표시 상태에 반영한다(`setConfig`). */
  onConfigChange: (cfg: BootMessage) => void;
}

/**
 * 세션 훅들이 함께 쓰는 바탕. 소유자에게서 받은 콜백을 참조가 바뀌지 않는 함수로 감싸고, 클라이언트 · 세션 · 설정 ref 를
 * 만든다. 세 ref 를 누가 바꾸는지는 `useEiaSession` JSDoc 의 「공유 ref 를 바꾸는 곳」에 있다.
 */
export function useSessionCore(deps: EiaSessionDeps) {
  // 소유자가 넘긴 콜백은 마지막 렌더의 것을 ref 로 읽는다. 아래 네 래퍼는 참조가 바뀌지 않는다. 그래서 이 훅의
  // 콜백 사슬(`applyBootConfig` → `applyConfig` → `establishConfig` …)도 콜백 참조가 바뀌어도 그대로다.
  // `useLayoutEffect` 로 갱신한다. layout effect 는 같은 커밋의 passive effect 보다 먼저 돌아서, 소유자가 이 훅보다
  // 먼저 선언한 `useEffect` 도 최신 콜백을 본다. 렌더 중 대입은 `react-hooks/refs` 가 막는다.
  // 회귀: `use-eia-session.test.ts` 「의존성 콜백이 바뀌어도 최신 것을 쓴다」.
  const depsRef = useRef(deps);
  useLayoutEffect(() => {
    depsRef.current = deps;
  });
  const dispatch = useCallback<Dispatch<WidgetAction>>((action) => depsRef.current.dispatch(action), []);
  const sendHostEvent = useCallback(
    (name: string, data?: unknown) => depsRef.current.sendHostEvent(name, data),
    [],
  );
  const onConfigChange = useCallback((cfg: BootMessage) => depsRef.current.onConfigChange(cfg), []);
  const isPanelOpen = useCallback(() => depsRef.current.open, []);
  const clientRef = useRef<EiaClient | null>(null);
  const sessionRef = useRef<SessionRef | null>(null);
  const configRef = useRef<BootMessage | null>(null);

  return { dispatch, sendHostEvent, onConfigChange, isPanelOpen, clientRef, sessionRef, configRef };
}

/** 다른 세션 훅이 받는 바탕. */
export type SessionCore = ReturnType<typeof useSessionCore>;
