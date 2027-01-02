/**
 * 세션 훅(`useEiaSession` 과 그 하위 훅)이 쓰는 함수와 타입(CLE-T-9FTSZW).
 *
 * 여기 있는 것은 React 상태 · ref 에 기대지 않는다. 모두 순수 함수는 아니다. `checkEmbed` 는 네트워크로
 * 설정을 조회하고 `errMessage` 는 `console.warn` 을 남긴다. 세션 상태를 바꾸는 부작용은 훅의 호출부에 둔다.
 */
import { redactToken, type EiaClient } from "@/lib/eia-client";
import { stripTrailingSlash } from "@/lib/api-base";
import type { BootIdentity } from "@/lib/eia-types";
import type { PersistedSession } from "@/lib/session-store";
import { WIDGET_STRINGS } from "@/lib/i18n";
import { detectHostOrigin } from "./host-bridge";

interface EmbedConfig {
  allowlist: string[];
  enforce: boolean;
  /** 고객 식별 필수 모드면 `true`(REQ-WCIDENT-032). 옛 서버는 이 필드를 싣지 않는다. */
  identityRequired?: boolean;
}

/** 임베드 설정 조회 결과 — 부팅을 계속할지와 고객 식별이 필수인지. */
export interface EmbedCheck {
  /** 호스트 origin 이 허용됐는가(soft 검증, fail-open). */
  allowed: boolean;
  /**
   * 고객 식별이 필수인가. 응답이 `true` 일 때만 참이다. 조회가 실패하면 거짓이다(fail-open).
   * 그때는 시작 요청의 `401 WEBCHAT_IDENTITY_INVALID` 가 막는다(서버 검증이 정본이다).
   */
  identityRequired: boolean;
}

/** 임베드 설정 조회 — 공개 GET, TransformInterceptor `{ data }` 래핑 해제. 실패 시 null(=제한 없음 취급). */
async function fetchEmbedConfig(
  apiBase: string,
  triggerEndpointPath: string,
): Promise<EmbedConfig | null> {
  try {
    const base = stripTrailingSlash(apiBase);
    const res = await fetch(
      `${base}/api/hooks/${encodeURIComponent(triggerEndpointPath)}/embed-config`,
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: EmbedConfig } & Partial<EmbedConfig>;
    return (json.data ?? (json as EmbedConfig)) ?? null;
  } catch {
    return null;
  }
}

/**
 * 임베드 설정 조회 한 번으로 두 가지를 정한다.
 *
 * - `allowed`: 임베드 soft 검증(4-security §3-①) — 호스트 origin 이 워크스페이스 allowlist 에 있는지.
 *   soft 컨트롤이므로 **fail-open**: 설정 조회 실패·enforce 꺼짐·호스트 origin 미탐지 시 허용한다
 *   (정당한 임베드를 네트워크/환경 이유로 깨지 않는다). enforce=true 이고 호스트가 불일치할 때만 차단.
 * - `identityRequired`: 고객 식별 필수 여부(CLE-WEBCHAT-IDENTITY 「부팅과 차단」). 조회가 실패하면 거짓이다.
 */
export async function checkEmbed(
  apiBase: string,
  triggerEndpointPath: string,
  win: Window = window,
): Promise<EmbedCheck> {
  const cfg = await fetchEmbedConfig(apiBase, triggerEndpointPath);
  const identityRequired = cfg?.identityRequired === true;
  if (!cfg || !cfg.enforce || cfg.allowlist.length === 0) return { allowed: true, identityRequired };
  const host = detectHostOrigin(win);
  if (!host) return { allowed: true, identityRequired }; // 호스트 origin 미탐지(직접 로드 등) → soft 허용.
  return { allowed: cfg.allowlist.includes(host), identityRequired };
}

/**
 * 부팅 설정의 회원 키. `identity` 가 없으면 익명이라 `null` 이다(REQ-WCIDENT-029).
 * 위젯 세션의 `userId` 와 이 값을 비교해 회원이 바뀌었는지 판단한다(REQ-WCIDENT-030 · 031).
 */
export function bootUserId(identity: BootIdentity | undefined): string | null {
  return typeof identity?.userId === "string" ? identity.userId : null;
}

/**
 * 버린 실행에 `cancel` 을 보낸다. 실패해도 로컬 정리를 되돌리지 않고 진단만 남긴다(best-effort).
 * 서버에 남은 실행은 유휴 정리가 거둔다. 로그는 토큰을 지운다({@link redactedMessage}).
 */
export function cancelBestEffort(client: EiaClient, session: SessionRef, reason: string): void {
  void client
    .interact(session.endpoints, session.token, { command: "cancel", reason })
    .catch((e: unknown) => console.warn(`[widget] cancel 명령 실패(${reason}, 로컬 정리 진행):`, redactedMessage(e)));
}

/** execution 종료를 알리는 SSE 이벤트명 — 도착 시 스트림·타이머·세션을 정리하고 ENDED 로 전이. */
export const TERMINAL_EVENTS = [
  "execution.completed",
  "execution.failed",
  "execution.cancelled",
] as const;

/** 위젯 내부 세션 핸들 — 저장 세션(session-store)과 동일 shape 라 PersistedSession 을 재사용. */
export type SessionRef = PersistedSession;

/**
 * `seedWaitingFromStatus` 의 결과 — 호출부가 후속 `openStream` · `scheduleRefresh` 를 진행할지 정한다.
 * 호출부의 꼬리 블록은 {@link decideAfterSeed} 로 이 값을 해석한다.
 *
 * boolean 이 아닌 이유: "정상 시드" 와 "stale 폐기" 가 같은 값이면 호출부가 둘을 구분할 수 없다.
 */
export type SeedOutcome =
  /**
   * 종료 확정됨(`finalizeEnded` 수행) — 스냅샷이 terminal 이거나, REST 오류가 **복구 불가**
   * 로 판명된 경우(`404`, 그리고 refresh 재시도까지 실패한 `401`·`410` — §3.1-2·§R4).
   */
  | "ended"
  /**
   * await 사이 세션이 교체·초기화됐거나, 재동기화 조회가 뜬 사이 명령을 보냈다(`opts.commandSeq`) →
   * 응답을 폐기함(아무 상태도 안 건드림).
   */
  | "stale"
  /** 정상(표면 시드 완료 또는 시드할 표면 없음, soft-fail 포함) → 호출부 진행 가능. */
  | "continue"
  /**
   * `401` 복구가 **일시적 이유로** 실패함(네트워크·5xx — `401`/`410` 이 아님).
   *
   * 호출부는 **스트림만 건너뛰고 `scheduleRefresh` 는 건다.** 두 부작용이 반대 방향이라 다른 갈래로
   * 뭉갤 수 없다.
   * - `"continue"` 로 두면 거부된 토큰으로 SSE 를 연다.
   * - `"stale"` 로 두면 호출부가 `scheduleRefresh` 까지 건너뛴다. 그건 이 세션의 유일한 주기 갱신 예약
   *   지점이라 복구 사이클이 없어지고 스피너에 고착된다.
   *
   * 즉 "스트림은 지금은 안 되지만 세션은 살아 있다" 를 뜻한다. 미룬 스트림은 `deferredStreamRef` 에
   * 기록되고, `useTokenRefresh` 의 `onRefreshed` 가 토큰을 되살리면 그때 열린다.
   */
  | "refresh_deferred";

/** `seedWaitingFromStatus` 의 옵션. 필드마다의 뜻은 그 함수 JSDoc 의 `@param` 이 정본이다. */
export type SeedOptions = {
  /** 스트림이 열려 있어도 `WAITING` 을 그린다. 자기 스트림을 재동기화하는 `resyncSurfaceFromStatus` 만 넘긴다. */
  allowWhileStreaming?: boolean;
  /** `WAITING` 이 방금 띄운 명령 실패 안내와 필드 문구를 지우지 않는다. 명령 `409` 재동기화만 넘긴다. */
  keepCommandFeedback?: boolean;
  /** 조회를 시작할 때의 명령 순번. 응답이 왔을 때 순번이 바뀌었으면 `"stale"` 을 돌려준다. */
  commandSeq?: number;
};

/**
 * seed 뒤 꼬리 블록이 할 일.
 * - `"abort"`: 후속 배선(`openStream` · `scheduleRefresh`)을 둘 다 건너뛴다.
 * - `"defer"`: 스트림만 미루고 갱신은 예약한다.
 * - `"open"`: 스트림을 열고 갱신을 예약한다.
 */
export type SeedTailDecision = "abort" | "defer" | "open";

/**
 * seed 결과를 꼬리 블록의 할 일로 바꾼다. 두 호출부(`start()` · `restoreSavedSession`)가 이 함수 하나로 판정한다.
 *
 * 갈래를 `switch` 로 모두 나열한다. `SeedOutcome` 에 갈래가 늘면 `never` 검사에서 컴파일이 깨지므로 그
 * 자리에서 새 갈래의 꼬리 동작을 정한다. 타입을 우회한 값이 런타임에 들어오면 `"abort"` 로 떨어진다
 * (fail-closed).
 *
 * 꼬리 블록 전체를 합치지 않고 판정만 뽑았다. 나머지는 두 호출부가 실제로 다르다.
 * - `live`: `start()` 는 `sessionRef.current` 가 비면 멈추고 `restoreSavedSession` 은 복원한 `saved` 로 폴백한다.
 * - checkpoint: `restoreSavedSession` 만 client 가 있는 갈래에서 `isAttemptStale(attempt)` 를 한 번 더 본다.
 *   `start()` 는 world 축(`isStale(gen)`)만 본다.
 * - `openStream` · `scheduleRefresh`: 부작용이고 checkpoint 바로 뒤 동기 구간에 있어야 한다.
 *   `applyBootConfig` 의 catch 가드가 그 순서에 기댄다.
 *
 * 하나로 합치면 이 차이가 매개변수 뒤로 숨어 놓치기 쉽다.
 *
 * @internal — unit-test seam only. 통합 테스트만으로는 `"stale"` 과 `"continue"` 의 오판정을 가르지 못한다.
 *   `start()` 는 후행 `isStale(gen)` 재검사가 덮어 주지만 `applyConfig` 는 다른 축(`isAttemptStale`)이다.
 */
export function decideAfterSeed(outcome: SeedOutcome): SeedTailDecision {
  switch (outcome) {
    case "ended":
    case "stale":
      return "abort";
    case "refresh_deferred":
      return "defer";
    case "continue":
      return "open";
    default: {
      const unhandled: never = outcome;
      void unhandled;
      return "abort";
    }
  }
}

/**
 * `openStream` 의 결과 — 호출부가 `scheduleRefresh()` 같은 후속 배선을 진행할지 정한다.
 * **`"already_owned"` 만 중단**이고 나머지는 진행이다.
 *
 * `SeedOutcome` 과 같은 이유로 union 이다. boolean 이면 "실제로 열었다" 와 "열 게 없어 통과시켰다(client
 * 미확립)" 가 같은 `true` 가 된다. 그러면 `if (!openStream(...)) return;` 을 "열기 실패 시 중단" 으로
 * 잘못 읽기 쉽다.
 */
export type StreamClaim =
  /** 이 호출이 SSE 를 열었다. */
  | "opened"
  /** 다른 시도가 이미 소유 중 → **호출부는 중단**한다(후속 배선도 그쪽 몫). */
  | "already_owned"
  /** `client` 미확립(부팅 전) → 열지 못했으나 다른 시도가 소유 중인 것도 아니다. 호출부는 진행한다. */
  | "no_client";

/**
 * SSE `error` 이벤트에서 **토큰 없이 진단 가치가 있는 부분만** 뽑는다.
 *
 * `e.type` 은 쓰지 않는다. `EventSource` 의 error 이벤트는 스펙상 항상 `"error"` 라 정보가 없다.
 * `readyState` 는 `0`(CONNECTING, 재연결 중) / `1`(OPEN) / `2`(CLOSED, 재연결 포기)로 "일시적 끊김인가
 * 확정 실패인가" 를 가른다. CORS 미허용 · 네트워크 차단을 진단하는 데 쓴다. URL 도 토큰도 담지 않는다.
 *
 * @internal — unit-test seam only. 회귀는 `eia-session-helpers.test.ts` 「sseErrorDetail」이 직접 겨냥한다. 통합 회귀는
 *   토큰 미노출만 보므로 이 추출을 뭉개도 초록이다.
 */
export function sseErrorDetail(e: unknown): string {
  const target = e && typeof e === "object" ? (e as { target?: unknown }).target : null;
  const readyState =
    target && typeof target === "object" && "readyState" in target
      ? (target as { readyState: unknown }).readyState
      : null;
  return readyState === null ? "error" : `error (readyState=${String(readyState)})`;
}

/** 에러 발생 시 `state.error` 에 저장하는 **내부 ko 기준 신호**(진단·테스트 기준값). 실제 사용자 표시 문구는 이 상수가
 * 아니라 `panel` 이 catalog `error.generic` 을 `t()` 로 **로케일 렌더**한다(§4). 시작이 이용 불가로 거부됐을 때만
 * `state.unavailable` 을 보고 `error.unavailable` 을 대신 렌더한다(ERROR→[ended]; BLOCKED 코드는 blocked phase 라 미렌더). 임베드 위젯은 타 사이트에서 동작하므로 서버/예외 원문을 UI 에
 * 흘리지 않고(4-security §1 표 "에러 메시지 노출") 진단 원문은 console 로만 남긴다. 에러 → [ended] + "새 대화 시작" 안내(1-widget-app §3.1) 동작은
 * 유지한다. 값은 catalog 를 SoT 로 삼아 문구 중복/드리프트를 막는다. */
const GENERIC_ERROR_MESSAGE = WIDGET_STRINGS.ko["error.generic"];

/**
 * 예외를 console 에 찍을 문자열로 바꾼다. 토큰은 지운다.
 *
 * 세션 훅 · `useTokenRefresh` · 이 모듈의 예외 경고 로그는 이 함수를 거친다. `openStream` 이 동기 throw 하면 그 예외 메시지에
 * 토큰이 쿼리로 실린 SSE URL 이 들어 있다. 호출부마다 `redactToken(...)` 을 손으로 적으면 한 곳이 빠질 때 토큰이
 * 새어 나간다.
 */
export function redactedMessage(e: unknown): string {
  return redactToken(e instanceof Error ? e.message : String(e));
}

/**
 * 진단 원문은 console 에만 남기고(운영 추적) UI 에는 generic 문구를 돌려준다.
 * **redact 한다** — `openStream` 이 동기 throw 하면 그 예외 메시지에 토큰이 쿼리로 실린 SSE URL 이 들어 있다.
 */
export function errMessage(e: unknown): string {
  console.warn("[widget] conversation error:", redactedMessage(e));
  return GENERIC_ERROR_MESSAGE;
}
