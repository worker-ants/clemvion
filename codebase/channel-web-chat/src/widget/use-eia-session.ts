"use client";

import { useCallback } from "react";
import { useBootConfig } from "./use-boot-config";
import { useConversation } from "./use-conversation";
import { useEventStream } from "./use-event-stream";
import { useSessionCommands } from "./use-session-commands";
import { useSessionCore, type EiaSessionDeps } from "./use-session-core";
import { useSessionGenerations } from "./use-session-generations";
import { useSessionTeardown } from "./use-session-teardown";
import { useStatusSeed } from "./use-status-seed";

export type { BootSource } from "./boot-decision";
export type { EiaSessionDeps } from "./use-session-core";

/**
 * EIA 세션. 책임별 훅을 잇고 소유자(`useWidget`)에게 낼 것만 고른다. 동작은 아래 훅에 있다.
 *
 * | 훅 | 맡는 일 |
 * | --- | --- |
 * | `useSessionCore` | 소유자 콜백 래퍼, 클라이언트 · 세션 · 설정 ref |
 * | `useSessionGenerations` | world · boot · unmount 세대 |
 * | `useSessionTeardown` | SSE 닫기 · 갱신 타이머 · 저장 세션 정리, 종료 1회 확정 |
 * | `useStatusSeed` | 상태 조회로 표면 맞추기, `401` 토큰 복구 |
 * | `useEventStream` | SSE 열기와 이벤트 처리, 미룬 스트림 재개 |
 * | `useSessionCommands` | 방문자 입력 전송과 실패 처리, 보류 메시지 큐 |
 * | `useConversation` | 시작, 새 대화, 사용자 종료, 회원 변경 정리, 고객 식별 차단 |
 * | `useBootConfig` | 부팅 설정 적용과 저장 세션 복원 |
 *
 * **위 줄에서 아래 줄로만 넘긴다.** 아래 훅이 만든 함수를 위 훅이 불러야 하면 ref 로 잇는데, 지금은
 * `resumeDeferredStreamRef`(토큰 갱신이 스트림을 연다) 하나뿐이다.
 *
 * ## 공유 ref 를 바꾸는 곳
 *
 * - `sessionRef`: `useConversation`(시작 · 복원 · 비우기), `useTokenRefresh`(새 토큰)
 * - `configRef` · `clientRef`: `useBootConfig`
 * - `endedRef`: `useSessionTeardown`(확정), `useConversation`(새 대화에서 해제)
 * - `streamRef`: `useEventStream`(열기), `useSessionTeardown`(닫기)
 * - `deferredStreamRef`: `useEventStream`, `useSessionTeardown`(해제), `useBootConfig`(클라이언트 없는 복원에서 해제)
 * - `pendingResetRef`: `useSessionTeardown`(세움), `useBootConfig`(소비)
 * - `commandSeqRef`: `useSessionCommands`
 *
 * 대화를 시작했는지 · 회원 키 · 고객 식별 차단 ref 는 `useConversation` 안에만 있고 밖에서는 함수로 읽는다.
 *
 * ## 세대 축은 함수로만 쓴다
 *
 * world · boot · unmount 세대는 `useSessionGenerations` 가 소유하고 나머지 훅은 이름 붙은 함수로만 바꾼다
 * (`invalidateWorld` · `beginWorld` · `markMounted` · `markUnmounted` · `beginBootAttempt`). 소유자는 마운트 effect 에서
 * `markMounted()` · `markUnmounted()` 만 부른다.
 *
 * ## 합치지 않는 축
 *
 * `sessionEstablished()`(스트림이 열렸는가)는 세대 축과 합치지 않는다(CLE-WEBCHAT-SESSION Rationale
 * 「표면 되감기 방어는 스트림이 열렸는가로 한다」). `endedRef`(종료 1회 가드)와 `pendingResetRef`(지연 리셋)도
 * 세대와 다른 축이다.
 *
 * 훅을 나눠도 순서는 흩어지지 않는다. 스트림 소유권은 `openStream` 안에서만 정하고, seed 뒤의 꼬리는 `followSeed` 한
 * 곳에 있다. `useBootConfig` 와 `useConversation` 은 그 함수를 부르기 직전에 자기 세대만 다시 본다.
 */
export function useEiaSession(deps: EiaSessionDeps) {
  const { phase, pending } = deps;
  const core = useSessionCore(deps);
  const generations = useSessionGenerations();
  const teardown = useSessionTeardown(core, generations);
  const statusSeed = useStatusSeed(core, generations, teardown);
  const stream = useEventStream(core, teardown, statusSeed);
  const commands = useSessionCommands({ core, generations, teardown, statusSeed, phase, pending });
  const conversation = useConversation({
    core,
    generations,
    teardown,
    statusSeed,
    stream,
    clearQueue: commands.clearQueue,
    phase,
    pending,
  });
  const boot = useBootConfig({ core, generations, teardown, statusSeed, stream, conversation });

  const { markUnmounted: markGenerationsUnmounted } = generations;
  const { closeStream } = teardown;
  const markUnmounted = useCallback(() => {
    markGenerationsUnmounted();
    closeStream();
  }, [markGenerationsUnmounted, closeStream]);

  return {
    applyBootConfig: boot.applyBootConfig,
    markMounted: generations.markMounted,
    markUnmounted,
    // I3: start 는 open() 이 자동 호출 — 외부 직접 호출 불필요. 하위 호환 목적으로 노출 유지.
    start: conversation.start,
    submitMessage: commands.submitMessage,
    clickButton: commands.clickButton,
    submitForm: commands.submitForm,
    respondToSopCard: commands.respondToSopCard,
    newChat: conversation.newChat,
    endConversation: conversation.endConversation,
    updateProfile: boot.updateProfile,
    closeStream,
    /**
     * @internal 테스트 전용. `useWidget` 은 쓰지 않는다. 큐 flush effect 의 deps 로 들어가는 함수라 참조 안정성
     * 테스트(`use-eia-session.test.ts`)가 반환 키로 본다. 빼면 그 테스트가 이 함수를 볼 수 없다.
     */
    sendUserMessage: commands.sendUserMessage,
    /** @internal 테스트 전용. `sendUserMessage` 와 같은 이유로 반환에 둔다. */
    sendCommand: commands.sendCommand,
  };
}
