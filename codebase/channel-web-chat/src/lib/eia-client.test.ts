import { describe, it, expect, vi } from "vitest";
import { classifyCommandError, EiaClient, EiaError, isIdentityInvalidError, isStartUnavailableError, isTerminalAuthError, redactToken, unwrapEnvelope, validationFieldErrors, type CommandErrorKind, type EventSourceLike } from "./eia-client";
import type { InteractionEndpoints } from "./eia-types";

const endpoints: InteractionEndpoints = {
  stream: "/api/external/executions/e1/stream",
  submit: "/api/external/executions/e1/interact",
  status: "/api/external/executions/e1",
  cancel: "/api/external/executions/e1/cancel",
  refresh: "/api/external/executions/e1/refresh-token",
};

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

// ────────────────────────────────────────────────────────────────────────────
// unwrapEnvelope 헬퍼 직접 단위 테스트
// ────────────────────────────────────────────────────────────────────────────
describe("unwrapEnvelope", () => {
  it("정상 { data } 봉투 언랩", () => {
    expect(unwrapEnvelope<{ name: string }>({ data: { name: "ok" } })).toEqual({ name: "ok" });
  });

  it("{ data: null } — null 을 그대로 반환", () => {
    expect(unwrapEnvelope<null>({ data: null })).toBeNull();
  });

  it("null 입력 — null 그대로 반환 (봉투 없음 경로)", () => {
    expect(unwrapEnvelope<null>(null)).toBeNull();
  });

  it("배열 입력 — data 키 없으므로 배열 그대로 반환", () => {
    expect(unwrapEnvelope<number[]>([1, 2, 3])).toEqual([1, 2, 3]);
  });

  it("원시형(string) 입력 — 그대로 반환", () => {
    expect(unwrapEnvelope<string>("raw")).toBe("raw");
  });

  it("봉투 없는 객체 — 객체 그대로 반환 (하위 호환)", () => {
    const body = { executionId: "e1" };
    expect(unwrapEnvelope<typeof body>(body)).toBe(body);
  });

  it("{ data: [] } — 배열 data 언랩", () => {
    expect(unwrapEnvelope<unknown[]>({ data: [1, 2] })).toEqual([1, 2]);
  });

  it("{ data: undefined } — undefined 반환 ('data' 키 존재하므로 언랩 경로 진입)", () => {
    expect(unwrapEnvelope<undefined>({ data: undefined })).toBeUndefined();
  });

  it("{ data: 0 } — 0(falsy 숫자) 반환", () => {
    expect(unwrapEnvelope<number>({ data: 0 })).toBe(0);
  });

  it("{ data: false } — false(falsy 불리언) 반환", () => {
    expect(unwrapEnvelope<boolean>({ data: false })).toBe(false);
  });
});

describe("startConversation", () => {
  it("전역 TransformInterceptor `{ data }` 봉투를 언랩해 반환 + 올바른 URL/메서드", async () => {
    // 실제 백엔드 응답은 전역 TransformInterceptor 로 `{ data: {...} }` 래핑됨 (webhook §3.1 SoT).
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(202, {
        data: {
          executionId: "e1",
          status: "pending",
          interaction: { token: "iext_x", expiresAt: "2026-01-01", endpoints },
        },
      }),
    );
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    // W5: §R6 eager 시작 — payload 에 firstMessage 를 포함하지 않는다(폐기). profile 만 포함.
    const res = await client.startConversation("path-1", { profile: { a: 1 } });
    expect(res.executionId).toBe("e1");
    expect(res.interaction?.token).toBe("iext_x");
    expect(res.interaction?.endpoints.stream).toBe(endpoints.stream);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.test/api/hooks/path-1");
    expect(init.method).toBe("POST");
    // firstMessage 가 payload 에 포함되지 않아야 한다(§R6 계약).
    expect(JSON.parse(init.body)).not.toHaveProperty("firstMessage");
    expect(JSON.parse(init.body)).toMatchObject({ profile: { a: 1 } });
  });

  it("봉투 없는 응답도 그대로 수용 (하위 호환·방어)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(202, {
        executionId: "e1",
        interaction: { token: "iext_x", expiresAt: "2026-01-01", endpoints },
      }),
    );
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    const res = await client.startConversation("path-1", {});
    expect(res.executionId).toBe("e1");
    expect(res.interaction?.token).toBe("iext_x");
  });

  it("비-2xx → EiaError(status)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(429, {}));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    await expect(client.startConversation("p", {})).rejects.toMatchObject({ status: 429 });
  });

  // 고객 식별(REQ-WCIDENT-028 · REQ-WCSESS-005) — 시작 본문은 `{ profile, identity }` 이고 identity 는 있을 때만 싣는다.
  it("identity 를 받으면 profile 과 함께 본문에 싣는다", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(202, { data: { executionId: "e1" } }));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    const identity = { userId: "member-7", issuedAt: 1764720000, signature: "sig-abc" };
    await client.startConversation("p", { profile: { a: 1 }, identity });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ profile: { a: 1 }, identity });
  });

  it("identity 가 없으면 본문에 identity 키를 두지 않는다", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(202, { data: { executionId: "e1" } }));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    await client.startConversation("p", { profile: { a: 1 } });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).not.toHaveProperty("identity");
  });

  it("실패 응답 본문을 EiaError.detail 로 넘긴다(401 WEBCHAT_IDENTITY_INVALID 판정용)", async () => {
    const body = {
      error: { code: "WEBCHAT_IDENTITY_INVALID", message: "x", requestId: "r1", details: { reason: "expired" } },
    };
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(401, body));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    const err = await client.startConversation("p", {}).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 401, detail: body });
    expect(isIdentityInvalidError(err)).toBe(true);
  });

  it("실패 응답 본문이 JSON 이 아니어도 status 로 던진다", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("oops", { status: 502 }));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    await expect(client.startConversation("p", {})).rejects.toMatchObject({ status: 502, detail: undefined });
  });
});

describe("isIdentityInvalidError — 고객 식별 거부 판정(REQ-WCIDENT-034)", () => {
  const invalid = { error: { code: "WEBCHAT_IDENTITY_INVALID", details: { reason: "bad_signature" } } };
  it.each<[string, unknown, boolean]>([
    ["401 + WEBCHAT_IDENTITY_INVALID", new EiaError("x", 401, invalid), true],
    ["401 이지만 다른 코드(AUTH_FAILED)", new EiaError("x", 401, { error: { code: "AUTH_FAILED" } }), false],
    ["401 이지만 본문 없음", new EiaError("x", 401), false],
    ["같은 코드지만 401 이 아님", new EiaError("x", 403, invalid), false],
    ["EiaError 가 아님", new Error("WEBCHAT_IDENTITY_INVALID"), false],
  ])("%s → %s", (_name, err, expected) => {
    expect(isIdentityInvalidError(err)).toBe(expected);
  });
});

describe("isStartUnavailableError — 꺼진 인스턴스 · 비활성 워크플로우의 시작 거부 판정(REQ-WCWIDGET-057)", () => {
  const body = (code: string) => ({ error: { code, message: "서버 원문" } });
  it.each<[string, unknown, boolean]>([
    ["410 + TRIGGER_INACTIVE", new EiaError("x", 410, body("TRIGGER_INACTIVE")), true],
    ["410 + WORKFLOW_INACTIVE", new EiaError("x", 410, body("WORKFLOW_INACTIVE")), true],
    ["410 이지만 다른 코드(EXECUTION_TERMINATED)", new EiaError("x", 410, body("EXECUTION_TERMINATED")), false],
    ["410 이지만 본문 없음", new EiaError("x", 410), false],
    ["410 이지만 code 가 객체 프로토타입 이름", new EiaError("x", 410, body("constructor")), false],
    ["같은 코드지만 410 이 아님", new EiaError("x", 409, body("TRIGGER_INACTIVE")), false],
    ["EiaError 가 아님", new Error("TRIGGER_INACTIVE"), false],
  ])("%s → %s", (_name, err, expected) => {
    expect(isStartUnavailableError(err)).toBe(expected);
  });
});

describe("interact", () => {
  it("Bearer 토큰으로 명령 제출", async () => {
    // interact 는 void 반환(응답 body 미소비) → { data } 봉투 언랩 불필요. raw shape 사용 의도적.
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(202, { accepted: true }));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    await client.interact(endpoints, "iext_x", { command: "submit_message", message: "안녕" });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.test/api/external/executions/e1/interact");
    expect(init.headers.authorization).toBe("Bearer iext_x");
    expect(JSON.parse(init.body)).toMatchObject({ command: "submit_message", message: "안녕" });
  });

  it("410 → 종료 에러", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(410, {}));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    await expect(
      client.interact(endpoints, "t", { command: "end_conversation" }),
    ).rejects.toMatchObject({ status: 410 });
  });
});

describe("openStream", () => {
  it("토큰 쿼리 + 이벤트 파싱", () => {
    const listeners: Record<string, (e: MessageEvent) => void> = {};
    let createdUrl = "";
    const es: EventSourceLike = {
      addEventListener: (t, l) => {
        listeners[t] = l;
      },
      close: () => {},
    };
    const client = new EiaClient({
      apiBase: "https://api.test",
      eventSourceFactory: (url) => {
        createdUrl = url;
        return es;
      },
    });
    const onEvent = vi.fn();
    client.openStream(endpoints, "iext_x", { onEvent });
    expect(createdUrl).toContain("/api/external/executions/e1/stream");
    expect(createdUrl).toContain("token=iext_x");

    listeners["execution.ai_message"]?.({ data: JSON.stringify({ text: "응답" }) } as MessageEvent);
    expect(onEvent).toHaveBeenCalledWith("execution.ai_message", { text: "응답" });
  });

  it("error 이벤트를 onError 로 전달(SSE/CORS 실패 가시화 seam)", () => {
    const listeners: Record<string, (e: MessageEvent) => void> = {};
    const es: EventSourceLike = {
      addEventListener: (t, l) => {
        listeners[t] = l;
      },
      close: () => {},
    };
    const client = new EiaClient({
      apiBase: "https://api.test",
      eventSourceFactory: () => es,
    });
    const onError = vi.fn();
    client.openStream(endpoints, "iext_x", { onEvent: vi.fn(), onError });
    const errEvent = { type: "error" } as unknown as MessageEvent;
    listeners["error"]?.(errEvent);
    expect(onError).toHaveBeenCalledWith(errEvent);
  });
});

describe("getStatus", () => {
  it("`{ data }` 봉투를 언랩해 상태 객체 반환", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse(200, { data: { status: "running", seq: 3 } }));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    const r = await client.getStatus(endpoints, "iext_x");
    expect(r.status).toBe("running");
    expect(r.seq).toBe(3);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.test" + endpoints.status);
    expect(init.headers.authorization).toBe("Bearer iext_x");
  });

  it("410 → 종료 에러", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(410, {}));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    await expect(client.getStatus(endpoints, "t")).rejects.toMatchObject({ status: 410 });
  });

  it("비-410 에러(500) → EiaError", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(500, {}));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    await expect(client.getStatus(endpoints, "t")).rejects.toMatchObject({
      name: "EiaError",
      status: 500,
    });
  });

  it("비-410 에러(401) → EiaError", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(401, {}));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    await expect(client.getStatus(endpoints, "t")).rejects.toMatchObject({
      name: "EiaError",
      status: 401,
    });
  });
});

describe("refreshToken", () => {
  it("`{ data }` 봉투를 언랩해 새 토큰 반환", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse(200, { data: { token: "iext_new", expiresAt: "2026" } }));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    const r = await client.refreshToken(endpoints, "old");
    expect(r.token).toBe("iext_new");
    expect(r.expiresAt).toBe("2026");
  });

  it("401 → EiaError (토큰 무효/만료)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(401, {}));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    await expect(client.refreshToken(endpoints, "expired")).rejects.toMatchObject({
      name: "EiaError",
      status: 401,
    });
  });

  it("403 → EiaError (권한 없음)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(403, {}));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    await expect(client.refreshToken(endpoints, "t")).rejects.toMatchObject({
      name: "EiaError",
      status: 403,
    });
  });

  it("500 → EiaError (서버 오류)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(500, {}));
    const client = new EiaClient({ apiBase: "https://api.test", fetchImpl });
    await expect(client.refreshToken(endpoints, "t")).rejects.toMatchObject({
      name: "EiaError",
      status: 500,
    });
  });
});

describe("EiaError", () => {
  it("status/detail 보존", () => {
    const e = new EiaError("x", 400, { fieldErrors: [] });
    expect(e.status).toBe(400);
    expect(e.detail).toEqual({ fieldErrors: [] });
  });
});

describe("isTerminalAuthError — 재시도해도 못 사는 실패인가", () => {
  it("`EiaError` 의 `401`·`410` 만 참", () => {
    expect(isTerminalAuthError(new EiaError("expired", 401))).toBe(true);
    expect(isTerminalAuthError(new EiaError("terminated", 410))).toBe(true);
    expect(isTerminalAuthError(new EiaError("server", 500))).toBe(false);
    expect(isTerminalAuthError(new TypeError("network down"))).toBe(false);
  });

  /**
   * **`instanceof` 가드 축** — 이게 없으면 `.status` 만 가진 아무 객체가 종단으로 판정된다.
   *
   * 기존 비-종단 케이스가 전부 `.status` 자체가 없는 `TypeError`/`Error` 라서, 가드를 지우는
   * 뮤턴트가 전 스위트 429/429 를 통과했다(실측, ai-review `18_23_54` testing). 그 축을
   * 가르려면 **`.status` 는 있고 `EiaError` 는 아닌** 값이 필요하다.
   */
  it("`.status` 를 가진 비-`EiaError` 는 종단이 아니다 — 타입 가드가 장식이 아님", () => {
    const ducked = Object.assign(new Error("looks like one"), { status: 401 });
    expect(isTerminalAuthError(ducked)).toBe(false);
    expect(isTerminalAuthError({ status: 410 })).toBe(false);
  });
});

describe("redactToken — 로그에 단명 토큰을 남기지 않는다", () => {
  it("쿼리의 `token` 값을 지운다(다른 파라미터는 보존)", () => {
    const msg = "Failed to construct EventSource: https://api.test/api/x/stream?token=iext_secret&lastEventId=0";
    const out = redactToken(msg);
    expect(out).not.toContain("iext_secret");
    expect(out).toContain("token=<redacted>");
    expect(out).toContain("lastEventId=0"); // 지울 것만 지운다
  });

  it("토큰이 없으면 그대로 둔다", () => {
    expect(redactToken("plain message")).toBe("plain message");
  });
});

describe("validationFieldErrors — Form 검증 실패의 필드 문구(REQ-WCWIDGET-041)", () => {
  const validation = (details: unknown, status = 400, code = "VALIDATION_ERROR") =>
    new EiaError(`명령 실패(${status})`, status, { error: { code, message: "검증 실패", details } });

  it("details[] 를 field → message 로 꺼낸다", () => {
    const err = validation([{ field: "email", message: "이메일 형식이 아니에요", code: "INVALID_FIELD" }]);
    expect(validationFieldErrors(err)).toEqual({ email: "이메일 형식이 아니에요" });
  });

  it("같은 필드가 여러 번 나오면 첫 문구를 쓴다", () => {
    const err = validation([
      { field: "age", message: "첫 문구", code: "INVALID_FIELD" },
      { field: "age", message: "둘째 문구", code: "INVALID_FIELD" },
      { field: "name", message: "이름 필요", code: "INVALID_FIELD" },
    ]);
    expect(validationFieldErrors(err)).toEqual({ age: "첫 문구", name: "이름 필요" });
  });

  it("프로토타입 키 이름(constructor · toString · __proto__)도 필드 문구로 남긴다", () => {
    const out = validationFieldErrors(
      validation([
        { field: "constructor", message: "c 문구", code: "INVALID_FIELD" },
        { field: "toString", message: "t 문구", code: "INVALID_FIELD" },
        { field: "__proto__", message: "p 문구", code: "INVALID_FIELD" },
      ]),
    );
    expect(out).toBeDefined();
    expect(Object.hasOwn(out!, "constructor")).toBe(true);
    expect(out!.constructor).toBe("c 문구");
    expect(out!.toString).toBe("t 문구");
    expect(Object.getOwnPropertyDescriptor(out!, "__proto__")?.value).toBe("p 문구");
  });

  it("쓸 수 없는 항목은 건너뛰고 남는 것이 없으면 undefined", () => {
    expect(validationFieldErrors(validation([{ field: 1, message: "x" }, { field: "a", message: "" }, null]))).toBeUndefined();
    expect(validationFieldErrors(validation([]))).toBeUndefined();
    expect(validationFieldErrors(validation(undefined))).toBeUndefined();
  });

  it("400 VALIDATION_ERROR 가 아니면 undefined", () => {
    const details = [{ field: "a", message: "x", code: "INVALID_FIELD" }];
    expect(validationFieldErrors(validation(details, 400, "MESSAGE_TOO_LONG"))).toBeUndefined();
    expect(validationFieldErrors(validation(details, 409))).toBeUndefined();
    expect(validationFieldErrors(new EiaError("명령 실패(400)", 400, undefined))).toBeUndefined();
    expect(validationFieldErrors(new TypeError("Failed to fetch"))).toBeUndefined();
  });
});

describe("classifyCommandError — 명령 실패의 처리 갈래(REQ-WCSESS-037~040)", () => {
  // `sendCommand` 의 실패 처리가 이 값 하나로 갈린다. 통합 테스트는 갈래마다 한두 상태코드만 지나가서
  // 경계(예: 400 · 403 · 404 가 `other` 인지)를 직접 겨누는 자리가 없었다(CLE-T-9FTSZW).
  it.each<[string, CommandErrorKind, unknown]>([
    ["410", "gone", new EiaError("gone", 410, undefined)],
    ["401", "unauthorized", new EiaError("unauthorized", 401, undefined)],
    ["409", "conflict", new EiaError("conflict", 409, undefined)],
    ["400", "other", new EiaError("bad request", 400, undefined)],
    ["403", "other", new EiaError("forbidden", 403, undefined)],
    ["404", "other", new EiaError("not found", 404, undefined)],
    ["429", "other", new EiaError("rate limited", 429, undefined)],
    ["500", "other", new EiaError("server", 500, undefined)],
    ["503", "other", new EiaError("unavailable", 503, undefined)],
    ["네트워크(TypeError)", "other", new TypeError("Failed to fetch")],
    ["상태코드 없는 Error", "other", new Error("boom")],
    ["문자열", "other", "boom"],
    ["null", "other", null],
  ])("%s → %s", (_, kind, err) => {
    expect(classifyCommandError(err)).toBe(kind);
  });
});
