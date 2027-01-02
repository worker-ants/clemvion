"use client";

import { useCallback, useEffect } from "react";
import type { AiMessageEvent, ExecutionMessageEvent, InputTakenEvent, WaitingForInputEvent } from "@/lib/eia-types";
import { parseAiMessage, parseMessage, parseWaitingForInput, serverTime } from "@/lib/eia-events";
import { threadPosition, threadToMessages } from "@/lib/conversation";
import { TERMINAL_EVENTS, sseErrorDetail, type SeedTailDecision, type SessionRef, type StreamClaim } from "./eia-session-helpers";
import type { SessionCore } from "./use-session-core";
import type { SessionTeardown } from "./use-session-teardown";
import type { StatusSeed } from "./use-status-seed";

/** SSE 를 열고 받은 이벤트를 화면과 host 에 반영한다. 닫는 일은 `useSessionTeardown` 에 있다. */
export function useEventStream(core: SessionCore, teardown: SessionTeardown, statusSeed: StatusSeed) {
  const { dispatch, sendHostEvent, clientRef, sessionRef } = core;
  const { streamRef, deferredStreamRef, resumeDeferredStreamRef, scheduleRefresh, closeStream, finalizeEnded } = teardown;
  const { resyncSurfaceFromStatus } = statusSeed;

  const handleEiaEvent = useCallback(
    (name: string, data: unknown) => {
      if (name === "execution.waiting_for_input") {
        // SSE wire 형태 매핑 — nodeId=waitingNodeId 등 (eia-events). submit_message 가 이 nodeId 를 보낸다.
        const { type, config, nodeId, conversationThread, at } = parseWaitingForInput(
          data as WaitingForInputEvent,
        );
        dispatch({
          type: "WAITING",
          interaction: { type, config, nodeId },
          threadMessages: threadToMessages(conversationThread),
          threadPosition: threadPosition(conversationThread),
          at,
        });
      } else if (name === "execution.ai_message") {
        // SSE wire 형태 매핑 — text=ev.message(not text 필드), presentations 빈 배열은 undefined (eia-events.parseAiMessage).
        const { text, presentations, nodeId, at } = parseAiMessage(data as AiMessageEvent);
        // 텍스트 또는 presentation 중 하나라도 있으면 메시지로 추가(presentation-only 도 렌더).
        if (text || presentations) {
          dispatch({ type: "AI_MESSAGE", text, presentations, nodeId, at });
          if (text) sendHostEvent("message", { role: "assistant", text });
        }
      } else if (name === "execution.message") {
        // 표시-전용 presentation 노드(carousel/table/chart/template)가 버튼 없이 자동 진행 완료 → 글 없는
        // presentation 말풍선. 대화 스레드에 없는 메시지라 AI_MESSAGE 와 나눠 보낸다(자리는 리듀서가 시각으로 정한다).
        const { presentations, nodeId, at } = parseMessage(data as ExecutionMessageEvent);
        if (presentations) dispatch({ type: "DISPLAY_MESSAGE", presentations, nodeId, at });
      } else if (name === "execution.user_message" || name === "execution.resumed") {
        // 앞의 입력 대기가 끝났다. 새로고침 뒤 재전송된 지난 대기가 입력창을 열어 두지 않게 닫는다.
        // `user_message` 에 실린 글은 보낸 메시지가 접수됐는지 가리는 데 쓴다(REQ-WCWIDGET-054).
        const taken = data as InputTakenEvent | undefined;
        dispatch({ type: "INPUT_TAKEN", text: taken?.message, at: serverTime(taken?.timestamp) });
      } else if (name === "execution.replay_unavailable") {
        // EIA 5분 버퍼 만료 — `seq > Last-Event-Id` 누락분 재전송 불가라는 서버 신호(EIA §5.2·NF-03).
        // CLE-WEBCHAT-WIDGET-STATE: getStatus snapshot(현재 conversationThread, EIA §5.3)으로 폴백해
        // 재동기화한다. 신호 자체는 종료가 아니므로 **기본적으로 스트림·세션은 유지**되고 이후
        // 이벤트도 정상 처리된다. **단 스냅샷이 이미 terminal 이면** — gap 안에 종료돼 terminal
        // 이벤트까지 유실된 경우 — `seedWaitingFromStatus` 가 `finalizeEnded` 로 종료를 확정한다.
        const client = clientRef.current;
        const session = sessionRef.current;
        // `resyncSurfaceFromStatus` 는 `allowWhileStreaming: true` 로 seed 한다 — 이 폴백은 **자기 스트림이 열린 채** 표면을 재동기화한다.
        // seed 의 기본 가드(`sessionEstablished()` 면 WAITING 스킵)를 그대로 두면 여기선 항상 스킵돼
        // 재동기화가 no-op 이 된다. 복원/start 경로의 "다른 시도가 스트림을 가로챘나" 와 달리, 여기
        // 스트림 열림은 "내가 다시 그려야 함" 을 뜻하므로 opt-in 으로 통과시킨다.
        if (client && session) void resyncSurfaceFromStatus(client, session);
        // `as readonly string[]`: TERMINAL_EVENTS 는 `as const` 리터럴 튜플이라 .includes 가 인자를
        // 리터럴 union 으로 좁혀 임의 string 인 `name` 을 거부한다 — 비교용으로 string[] 로 넓힌다.
      } else if ((TERMINAL_EVENTS as readonly string[]).includes(name)) {
        // 종료 이벤트 → 스트림·갱신 타이머·저장 세션 정리 후 ENDED 전이.
        finalizeEnded(name);
      }
    },
    [clientRef, sessionRef, dispatch, sendHostEvent, finalizeEnded, resyncSurfaceFromStatus],
  );

  /**
   * SSE 를 연다. **이미 열려 있으면 아무것도 하지 않고 `"already_owned"`** 를 돌려준다.
   *
   * 게이트가 여기 **안**에 있는 것이 요점이다. 호출부마다 `if (sessionEstablished()) return;` 를 두면
   * 세 번째 seed→openStream 경로가 생길 때 그 가드를 빠뜨리기 쉽다. 게이트를 여기 두면 모든 경로가 지난다.
   *
   * 왜 게이트가 필요한가: `await seedWaitingFromStatus` 와 이 호출 사이에 microtask 경계가 있어,
   * 겹친 두 seed 가 같은 flush 에서 resolve 하면 **둘 다 seed 시점엔 스트림 미열림을 보고 통과**한
   * 뒤 각자 여기로 온다. 아래 `closeStream()` 이 앞의 EventSource 를 끊고 새로 열므로, 막지 않으면
   * 먼저 연 쪽의 스트림이 조용히 교체된다. **SSE 는 하나만 소유한다.**
   *
   * `"no_client"` 가 중단이 아닌 것은 의도다. 아무도 스트림을 가져가지 않았으므로 호출부는
   * `scheduleRefresh()` 까지 계속 진행한다.
   *
   * @param session - 스트림을 열 대상 세션(endpoint·token 보유).
   * @param lastEventId - SSE `Last-Event-Id`. 복원·재연결은 `"0"` 을 넘겨 버퍼 replay 를 받는다.
   * @returns `StreamClaim` — **`"already_owned"` 만 중단**이고 나머지는 진행이다. `void` 였다면
   *   호출부가 다시 `sessionEstablished()` 를 물어야 하고, 그게 곧 복제의 재도입이다.
   */
  const openStream = useCallback(
    (session: SessionRef, lastEventId?: string | number): StreamClaim => {
      const client = clientRef.current;
      if (!client) return "no_client";
      // 이미 누군가 소유 중이면 넘겨받지 않는다. 이 한 줄이 두 호출부의 복제를 대체한다.
      if (streamRef.current !== null) return "already_owned";
      closeStream();
      streamRef.current = client.openStream(
        session.endpoints,
        session.token,
        {
          onEvent: handleEiaEvent,
          // SSE 연결 오류 가시화 — EventSource 는 자동 재연결하므로 흐름은 유지하되, CORS/네트워크 차단을
          // 조용히 삼키지 않도록 console.warn 으로 진단 신호를 남긴다(특히 /api/external/* CORS 미허용 시).
          // **원본 이벤트를 넘기지 않는다.** `EventSource` 의 error 이벤트는 `e.target.url` 로
          // **토큰이 실린 스트림 URL** 을 들고 있어, 객체째 찍으면 문자열 redaction 이 닿지 않는
          // 경로로 토큰이 콘솔에 남는다.
          onError: (e) =>
            console.warn(
              "[widget] SSE stream error — /api/external/* CORS(WEB_CHAT_WIDGET_ORIGINS)·네트워크 확인:",
              sseErrorDetail(e),
            ),
        },
        lastEventId,
      );
      return "opened";
    },
    [clientRef, streamRef, closeStream, handleEiaEvent],
  );

  /**
   * 상태 조회 시드 뒤의 꼬리. 시작과 복원이 함께 쓴다. `decision` 은 `decideAfterSeed` 가 정한다.
   *
   * `"defer"` 면 스트림은 열지 않고 갱신 예약만 건다. 갱신이 성공하면 `resumeDeferredStreamRef` 가 연다. 플래그를
   * 세우지 않으면 토큰이 살아나도 스트림이 열리지 않아 스피너에 고착된다.
   *
   * 스트림 게이트는 `openStream` 안에 있다. 겹친 두 seed 가 같은 flush 에서 resolve 하면 먼저 온 쪽만 소유하고, 못 연
   * 쪽은 갱신 예약도 건너뛴다. **부정 비교**라 fail-closed 다. `=== "already_owned"` 로 쓰면 "중단이어야 하는" 갈래가
   * 늘 때 그 값이 "진행" 으로 취급된다.
   *
   * @param session - `sessionRef.current` 의 값. seed 앞에서 캡처한 세션을 넘기지 않는다(근거는 `seedWaitingFromStatus` 의
   *   `@returns`).
   */
  const followSeed = useCallback(
    (session: SessionRef, decision: Exclude<SeedTailDecision, "abort">) => {
      deferredStreamRef.current = decision === "defer";
      if (decision === "open") {
        const claim = openStream(session, "0");
        if (claim !== "opened" && claim !== "no_client") return;
      }
      scheduleRefresh(); // 토큰 자동 갱신 예약(CLE-WEBCHAT-SESSION).
    },
    [deferredStreamRef, openStream, scheduleRefresh],
  );

  /**
   * 미뤄 둔 스트림 재개 — `useTokenRefresh` 가 토큰을 되살렸을 때 불린다.
   *
   * 표면 시드를 다시 하지 않는 것은 `recoverFromExpiredToken` 성공 경로와 같은 이유다:
   * `lastEventId="0"` replay 가 `waiting_for_input` 을 다시 준다.
   */
  useEffect(() => {
    resumeDeferredStreamRef.current = (session) => {
      // 정상 경로의 갱신 — 열 스트림이 없다.
      // **이 줄을 지우는 뮤턴트도 생존한다(지워도 위젯 스위트가 전부 초록이다. 실측).** `false` 인 시점은
      // 항상 정상 경로가 이미 스트림을 연 뒤라 `openStream` 내부의 `"already_owned"` 게이트가 재호출을 흡수하기
      // 때문이다. `teardownSession` 의 플래그 해제와 같은 뿌리다.
      if (!deferredStreamRef.current) return;
      // 그 사이 다른 시도가 스트림을 열었으면 `openStream` **내부 게이트**가 `"already_owned"` 로
      // 막는다. 여기서 `sessionEstablished()` 를 또 물으면 그 게이트를 호출부로 다시 복제하게 된다.
      //
      // **의사를 지우는 것은 스트림을 실제로 연 뒤다.** 낙관적으로 먼저 지우면 `openStream` 이
      // 동기 throw 할 때(손상된 `endpoints.stream`/`apiBase` 조합에 `new URL` 이 던진다) 그
      // 의사가 **영구히 사라져**, 이후 갱신이 아무리 성공해도 스트림을 다시 열지 않는다 —
      // 토큰만 최신이고 화면은 영영 스피너인 조용한 실패다.
      openStream(session, "0");
      deferredStreamRef.current = false;
    };
  });

  return {
    followSeed,
  };
}

/** 시작과 복원이 받는 스트림 함수. */
export type EventStream = ReturnType<typeof useEventStream>;
