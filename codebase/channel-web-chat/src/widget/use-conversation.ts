"use client";

import { useCallback, useRef } from "react";
import { identityInvalidReason, isIdentityInvalidError, isStartUnavailableError } from "@/lib/eia-client";
import type { HookStartResponse, InteractCommand } from "@/lib/eia-types";
import { saveSession } from "@/lib/session-store";
import type { BlockedReason, PendingInteraction, WidgetPhase } from "@/lib/widget-state";
import {
  bootUserId,
  cancelBestEffort,
  decideAfterSeed,
  errMessage,
  redactedMessage,
  type SessionRef,
} from "./eia-session-helpers";
import type { BootMessage } from "./host-bridge";
import type { EventStream } from "./use-event-stream";
import type { SessionCore } from "./use-session-core";
import type { SessionGenerations } from "./use-session-generations";
import type { SessionTeardown } from "./use-session-teardown";
import type { StatusSeed } from "./use-status-seed";

interface ConversationDeps {
  core: SessionCore;
  generations: SessionGenerations;
  teardown: SessionTeardown;
  statusSeed: StatusSeed;
  stream: EventStream;
  /** 보류 메시지 큐를 비운다(`useSessionCommands`). */
  clearQueue: () => void;
  phase: WidgetPhase;
  pending: PendingInteraction | null;
}

/**
 * 대화 하나의 시작과 끝. 새 실행을 시작하고, 새 대화 · 사용자 종료 · 회원 변경으로 지금 대화를 내려놓는다.
 * 고객 식별 차단과 대화의 회원 키도 이 훅이 소유한다. 저장 세션을 복원하는 순서는 `useBootConfig` 에 있다.
 */
export function useConversation({
  core,
  generations,
  teardown,
  statusSeed,
  stream,
  clearQueue,
  phase,
  pending,
}: ConversationDeps) {
  const { dispatch, sendHostEvent, clientRef, sessionRef, configRef } = core;
  const { beginWorld, isStale } = generations;
  const { endedRef, teardownSession, finalizeEnded } = teardown;
  const { seedWaitingFromStatus } = statusSeed;
  const { followSeed } = stream;
  // eager 시작 가드(§R6) — 패널 open 시 execution 을 1회만 시작. 재open·중복 open 에서 재시작 방지.
  // 세션 복원/새 대화 시 재설정. true = 이미 시작(또는 진행 중).
  const startedRef = useRef(false);
  /**
   * 이 iframe 안 대화(시작 중 · 확립 · 복원)의 회원 키. `undefined` 면 대화가 없다. `null` 은 익명 대화다.
   * `wc:boot` 재전송의 `userId` 와 비교해 회원이 바뀌었는지 판단한다(REQ-WCIDENT-030 · 031).
   *
   * **이 iframe 에서는 이 값이 정본이다.** 저장 세션의 `userId`(`PersistedSession`)는 다음 iframe 에 넘기는
   * 사본이고 시작 응답 뒤에야 생긴다. 그래서 시작 중(booting)의 회원은 이 ref 로만 안다.
   * 세우는 자리는 둘이다. `start` 는 부팅 설정에서 한 번 구한 값을 여기와 저장 세션에 함께 쓴다. `adoptRestoredSession` 은
   * 저장 세션의 값을 여기로 옮긴다. 지우는 자리는 `resetSessionRefs` 하나다.
   */
  const conversationUserIdRef = useRef<string | null | undefined>(undefined);
  /**
   * 고객 식별 때문에 막혔는가(`identity_required` · `identity_invalid`). 한 번 서면 이 iframe 에서는 풀리지 않는다.
   * 호스트는 `shutdown` 뒤 다시 `boot` 한다. SDK 는 그때 새 iframe 을 만든다(CLE-WEBCHAT-IDENTITY 「부팅과 차단」).
   * 막힌 뒤 남은 옛 설정(이전 회원의 서명)으로 다시 시작하지 않도록 `start` · `newChat` · 부팅이 모두 이 값을 먼저 본다.
   * 리듀서 phase 를 보지 않는 것은 비동기 콜백이 렌더를 기다리지 않기 때문이다.
   *
   * 진입점은 `start`(시작 전) · `newChat` · `applyConfig`(조회 전과 조회 뒤 두 곳)이다. 새 시작 경로를 더하면 여기에도 둔다.
   * 차단 뒤 재진입이 막히는지는 `use-widget-identity.test.ts` 「차단 뒤 재진입과 부팅 경합」이 고정한다.
   *
   * origin 차단(`origin_not_allowed`)은 이 플래그를 세우지 않는다. 관리자 미리보기는 allowlist 를 고친 뒤
   * `wc:boot` 을 다시 보내고 그 재전송이 부팅을 다시 판정한다(`use-widget-eager-start.test.ts` 「allowlist 를 고쳐 재전송」).
   */
  const identityBlockedRef = useRef(false);

  /** 지금 대화의 회원 키. 값의 뜻은 `conversationUserIdRef` JSDoc 에 있다. */
  const conversationUserId = useCallback(() => conversationUserIdRef.current, []);
  /** 고객 식별 때문에 막혔는가. 렌더를 기다리지 않는 지금 값이다. */
  const isIdentityBlocked = useCallback(() => identityBlockedRef.current, []);

  /**
   * 저장 세션을 이 iframe 의 대화로 삼는다. 시작한 것으로 적어 패널을 열 때 새 실행을 시작하지 않게 하고(§R6),
   * 회원 키를 옮겨 다음 `wc:boot` 이 회원을 비교할 수 있게 한다.
   */
  const adoptRestoredSession = useCallback(
    (saved: SessionRef) => {
      sessionRef.current = saved;
      startedRef.current = true;
      conversationUserIdRef.current = saved.userId;
    },
    [sessionRef],
  );

  /** 고객 식별 차단 — 이 iframe 에서 다시 시작하지 않게 플래그를 세우고 `blocked` 로 바꾼다. */
  const blockForIdentity = useCallback(
    (reason: Extract<BlockedReason, "identity_required" | "identity_invalid">) => {
      identityBlockedRef.current = true;
      dispatch({ type: "BLOCKED", reason });
    },
    [dispatch],
  );

  const persist = useCallback((cfg: BootMessage, res: HookStartResponse, userId: string | null) => {
    if (!res.interaction) return null;
    const session: SessionRef = {
      executionId: res.executionId,
      token: res.interaction.token,
      expiresAt: res.interaction.expiresAt,
      endpoints: res.interaction.endpoints,
      // 이 세션이 **발급된** apiBase 를 함께 묶는다. 복원 시 현재 apiBase 와 대조해
      // 불일치면 폐기된다 — 재전송이 apiBase 를 바꿨을 때 옛 토큰이 새 origin 으로
      // 전송되는 것을 막는 유일한 지점이다(`session-store.ts` 참고).
      apiBase: cfg.apiBase,
      // 시작 요청에 실은 회원 키. 재로드 · 재전송 때 부팅 설정의 회원과 비교한다(REQ-WCIDENT-029 · REQ-WCSESS-015).
      userId,
    };
    sessionRef.current = session;
    saveSession(cfg.triggerEndpointPath, session);
    return session;
  }, [sessionRef]);

  /**
   * 워크플로우 시작 — 패널 open 시(eager, §R6). firstMessage 미동봉(profile 만).
   * 1회만 실행(startedRef 가드) — 재open·중복 호출 시 no-op. 첫 노드가 AI/캐러셀/폼 무엇이든
   * 첫 `waiting_for_input` 으로 표면을 렌더한다. 첫 사용자 텍스트는 일반 submit_message 로 보낸다.
   *
   * 구조 주의: `startedRef.current = true` 는 첫 await 이전에 세팅된다. 향후 start() 내부에
   * 추가 async 코드를 삽입할 때도 이 플래그를 첫 await 이전에 유지해야 중복 실행 경쟁 조건이 방지된다.
   *
   * 본문은 `{ profile, identity }` 다. `identity` 는 부팅 설정의 마지막 값이고 있을 때만 싣는다(REQ-WCIDENT-028).
   * `401 WEBCHAT_IDENTITY_INVALID` 면 오류로 끝내지 않고 `blocked` 로 바꾼다(REQ-WCIDENT-034).
   */
  const start = useCallback(async () => {
    if (identityBlockedRef.current) return;
    const cfg = configRef.current;
    const client = clientRef.current;
    if (!cfg || !client) return;
    if (startedRef.current || sessionRef.current) return; // 이미 시작/복원됨 → 중복 시작 방지.
    startedRef.current = true;
    // 시작 응답 전(booting)에 회원이 바뀌는 것도 알아야 하므로 저장 세션보다 먼저 여기서 회원 키를 둔다.
    const userId = bootUserId(cfg.identity);
    conversationUserIdRef.current = userId;
    // 이 start 의 세대 캡처 — await 사이에 세계가 바뀌면(teardown·언마운트) gen 이 달라져 무효화된다.
    // `beginWorld()` 인 이유: start 는 세계를 **교체**하므로(옛 execution 을 새것으로) 진행 중인 다른 비동기도
    // 함께 무효화해야 한다. 그 뒤 자기 gen 을 캡처한다.
    const gen = beginWorld();
    dispatch({ type: "START" });
    try {
      const res = await client.startConversation(cfg.triggerEndpointPath, {
        profile: cfg.profile,
        ...(cfg.identity ? { identity: cfg.identity } : {}),
      });
      // webhook POST 왕복 중 종료/새 대화로 이 start 가 대체됐으면 여기서 중단 —
      // 옛 execution 을 persist/openStream 으로 되살리지 않는다(booting-중-종료 race).
      if (isStale(gen)) return;
      dispatch({ type: "BOOTED", executionId: res.executionId });
      sendHostEvent("conversationStarted", { executionId: res.executionId });
      const session = persist(cfg, res, userId);
      if (session) {
        // race(§R6) 보정 — 첫 waiting 이벤트가 SSE 구독 전 emit 되어도:
        // (1) getStatus 로 현재 표면을 시드하고, (2) openStream 을 lastEventId="0" 으로 열어
        // buffer 의 누락 이벤트(seq≥1)를 replay 받는다.
        // seed 는 스트림 미열림 시에만 WAITING 을 그린다(`sessionEstablished()` 가드). 그 사이 재전송이
        // 이 세션을 넘겨받아 스트림을 열었으면 `"stale"` 로 멈춰 되감기 · 이중 스트림을 막는다.
        const outcome = await seedWaitingFromStatus(client, session);
        const decision = decideAfterSeed(outcome);
        if (decision === "abort") return;
        // **위 판정과 중복이 아니다.** 대개는 `"ended"` 도 `teardownSession()` 이 gen 을 올려 이 검사가
        // 잡는다. 그런데 이미 종료된 상태(`endedRef=true`)에서는 `finalizeEnded` 가 1회 가드로 조기 return 해
        // gen 을 올리지 않는다. 두 검사는 축이 다르다. outcome 은 "무엇이 일어났나", gen 은 "세계가 바뀌었나".
        if (isStale(gen)) return;
        // **`sessionRef.current` 를 쓴다. 캡처해 둔 `session` 이 아니다**(근거는 `seedWaitingFromStatus` 의 `@returns`).
        const live = sessionRef.current;
        if (!live) return;
        // **이 호출부에서는 `live` 와 `session` 이 갈리지 않는다(백엔드 계약 기준, CLE-T-HJVW4A).**
        // 둘이 갈리려면 seed 의 `401` 복구가 refresh 에 성공해야 한다.
        // `session` 은 방금 발급된 토큰이고 수명은 1시간이다(backend `IEXT_DEFAULT_TTL_SEC`).
        // 서버는 만료까지 30분 넘게 남은 토큰의 refresh 를 `400 TOKEN_REFRESH_NOT_IN_WINDOW` 로 거절한다
        // (backend `interaction-token.service.ts` `refreshPerExecution`).
        // 클라이언트는 그 `400` 을 비종료 실패로 보고 `"refresh_deferred"` 로 가서 이 줄에 오지 않는다.
        // 상태 조회와 refresh 는 같은 `InteractionGuard` 를 지나서 첫 `401` 의 원인이 refresh 도 막는다.
        // 그래서 아래 인자를 `session` 으로 되돌린 뮤턴트가 스위트에서 살아남는 것은 정상이다.
        // 서버를 모킹해 refresh 를 성공시키면 그 뮤턴트는 RED 다(실측).
        // 그래도 `live` 를 쓰는 것은 토큰 수명이나 갱신 창이 바뀌면 이 경로가 열리기 때문이다.
        followSeed(live, decision);
      }
    } catch (e) {
      // 이 start 가 teardown(새 대화/종료)으로 대체됐으면 옛 실패로 최신 상태를 덮지 않는다 —
      // try 블록의 두 gen 검사(BOOTED 직전·openStream 직전)와 대칭. 미검사 시 stale 실패가
      // startedRef 를 재개방(중복 execution)하거나 진행 중 새 대화 phase 를 옛 에러로 덮을 수 있다.
      if (isStale(gen)) return;
      // 고객 식별 거부는 다시 시도해도 같은 서명이라 또 거부된다. `startedRef` 를 풀지 않고 막는다.
      // 서명은 로그에 남기지 않는다. 사유 코드만 남긴다.
      if (isIdentityInvalidError(e)) {
        console.warn("[widget] 고객 식별 검증에 실패해 위젯을 막습니다:", identityInvalidReason(e));
        blockForIdentity("identity_invalid");
        return;
      }
      startedRef.current = false; // 실패 → 재시도(재open/새 대화) 허용.
      dispatch({ type: "ERROR", message: errMessage(e), unavailable: isStartUnavailableError(e) });
    }
  }, [
    clientRef,
    configRef,
    sessionRef,
    dispatch,
    sendHostEvent,
    followSeed,
    persist,
    seedWaitingFromStatus,
    isStale,
    beginWorld,
    blockForIdentity,
  ]);

  /**
   * 세션 ref·큐·타이머·SSE·저장세션 공통 정리 — newChat·endConversation 공용.
   * 순서 의존은 teardownSession 내부: closeStream → 타이머 정리 → clearSession(+ world 무효화).
   * 이후 sessionRef null → startedRef false(start 재진입 허용) → 큐 비움(이전 대화 텍스트 누수 차단, I1).
   * dispatch/start 등 맥락별 후속은 호출부가 수행한다.
   */
  const resetSessionRefs = useCallback(() => {
    teardownSession();
    sessionRef.current = null;
    startedRef.current = false;
    conversationUserIdRef.current = undefined;
    endedRef.current = false; // 새 대화는 다시 종료될 수 있다 — finalizeEnded 1회 가드 해제.
    clearQueue();
  }, [endedRef, sessionRef, teardownSession, clearQueue]);

  /**
   * 회원이 바뀌어 이 iframe 의 대화를 버린다(REQ-WCIDENT-030, CLE-WEBCHAT-IDENTITY 「회원이 바뀔 때」).
   *
   * 확립된 대화(시작 응답을 받아 토큰이 있다)면 이전 실행에 best-effort `cancel` 을 보낸다. 시작 응답 전
   * (booting)이면 토큰이 없어 보낼 수 없다. 그 실행은 world 무효화로 응답이 버려지고 서버 유휴 정리가 거둔다.
   * 이미 끝난 대화(`endedRef`)는 보낼 실행이 없다. 정리 순서는 `newChat` 의 B-1 과 같다. 대상 세션과 클라이언트를
   * 정리 전에 잡아 두고, `cancel` 실패는 로컬 정리를 되돌리지 않는다.
   *
   * 화면은 `IDENTITY_CHANGED` 로 비운다. 패널을 열고 닫는 것과 새로 시작하는 것은 호출부가 정한다.
   */
  const abandonConversation = useCallback(() => {
    const prevSession = endedRef.current ? null : sessionRef.current;
    const client = clientRef.current;
    resetSessionRefs();
    dispatch({ type: "IDENTITY_CHANGED" });
    if (prevSession && client) cancelBestEffort(client, prevSession, "identity_changed");
  }, [clientRef, endedRef, sessionRef, dispatch, resetSessionRefs]);

  /**
   * 새 대화(§R9) — 기존 세션/스트림 정리 후 새 execution 을 eager 시작(§R6).
   *
   * **A. single-flight coalesce**: `booting`(webhook POST in-flight·세션 미확립) 중 호출(주로 host
   * `resetSession`)은 in-flight `start()` 에 **흡수**한다 — **조기 `return` 이 `resetSessionRefs()` 호출을
   * 건너뜀**으로써, 그것이 `startedRef` 가드를 재개방해 2번째 `start()`/POST 를 발사하는 것을 막는다(중복
   * webhook·첫 노드 부작용 2회 제거). booting 은 대화 미확립이라 흡수된 booting 세션이 곧 새 세션이다. 단
   * "새 대화" 의도상 **이전 대기 큐만은 비운다**(`clearQueue`) — 흡수 세션의 첫 `awaiting_user_message`
   * 로 직전 텍스트가 누수되는 것을 차단한다(I1 불변식 유지). 판정 = `startedRef.current && !sessionRef.current`
   * (start 시작·persist 전 — refs 라 stale closure 무관; 현재 `WidgetPhase==='booting'` 과 동치이며
   * R9-A 테스트가 booting phase 를 고정 검증한다 — phase 전이 추가/변경 시 이 동치를 재확인).
   *
   * **B-1. 확립 세션발 cancel**: 확립 세션(streaming/awaiting — `sessionRef.current` 존재)발이면 새 start
   * 전에 이전 execution 을 **best-effort 범용 `cancel`**(폐기이므로 graceful `end_conversation` 아님)로
   * 종료해 서버 orphan 을 근원 제거한다. session/client 는 resetSessionRefs(SSE 선차단·gen 증가·session
   * null) **이전에 캡처**하고, cancel 은 optimistic — 실패해도 로컬 재시작을 되돌리지 않는다(§R9-B-1).
   */
  const newChat = useCallback(() => {
    // 고객 식별로 막힌 위젯은 새 대화도 시작하지 않는다(`identityBlockedRef` JSDoc).
    if (identityBlockedRef.current) return;
    // A. booting 중 = coalesce(in-flight start 에 흡수). resetSessionRefs 는 건너뛰되(start 가드 재개방·
    //    in-flight 세션 파괴 방지), 이전 대기 큐는 비워 흡수 세션 텍스트 누수를 차단(I1).
    if (startedRef.current && !sessionRef.current) {
      clearQueue();
      return;
    }
    // B-1. 확립 세션발이면 이전 execution 을 best-effort cancel — 정리 이전에 대상 세션/클라이언트 캡처.
    const prevSession = sessionRef.current;
    const client = clientRef.current;
    resetSessionRefs();
    dispatch({ type: "NEW_CHAT" });
    if (prevSession && client) cancelBestEffort(client, prevSession, "user_new_chat");
    void start();
  }, [clientRef, sessionRef, dispatch, resetSessionRefs, start, clearQueue]);

  /**
   * 대화 종료(§3.1) — 헤더 "대화 종료" 컨트롤. UI 상 대화가 확립된(streaming/awaiting) 뒤에만 노출되므로
   * 호출 시 세션·토큰이 존재한다(§2 헤더 게이팅). 대기 중 AI 대화(`awaiting_user_message` + `ai_conversation`,
   * **waiting nodeId 확정 시**)면 graceful `end_conversation`(워크플로우가 이어서 완료), 그 외(응답 대기
   * streaming, `buttons`/`form` 대기, 또는 ai_conversation 이라도 nodeId 미확정)면 범용 `cancel` 로 종료한다.
   *
   * **종료 순서**: SSE 를 **먼저** 닫고(resetSessionRefs) optimistic `[ended]` 로 전이한 뒤 종료 명령을
   * best-effort 로 발사한다 — 명령이 유발하는 terminal SSE 이벤트가 handleEiaEvent 로 **중복 종료
   * (conversationEnded 2회 발사)** 를 일으키지 않도록 스트림을 선차단한다. 명령 성패와 무관하게 로컬은
   * 이미 종료 상태이며(토큰은 종료 시 invalidate) 명령 실패(410/네트워크)는 진단만 남긴다. 이미
   * `[ended]`(예: SSE terminal 선도달) 면 no-op. (session 부재 방어: 프로그램적으로 booting 중 호출돼
   * 세션이 아직 없으면 명령을 건너뛰고 로컬만 종료 — TTL 정리.)
   */
  const endConversation = useCallback(async () => {
    // 이미 종료됨 → 중복 dispatch/sendEvent 방지. **`endedRef` 를 먼저 본다** — 아래
    // `resetSessionRefs()` 가 `endedRef` 를 false 로 되돌리므로, 그 뒤의 `finalizeEnded` 1회 가드는
    // 이 경로에서 무력하다. `phase` 는 React 배치로 커밋이 지연될 수 있어(SSE terminal 직후
    // stale 클로저 클릭) ref 가 더 즉각적인 진실이다.
    if (endedRef.current || phase === "ended") return;
    const reason = "user_ended";
    // 명령 라우팅·대상 정보는 정리 이전 상태/세션으로 확정.
    const session = sessionRef.current;
    const client = clientRef.current;
    const graceful = phase === "awaiting_user_message" && pending?.type === "ai_conversation" && !!pending?.nodeId;
    const command: InteractCommand = graceful
      ? { command: "end_conversation", nodeId: pending?.nodeId, reason }
      : { command: "cancel", reason };
    // SSE 선차단 + optimistic 종료(중복 종료 이벤트 경합 제거).
    // `finalizeEnded` 경유 — 종료 시퀀스(dispatch+host 통지)와 `endedRef` 1회 가드를 SSE terminal·
    // REST 폴백 terminal·410 경로와 공유한다. 직접 dispatch 하면 `resetSessionRefs()` 가 방금
    // `endedRef` 를 false 로 되돌린 상태로 남아, `phase==="ended"` 인데 `endedRef===false` 인
    // 불변식 불일치가 생긴다.
    resetSessionRefs();
    finalizeEnded(reason);
    // best-effort 백엔드 종료 — 실패해도 로컬은 이미 종료.
    if (session && client) {
      try {
        await client.interact(session.endpoints, session.token, command);
      } catch (e) {
        console.warn("[widget] endConversation 명령 실패(로컬 종료 진행):", redactedMessage(e));
      }
    }
  }, [clientRef, endedRef, sessionRef, phase, pending, resetSessionRefs, finalizeEnded]);

  return {
    conversationUserId,
    isIdentityBlocked,
    adoptRestoredSession,
    blockForIdentity,
    start,
    resetSessionRefs,
    abandonConversation,
    newChat,
    endConversation,
  };
}

/** 부팅이 받는 대화 함수. */
export type Conversation = ReturnType<typeof useConversation>;
