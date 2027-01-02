// EIA 클라이언트 — 위젯이 EIA 외부 표면(webhook + REST + SSE)을 호출. 스펙: CLE-IX, CLE-WEBCHAT-ARCH.
// 브라우저 fetch + EventSource 사용. 테스트 위해 DI 가능.

import type { BootIdentity, ExecutionStatus, HookStartResponse, InteractCommand, InteractionEndpoints } from "./eia-types";
import { stripTrailingSlash } from "./api-base";

export interface EiaClientDeps {
  apiBase: string;
  fetchImpl?: typeof fetch;
  /** SSE 팩토리(테스트용). 기본 전역 EventSource. */
  eventSourceFactory?: (url: string) => EventSourceLike;
}

/** EventSource 의 최소 인터페이스(테스트 더블 허용). */
export interface EventSourceLike {
  addEventListener(type: string, listener: (ev: MessageEvent) => void): void;
  close(): void;
}

function joinUrl(base: string, path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  return stripTrailingSlash(base) + (path.startsWith("/") ? path : "/" + path);
}

/**
 * 전역 `TransformInterceptor` 의 `{ data: ... }` 봉투 해제.
 * 백엔드 성공 응답은 모두 `{ data }` 로 래핑된다 (SoT: webhook §3.1 / api-convention §5).
 * 봉투가 없으면(`data` 키 부재) body 를 그대로 반환 — 하위 호환·테스트 안전.
 * 에러 응답은 `{ error }`/`{ statusCode }` shape 이라 이 경로를 타지 않는다(success-path 전용).
 * @internal — unit-test seam only. Do not use in application code.
 * (`@workflow/sdk` 의 동명 private 헬퍼와 구분하기 위해 `unwrapEnvelope` 로 명명 — naming-collision W2.)
 */
export function unwrapEnvelope<T>(body: unknown): T {
  if (body !== null && typeof body === "object" && "data" in body) {
    return (body as { data: T }).data;
  }
  return body as T;
}

export class EiaClient {
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly esFactory: (url: string) => EventSourceLike;

  constructor(deps: EiaClientDeps) {
    this.apiBase = deps.apiBase;
    this.fetchImpl = deps.fetchImpl ?? ((...a) => fetch(...a));
    this.esFactory =
      deps.eventSourceFactory ?? ((url) => new EventSource(url) as unknown as EventSourceLike);
  }

  /**
   * 대화 시작 — POST /api/hooks/:endpointPath. auth 없음(공개). 202 + per_execution 토큰.
   * 응답은 전역 TransformInterceptor 봉투(`{ data }`)를 언랩한 `HookStartResponse` 반환.
   *
   * 본문은 `{ profile, identity }` 다(REQ-WCSESS-005). `identity` 는 부팅 설정에 있을 때만 호출부가 넘긴다.
   * 실패하면 응답 본문을 `EiaError.detail` 로 넘긴다. `401 WEBCHAT_IDENTITY_INVALID` 를 다른 `401` 과
   * 가르는 데 쓴다({@link isIdentityInvalidError}).
   */
  async startConversation(
    endpointPath: string,
    // eager 시작(§R6) — firstMessage 폐기(AI 첫 턴은 submit_message).
    payload: { profile?: Record<string, unknown>; identity?: BootIdentity },
  ): Promise<HookStartResponse> {
    const res = await this.fetchImpl(joinUrl(this.apiBase, `/api/hooks/${endpointPath}`), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new EiaError(`webhook 시작 실패(${res.status})`, res.status, await safeJson(res));
    }
    return unwrapEnvelope<HookStartResponse>(await res.json());
  }

  /** 인터랙션 명령 제출 — POST endpoints.submit. Bearer 토큰. */
  async interact(
    endpoints: InteractionEndpoints,
    token: string,
    command: InteractCommand,
  ): Promise<void> {
    const res = await this.fetchImpl(joinUrl(this.apiBase, endpoints.submit), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(command),
    });
    if (res.status === 410) throw new EiaError("대화 종료됨", 410);
    if (!res.ok) {
      const detail = await safeJson(res);
      throw new EiaError(`명령 실패(${res.status})`, res.status, detail);
    }
  }

  /**
   * 단발 상태 조회 — GET endpoints.status. Bearer 토큰.
   * 응답은 전역 TransformInterceptor 봉투(`{ data }`)를 언랩한 상태 객체 반환
   * (status, seq, ... — EIA §5.3).
   */
  async getStatus(endpoints: InteractionEndpoints, token: string): Promise<ExecutionStatus> {
    const res = await this.fetchImpl(joinUrl(this.apiBase, endpoints.status), {
      headers: { authorization: `Bearer ${token}` },
    });
    if (res.status === 410) throw new EiaError("대화 종료됨", 410);
    if (!res.ok) throw new EiaError(`상태 조회 실패(${res.status})`, res.status);
    return unwrapEnvelope<ExecutionStatus>(await res.json());
  }

  /**
   * 토큰 갱신 — POST endpoints.refresh (만료 30분 이내).
   * 응답 봉투(`{ data }`) 언랩 후 `{ token, expiresAt }` 반환 (EIA §5.5).
   */
  async refreshToken(
    endpoints: InteractionEndpoints,
    token: string,
  ): Promise<{ token: string; expiresAt: string }> {
    const res = await this.fetchImpl(joinUrl(this.apiBase, endpoints.refresh), {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new EiaError(`토큰 갱신 실패(${res.status})`, res.status);
    return unwrapEnvelope<{ token: string; expiresAt: string }>(await res.json());
  }

  /** SSE 스트림 — GET endpoints.stream?token=. EventSource 헤더 미지원 → 쿼리 토큰(EIA §8.3). */
  openStream(
    endpoints: InteractionEndpoints,
    token: string,
    handlers: {
      onEvent: (name: string, data: unknown) => void;
      onError?: (e: unknown) => void;
    },
    lastEventId?: string | number,
  ): EventSourceLike {
    const url = new URL(joinUrl(this.apiBase, endpoints.stream), this.apiBase || undefined);
    url.searchParams.set("token", token);
    if (lastEventId != null) url.searchParams.set("lastEventId", String(lastEventId));
    const es = this.esFactory(url.toString());
    const names = [
      "execution.started",
      "execution.waiting_for_input",
      "execution.ai_message",
      "execution.message",
      "execution.user_message",
      "execution.resumed",
      "execution.completed",
      "execution.failed",
      "execution.cancelled",
      "execution.replay_unavailable",
    ];
    for (const name of names) {
      es.addEventListener(name, (ev: MessageEvent) => {
        handlers.onEvent(name, parseData(ev.data));
      });
    }
    if (handlers.onError) {
      es.addEventListener("error", (e) => handlers.onError!(e));
    }
    return es;
  }
}

export class EiaError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    /**
     * 실패 응답 본문 전체. `identityInvalidReason` · `isIdentityInvalidError` · 검증 오류 문구 추출이 읽는다.
     * 서버 본문이므로 **로그 · 오류 보고에 통째로 싣지 않는다.** 필요한 필드만 골라 쓴다.
     */
    public readonly detail?: unknown,
  ) {
    super(message);
    this.name = "EiaError";
  }
}

/**
 * 토큰 갱신 실패가 **재시도로 살아날 수 없는 종류인가** — `401`(만료·jti blacklist) 또는
 * `410`(`EXECUTION_TERMINATED`) 이면 참.
 *
 * 그 외(네트워크 오류·5xx)는 **일시적**이므로 재시도 가치가 있다. 이 구분을 넓게 잡으면
 * 일시적 장애가 살아있는 대화를 끝내고(`webchat-boot-single-flight` 사고), 좁게 잡으면
 * 죽은 토큰으로 무한 재시도한다.
 *
 * **공유하는 이유**: 같은 판정이 재로드 복구(`use-widget` `recoverFromExpiredToken`)와 주기
 * 갱신(`use-token-refresh` 의 실패 재예약) 두 곳에 필요하다. 한쪽만 고치는 것이 이 브랜치가
 * 반복해 낸 결함이라(호출부 비대칭 CRITICAL 2회) 술어를 한 자리에 둔다.
 */
export function isTerminalAuthError(err: unknown): boolean {
  return err instanceof EiaError && (err.status === 401 || err.status === 410);
}

/**
 * 시작 요청이 고객 식별 검증에서 거부됐는가 — `401` 이고 본문 `error.code` 가 `WEBCHAT_IDENTITY_INVALID` 면 참이다
 * (REQ-WCIDENT-034). 웹훅 인증 실패 `AUTH_FAILED` 같은 다른 `401` 과는 코드로만 갈린다.
 */
export function isIdentityInvalidError(err: unknown): boolean {
  if (!(err instanceof EiaError) || err.status !== 401) return false;
  const body = err.detail as { error?: { code?: unknown } } | undefined;
  return body?.error?.code === "WEBCHAT_IDENTITY_INVALID";
}

/** 시작을 받지 않는 상태의 서버 코드. 인스턴스(트리거)가 꺼졌거나 연결 워크플로우가 비활성이다. */
const START_UNAVAILABLE_CODES: ReadonlySet<unknown> = new Set(["TRIGGER_INACTIVE", "WORKFLOW_INACTIVE"]);

/**
 * 시작 요청이 「지금은 받지 않는다」로 거부됐는가. `410` 이고 본문 `error.code` 가 `TRIGGER_INACTIVE` 나
 * `WORKFLOW_INACTIVE` 면 참이다(REQ-WCWIDGET-057). 둘 중 어느 쪽인지는 돌려주지 않는다. 방문자에게 알리지 않기 때문이다.
 */
export function isStartUnavailableError(err: unknown): boolean {
  if (!(err instanceof EiaError) || err.status !== 410) return false;
  const body = err.detail as { error?: { code?: unknown } } | undefined;
  return START_UNAVAILABLE_CODES.has(body?.error?.code);
}

/**
 * 고객 식별 거부 사유(`error.details.reason`, 예: `expired`). 진단 로그에만 쓴다. 없으면 `"unknown"`.
 * 사유는 서버가 정한 짧은 코드라 서명 · 시크릿을 담지 않는다(CLE-WEBCHAT-IDENTITY 「실패 처리」).
 */
export function identityInvalidReason(err: unknown): string {
  const body = err instanceof EiaError ? (err.detail as { error?: { details?: { reason?: unknown } } } | undefined) : undefined;
  const reason = body?.error?.details?.reason;
  return typeof reason === "string" ? reason : "unknown";
}

/**
 * Form 제출의 `400 VALIDATION_ERROR` 응답에서 필드별 문구를 꺼낸다(REQ-WCWIDGET-041).
 *
 * 응답 본문은 `{error:{code:"VALIDATION_ERROR", details:[{field, message, code}]}}` 다(EIA 수신 API).
 * `details[].message` 는 EIA 가 사용자에게 보이려고 만든 검증 문구라 그대로 쓴다. 같은 필드가 여러 번
 * 나오면 첫 문구를 쓴다.
 *
 * @returns `field → message`. 이 형태가 아니거나 쓸 수 있는 항목이 없으면 `undefined` 다. 호출부는
 *   `undefined` 를 일반 명령 실패로 다룬다.
 */
export function validationFieldErrors(err: unknown): Record<string, string> | undefined {
  if (!(err instanceof EiaError) || err.status !== 400) return undefined;
  const body = err.detail as { error?: { code?: unknown; details?: unknown } } | undefined;
  if (body?.error?.code !== "VALIDATION_ERROR" || !Array.isArray(body.error.details)) return undefined;
  // 서버가 필드 이름을 정하므로 `constructor` · `toString` · `__proto__` 도 올 수 있다. 프로토타입이 없는
  // 객체로 만들어 `in` 검사와 대입이 그 이름들에서 오동작하지 않게 한다.
  const out: Record<string, string> = Object.create(null);
  for (const d of body.error.details as Array<{ field?: unknown; message?: unknown }>) {
    if (typeof d?.field !== "string" || typeof d.message !== "string" || !d.message) continue;
    if (!Object.hasOwn(out, d.field)) {
      // `__proto__` 는 일반 대입이 무시되므로 own 속성으로 정의한다.
      Object.defineProperty(out, d.field, { value: d.message, enumerable: true, writable: true, configurable: true });
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 명령 실패의 처리 갈래. `sendCommand` 가 이 값으로 분기한다. */
export type CommandErrorKind = "gone" | "unauthorized" | "conflict" | "other";

/** `interact` 가 던진 오류를 처리 갈래로 나눈다(410 종료 확정 · 401 토큰 갱신 · 409 재동기화 · 그 밖). */
export function classifyCommandError(err: unknown): CommandErrorKind {
  if (!(err instanceof EiaError)) return "other";
  if (err.status === 410) return "gone";
  if (err.status === 401) return "unauthorized";
  if (err.status === 409) return "conflict";
  return "other";
}

/**
 * 로그로 내보낼 문자열에서 **쿼리의 per_execution 토큰을 지운다**.
 *
 * SSE 는 `EventSource` 가 헤더를 못 실어 토큰을 쿼리로 보낸다(위 `openStream`, EIA §8.3).
 * 그래서 그 URL 이 들어간 예외 메시지를 그대로 찍으면 **단명 토큰이 브라우저 콘솔에 남는다**
 * (ai-review `18_23_54` security).
 *
 * **근거 정정**: 처음 이 주석은 "호스트 페이지의 다른 스크립트가 그 콘솔을 읽을 수 있다" 고
 * 적었는데 **그건 틀렸다** — 위젯은 cross-origin iframe 이라 호스트 realm 의 스크립트가 이
 * realm 의 `console` 을 패치하거나 읽을 수 없다. 실제 노출면은 그보다 좁다: devtools 를 여는
 * 사람, 콘솔을 수집하는 브라우저 확장, 버그 리포트에 첨부되는 콘솔 덤프·스크린샷, 그리고
 * 위젯을 **같은 origin 에 임베드**하는 배포. 좁아졌다고 해서 단명 자격증명을 로그에 남길
 * 이유는 없으므로 방어는 그대로 둔다.
 *
 * `token` 만 지우고 `lastEventId` 같은 인접 파라미터는 건드리지 않는다 — 지울 것만 지운다.
 */
export function redactToken(text: string): string {
  return text.replace(/([?&]token=)[^&\s"']+/gi, "$1<redacted>");
}

function parseData(data: unknown): unknown {
  if (typeof data !== "string") return data;
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

async function safeJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}
