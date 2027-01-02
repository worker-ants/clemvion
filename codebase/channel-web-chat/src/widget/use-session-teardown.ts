"use client";

import { useCallback, useRef } from "react";
import type { EventSourceLike } from "@/lib/eia-client";
import { clearSession } from "@/lib/session-store";
import type { SessionRef } from "./eia-session-helpers";
import type { SessionCore } from "./use-session-core";
import type { SessionGenerations } from "./use-session-generations";
import { useTokenRefresh } from "./use-token-refresh";

/**
 * 세션이 쥔 것(SSE 연결 · 토큰 갱신 타이머 · 저장 세션)과 그것을 놓는 일을 맡는다. 대화 종료도 여기서 한 번만 확정한다.
 *
 * 연결을 여는 일은 `useEventStream`, 새 대화를 위해 회원 · 시작 상태까지 비우는 일은 `useConversation` 에 있다.
 */
export function useSessionTeardown(core: SessionCore, generations: SessionGenerations) {
  const { dispatch, sendHostEvent, clientRef, sessionRef, configRef } = core;
  const { worldGen, invalidateWorld } = generations;
  /** 살아 있는 SSE 연결. 여는 곳은 `useEventStream` 의 `openStream` 하나, 닫는 곳은 `closeStream` 하나다. */
  const streamRef = useRef<EventSourceLike | null>(null);
  /**
   * 부팅 중 도착한 리셋 요청의 **지연 이행 플래그**.
   *
   * config 확립 전(`applyConfig` 의 embed-config 왕복 중)에 host `resetSession`/`newChat` 이 오면
   * `teardownSession()` 은 `triggerEndpointPath` 를 몰라 저장소를 지울 수 없다. 그렇다고 그냥
   * 무시하면 이전 마운트가 남긴 저장 세션이 복원돼 리셋 요청이 사라진다 — 그래서 의도를 여기
   * 기록해 두고 `applyConfig` 가 `loadSession` **직전**에 소비한다.
   *
   * **계약: 접수된 리셋은 다음 성공하는 부팅이 이행한다. 소비 외에는 아무도 지우지 않는다.**
   *
   * 즉 부팅이 차단(BLOCKED)되거나 config 없이 끝나면 의도는 **그대로 남아** 이후 성공하는 부팅이
   * 이행한다. 그 부팅이 "리셋을 요청한 적 없어" 보여도 같은 host·같은 위젯 인스턴스이고 요청은
   * 실재했으므로, 늦게라도 이행하는 것이 맞다.
   *
   * **"성공하는 부팅" 의 정의에 supersede 가 포함된다**: 더 새 `wc:boot` 에 대체된(superseded) 시도는
   * config 를 적용하지 못하고 물러나므로 **성공한 것이 아니다** → 리셋을 이행하지 않고 플래그를 남긴
   * 채 끝난다. 그래서 겹친 부팅에서는 리셋이 **그 라운드가 아니라 다음 성공 부팅에서** 이행될 수
   * 있다 — 소실이 아니라 이월이다(`bootGenRef` JSDoc, CLE-WEBCHAT-SDK 「postMessage 프로토콜」).
   *
   * **폐기 로직을 다시 넣지 말 것.** "실패한 부팅은 자기 리셋도 폐기한다" 는 직관적이지만 원리적으로
   * 구현할 수 없다. 지금 지워도 되는지는 다른 겹친 시도가 나중에 성공할지에 달렸고 그건 그 시점에 알 수
   * 없다. 어느 형태든 겹친 순서 하나에서 리셋을 잃는다.
   * - 진입 시 일괄 폐기: 앞서 접수된 리셋을 뒤에 들어온 시도가 지운다.
   * - BLOCKED 한정 폐기: 차단된 시도와 성공하는 시도가 섞인 순서에서 지운다.
   * - 부팅 세대 소유권: 먼저 진입했지만 아직 살아 있는 시도의 리셋을 지운다.
   * 폐기가 없으면 그 실패 유형이 존재할 수 없다(설계 결정은 사람). 회귀:
   * `use-widget-eager-start.test.ts` 「겹친 부팅의 결과가 갈릴 때, 차단된 쪽이 살아있는 쪽의 리셋을 지우지 않는다」.
   *
   * **불변식 의존 주의**: 이 플래그는 `triggerEndpointPath` 를 **구분하지 않는다** — 리셋이 접수됐던
   * endpoint 와 나중에 이를 소비하는 부팅의 endpoint 가 같은지 검사하지 않는다. 지금 안전한 이유는
   * 오직 **재전송 호출부가 마운트를 유지한 채 endpoint 를 바꾸지 않기** 때문이다: 유일한 재전송 경로인
   * 관리자 미리보기(`frontend/.../web-chat/live-preview.tsx`)는 endpoint 가 바뀌면 `iframe` 을
   * **리마운트**해 이 ref 를 포함한 훅 상태를 통째로 초기화한다(공개 SDK 의 `boot()` 재호출도 기존
   * 인스턴스를 `shutdown()` 후 새 iframe 을 만든다). 그 전제가 깨지면(리마운트 없는 endpoint 전환을
   * 지원하게 되면) **X 시절 요청이 Y 의 세션을 초기화**할 수 있으니 이 조건도 함께 재검토할 것.
   */
  const pendingResetRef = useRef(false);
  // 종료 1회 가드 — SSE terminal 이벤트와 REST 폴백 terminal 이 같은 종료에 대해 각각 발화해도
  // host `conversationEnded` 를 두 번 보내지 않는다. `resetSessionRefs`(새 대화)에서 해제.
  const endedRef = useRef(false);
  /**
   * seed 가 `"refresh_deferred"` 를 줘서 **스트림 오픈을 미뤄 둔 상태인가**.
   *
   * 토큰이 죽어 있어 SSE 를 열 수 없었지만 세션은 살아 있다 — 주기 갱신이 토큰을 되살리면
   * (`useTokenRefresh` 의 `onRefreshed`) 그때 열어야 한다. 이 플래그가 없으면 갱신이 성공해도
   * 스트림은 영영 닫힌 채로 남는다.
   */
  const deferredStreamRef = useRef(false);
  /**
   * 미뤄 둔 스트림을 여는 함수. 여는 쪽(`useEventStream`)이 이 훅보다 뒤에 만들어져서 ref 로 받는다.
   * 그 훅의 effect 가 매 렌더 채운다.
   */
  const resumeDeferredStreamRef = useRef<((session: SessionRef) => void) | null>(null);

  // per_execution 토큰 자동 갱신 — 타이머·재예약은 `useTokenRefresh` 가 맡는다(CLE-WEBCHAT-SESSION).
  // staleness 는 world 세대의 읽기 전용 view 를 주입해 공유한다(그 훅의 4번째 독립 가드였던 cancelledRef 를 대체).
  const { scheduleRefresh, clearRefreshTimer, refreshSessionToken } = useTokenRefresh({
    sessionRef,
    clientRef,
    configRef,
    worldGenRef: worldGen,
    onRefreshed: (session) => resumeDeferredStreamRef.current?.(session),
  });

  /**
   * 이 마운트의 세션이 **확립됐는가** — 재전송(`wc:boot` 재수신)이 복원을 건너뛸지의 판정.
   *
   * **`streamRef`(연결이 살아있나)이지 `startedRef`(시작했나)가 아니다.** `startedRef` 는 복원
   * **시작** 시점에 서므로, 대체된 시도가 seed 도중 물러나면(스트림을 못 연 채) 그 플래그만 남아
   * **살아있는 시도까지 복원을 건너뛰게** 만든다 → `streaming` 인데 연결이 0개로 고착된다.
   *
   * ⚠ **{@link pendingResetRef} 의 "불변식 의존 주의" 와 같은 전제에 기댄다** — "재전송 호출부는
   * 마운트를 유지한 채 `triggerEndpointPath`/`apiBase` 를 바꾸지 않는다". 살아있는 `streamRef` 가
   * **이번** `wc:boot` 이 지정한 endpoint 의 것이라는 보장은 코드 어디에도 없다(오늘은 유일한
   * 재전송 경로인 관리자 미리보기가 endpoint 를 안 바꿔서 안전할 뿐). 전제가 깨지면 새 endpoint 의
   * 정당한 세션 복원이 **조용히 스킵**된다(옛 스트림이 살아있다는 이유로). 그쪽을 재검토할 땐
   * 반드시 여기도 같이 볼 것 — 한쪽만 고치면 다른 쪽이 남는다.
   */
  const sessionEstablished = useCallback(() => streamRef.current !== null, []);

  const closeStream = useCallback(() => {
    streamRef.current?.close();
    streamRef.current = null;
  }, []);

  /**
   * 세션 리소스 정리 — SSE 닫기 → 갱신 타이머 정리 → 저장 세션 삭제. 순서 의존:
   * closeStream 먼저(sessionRef 무효화 전 SSE 닫기) → 타이머 정리(null 된 sessionRef 쓰기 방지) → clearSession.
   * 종료 이벤트(handleEiaEvent)·newChat 공통 경로. dispatch/ref 초기화는 호출부가 맥락에 맞게 수행.
   */
  const teardownSession = useCallback(() => {
    // **부팅 전 no-op** — config 확립 이전(`applyConfig` 의 embed-config 왕복 중)에는 정리할 세션도
    // 스트림도 타이머도 없다. 그런데 이 시점에 host `resetSession`/`newChat` 이 들어오면 아래
    // `invalidateWorld()` 가 **부팅 중인 `applyConfig` 를 stale 화해 죽인다** → `configRef`/
    // `clientRef`/`setConfig` 가 영영 세팅되지 않고 `expanded` 가 `config===null` 로 고정돼
    // **런처만 뜨고 패널이 영원히 안 열린다**(콘솔 경고도 없는 silent hang). `newChat` 이 뒤이어
    // 부르는 `start()` 도 `if (!cfg || !client) return` 로 no-op 이라 자가 회복 경로가 없다.
    // 세계가 아직 시작도 안 했으면 무효화할 것도 없으므로 조기 return 한다.
    //
    // **단, 메모리와 저장소는 다르다.** in-memory 세션·스트림·타이머는 확실히 비어 있지만
    // `sessionStorage` 에는 **이전 마운트/페이지 로드의 세션이 남아있을 수 있다**. 그냥 return 하면
    // 그 값이 `applyConfig`(`use-boot-config.ts`) 의 `loadSession` 으로 복원돼 **host 가 요청한 "새 대화"가 조용히
    // 무시되고 옛 대화가 부활한다**. 여기선 `cfg` 를 몰라 저장소 키를 지울 수 없으므로
    // 의도만 기록하고, config 가 확립되는 `applyConfig` 가 이행한다.
    //
    // **불변식 의존 주의**: 이 분기가 "부팅 전"을 뜻하는 근거는 `configRef.current` 가 확립 후
    // 다시 null 이 되지 않는다는 것뿐이다(현재 대입 2곳·해제 0곳). 향후 "config 재설정" 류 기능이
    // `configRef.current = null` 을 도입하면 **정상 세션의 teardown 이 조용히 no-op 이 된다** —
    // 그때는 이 조건도 함께 재검토할 것.
    if (!configRef.current) {
      pendingResetRef.current = true;
      return;
    }
    // **world 무효화** — in-flight 비동기(start webhook·seed getStatus·sendCommand interact)의 캡처
    // gen 을 전부 stale 화한다. 종료 이벤트·410·seed-terminal·새 대화·대화 종료가 모두 이 함수를
    // 경유하므로 여기 한 곳이면 충분하다(`worldGenRef` JSDoc §계약).
    invalidateWorld();
    closeStream();
    clearRefreshTimer();
    // 미뤄 둔 스트림 의사도 이 세계와 함께 폐기한다.
    //
    // **이 줄을 지우는 뮤턴트는 생존한다(지워도 위젯 스위트가 전부 초록이다. 실측).** 등가에 가까운
    // 방어선이라 그렇다: 바로 위 `clearRefreshTimer()` 가 타이머를 끊어 teardown 이후 `onRefreshed` 자체가
    // 발화하지 않고, 새 세계가 정상 경로로 스트림을 열면 `openStream` 내부 게이트가 다시 막는다.
    // 즉 **지금의 호출 순서와 자매 가드 두 개에 의존해서만** 무해하다 — 그 중 하나라도 바뀌면
    // 옛 세계의 의사가 새 세계의 갱신으로 이행된다. 관측 가능한 회귀로 고정하지 못했으므로
    // 근거를 여기 남긴다.
    deferredStreamRef.current = false;
    clearSession(configRef.current.triggerEndpointPath);
  }, [configRef, closeStream, clearRefreshTimer, invalidateWorld]);

  /**
   * 대화 종료 확정 — 세션 정리 + `ENDED` 전이 + host 통지를 한 시퀀스로 묶는다.
   *
   * **여러 진입점이 공유한다**: (1) SSE terminal 이벤트(`handleEiaEvent`) (2) `getStatus` 스냅샷이
   * 이미 terminal 인 경우(`seedWaitingFromStatus` — 버퍼 만료 gap 중 종료돼 terminal 이벤트가
   * 유실된 경로) (3) 명령의 `410 Gone`(`sendCommand`) (4) 사용자 종료(`endConversation`)
   * (5) 상태 조회의 `404` 와 `401` 복구 거부(`useStatusSeed`).
   * 각 곳에 3줄을 복제해 두면 호출부별 처리 불일치가 컴파일·테스트로 드러나지 않으므로 헬퍼로
   * 강제한다.
   *
   * **중복 발사 방지**: `endedRef` 로 최초 1회만 수행한다 — SSE terminal 과 REST 폴백 terminal 이
   * 버퍼 gap 타이밍에 따라 같은 종료에 대해 각각 발화할 수 있어, host `conversationEnded` 가
   * 두 번 나가는 것을 막는다.
   *
   * @returns 이번 호출이 실제로 종료를 수행했으면 `true`, 이미 종료된 상태라 skip 했으면 `false`.
   */
  const finalizeEnded = useCallback(
    (reason: string): boolean => {
      if (endedRef.current) return false;
      endedRef.current = true;
      teardownSession();
      dispatch({ type: "ENDED", reason });
      sendHostEvent("conversationEnded", { reason });
      return true;
    },
    [teardownSession, dispatch, sendHostEvent],
  );

  return {
    streamRef,
    pendingResetRef,
    endedRef,
    deferredStreamRef,
    resumeDeferredStreamRef,
    scheduleRefresh,
    refreshSessionToken,
    sessionEstablished,
    closeStream,
    teardownSession,
    finalizeEnded,
  };
}

/** 다른 세션 훅이 받는 정리 함수와 공유 ref. */
export type SessionTeardown = ReturnType<typeof useSessionTeardown>;
