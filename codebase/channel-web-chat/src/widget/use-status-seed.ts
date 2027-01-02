"use client";

import { useCallback, useRef } from "react";
import { EiaError, isTerminalAuthError, type EiaClient } from "@/lib/eia-client";
import { parseWaitingForInput } from "@/lib/eia-events";
import { threadPosition, threadToMessages } from "@/lib/conversation";
import {
  TERMINAL_EVENTS,
  redactedMessage,
  type SeedOptions,
  type SeedOutcome,
  type SessionRef,
} from "./eia-session-helpers";
import type { SessionCore } from "./use-session-core";
import type { SessionGenerations } from "./use-session-generations";
import type { SessionTeardown } from "./use-session-teardown";

/**
 * 상태 조회(`getStatus`)로 화면을 맞춘다. 시작 · 복원 직후의 시드와 열린 스트림의 재동기화가 함께 쓰고, 조회나 명령이
 * `401` 을 받았을 때의 토큰 복구도 여기에 있다.
 */
export function useStatusSeed(core: SessionCore, generations: SessionGenerations, teardown: SessionTeardown) {
  const { dispatch, sessionRef } = core;
  const { worldGen, isStale } = generations;
  const { refreshSessionToken, sessionEstablished, finalizeEnded } = teardown;
  /**
   * 보낸 명령의 순번. `sendCommand` 가 명령을 보낼 때마다 1 올린다. 재동기화(`resyncSurfaceFromStatus`)는
   * 상태 조회를 시작할 때 이 값을 적어 두고, 응답이 왔을 때 값이 바뀌었으면 그 스냅샷으로 대기 표면을
   * 그리지 않는다(CLE-T-GYRSVK).
   */
  const commandSeqRef = useRef(0);

  /**
   * `401` 낙관적 refresh 1회 — CLE-WEBCHAT-SESSION-RESTORE.
   *
   * 만료인지 blacklist 인지 클라이언트는 **사전 판별할 수 없다**: per_execution 토큰은
   * execution 종료 시 즉시 jti blacklist 되므로(EIA §8.3, EIA-AU-04) 재로드 `401` 은
   * (a) 단순 만료(refresh 가능) 또는 (b) 종료 후 blacklist(복구 불가) 둘 다 가능하다.
   * §R4 의 결정: 한 번 시도한다 — 항상 종료로 보면 정당한 만료 세션을 잃고, 항상 refresh 만
   * 믿으면 blacklist 세션을 못 끊는다.
   * 명령 `401`(`sendCommand`)도 같은 규칙으로 이 함수를 쓴다(REQ-WCSESS-038~040).
   *
   * **분리한 이유**: `seedWaitingFromStatus` 의 catch 안에 두면 중첩이 3단계(catch→if→try/catch)
   * 가 되고 그 함수가 "getStatus 실패 분류" 와 "401 복구 시퀀스" 두 책임을 진다. `useCallback`
   * 클로저로 refs 를 직접 캡처하므로 인자는 셋이면 된다.
   *
   * @param gen 호출 시점의 world 세대. **`await` 뒤 재검사에 쓴다** — 그 사이 새 대화·종료가
   *   오면 늦게 도착한 토큰이 새 세션을 옛 것으로 덮거나 방금 지운 storage 를 되살린다.
   */
  const recoverFromExpiredToken = useCallback(
    async (
      client: EiaClient,
      session: SessionRef,
      gen: number,
    ): Promise<SeedOutcome> => {
      try {
        // **refresh 를 직접 보내지 않는다.** 주기 갱신과 같은 진입점을 쓴다(CLE-T-76775M).
        // 주기 타이머가 같은 토큰을 이미 회전시켰으면 보내지 않고 새 세션을 받고, 떠 있으면 그
        // 요청에 합류한다. 직접 보내면 서버가 이미 blacklist 한 토큰으로 두 번째 refresh 가 나가
        // `401` 을 받고, 아래 catch 가 살아 있는 대화를 `execution.token_revoked` 로 끝낸다.
        // `sessionRef` · storage 교체도 그 진입점이 한다.
        const refreshed = await refreshSessionToken(session);
        if (isStale(gen) || !refreshed) return "stale";
        // 복구 성공 — 호출부가 SSE 를 열어 정상 흐름을 잇는다. 표면 시드는 이번 왕복에서
        // 못 했으므로 다시 시도하지 않는다(SSE 가 `waiting_for_input` 을 다시 준다).
        // 스트림이 이미 열린 `replay_unavailable` 재동기화만 예외라 그 호출부가 한 번 더 조회한다
        // (`resyncSurfaceFromStatus`).
        return "continue";
      } catch (refreshErr) {
        // **`401`/`410` 일 때만 종료로 확정한다.** §R4 문언이 그렇다. 그보다 넓게 잡으면 일시적
        // 네트워크 오류가 살아있는 대화를 끝낸다("그 외는 soft-fail" 원칙과 충돌).
        // 술어는 `lib/eia-client` 와 공유한다. 같은 판정이 주기 갱신의 재시도 여부에도 쓰여서 한쪽만
        // 고치면 두 경로가 갈린다.
        if (!isTerminalAuthError(refreshErr)) {
          console.warn("[widget] token refresh failed (non-terminal):", redactedMessage(refreshErr));
          // **`"continue"` 를 돌려주면 안 된다.** 그 값은 "호출부가 진행해도 된다" 는 뜻인데,
          // 여기서는 토큰이 **여전히 죽어 있다**(`getStatus` 가 `401` 을 줬고 refresh 는 못
          // 살렸다). 진행하면 거부된 토큰으로 **새 SSE 를 열어** `streaming` 에 고착된다.
          //
          // `"ended"` 도 `"stale"` 도 아니다 — 두 부작용이 **반대 방향**이라 기존 갈래로
          // 뭉갤 수 없다(`SeedOutcome` 독스트링 참조). 스트림은 안 열되 `scheduleRefresh` 는
          // 걸어야 한다.
          return "refresh_deferred";
        }
        // **세계가 바뀌었으면 이 실패로 종료를 확정하지 않는다.** 거부된 것은 옛 세계의 토큰이다.
        // 새 대화의 실행이 끝났다는 근거는 아니다.
        // 이 검사를 지우면 `newChat()` 뒤에 늦게 착지한 실패가 새 대화를 끝내고 저장 세션을 지운다.
        // `newChat()` 이 `endedRef` 를 풀어 두어서 `finalizeEnded` 의 1회 가드가 이를 막지 못한다.
        // 회귀: `use-widget-eager-start.test.ts` 「새 대화 뒤 늦게 401 로 실패한 옛 refresh」(CLE-T-HJVW4A).
        // 그 회귀는 새 대화에 다른 토큰을 준다.
        // 같은 토큰이면 새 대화의 복구가 붙잡힌 refresh 에 합류해 같은 실패를 받는다(`refreshSessionToken`).
        // 그 경우는 가드가 있어도 종료로 가는 것이 맞아서 가드를 가르지 못한다.
        if (isStale(gen)) return "stale";
        // 재차 실패 → **복구 불가로 확정**한다(§R4: "재차 실패면 종료로 간주").
        finalizeEnded("execution.token_revoked");
        return "ended";
      }
    },
    [finalizeEnded, isStale, refreshSessionToken],
  );

  /**
   * `getStatus` REST 응답으로 현재 `waiting_for_input` 표면을 시드하거나, 스냅샷이 이미 terminal
   * 이면 세션을 정리하고 `ENDED` 로 전이한다. **실패도 한 갈래가 아니다** — `404`·복구불가
   * `401`·`410` 은 종료로 확정하고 그 외만 soft-fail 이다(아래 §REST 오류 분기).
   *
   * @param client - EIA 클라이언트 (session endpoint 보유).
   * @param session - 현재 세션 (executionId, token, endpoints).
   *
   * **호출 시점**: `start()` 직후(새 실행)·`applyConfig()` 세션 복원 직후 — 두 경로 모두
   * SSE 구독 이전에 호출된다. 여기에 더해 `handleEiaEvent` 의 `execution.replay_unavailable`
   * 폴백이 **fire-and-forget** 으로 호출한다(구독 이후, 버퍼 만료 재동기화). 첫 노드 race(§R6) 또는 버퍼(5분) 만료 후 복원 시
   * SSE replay 만으로는 채울 수 없는 현재 표면을 1회 시드한다.
   *
   * **실패 정책**: **상태코드로 갈린다**(2026-08-10 이전에는 전부 soft-fail 이었다).
   * `404`·복구불가 `401`/`410` → 종료 확정, 그 외 HTTP 오류·네트워크 실패 → `console.warn` 후 진행.
   * 후자에 한해 SSE replay 가 1차 복구 경로이므로 본 시드는 보강(best-effort)이다.
   *
   * **파싱 재사용**: `status.context` 는 SSE `waiting_for_input` wire payload 와 동일 형식
   * (EIA §5.3) → `parseWaitingForInput` 을 그대로 재사용.
   *
   * **종료 상태 처리**: `status` 가 terminal(`completed`/`failed`/`cancelled`)이면 표면 시드 대신
   * {@link finalizeEnded} 으로 세션 정리 + `ENDED` 전이 + host 통지를 수행한다.
   *
   * **REST 오류 분기 (CLE-WEBCHAT-SESSION-RESTORE)** — 실패가 전부 soft-fail 은
   * 아니다. 아래와 같이 가른다:
   * - `404` → `"ended"`. 없는 execution 에 SSE 를 열면 아무것도 안 와 `streaming` 에 고착된다.
   * - `401` → **낙관적 `refreshToken` 1회**. 만료인지 blacklist 인지 클라이언트는 사전 판별할
   *   수 없다(EIA §8.3). 성공하면 `sessionRef`·storage 를 새 토큰으로 갱신하고 `"continue"` —
   *   **호출부는 그 뒤 `sessionRef.current` 를 읽어야 한다** — 근거는 아래 `@returns` 참조.
   * - 재차 `401`·`410` → `"ended"`(복구 불가 확정, §R4).
   * - **refresh 가 그 외 이유로 실패**(네트워크·5xx) → `"refresh_deferred"`. 스트림은 안 열되
   *   `scheduleRefresh` 는 건다 — 둘 다 안 하면 고착, 둘 다 하면 죽은 토큰으로 SSE 를 연다.
   * - **`getStatus` 자체가 그 외 오류** → 여전히 soft-fail `"continue"`. 일시적 장애가 대화를
   *   끝내지 않게 하는 경계이고,
   *   회귀 테스트가 그 경계를 고정한다.
   *
   * @returns {@link SeedOutcome} — 꼬리 블록 판정은 `decideAfterSeed` 가 소유한다.
   *   **`"ended"`·`"stale"` 이면 호출부는 후속 `openStream`/`scheduleRefresh` 를 둘 다
   *   건너뛴다.** `"ended"`(스냅샷 terminal **또는 복구 불가 REST 오류** — `404`·재시도 실패한
   *   `401`/`410`)는 무효 토큰 SSE 재오픈·종료 세션 storage 부활을 막고, `"stale"`(await 사이
   *   세션 교체)은 지연 응답이 새 대화의 스트림을 옛 토큰으로 탈취하는 것을 막는다.
   *   **`"refresh_deferred"` 는 그 둘과 다르다** — 스트림만 건너뛰고 `scheduleRefresh` 는 건다.
   *   "`continue` 가 아니면 전부 건너뛴다" 로 읽으면 이 갈래를 놓친다.
   *   **`"continue"` 는 "아무것도 안 바뀌었다" 를 뜻하지 않는다** — `401` 복구가 성공한 경우도
   *   여기 포함되고 그때 세션 토큰이 교체돼 있다. 그래서 호출부는 캡처해 둔 지역 변수가 아니라
   *   `sessionRef.current` 를 읽어야 한다 — 지역 변수를 쓰면 **서버가 이미 거부한 토큰으로 SSE 를
   *   연다**. 이 문단이 그 근거의 단일 소재지다 — 호출부 주석들은 여기를 가리킨다.
   *   세 호출부 모두 이 값으로 게이팅한다. 게이팅하지 않으면 `applyConfig` 복원 경로가 seed 의 종료 확정
   *   (teardown) 직후에도 `openStream` 한다.
   *
   * **이 함수 안에는 staleness 정책이 두 개 공존한다 — 합치지 말 것.**
   *
   * | 분기 | 가드 | 왜 |
   * | --- | --- | --- |
   * | 종료 확정(`finalizeEnded`) | world **만** | **종료는 세계의 사실이지 시도의 소유물이 아니다.** 대체된 시도가 발견한 진짜 종료를 버리면 아무도 확정하지 않을 수 있다 — 살아있는 시도는 스트림 열림 스킵으로 자기 `getStatus` 를 아예 안 낼 수 있고, 버퍼 만료(§replay_unavailable) 구간에선 terminal SSE 도 다시 오지 않는다. |
   * | 표면 갱신(`WAITING` dispatch) | **`sessionEstablished()`** — 스트림이 이미 열렸으면 스킵 | **스트림이 열린 순간부터 SSE 가 표면의 단일 진실이다.** 지연 도착한 `getStatus` 스냅샷이 SSE 가 이미 전진시킨 화면을 옛 노드로 되돌리면 안 된다. |
   *
   * **왜 boot 축이 아니라 `sessionEstablished()` 인가**: 막으려는 것은 "**다른(더 최신) 시도가 이미
   * 스트림을 연 뒤** 내 지연 seed 가 화면을 덮는 것" 이다. boot 세대 비교는 그 대리 신호라 두 곳에서
   * 어긋난다. (1) 호출부 checkpoint 2 는 함수 **반환 뒤**만 보는데 `WAITING` dispatch 는 함수 **안쪽**이다.
   * (2) `start()` 가 진입 시점 boot 을 캡처하면 아무것도 복원하지 못하는 no-op 재전송이 `bootGenRef` 만
   * 올려 `start()` 자신을 stale 로 판정하고 스피너에 고착시킨다. "스트림이 실제로 열렸는가" 는 직접
   * 신호라 둘 다 생기지 않는다. 열렸으면(누가 열었든) SSE 가 소유하니 스킵하고, 안 열렸으면 이 seed 가 그린다.
   *
   * **이 seed 가드는 "표면 되감기" 만 막는다. "이중 스트림" 은 `openStream` 진입 가드가 막는다.** `await
   * seedWaitingFromStatus` 와 호출부의 `openStream` 사이엔 microtask 경계가 있어, 겹친 두 seed 가 같은
   * flush 에서 resolve 하면 **둘 다 seed 시점엔 스트림 미열림**을 보고 통과한 뒤 각자 continuation 에서
   * `openStream` 을 부를 수 있다. 그래서 **`openStream` 자신이** 진입에서
   * 소유권을 재확인하고 이미 열려 있으면 `"already_owned"` 를 돌려준다. `openStream` 이 closeStream→set 이라
   * 최종 상태는 어차피 단일 스트림으로 수렴하지만, 그 진입 가드로 낭비성 두 번째 EventSource 생성 자체를
   * 없앤다. 게이트가 호출부가 아니라 `openStream` 안에 있어 새 seed→openStream 경로도 같은 가드를 지난다.
   *
   * @param opts.allowWhileStreaming 스트림이 열려 있어도 WAITING 을 그린다. **`resyncSurfaceFromStatus`
   *   만** 넘긴다. 그 호출부는 `replay_unavailable` 폴백(REQ-WCWIDGET-029)과 명령 `409`(REQ-WCWIDGET-055)
   *   둘이고, 둘 다 자기 스트림의 표면을 **재동기화**하는 정당한 경우다(스트림 열림이 "다른 시도가
   *   가로챔" 이 아니라 "내가 다시 그려야 함" 을 뜻한다). `applyConfig`·`start()` 는 생략(기본값 =
   *   스트림 열렸으면 스킵) — 그 둘의 스트림 열림은 항상 다른 시도의 것이다(자기 자신은 seed **뒤**에
   *   열므로 seed 시점엔 아직 안 열렸다).
   * @param opts.keepCommandFeedback 명령 `409` 재동기화만 넘긴다. `WAITING` 이 방금 띄운 실패 안내와
   *   필드 문구를 지우지 않게 한다(`unconfirmedSend` 는 지운다).
   * @param opts.commandSeq 조회를 시작할 때의 `commandSeqRef` 값. 응답이 왔을 때 값이 바뀌었으면(그 사이
   *   명령을 보냈으면) `WAITING` 을 보내지 않고 `"stale"` 을 돌려준다. 종료 확정은 이 검사를 타지 않는다.
   *   `resyncSurfaceFromStatus` 만 넘긴다(CLE-T-GYRSVK).
   *
   * **의존성 배열**: `dispatch` 는 `useSessionCore` 의 stable 래퍼이고 `parseWaitingForInput` / `threadToMessages` 는
   * pure import 다. 나머지 의존도 모두 stable 콜백이다.
   */
  const seedWaitingFromStatus = useCallback(
    async (
      client: EiaClient,
      session: SessionRef,
      opts?: SeedOptions,
    ): Promise<SeedOutcome> => {
      const gen = worldGen.current;
      try {
        const status = await client.getStatus(session.endpoints, session.token);
        // **staleness 가드** — 본 함수는 fire-and-forget 으로도 불린다(replay_unavailable 폴백).
        // await 사이에 세계가 바뀌었으면(종료 이벤트·410·새 대화·대화 종료·언마운트) 지연 도착한
        // 옛 응답으로 유령 WAITING 을 그리거나 살아있는 새 대화를 종료 통지해선 안 된다.
        //
        // `sessionRef.current !== session` 동일성 검사로는 부족하다. `teardownSession()` 이 `sessionRef` 를
        // null 로 만들지 않아 SSE terminal 종료 뒤에도 그 검사를 통과한다. 그러면 종료된 위젯이 지연 응답으로
        // `awaiting_user_message` 로 되살아난다. 세대 검사는 종료 · 교체를 구분 없이 전부 잡는다
        // (`worldGenRef` JSDoc 참조).
        if (isStale(gen)) return "stale";
        // 이미 종료된 execution — 정리 후 ENDED 로 전이한다. **버퍼 만료(§replay_unavailable) 경로에서
        // 특히 중요**: 5분 gap 안에 execution 이 종료됐다면 그 terminal SSE 이벤트도 버퍼에서 함께
        // 유실돼 다시 오지 않는다(서버는 신호 후 연결만 유지·재전송 안 함 — EIA R-replay-unavailable).
        // 이 분기가 없으면 위젯이 `streaming`("AI 응답 중" 스피너)에 무기한 멈춘다 — 사용자 액션이
        // 없는 구간이라 `sendCommand` 의 410 사후 복구 경로도 닿지 않는다.
        if ((TERMINAL_EVENTS as readonly string[]).includes(`execution.${status.status}`)) {
          finalizeEnded(`execution.${status.status}`);
          return "ended"; // 호출부는 이 값으로 후속 openStream/scheduleRefresh 를 건너뛴다.
        }
        if (status.status === "waiting_for_input" && status.context) {
          // **스트림이 이미 열렸으면 SSE 가 표면을 소유한다 — 지연 seed 로 덮지 않는다**(JSDoc 표 참조).
          // 위 종료 확정은 이 가드를 일부러 안 탄다(종료는 world 사실). `replay_unavailable` 폴백만
          // 자기 스트림 재동기화라 opt-in 으로 통과한다.
          if (!opts?.allowWhileStreaming && sessionEstablished()) return "stale";
          // 조회가 뜬 사이 사용자가 명령을 보냈으면 이 스냅샷은 그 명령 전의 상태다(CLE-T-GYRSVK).
          if (opts?.commandSeq !== undefined && commandSeqRef.current !== opts.commandSeq) return "stale";
          // WaitingContext 는 WaitingForInputEvent 에 assignable(REST context = SSE wire 동일형식,
          // EIA §5.3) — `as` 캐스트 불필요.
          const parsed = parseWaitingForInput(status.context);
          dispatch({
            type: "WAITING",
            interaction: {
              type: parsed.type,
              config: parsed.config,
              nodeId: parsed.nodeId,
            },
            threadMessages: threadToMessages(parsed.conversationThread),
            threadPosition: threadPosition(parsed.conversationThread),
            keepCommandFeedback: opts?.keepCommandFeedback,
          });
        }
        return "continue";
      } catch (err) {
        // **실패 경로에도 세대 검사가 필요하다.** soft-fail 은 "종료로 오판하지 않는다"는 뜻이지
        // "세계가 그대로다"는 뜻이 아니다. 이 검사가 없으면 getStatus 가 네트워크 오류로 reject 한
        // 사이 새 대화가 시작된 경우 `"continue"` 가 반환돼, `outcome` 만 보는 `applyConfig` 가
        // 옛 세션으로 `openStream`+`scheduleRefresh` 를 해 **스트림을 탈취하고 방금 지운 storage 를
        // 되살린다**. `start()` 는 뒤에 세대 재검사가 따로 있지만 `applyConfig` 는 그렇지 않다.
        if (isStale(gen)) return "stale";

        // **`404` — execution 이 사라졌다.** CLE-WEBCHAT-SESSION-RESTORE 가 정한 동작:
        // storage 정리 후 `[ended]`. soft-fail 로 넘기면 **존재하지 않는 execution 에 SSE 를
        // 여는** 셈이고, 그 스트림은 아무것도 주지 않으므로 위젯이 `streaming` 에 무기한 멈춘다.
        if (err instanceof EiaError && err.status === 404) {
          finalizeEnded("execution.not_found");
          return "ended";
        }

        // **`401` — 만료인지 blacklist 인지 클라이언트는 사전 판별할 수 없다.**
        // per_execution 토큰은 execution 종료 시 즉시 jti blacklist 되므로(EIA §8.3, EIA-AU-04)
        // 재로드 `401` 은 (a) 단순 만료(refresh 가능) 또는 (b) 종료 후 blacklist(복구 불가)
        // 둘 다 가능하다. [§R4] 의 결정: **낙관적으로 refresh 1회** — 항상 종료로 보면 정당한
        // 만료 세션을 잃고, 항상 refresh 만 믿으면 blacklist 세션을 못 끊는다.
        if (err instanceof EiaError && err.status === 401)
          return recoverFromExpiredToken(client, session, gen);

        console.warn("[widget] getStatus seed failed:", redactedMessage(err));
        return "continue"; // soft-fail — 그 외 오류는 종료로 오판하지 않는다.
      }
    },
    [dispatch, finalizeEnded, isStale, recoverFromExpiredToken, sessionEstablished, worldGen],
  );

  /**
   * 자기 스트림이 열린 채 상태 조회 스냅샷으로 표면을 다시 그린다. `execution.replay_unavailable`
   * 재동기화(REQ-WCWIDGET-029)와 명령 `409`(REQ-WCWIDGET-055)가 함께 쓴다. 스냅샷이 종료 상태면 seed 가
   * 종료로 확정한다.
   *
   * **상태 조회를 두 번까지 한다.** 첫 조회가 `401` 이고 복구(`recoverFromExpiredToken`)로 토큰이
   * 바뀌면 그 왕복에서는 표면을 못 그렸다. 복원 · 시작 경로는 그 뒤 `lastEventId="0"` 으로 SSE 를 열어
   * `waiting_for_input` 을 다시 받지만, 이 경로는 스트림이 이미 열려 있고 버퍼도 비어 있어 아무도 표면을
   * 다시 주지 않는다. 그래서 새 토큰으로 한 번 더 조회한다(CLE-T-76775M). 두 번째 조회도 `401` 이면
   * 그 안의 복구가 새 토큰으로 refresh 를 보내고, 그것도 거부되면 종료로 확정한다. 더 반복하지 않는다.
   *
   * 토큰이 바뀐 것만 보고 두 번째 조회를 하므로, 첫 조회가 성공한 사이 주기 갱신이 회전을 마친 드문
   * 경우에도 한 번 더 조회한다. 같은 스냅샷을 다시 그릴 뿐이라 해가 없다.
   *
   * **조회가 뜬 사이 사용자가 명령을 보냈으면 그 스냅샷으로 대기 표면을 그리지 않는다**(CLE-T-GYRSVK).
   * 그 스냅샷은 새 명령을 보내기 전의 서버 상태다. 그대로 그리면 새 말풍선이 스냅샷 대화로 바뀌고
   * `unconfirmedSend` 도 지워져서, 새 명령이 실패해도 보낸 글을 입력창에 되돌리지 못한다. 그래서 조회를
   * 시작할 때의 `commandSeqRef` 를 seed 에 넘긴다. 표면은 새 명령의 SSE 응답이나 그 명령의 실패 처리가
   * 다시 맞춘다. 종료 스냅샷은 그대로 종료로 확정한다(seed JSDoc 의 staleness 표).
   */
  const resyncSurfaceFromStatus = useCallback(
    async (
      client: EiaClient,
      session: SessionRef,
      resyncOpts?: { keepCommandFeedback?: boolean },
    ): Promise<void> => {
      const gen = worldGen.current;
      const seedOpts: SeedOptions = {
        allowWhileStreaming: true,
        keepCommandFeedback: resyncOpts?.keepCommandFeedback,
        commandSeq: commandSeqRef.current,
      };
      const outcome = await seedWaitingFromStatus(client, session, seedOpts);
      // seed 안의 세대 검사와 이 검사 사이에는 microtask 경계뿐이라 그 사이 세계가 바뀌는 인터리빙을
      // 테스트로 만들지 못했다(이 검사를 지우는 뮤턴트가 생존한다). 재현 실패는 부재의 증거가 아니라서
      // 남긴다. 바뀐 세계에서 두 번째 조회를 하면 새 대화의 표면을 옛 스냅샷으로 덮을 수 있다.
      if (outcome !== "continue" || isStale(gen)) return;
      const live = sessionRef.current;
      if (!live || live.token === session.token) return;
      await seedWaitingFromStatus(client, live, seedOpts);
    },
    [commandSeqRef, isStale, seedWaitingFromStatus, sessionRef, worldGen],
  );

  return {
    commandSeqRef,
    recoverFromExpiredToken,
    seedWaitingFromStatus,
    resyncSurfaceFromStatus,
  };
}

/** 다른 세션 훅이 받는 상태 조회 함수. */
export type StatusSeed = ReturnType<typeof useStatusSeed>;
