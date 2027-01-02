"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, type Dispatch } from "react";
import {
  EiaClient,
  EiaError,
  classifyCommandError,
  identityInvalidReason,
  isIdentityInvalidError,
  isTerminalAuthError,
  validationFieldErrors,
  type EventSourceLike,
} from "@/lib/eia-client";
import type {
  AiMessageEvent,
  ExecutionMessageEvent,
  HookStartResponse,
  InputTakenEvent,
  InteractCommand,
  WaitingForInputEvent,
} from "@/lib/eia-types";
import { parseAiMessage, parseMessage, parseWaitingForInput, serverTime } from "@/lib/eia-events";
import { threadPosition, threadToMessages } from "@/lib/conversation";
import { clearSession, loadSession, saveSession } from "@/lib/session-store";
import {
  buildSopCardFormData,
  sopCardKey,
  type SopCardDecision,
  type SopPendingConfirmation,
} from "@/lib/sop-prompts";
import {
  isTextInputSurface,
  type BlockedReason,
  type CommandOrigin,
  type PendingInteraction,
  type WidgetAction,
  type WidgetPhase,
} from "@/lib/widget-state";
import { decideBoot, decideSavedSession, type BootSource } from "./boot-decision";
import {
  TERMINAL_EVENTS,
  bootUserId,
  cancelBestEffort,
  checkEmbed,
  decideAfterSeed,
  errMessage,
  redactedMessage,
  sseErrorDetail,
  type SeedOptions,
  type SeedOutcome,
  type SessionRef,
  type StreamClaim,
} from "./eia-session-helpers";
import type { BootMessage } from "./host-bridge";
import { usePendingMessageQueue } from "./use-pending-message-queue";
import { useSessionGenerations, type BootAttempt } from "./use-session-generations";
import { useTokenRefresh } from "./use-token-refresh";

export type { BootSource } from "./boot-decision";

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
 * EIA 세션 — config 확립, 실행 시작 · 복원, 상태 조회 시드, SSE, 토큰 갱신, 명령 전송, 정리를 한 훅에 둔다.
 * `useWidget()` 에서 옮겼다(CLE-T-9FTSZW). `useWidget()` 에는 리듀서 배선, 호스트 브리지, 표시 상태만 남는다.
 *
 * ## 세대 축은 함수로만 쓴다
 *
 * world · boot · unmount 세대는 `useSessionGenerations` 가 소유하고 이 훅은 이름 붙은 함수로만 바꾼다
 * (`invalidateWorld` · `beginWorld` · `markMounted` · `markUnmounted` · `beginBootAttempt`). raw ref 는
 * 이 훅 밖으로 나가지 않는다. 소유자는 마운트 effect 에서 `markMounted()` · `markUnmounted()` 만 부른다.
 *
 * ## 부팅 시도 토큰(`BootAttempt`)은 공개 계약이 아니다
 *
 * 소유자에게는 `applyBootConfig(cfg, source)` 하나만 낸다. 시도 토큰은 이 함수 안에서 발급하고, 두 checkpoint 와
 * 실패 catch 의 stale 가드까지 같은 스코프에서 쓴다. 소유자(브리지 층)는 토큰으로 할 일이 없다. 토큰을
 * 내면 호출부가 축을 골라 재검증하게 되는데, 축을 잘못 고른 재검증이 이 파일군의 반복 결함이었다
 * (`cannotApplyConfig` 는 world 를 보지 않고 `isAttemptStale` 은 본다. `useSessionGenerations` JSDoc).
 * 토큰을 경계 안에 두니 `applyBootConfig` 의 catch 에도 같은 토큰으로 가드를 걸 수 있게 됐다.
 *
 * ## 합치지 않는 축
 *
 * `sessionEstablished()`(스트림이 열렸는가)는 세대 축과 합치지 않는다(CLE-WEBCHAT-SESSION Rationale
 * 「표면 되감기 방어는 스트림이 열렸는가로 한다」). `endedRef`(종료 1회 가드)와 `pendingResetRef`(지연 리셋)도
 * 세대와 다른 축이다. 스트림만 떼는 `useEiaStream` 은 기각했다. 스트림 소유권 · seed 게이트 · 꼬리 블록이
 * 서로의 순서에 기대서 떼면 그 순서가 훅 경계 너머로 흩어진다.
 */
export function useEiaSession(deps: EiaSessionDeps) {
  const { phase, pending } = deps;
  // 소유자가 넘긴 콜백은 마지막 렌더의 것을 ref 로 읽는다. 아래 세 래퍼는 참조가 바뀌지 않는다. 그래서 이 훅의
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
  const clientRef = useRef<EiaClient | null>(null);
  const sessionRef = useRef<SessionRef | null>(null);
  const streamRef = useRef<EventSourceLike | null>(null);
  const configRef = useRef<BootMessage | null>(null);
  // eager 시작 가드(§R6) — 패널 open 시 execution 을 1회만 시작. 재open·중복 open 에서 재시작 방지.
  // 세션 복원/새 대화 시 재설정. true = 이미 시작(또는 진행 중).
  const startedRef = useRef(false);
  /**
   * 이 iframe 안 대화(시작 중 · 확립 · 복원)의 회원 키. `undefined` 면 대화가 없다. `null` 은 익명 대화다.
   * `wc:boot` 재전송의 `userId` 와 비교해 회원이 바뀌었는지 판단한다(REQ-WCIDENT-030 · 031).
   *
   * **이 iframe 에서는 이 값이 정본이다.** 저장 세션의 `userId`(`PersistedSession`)는 다음 iframe 에 넘기는
   * 사본이고 시작 응답 뒤에야 생긴다. 그래서 시작 중(booting)의 회원은 이 ref 로만 안다.
   * 세우는 자리는 둘이다. `start` 는 부팅 설정에서 한 번 구한 값을 여기와 저장 세션에 함께 쓴다. 복원은 저장 세션의
   * 값을 여기로 옮긴다. 지우는 자리는 `resetSessionRefs` 하나다.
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
  const {
    worldGen,
    invalidateWorld,
    beginWorld,
    markMounted,
    markUnmounted: markGenerationsUnmounted,
    isStale,
    beginBootAttempt,
    cannotApplyConfig,
    isAttemptStale,
  } = useSessionGenerations();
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
   * 있다 — 소실이 아니라 이월이다(`bootGenRef` JSDoc, spec 2-sdk §3(재전송)).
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
  // `seedWaitingFromStatus`(아래 정의) 를 그보다 위에 있는 `handleEiaEvent` 에서 쓰기 위한 ref 홀더.
  const seedWaitingFromStatusRef = useRef<
    ((client: EiaClient, session: SessionRef, opts?: SeedOptions) => Promise<SeedOutcome>) | null
  >(null);
  /**
   * 보낸 명령의 순번. `sendCommand` 가 명령을 보낼 때마다 1 올린다. 재동기화(`resyncSurfaceFromStatus`)는
   * 상태 조회를 시작할 때 이 값을 적어 두고, 응답이 왔을 때 값이 바뀌었으면 그 스냅샷으로 대기 표면을
   * 그리지 않는다(CLE-T-GYRSVK).
   */
  const commandSeqRef = useRef(0);
  /**
   * 사용자 메시지 전송 순번. `sendUserMessage` 가 `localId`(`m1`, `m2`, …)를 만든다. `USER_MESSAGE` 와 그 명령의
   * `COMMAND_FAILED` 를 묶는 값이라 위젯 인스턴스 안에서만 겹치지 않으면 된다. 그래서 모듈 전역이 아니라
   * 이 훅의 ref 에 둔다(CLE-T-9FTSZW).
   */
  const localIdSeqRef = useRef(0);

  /**
   * seed 가 `"refresh_deferred"` 를 줘서 **스트림 오픈을 미뤄 둔 상태인가**.
   *
   * 토큰이 죽어 있어 SSE 를 열 수 없었지만 세션은 살아 있다 — 주기 갱신이 토큰을 되살리면
   * (`useTokenRefresh` 의 `onRefreshed`) 그때 열어야 한다. 이 플래그가 없으면 갱신이 성공해도
   * 스트림은 영영 닫힌 채로 남는다.
   */
  const deferredStreamRef = useRef(false);
  /**
   * 미뤄 둔 스트림을 여는 함수 — 정의가 `openStream` 보다 위라 TDZ 라서 ref 로 노출한다
   * (같은 파일 `seedWaitingFromStatusRef` 와 동일 컨벤션). 아래 effect 가 매 렌더 채운다.
   */
  const resumeDeferredStreamRef = useRef<((session: SessionRef) => void) | null>(null);

  // per_execution 토큰 자동 갱신(3-auth-session §3 step7) — 타이머·재예약은 useTokenRefresh 캡슐화(§B).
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
    // 그 값이 아래 `applyConfig` 의 `loadSession` 으로 복원돼 **host 가 요청한 "새 대화"가 조용히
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
  }, [closeStream, clearRefreshTimer, invalidateWorld]);

  /**
   * 대화 종료 확정 — 세션 정리 + `ENDED` 전이 + host 통지를 한 시퀀스로 묶는다.
   *
   * **네 진입점이 공유한다**: (1) SSE terminal 이벤트(`handleEiaEvent`) (2) `getStatus` 스냅샷이
   * 이미 terminal 인 경우(`seedWaitingFromStatus` — 버퍼 만료 gap 중 종료돼 terminal 이벤트가
   * 유실된 경로) (3) 명령의 `410 Gone`(`sendCommand`) (4) 사용자 종료(`endConversation`).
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
      const seed = seedWaitingFromStatusRef.current;
      if (!seed) return;
      const gen = worldGen.current;
      const seedOpts: SeedOptions = {
        allowWhileStreaming: true,
        keepCommandFeedback: resyncOpts?.keepCommandFeedback,
        commandSeq: commandSeqRef.current,
      };
      const outcome = await seed(client, session, seedOpts);
      // seed 안의 세대 검사와 이 검사 사이에는 microtask 경계뿐이라 그 사이 세계가 바뀌는 인터리빙을
      // 테스트로 만들지 못했다(이 검사를 지우는 뮤턴트가 생존한다). 재현 실패는 부재의 증거가 아니라서
      // 남긴다. 바뀐 세계에서 두 번째 조회를 하면 새 대화의 표면을 옛 스냅샷으로 덮을 수 있다.
      if (outcome !== "continue" || isStale(gen)) return;
      const live = sessionRef.current;
      if (!live || live.token === session.token) return;
      await seed(client, live, seedOpts);
    },
    [isStale, worldGen],
  );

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
        // 1-widget-app §3.1: getStatus snapshot(현재 conversationThread, EIA §5.3)으로 폴백해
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
    [dispatch, sendHostEvent, finalizeEnded, resyncSurfaceFromStatus],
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
    [closeStream, handleEiaEvent],
  );

  /**
   * `401` 낙관적 refresh 1회 — [3-auth-session §R4].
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
   * **REST 오류 분기 ([3-auth-session §3.1-2·§R4])** — 실패가 전부 soft-fail 은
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
   * **의존성 배열**: `dispatch` 는 이 훅의 stable 래퍼이고 `parseWaitingForInput` / `threadToMessages` 는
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

        // **`404` — execution 이 사라졌다.** [3-auth-session §3.1-2] 가 정한 동작:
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

  // `handleEiaEvent`(위)가 `execution.replay_unavailable` 폴백에서 이 콜백을 쓰지만 정의는 아래라
  // 선언 순서상 TDZ — ref 로 노출해 재정렬 없이 참조한다.
  // 갱신은 render 중이 아니라 effect 에서(매 렌더) — `useWidget` 의 `apiRef` 와 동일 컨벤션. handleEiaEvent 는
  // SSE 이벤트(= effect 로 연 스트림) 로만 불리므로 최초 effect 이전에 호출될 일이 없다.
  useEffect(() => {
    seedWaitingFromStatusRef.current = seedWaitingFromStatus;
  });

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
  }, []);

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
        // `"defer"` 면 스트림은 열지 않고 갱신 예약만 건다. 갱신이 성공하면 `resumeDeferredStreamRef` 가 연다.
        // 플래그를 세우지 않으면 토큰이 살아나도 스트림이 열리지 않아 스피너에 고착된다.
        deferredStreamRef.current = decision === "defer";
        if (decision === "open") {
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
          //
          // 스트림 게이트는 `openStream` 안에 있다. 겹친 두 seed 가 같은 flush 에서 resolve 하면 먼저 온 쪽만
          // 소유하고, 못 연 쪽은 갱신 예약도 건너뛴다. **부정 비교**라 fail-closed 다. `=== "already_owned"` 로
          // 쓰면 "중단이어야 하는" 갈래가 늘 때 그 값이 "진행" 으로 취급된다.
          const claim = openStream(live, "0");
          if (claim !== "opened" && claim !== "no_client") return;
        }
        scheduleRefresh(); // 토큰 자동 갱신 예약(§3 step7).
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
      dispatch({ type: "ERROR", message: errMessage(e) });
    }
  }, [
    dispatch,
    sendHostEvent,
    openStream,
    persist,
    seedWaitingFromStatus,
    scheduleRefresh,
    isStale,
    beginWorld,
    blockForIdentity,
  ]);

  /**
   * 명령 실패를 화면에 반영한다. 필드 문구는 Form 제출에만 붙인다(REQ-WCWIDGET-041).
   * SOP 카드 응답은 그릴 필드 칸이 없어 필드 문구 대신 일반 실패 안내를 보이고 그 카드의 버튼을 다시 켠다.
   */
  const reportCommandFailure = useCallback(
    (command: InteractCommand, err: unknown, origin: CommandOrigin | undefined) => {
      dispatch({
        type: "COMMAND_FAILED",
        command: command.command,
        fieldErrors: command.command === "submit_form" && !origin?.cardKey ? validationFieldErrors(err) : undefined,
        origin,
      });
    },
    [dispatch],
  );

  /**
   * 명령 `409` 뒤 표면을 상태 조회 스냅샷으로 다시 맞춘다. 스트림이 열려 있어도 다시 그린다(REQ-WCSESS-034).
   * 갱신으로 세션이 바뀌었을 수 있어 지금 세션을 쓴다.
   */
  const resyncAfterConflict = useCallback(
    (client: EiaClient, session: SessionRef) => {
      void resyncSurfaceFromStatus(client, sessionRef.current ?? session, { keepCommandFeedback: true });
    },
    [resyncSurfaceFromStatus],
  );

  /**
   * 명령 실패를 갈래(`classifyCommandError`)별로 처리한다. 갈래별 동작은 {@link sendCommand} JSDoc 표가 정본이다.
   *
   * **staleness 가드가 먼저다.** 명령이 뜬 사이 세계가 바뀌었으면(종료·새 대화·대화 종료·언마운트) 옛 세션의
   * 지연 실패로 살아 있는 새 세션을 종료시키거나 안내를 띄우면 안 된다.
   */
  const handleCommandError = useCallback(
    async (
      err: unknown,
      ctx: { command: InteractCommand; origin?: CommandOrigin; client: EiaClient; session: SessionRef; gen: number },
    ) => {
      if (isStale(ctx.gen)) return;
      const kind = classifyCommandError(err);
      if (kind === "gone") {
        // `finalizeEnded` 경유 — SSE terminal 로 이미 종료된 뒤 in-flight 명령이 410 을 받으면
        // host 가 같은 종료를 두 번 통지받으므로 `endedRef` 1회 가드를 공유한다.
        finalizeEnded("gone");
        return;
      }
      // 서버 원문은 콘솔에만 남긴다. 화면에는 catalog 문구만 보인다(REQ-WCSEC-026).
      console.warn("[widget] command failed:", redactedMessage(err));
      if (kind === "unauthorized") {
        const outcome = await recoverFromExpiredToken(ctx.client, ctx.session, ctx.gen);
        // `ended` 는 갱신이 거부돼 그 안에서 종료로 확정했고 `stale` 은 그 사이 세계가 바뀌었다.
        if (outcome === "ended" || outcome === "stale" || isStale(ctx.gen)) return;
      }
      reportCommandFailure(ctx.command, err, ctx.origin);
      if (kind === "conflict") resyncAfterConflict(ctx.client, ctx.session);
    },
    [finalizeEnded, isStale, recoverFromExpiredToken, reportCommandFailure, resyncAfterConflict],
  );

  /**
   * 입력·선택·제출 명령(`interact`)을 보낸다. 실패는 종료가 확정될 때만 종료로 간다
   * (CLE-WEBCHAT-WIDGET 「명령 실패」, CLE-WEBCHAT-SESSION REQ-WCSESS-037~040).
   *
   * | 갈래 | 처리 |
   * | --- | --- |
   * | `gone`(410) | 종료 확정(`finalizeEnded("gone")`) |
   * | `unauthorized`(401) | 주기 갱신과 같은 진입점으로 한 번 갱신한다(`recoverFromExpiredToken`). 갱신이 `401`·`410` 으로 거부되면 그 안에서 종료로 확정한다. 성공하거나 네트워크 · 5xx 로 실패하면 `COMMAND_FAILED`. 명령은 다시 보내지 않는다 |
   * | `conflict`(409) | `COMMAND_FAILED` 뒤 상태 조회 스냅샷으로 표면을 다시 맞춘다(REQ-WCWIDGET-055) |
   * | `other`(400 · 429 · 5xx · 네트워크) | `COMMAND_FAILED` |
   *
   * **410 이 아닌 실패에서는 위젯 세션과 SSE 를 지우지 않는다.** 지우면 일시적 실패 뒤 새로고침에서 살아 있는
   * 대화를 잃는다. 경위는 CLE-T-79PFHB 와 이 함수를 옮긴 커밋(CLE-T-9FTSZW) 메시지에 있다.
   *
   * 보낼 때마다 `commandSeqRef` 를 올린다. 재동기화 조회가 뜬 사이 명령을 보냈으면 그 스냅샷으로 대기 표면을
   * 그리지 않는다(CLE-T-GYRSVK).
   *
   * `origin` 은 이 명령을 보낸 화면 요소다. 메시지면 낙관적 말풍선의 `localId`, SOP 카드 응답이면 그 카드의
   * `cardKey` 를 싣는다. 실패하면 그대로 `COMMAND_FAILED` 에 실려 리듀서가 그 요소만 되돌린다. 버튼 · Form 은
   * 되돌릴 요소가 없어 넘기지 않는다.
   */
  const sendCommand = useCallback(
    async (command: InteractCommand, origin?: CommandOrigin) => {
      const session = sessionRef.current;
      const client = clientRef.current;
      if (!session || !client) return;
      const gen = worldGen.current;
      commandSeqRef.current += 1;
      dispatch({ type: "COMMAND_SENT" });
      try {
        await client.interact(session.endpoints, session.token, command);
      } catch (e) {
        await handleCommandError(e, { command, origin, client, session, gen });
      }
    },
    [dispatch, handleCommandError, worldGen],
  );

  /**
   * 사용자 메시지를 보낸다. **낙관적 말풍선(`USER_MESSAGE`)과 `submit_message` 명령을 같은 `localId` 로 짝짓는
   * 유일한 자리다.** 즉시 전송(`submitMessage`)과 큐 flush(`usePendingMessageQueue`)가 둘 다 이 함수를 쓴다.
   * 전송이 실패하면 리듀서가 이 `localId` 로 자기 말풍선만 되돌린다(REQ-WCWIDGET-054).
   */
  const sendUserMessage = useCallback(
    (text: string, nodeId?: string) => {
      localIdSeqRef.current += 1;
      const localId = `m${localIdSeqRef.current}`;
      dispatch({ type: "USER_MESSAGE", text, localId });
      void sendCommand({ command: "submit_message", nodeId, message: text }, { localId });
    },
    [dispatch, sendCommand],
  );

  // C1(§R6) 보류 메시지 큐 — booting/streaming 중 텍스트를 보관했다가 awaiting_user_message 진입 시 flush.
  // 큐·flush effect·buttons/form 폐기는 usePendingMessageQueue 캡슐화(§B).
  const { enqueue, clearQueue } = usePendingMessageQueue({
    phase,
    pending,
    sessionRef,
    sendUserMessage,
  });

  const submitMessage = useCallback(
    (text: string) => {
      // eager 시작(§R6) — execution 은 open 시 이미 시작됨. 첫 메시지도 일반 submit_message.
      // 세션 준비 + awaiting_user_message + ai_conversation 표면이면 즉시 전송.
      // 아직 booting/streaming 중이면(런처 버블·패널 suggestions 탭 race) 큐에 보관 — flush effect 가 처리(C1).
      if (sessionRef.current && phase === "awaiting_user_message" && isTextInputSurface(pending)) {
        sendUserMessage(text, pending?.nodeId);
      } else {
        // 큐(최신 1건) — booting/streaming 중 도착한 텍스트. flush effect 가 ai_conversation waiting 시 전송.
        enqueue(text);
      }
    },
    [sendUserMessage, phase, pending, enqueue],
  );

  const pendingNodeId = pending?.nodeId;
  const clickButton = useCallback(
    (buttonId: string) => {
      void sendCommand({ command: "click_button", nodeId: pendingNodeId, buttonId });
    },
    [sendCommand, pendingNodeId],
  );

  const submitForm = useCallback(
    (data: Record<string, unknown>) => {
      void sendCommand({ command: "submit_form", nodeId: pendingNodeId, data });
    },
    [sendCommand, pendingNodeId],
  );

  /**
   * SOP 확인 카드 응답. EIA `submit_form` 의 `data`(WS 의 `formData`)에 누른 카드의 키 셋과 결정을 싣는다
   * (CLE-WEBCHAT-ARCH 「SOP 확인 카드와 선택지」). phase 는 바꾸지 않는다. 카드가 떠 있어도 입력창은 열려 있고
   * 다음 대기 표면이 올 때까지 그 카드의 버튼만 끈다. 서버가 남기는 `ai_user` 항목(누른 버튼 문구)이 thread 로
   * 오므로 낙관적 말풍선은 그리지 않는다.
   *
   * 버튼을 끄기 전에 `sendCommand` 와 같은 조건(세션 · 클라이언트)을 본다. 보내지 못할 응답으로 버튼만 꺼지면
   * 다음 대기 표면이 오지 않아 꺼진 채 남는다.
   */
  const respondToSopCard = useCallback(
    (card: SopPendingConfirmation, decision: SopCardDecision, changes?: Record<string, unknown>) => {
      if (!sessionRef.current || !clientRef.current) return;
      const cardKey = sopCardKey(card);
      dispatch({ type: "SOP_CARD_SENT", cardKey });
      void sendCommand(
        {
          command: "submit_form",
          nodeId: pendingNodeId,
          data: buildSopCardFormData(card, decision, changes),
        },
        { cardKey },
      );
    },
    [dispatch, sendCommand, pendingNodeId],
  );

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
  }, [teardownSession, clearQueue]);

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
  }, [dispatch, resetSessionRefs]);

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
    if (prevSession && client) {
      void client
        .interact(prevSession.endpoints, prevSession.token, { command: "cancel", reason: "user_new_chat" })
        .catch((e) =>
          console.warn("[widget] newChat cancel 명령 실패(로컬 재시작 진행):", redactedMessage(e)),
        );
    }
    void start();
  }, [dispatch, resetSessionRefs, start, clearQueue]);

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
  }, [phase, pending, resetSessionRefs, finalizeEnded]);

  // 진행 중 execution 의 기전송 profile 은 소급 변경 불가(webhook payload 는 시작 1회) — boot profile 에
  // merge 해 **다음 시작(패널 open/새 대화)** payload 에만 반영(§3.2 / 2-sdk §5 updateProfile).
  const updateProfile = useCallback(
    (profile: Record<string, unknown>) => {
      const cfg = configRef.current;
      if (!cfg) return;
      const merged: BootMessage = { ...cfg, profile: { ...(cfg.profile ?? {}), ...profile } };
      configRef.current = merged;
      onConfigChange(merged);
    },
    [onConfigChange],
  );

  /**
   * config 확립 + 대기 중 리셋 소비 — **의도적으로 `async` 가 아니다.**
   *
   * 리셋 이행이 안전한 근거는 "이 구간에 await 이 하나도 없다" 는 것이다. config 를 세우고 플래그를
   * 소비하기까지 다른 콜백이 끼어들 수 없다. 이 구간에 `await` 을 하나 넣어도 전체 스위트는 통과하므로
   * 테스트로는 고정할 수 없다.
   *
   * **비-async 함수 안에는 `await` 을 쓸 수 없다** — 그래서 이 추출 자체가 불변식의 강제다. 테스트로
   * 고정할 수 없는 종류를 타입 검사가 대신 막는다. 주석으로만 적은 규율은 어겨도 테스트가 모르므로 가드는
   * 구조로 둔다.
   *
   * **`async` 를 붙이지 말 것.** 여기 비동기 작업이 필요해지면 그건 이 함수에 넣을 일이 아니라
   * 호출부(`applyConfig`)에서 **시도 토큰 재검증과 함께** 다뤄야 한다(`beginBootAttempt` JSDoc).
   *
   * @returns `"reset"` = 대기 중이던 리셋을 이행했다(호출부는 복원 분기를 건너뛴다) ·
   *   `"continue"` = 평소대로 진행.
   */
  const establishConfig = useCallback(
    (cfg: BootMessage): "reset" | "continue" => {
      configRef.current = cfg;
      onConfigChange(cfg);
      clientRef.current = new EiaClient({ apiBase: cfg.apiBase });
      // 부팅 중 host 가 요청한 리셋을 이제서야 **재생**한다 — 그때는 `cfg` 가 없어 `teardownSession`
      // 이 no-op 이었고 후행 `start()` 도 `!cfg` 로 no-op 이었다. 이 재생이 없으면 (a) 아래
      // `loadSession` 이 옛 세션을 복원해 **"새 대화" 요청이 조용히 무시**되거나, (b) 저장 세션이
      // 없을 땐 패널만 열린 채 **대화가 시작되지 않는다**. 이제 config 가 있으므로
      // `newChat()` 이 정상 경로(정리 → 저장소 삭제 → 세대 증가 → NEW_CHAT → start)를 전부 수행한다.
      if (pendingResetRef.current) {
        pendingResetRef.current = false;
        newChat();
        return "reset";
      }
      return "continue";
    },
    [onConfigChange, newChat],
  );

  /**
   * 부팅 시도 하나의 본문. 시도 토큰은 {@link applyBootConfig} 가 발급해 넘긴다(catch 가드와 같은 토큰을 쓰려고).
   * `gen`(world 단독)을 일부러 스코프에 두지 않는다 — 여기서 `isStale(gen)` 은 컴파일되지 않는다
   * (축 누락 가드를 타입 검사가 막는다. `beginBootAttempt` JSDoc §근거).
   *
   * ## 고객 식별(CLE-WEBCHAT-IDENTITY 「위젯 처리」)
   *
   * 회원 비교와 고객 식별 차단은 `source === "wc:boot"` 일 때만 한다. 쿼리 폴백은 `identity` 를 모른다
   * ({@link BootSource}). 폴백은 회원 키가 있는 저장 세션을 복원하지도 지우지도 않고 뒤이은 `wc:boot` 에 맡긴다.
   * - 이 iframe 의 대화와 회원이 다르면 대화를 버린다({@link abandonConversation}). 패널이 열려 있으면 바로 새로 시작한다.
   * - `identityRequired` 인데 `identity` 가 없으면 `blocked` 로 둔다(REQ-WCIDENT-033).
   * - 저장 세션과 회원이 다르면 복원하지 않고 저장 토큰으로 best-effort `cancel` 을 보낸 뒤 저장소를 비운다(REQ-WCIDENT-030).
   * - 같은 회원이면 대화를 유지한다. 새 서명은 `establishConfig` 가 세운 설정에 들어가 다음 시작에 쓰인다(REQ-WCIDENT-031).
   */
  const applyConfig = useCallback(
    async (cfg: BootMessage, attempt: BootAttempt, source: BootSource) => {
      if (identityBlockedRef.current) return;
      // 임베드 soft 검증(4-security §3-①) — 렌더/시작 전에 호스트 origin 허용 여부 확인.
      // 같은 조회가 고객 식별 필수 여부(`identityRequired`)도 준다.
      const embed = await checkEmbed(cfg.apiBase, cfg.triggerEndpointPath);
      if (cannotApplyConfig(attempt)) return; // world 축은 여기서 보지 않는다(§근거: cannotApplyConfig).
      // 기다리는 사이 시작 요청이 고객 식별 거부를 받았을 수 있다.
      if (identityBlockedRef.current) return;
      // 회원 키는 조회가 끝난 지금 읽는다. 기다리는 사이 대화가 시작됐을 수 있다.
      const decision = decideBoot({
        source,
        embed,
        identity: cfg.identity,
        conversationUserId: conversationUserIdRef.current,
      });
      if (decision.kind === "block_origin") {
        dispatch({ type: "BLOCKED", reason: "origin_not_allowed" });
        return;
      }
      if (decision.kind === "block_identity") {
        if (decision.conversation === "abandon") abandonConversation();
        if (decision.conversation === "close") resetSessionRefs();
        // 대화가 없을 때 저장 세션은 그대로 둔다. 막힌 iframe 은 복원하지 않고, 다음 iframe 의 부팅이 회원을 비교해 정한다.
        blockForIdentity("identity_required");
        return;
      }
      // 대화는 설정을 세우기 전에 버린다. 버릴 대화의 저장소 키는 지금 설정(`configRef`)의 것이다.
      if (decision.memberChanged) abandonConversation();
      // config 확립 ~ 리셋 소비는 **동기 구간이어야 한다** — 비-async 함수로 추출해 컴파일러가
      // 강제한다(`establishConfig` JSDoc §근거). 리셋을 이행했으면 복원 분기는 의미가 없다
      // (방금 저장소를 지웠다).
      if (establishConfig(cfg) === "reset") return;
      if (decision.memberChanged) {
        // 새 회원의 설정으로 시작한다. 패널이 접혀 있으면 다음에 열 때 `open()` 이 시작한다.
        if (depsRef.current.open) void start();
        return;
      }
      // **재전송은 config 만 갱신한다 — 세션은 건드리지 않는다.**
      //
      // spec §3(재전송) 은 재전송을 "boot config(외형·콘텐츠) 갱신" 이라 정한다. 재전송마다 복원 분기를
      // 다시 타면 **대화가 살아있는 중에도** `RESTORED` 로 `phase` 가 `streaming` 으로 돌아가고
      // `getStatus`·`openStream`·`scheduleRefresh` 가 다시 돈다. 그러면 입력창이 사라졌다가 seed 응답 뒤
      // 돌아온다. 관리자 라이브 미리보기는 외형 폼 변경마다 **디바운스 없이** 재전송하므로 키 입력마다
      // 이 flicker 가 난다.
      //
      // `cfg.apiBase` 를 넘겨 **발급 origin 이 현재와 같은 세션만** 복원한다. 재전송이
      // apiBase 를 바꿨다면 저장 세션은 옛 origin 의 것이므로 `loadSession` 이 폐기하고
      // null 을 반환 → 아래 분기가 새 세션 시작으로 흐른다(옛 토큰 미전송).
      const saved = sessionEstablished() ? null : loadSession(cfg.triggerEndpointPath, cfg.apiBase);
      if (!saved) return;
      const savedAction = decideSavedSession({
        source,
        savedUserId: saved.userId,
        userId: bootUserId(cfg.identity),
      });
      if (savedAction === "discard") {
        // `loadSession` 이 발급 origin 이 같은 세션만 돌려주므로 저장 토큰은 지금 `apiBase` 로만 간다.
        clearSession(cfg.triggerEndpointPath);
        const client = clientRef.current;
        if (client) cancelBestEffort(client, saved, "identity_changed");
      }
      if (savedAction === "restore") {
        sessionRef.current = saved;
        startedRef.current = true; // 복원된 세션 — open 시 새 execution 시작 금지(§R6 재open 복원).
        conversationUserIdRef.current = saved.userId;
        dispatch({ type: "RESTORED", executionId: saved.executionId });
        // 복원 시에도 현재 표면을 getStatus 로 시드 + SSE replay(lastEventId="0")로 누락분 보정.
        // **복원 대상이 이미 종료된 세션이면 seed 가 대화를 종료시킨다.** 그 경우 SSE 재오픈 · 토큰 갱신
        // 예약을 하면 (a) 무효화된 토큰으로 스트림을 열고 (b) refresh 성공 시 방금 `clearSession()` 한
        // storage 를 종료된 세션으로 되살린다. 그래서 seed 결과로 꼬리 블록을 정한다.
        const client = clientRef.current;
        if (!client) {
          // client 가 없으면 seed 도 스트림도 할 수 없다. `openStream` 이 `"no_client"` 를 돌려주는 갈래와 같게
          // 미룬 스트림 의사를 비우고 갱신 예약만 건다. seed 결과가 없으니 꼬리 판정(`SeedTailDecision`)을
          // 지어내지 않는다. 바로 위 `establishConfig` 가 client 를 세우므로 오늘은 닿지 않는 방어 갈래다.
          deferredStreamRef.current = false;
          scheduleRefresh();
          return;
        }
        // seed 는 스트림 미열림 시에만 WAITING 을 그린다(`sessionEstablished()` 가드) → 경합하는
        // 다른 시도가 먼저 스트림을 열었으면 `"stale"` 로 되감기를 막는다.
        const tail = decideAfterSeed(await seedWaitingFromStatus(client, saved));
        if (tail === "abort") return;
        // checkpoint 2 — `openStream` 직전 boot+world 재검증. seed 의 `sessionEstablished()` 가드는
        // "다른 시도가 **이미 스트림을 열었나**" 만 보므로, 더 최신 재전송이 세대만 올리고 **아직
        // 스트림을 안 연** 좁은 창에선 이 attempt 가 openStream 으로 진입할 수 있다. 그걸 여기서
        // 막아 마지막 부팅이 스트림을 소유하게 한다(같은 세션이라 기능은 동일하나 소유권 정합).
        //
        // **이 checkpoint 뒤에는 동기 구간만 온다.** `applyBootConfig` 의 catch 가드가 같은 술어라서
        // 오늘은 그 가드가 아무것도 바꾸지 않는다. 이 뒤에 `await` 를 넣으면 그 가드가 처음으로
        // 일을 하게 되니 그 동작이 맞는지 함께 본다.
        if (isAttemptStale(attempt)) return;
        // **스트림 게이트는 `openStream` 안**이다(`start()` 와 같은 경로). checkpoint 2 는 boot 축이라
        // applyConfig 끼리의 겹침만 잡고 `start()` 와의 겹침은 못 잡는다. 두 seed 가 같은 flush 에서 통과한
        // 뒤 각자 openStream 을 부르는 이중 EventSource 생성은 그쪽이 막는다.
        // `start()` 와 같은 이유로 ref 를 읽는다(401 refresh 가 토큰을 교체한다).
        const live = sessionRef.current ?? saved;
        // `start()` 와 같은 이유로 플래그를 세운다. 갱신 성공 시 여기 못 돌아오므로 `resumeDeferredStreamRef` 가 대신 연다.
        deferredStreamRef.current = tail === "defer";
        if (tail === "open") {
          // 위 `start()` 와 같은 부정 비교(fail-closed) — 근거는 그쪽 주석.
          const claim = openStream(live, "0");
          if (claim !== "opened" && claim !== "no_client") return;
        }
        scheduleRefresh(); // 복원된 세션도 갱신 예약.
      }
    },
    [
      dispatch,
      cannotApplyConfig,
      establishConfig,
      sessionEstablished,
      seedWaitingFromStatus,
      isAttemptStale,
      openStream,
      scheduleRefresh,
      abandonConversation,
      resetSessionRefs,
      blockForIdentity,
      start,
    ],
  );

  /**
   * `wc:boot`(또는 쿼리 폴백) config 로 부팅을 시도한다. 소유자(`useWidget` 의 브리지)가 부르는 유일한 부팅 진입점이다.
   *
   * 필수 설정이 비면 적용하지 않는다. 닿는 경로는 `wc:boot` 병합 뒤 둘 중 하나가 빈 경우뿐이다
   * (쿼리 폴백은 두 값이 다 있을 때만 여기로 온다). host 가 값을 보내지 않았거나 `apiBase` 가 스킴
   * 검증에서 거절된 경우라 빠진 필드를 `console.warn` 으로 남긴다. 자매 분기의 `BLOCKED` 는 `show` 로도
   * 풀리지 않는 차단(REQ-WCWIDGET-045)이라 여기서는 쓰지 않는다. 쓰면 REQ-WCSEC-028(그 필드만 버리고
   * 부팅은 계속한다)을 어기고 뒤이어 오는 올바른 `wc:boot` 재전송까지 막는다(CLE-T-6AFCCP).
   * 이 조기 return 은 부팅 시도로 치지 않아 시도 세대를 올리지 않는다(`bootGenRef` JSDoc).
   *
   * 부팅 시도 개시 — 이 호출이 앞선 시도를 대체한다(§3(재전송) "마지막 wc:boot 적용"). 반환 토큰이
   * 세계 무효화·시도 대체 두 축을 함께 들고 있어, 본문의 두 await 뒤 재검증이 한 번씩이면 된다.
   *
   * **실패를 반드시 받는다.** 그냥 띄우면 본문의 throw(예: `openStream` 의 동기 실패)가 **unhandled
   * rejection** 이 되고 브라우저 기본 로거가 메시지를 그대로 찍는다. 그 메시지엔 **토큰이 실린 SSE URL** 이
   * 들어 있어 애플리케이션 레벨 redaction 이 개입할 자리가 없다.
   * 호출부가 둘(bridge boot · 직접 로드 폴백)이라 이 함수 하나로 묶었다. `source` 로 어느 쪽인지 받는다.
   * 쿼리 폴백은 회원을 모르므로 회원 비교 · 고객 식별 차단을 하지 않는다({@link BootSource}).
   */
  const applyBootConfig = useCallback(
    (cfg: BootMessage, source: BootSource) => {
      if (!cfg.apiBase || !cfg.triggerEndpointPath) {
        const missing = (["apiBase", "triggerEndpointPath"] as const).filter((k) => !cfg[k]);
        console.warn("[widget] applyConfig: 필수 설정이 없어 부팅 설정을 적용하지 않습니다:", missing.join(", "));
        return;
      }
      const attempt = beginBootAttempt();
      void applyConfig(cfg, attempt, source).catch((e: unknown) => {
        // **stale 가드** — `start()`/`sendCommand` 의 catch 가 `isStale(gen)` 부터 묻는 것과 대칭이다. 대체되거나
        // 세계가 바뀐 시도의 실패로 최신 시도 · 새 대화의 phase 를 `ERROR` 로 덮지 않는다.
        //
        // **오늘은 이 가드가 동작을 바꾸지 않는다(정적 추적).** 본문의 `await` 는 모두 자체 try/catch ·
        // 반환값으로 닫혀 있어 여기까지 던지지 않는다. 실제로 던지는 곳은 `openStream` 의 EventSource 동기
        // 실패 하나이고, 그 자리는 checkpoint 2(`isAttemptStale(attempt)`, 이 가드와 같은 술어) 바로 뒤
        // **동기 구간**이다. 그 사이에 세계가 바뀔 창이 없으니 여기서 술어는 늘 거짓이다. checkpoint 2
        // 뒤에 `await` 를 넣는 변경이 생기면 그때부터 이 가드가 일한다.
        if (isAttemptStale(attempt)) return;
        // **`errMessage()` 를 통과시킨다 — 직접 warn 하지 않는다.** `4-security.md §1`(표 "에러 메시지 노출") 이 그
        // 함수를 "에러 문구 정책의 코드 SoT" 로 지목한다(진단 원문은 console 로만, UI 는 일반화
        // 문구). 여기서 우회하면 그 정책이 이 경로에만 적용되지 않는다.
        //
        // **그리고 상태 전이를 반드시 한다.** 복원 분기는 `RESTORED`(phase→`streaming`)를 먼저
        // dispatch한 뒤 `openStream` 을 부르므로, 여기서 삼키기만 하면 **스피너에 영구 고착**된다.
        // `start()` 도 같은 자리에서 `ERROR` 를 낸다.
        dispatch({ type: "ERROR", message: errMessage(e) });
      });
    },
    [dispatch, beginBootAttempt, applyConfig, isAttemptStale],
  );

  /**
   * 언마운트 — 세대를 끝내고(`markUnmounted`: 래치 + world 무효화) 스트림을 닫는다. 갱신 타이머 정리는
   * `useTokenRefresh` 자체 unmount cleanup 이 단일 소유한다(이중 호출 제거).
   */
  const markUnmounted = useCallback(() => {
    markGenerationsUnmounted();
    closeStream();
  }, [markGenerationsUnmounted, closeStream]);

  return {
    applyBootConfig,
    markMounted,
    markUnmounted,
    // I3: start 는 open() 이 자동 호출 — 외부 직접 호출 불필요. 하위 호환 목적으로 노출 유지.
    start,
    submitMessage,
    clickButton,
    submitForm,
    respondToSopCard,
    newChat,
    endConversation,
    updateProfile,
    closeStream,
    /**
     * @internal 테스트 전용. `useWidget` 은 쓰지 않는다. 큐 flush effect 의 deps 로 들어가는 함수라 참조 안정성
     * 테스트(`use-eia-session.test.ts`)가 반환 키로 본다. 빼면 그 테스트가 이 함수를 볼 수 없다.
     */
    sendUserMessage,
    /** @internal 테스트 전용. `sendUserMessage` 와 같은 이유로 반환에 둔다. */
    sendCommand,
  };
}
