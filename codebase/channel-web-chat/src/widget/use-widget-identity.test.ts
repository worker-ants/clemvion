import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useWidget } from "./use-widget";

/**
 * 고객 식별 전달과 차단(CLE-WEBCHAT-IDENTITY 「위젯 처리」, CLE-T-1825BB).
 *
 * - 시작 요청 본문은 `{ profile, identity }` 이고 `identity` 는 부팅 설정에 있을 때만 싣는다(REQ-WCIDENT-028).
 * - 위젯 세션에는 시작 때 보낸 `identity.userId` 를 둔다(REQ-WCIDENT-029 · REQ-WCSESS-015).
 * - 부팅 · `wc:boot` 재전송의 `userId` 가 세션의 값과 다르면 복원하지 않고 이전 실행을 정리한다(REQ-WCIDENT-030).
 *   같으면 대화를 유지하고 새 서명을 다음 시작에 쓴다(REQ-WCIDENT-031).
 * - `identityRequired` 인데 `identity` 가 없거나, 시작 요청이 `401 WEBCHAT_IDENTITY_INVALID` 를 받으면
 *   `blocked` 가 된다(REQ-WCIDENT-033 · 034).
 *
 * 쿼리 폴백(`configFromQuery`)은 iframe src 쿼리로 먼저 부팅한다. 쿼리에는 `identity` 가 없으므로 그 부팅은
 * 회원을 모른다. 그래서 차단 · 회원 비교는 `wc:boot` 만 한다.
 */

const SESSION_API_BASE = "http://api.test/api";
const STORE_KEY = "clemvion-web-chat:session:t1";
const ENDPOINTS = {
  stream: "/api/external/executions/e1/stream",
  submit: "/api/external/executions/e1/interact",
  status: "/api/external/executions/e1",
  cancel: "/api/external/executions/e1/cancel",
  refresh: "/api/external/executions/e1/refresh-token",
};
const HOUR_MS = 60 * 60 * 1000;

const ID_A = { userId: "member-a", issuedAt: 1764720000, signature: "sig-a1" };
const ID_A_RESIGNED = { userId: "member-a", issuedAt: 1764723600, signature: "sig-a2" };
const ID_B = { userId: "member-b", issuedAt: 1764720000, signature: "sig-b1" };

type Respond = () => Promise<Response>;

interface ServerOptions {
  /** 임베드 설정 응답의 `identityRequired`. 생략하면 조회가 실패한다(fail-open). */
  identityRequired?: boolean;
  /** 시작 요청 응답. 호출마다 하나씩 꺼내 쓰고, 다 쓰면 기본 202 를 낸다. */
  webhook?: Respond[];
  /** 임베드 설정 응답을 이 Promise 가 풀릴 때까지 붙잡는다(조회 중 경합을 만든다). */
  embedGate?: { current: Promise<void> | null };
}

function json(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

function started(): Response {
  return json(202, {
    data: {
      executionId: "e1",
      status: "pending",
      interaction: { token: "iext_new", expiresAt: new Date(Date.now() + HOUR_MS).toISOString(), endpoints: ENDPOINTS },
    },
  });
}

function installServer(opts: ServerOptions = {}) {
  const webhookQueue = [...(opts.webhook ?? [])];
  const fetchMock = vi.fn((url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/embed-config")) {
      if (opts.identityRequired === undefined) return Promise.reject(new Error("no embed-config"));
      const res = json(200, { data: { allowlist: [], enforce: false, identityRequired: opts.identityRequired } });
      const gate = opts.embedGate?.current;
      return gate ? gate.then(() => res) : Promise.resolve(res);
    }
    if (u.includes("/api/hooks/") && init?.method === "POST") {
      const next = webhookQueue.shift();
      return next ? next() : Promise.resolve(started());
    }
    if (u.includes("/interact")) return Promise.resolve(json(202, {}));
    if (u.endsWith("/api/external/executions/e1") && (init?.method ?? "GET") === "GET") {
      return Promise.resolve(json(200, { data: { status: "running" } }));
    }
    return Promise.reject(new Error(`unexpected fetch ${u}`));
  });
  vi.stubGlobal("fetch", fetchMock);

  const calls = (pred: (url: string, init?: RequestInit) => boolean) =>
    fetchMock.mock.calls.filter((c) => pred(String(c[0]), c[1] as RequestInit | undefined));
  const commands = () =>
    calls((u) => u.includes("/interact")).map((c) => {
      const init = c[1] as RequestInit;
      return {
        authorization: (init.headers as Record<string, string>).authorization,
        body: JSON.parse(String(init.body)) as { command: string; reason?: string },
      };
    });
  return {
    fetchMock,
    /** 시작 요청 본문들(보낸 순서). */
    startBodies: () =>
      calls((u, i) => u.includes("/api/hooks/") && i?.method === "POST").map((c) =>
        JSON.parse(String((c[1] as RequestInit).body)),
      ),
    /** 명령 요청들 — 토큰과 본문. */
    commands,
    /** 지금까지 보낸 `cancel` 명령 수. */
    cancelCount: () => commands().filter((c) => c.body.command === "cancel").length,
    /** 임베드 설정을 조회한 횟수. 부팅 시도가 조회까지 갔는지 본다. */
    embedCheckCount: () => calls((u) => u.includes("/embed-config")).length,
    statusCalls: () => calls((u, i) => u.endsWith("/api/external/executions/e1") && (i?.method ?? "GET") === "GET"),
  };
}

/** 만든 SSE 를 모두 기억한다. 몇 번 열렸는지 · 어떤 토큰으로 열렸는지 · 닫혔는지를 본다. */
function installEventSources() {
  const opened: Array<{ url: string; closed: boolean }> = [];
  vi.stubGlobal(
    "EventSource",
    class {
      private readonly rec: { url: string; closed: boolean };
      constructor(url: string) {
        this.rec = { url: String(url), closed: false };
        opened.push(this.rec);
      }
      addEventListener() {}
      close() {
        this.rec.closed = true;
      }
    } as unknown as typeof EventSource,
  );
  return opened;
}

function boot(extra: Record<string, unknown> = {}) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "http://host.test",
        data: {
          type: "wc:boot",
          payload: { apiBase: SESSION_API_BASE, triggerEndpointPath: "t1", profile: { plan: "free" }, ...extra },
        },
      }),
    );
  });
}

function sendHostCommand(action: string) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { origin: "http://host.test", data: { type: "wc:command", payload: { action } } }),
    );
  });
}

function storeSession(fields: Record<string, unknown>) {
  window.sessionStorage.setItem(
    STORE_KEY,
    JSON.stringify({
      executionId: "e1",
      token: "iext_prev",
      expiresAt: new Date(Date.now() + HOUR_MS).toISOString(),
      apiBase: SESSION_API_BASE,
      endpoints: ENDPOINTS,
      ...fields,
    }),
  );
}

function stored(): Record<string, unknown> | null {
  const raw = window.sessionStorage.getItem(STORE_KEY);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
}

/**
 * 대기 중인 비동기 체인을 모두 흘려보낸다. 「일어나지 않았다」는 단언 앞에서도 쓰므로 macrotask 를 여러 틱 돌린다.
 * 한 틱이면 그 사이 타이머를 거치는 늦은 요청을 놓친다.
 */
async function flushAsync() {
  await act(async () => {
    for (let tick = 0; tick < 5; tick += 1) await new Promise((r) => setTimeout(r, 0));
  });
}

/** 부팅 → 패널 열기 → SSE 가 열릴 때까지(대화 확립). */
async function establish(result: { current: ReturnType<typeof useWidget> }, opened: Array<{ url: string }>, identity?: unknown) {
  boot(identity === undefined ? {} : { identity });
  await waitFor(() => expect(result.current.config).not.toBeNull());
  act(() => result.current.actions.open());
  await waitFor(() => expect(opened.length).toBe(1));
}

beforeEach(() => {
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("시작 요청에 identity 를 싣는다", () => {
  it("wc:boot 의 identity 를 profile 과 함께 시작 본문에 싣고, 위젯 세션에 userId 를 둔다", async () => {
    const server = installServer();
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());

    await establish(result, opened, ID_A);

    expect(server.startBodies()).toEqual([{ profile: { plan: "free" }, identity: ID_A }]);
    expect(stored()?.userId).toBe("member-a");
  });

  it("identity 가 없으면 시작 본문에 identity 키가 없고 위젯 세션 userId 는 null 이다", async () => {
    const server = installServer();
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());

    await establish(result, opened);

    expect(server.startBodies()).toEqual([{ profile: { plan: "free" } }]);
    expect(stored()?.userId).toBeNull();
  });

  it("identity 는 시작 요청에만 싣는다 — 상태 조회 · 명령 · SSE 에는 없다", async () => {
    const server = installServer();
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());

    await establish(result, opened, ID_A);
    await act(async () => {
      await result.current.actions.endConversation();
    });

    const nonStart = server.fetchMock.mock.calls.filter(
      (c) => !(String(c[0]).includes("/api/hooks/") && (c[1] as RequestInit | undefined)?.method === "POST"),
    );
    expect(server.commands().length).toBeGreaterThan(0);
    for (const [url, init] of nonStart) {
      expect(String(url)).not.toContain("sig-a1");
      expect(String((init as RequestInit | undefined)?.body ?? "")).not.toContain("sig-a1");
    }
    expect(opened[0].url).not.toContain("sig-a1");
  });

  it("updateProfile 뒤에도 identity 를 잃지 않는다", async () => {
    const server = installServer();
    installEventSources();
    const { result } = renderHook(() => useWidget());

    boot({ identity: ID_A });
    await waitFor(() => expect(result.current.config).not.toBeNull());
    act(() => result.current.actions.updateProfile({ tier: "gold" }));
    act(() => result.current.actions.open());

    await waitFor(() => expect(server.startBodies()).toHaveLength(1));
    expect(server.startBodies()[0]).toEqual({ profile: { plan: "free", tier: "gold" }, identity: ID_A });
  });
});

describe("회원이 바뀔 때 — wc:boot 재전송", () => {
  it("같은 userId 면 대화를 유지하고(cancel 없음) 새 서명을 다음 시작에 쓴다", async () => {
    const server = installServer();
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());
    await establish(result, opened, ID_A);
    const phase = result.current.state.phase;

    boot({ identity: ID_A_RESIGNED });
    await flushAsync();

    expect(server.commands()).toEqual([]);
    expect(opened[0].closed).toBe(false);
    expect(result.current.state.phase).toBe(phase);
    expect(server.startBodies()).toHaveLength(1);

    // 다음 시작(새 대화)은 새 서명을 싣는다.
    sendHostCommand("resetSession");
    await waitFor(() => expect(server.startBodies()).toHaveLength(2));
    expect(server.startBodies()[1].identity).toEqual(ID_A_RESIGNED);
  });

  it("다른 userId 면 확립된 대화에 best-effort cancel 을 보내고 SSE 를 닫고, 패널이 열려 있으면 바로 새로 시작한다", async () => {
    const server = installServer();
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());
    await establish(result, opened, ID_A);

    boot({ identity: ID_B });

    await waitFor(() => expect(server.startBodies()).toHaveLength(2));
    expect(server.commands()).toEqual([
      { authorization: "Bearer iext_new", body: { command: "cancel", reason: "identity_changed" } },
    ]);
    expect(opened[0].closed).toBe(true);
    expect(server.startBodies()[1].identity).toEqual(ID_B);
    await waitFor(() => expect(stored()?.userId).toBe("member-b"));
    expect(result.current.state.open).toBe(true);
  });

  it("로그아웃(identity 없는 wc:boot)도 다른 회원이다 — 패널이 접혀 있으면 다음에 열 때 시작한다", async () => {
    const server = installServer();
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());
    await establish(result, opened, ID_A);
    act(() => result.current.actions.close());

    boot();
    await waitFor(() => expect(server.commands()).toHaveLength(1));
    await flushAsync();

    expect(server.commands()[0].body).toEqual({ command: "cancel", reason: "identity_changed" });
    expect(opened[0].closed).toBe(true);
    expect(stored()).toBeNull();
    expect(server.startBodies()).toHaveLength(1);
    expect(result.current.state.phase).toBe("collapsed");
    expect(result.current.state.messages).toEqual([]);

    act(() => result.current.actions.open());
    await waitFor(() => expect(server.startBodies()).toHaveLength(2));
    expect(server.startBodies()[1]).not.toHaveProperty("identity");
  });

  it("시작 응답을 기다리는 중(booting)에 회원이 바뀌면 cancel 없이 새로 시작하고 옛 응답은 버린다", async () => {
    let releaseFirst: (() => void) | null = null;
    const server = installServer({
      webhook: [
        () =>
          new Promise<Response>((resolve) => {
            releaseFirst = () => resolve(started());
          }),
      ],
    });
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());
    boot({ identity: ID_A });
    await waitFor(() => expect(result.current.config).not.toBeNull());
    act(() => result.current.actions.open());
    await waitFor(() => expect(releaseFirst).not.toBeNull());

    boot({ identity: ID_B });
    await waitFor(() => expect(server.startBodies()).toHaveLength(2));
    await waitFor(() => expect(opened).toHaveLength(1));
    await act(async () => {
      releaseFirst!();
    });
    await flushAsync();

    // 시작 응답 전이라 토큰이 없어 cancel 할 수 없다(스펙: 확립된 대화면 cancel).
    expect(server.commands()).toEqual([]);
    expect(server.startBodies()[1].identity).toEqual(ID_B);
    // 늦게 온 옛 응답이 스트림을 하나 더 열거나 세션을 덮지 않는다.
    expect(opened).toHaveLength(1);
    expect(stored()?.userId).toBe("member-b");
  });

  it("종료된 대화에서 회원이 바뀌어도 cancel 은 나가지 않는다", async () => {
    const server = installServer();
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());
    await establish(result, opened, ID_A);
    await act(async () => {
      result.current.actions.endConversation();
    });
    await flushAsync();
    const cancelsBefore = server.cancelCount();

    boot({ identity: ID_B });
    // 새 회원의 설정이 섰으니 회원 비교는 이미 지나갔다.
    await waitFor(() => expect(result.current.config?.identity).toEqual(ID_B));
    await flushAsync();

    expect(server.cancelCount()).toBe(cancelsBefore);
  });

  it("패널이 접힌 채 회원이 바뀌면 이전 회원의 토큰을 저장소에 남기지 않는다", async () => {
    installServer();
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());
    await establish(result, opened, ID_A);
    act(() => result.current.actions.close());
    expect(stored()?.userId).toBe("member-a");

    boot({ identity: ID_B });
    await flushAsync();

    expect(stored()).toBeNull();
  });
});

describe("회원이 바뀔 때 — 재로드 복원", () => {
  it("저장 세션의 userId 와 부팅 userId 가 같으면 복원한다", async () => {
    storeSession({ userId: "member-a" });
    const server = installServer();
    const opened = installEventSources();
    renderHook(() => useWidget());

    boot({ identity: ID_A_RESIGNED });

    await waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0].url).toContain("iext_prev");
    expect(server.commands()).toEqual([]);
    expect(server.startBodies()).toEqual([]);
  });

  it("복원한 대화도 회원을 안다 — 이어서 다른 회원의 wc:boot 이 오면 cancel 을 보내고 화면을 비운다", async () => {
    storeSession({ userId: "member-a" });
    const server = installServer();
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());
    boot({ identity: ID_A });
    await waitFor(() => expect(opened).toHaveLength(1));

    boot({ identity: ID_B });

    await waitFor(() => expect(server.commands()).toHaveLength(1));
    await flushAsync();
    expect(server.commands()[0]).toEqual({
      authorization: "Bearer iext_prev",
      body: { command: "cancel", reason: "identity_changed" },
    });
    expect(opened[0].closed).toBe(true);
    expect(stored()).toBeNull();
    expect(result.current.state.phase).toBe("collapsed");
  });

  it("다르면 복원하지 않고 저장 토큰으로 best-effort cancel 을 보낸 뒤 저장소를 비운다", async () => {
    storeSession({ userId: "member-a" });
    const server = installServer();
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());

    boot({ identity: ID_B });

    await waitFor(() => expect(server.commands()).toHaveLength(1));
    await flushAsync();
    expect(server.commands()[0]).toEqual({
      authorization: "Bearer iext_prev",
      body: { command: "cancel", reason: "identity_changed" },
    });
    expect(server.statusCalls()).toEqual([]);
    expect(opened).toEqual([]);
    expect(stored()).toBeNull();
    expect(result.current.state.phase).toBe("collapsed");
  });

  it("userId 가 없는 옛 세션은 익명이다 — 로그인한 부팅이면 복원하지 않는다", async () => {
    storeSession({});
    const server = installServer();
    const opened = installEventSources();
    renderHook(() => useWidget());

    boot({ identity: ID_A });

    await waitFor(() => expect(server.commands()).toHaveLength(1));
    await flushAsync();
    expect(opened).toEqual([]);
    expect(stored()).toBeNull();
  });

  it("익명 세션을 identity 없는 부팅이 복원한다(기존 동작)", async () => {
    storeSession({ userId: null });
    const server = installServer();
    const opened = installEventSources();
    renderHook(() => useWidget());

    boot();

    await waitFor(() => expect(opened).toHaveLength(1));
    expect(server.commands()).toEqual([]);
  });
});

describe("쿼리 폴백은 회원을 모른다", () => {
  let originalHref: string;
  beforeEach(() => {
    originalHref = window.location.href;
    window.history.replaceState(null, "", `?apiBase=${encodeURIComponent(SESSION_API_BASE)}&trigger=t1`);
  });
  afterEach(() => {
    window.history.replaceState(null, "", originalHref);
  });

  it("userId 가 있는 저장 세션을 복원하지도 지우지도 않는다 — 뒤이은 같은 회원의 wc:boot 이 복원한다", async () => {
    storeSession({ userId: "member-a" });
    const server = installServer();
    const opened = installEventSources();
    renderHook(() => useWidget());
    await flushAsync();

    expect(opened).toEqual([]);
    expect(server.commands()).toEqual([]);
    expect(stored()?.userId).toBe("member-a");

    boot({ identity: ID_A });
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0].url).toContain("iext_prev");
    expect(server.commands()).toEqual([]);
  });

  it("identityRequired 여도 차단하지 않는다 — 차단은 wc:boot 이 정한다", async () => {
    installServer({ identityRequired: true });
    installEventSources();
    const { result } = renderHook(() => useWidget());
    await waitFor(() => expect(result.current.config).not.toBeNull());
    expect(result.current.state.phase).not.toBe("blocked");

    boot();
    await waitFor(() => expect(result.current.state.phase).toBe("blocked"));
  });
});

describe("고객 식별 차단", () => {
  it("identityRequired 인데 identity 가 없으면 blocked 이고 시작하지 않는다", async () => {
    const server = installServer({ identityRequired: true });
    installEventSources();
    const { result } = renderHook(() => useWidget());

    boot();
    await waitFor(() => expect(result.current.state.phase).toBe("blocked"));
    expect(result.current.state.error).toBe("identity_required");

    sendHostCommand("open");
    sendHostCommand("show");
    await flushAsync();
    expect(server.startBodies()).toEqual([]);
    expect(result.current.state.phase).toBe("blocked");
  });

  it("identityRequired 이고 identity 가 있으면 평소대로 부팅하고 시작한다", async () => {
    const server = installServer({ identityRequired: true });
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());

    await establish(result, opened, ID_A);

    expect(result.current.state.phase).not.toBe("blocked");
    expect(server.startBodies()[0].identity).toEqual(ID_A);
  });

  it("identityRequired 로 막히면 진행 중인 다른 회원의 대화도 정리한다(로그아웃 재부팅)", async () => {
    const server = installServer({ identityRequired: true });
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());
    await establish(result, opened, ID_A);

    boot();

    await waitFor(() => expect(result.current.state.phase).toBe("blocked"));
    expect(server.commands()[0]?.body).toEqual({ command: "cancel", reason: "identity_changed" });
    expect(opened[0].closed).toBe(true);
    expect(stored()).toBeNull();

    // 남은 옛 설정(회원 A 의 서명)으로 다시 시작하지 않는다.
    sendHostCommand("open");
    sendHostCommand("resetSession");
    await flushAsync();
    expect(server.startBodies()).toHaveLength(1);
  });

  it("시작 요청이 401 WEBCHAT_IDENTITY_INVALID 를 받으면 blocked 가 되고 다시 시작하지 않는다", async () => {
    const server = installServer({
      webhook: [
        async () =>
          json(401, {
            error: { code: "WEBCHAT_IDENTITY_INVALID", message: "x", requestId: "r", details: { reason: "expired" } },
          }),
      ],
    });
    installEventSources();
    const { result } = renderHook(() => useWidget());
    boot({ identity: ID_A });
    await waitFor(() => expect(result.current.config).not.toBeNull());

    act(() => result.current.actions.open());

    await waitFor(() => expect(result.current.state.phase).toBe("blocked"));
    expect(result.current.state.error).toBe("identity_invalid");

    // 위젯 안에서는 풀리지 않는다 — 호스트는 shutdown 뒤 다시 boot 한다.
    sendHostCommand("open");
    sendHostCommand("resetSession");
    boot({ identity: ID_A_RESIGNED });
    await flushAsync();
    expect(server.startBodies()).toHaveLength(1);
    expect(result.current.state.phase).toBe("blocked");
  });

  it("다른 401(AUTH_FAILED)은 차단이 아니라 기존처럼 오류로 끝난다", async () => {
    installServer({
      webhook: [async () => json(401, { error: { code: "AUTH_FAILED", message: "x" } })],
    });
    installEventSources();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = renderHook(() => useWidget());
    boot({ identity: ID_A });
    await waitFor(() => expect(result.current.config).not.toBeNull());

    act(() => result.current.actions.open());

    await waitFor(() => expect(result.current.state.phase).toBe("ended"));
  });
});

describe("차단 뒤 재진입과 부팅 경합", () => {
  const invalid401: Respond = async () =>
    json(401, { error: { code: "WEBCHAT_IDENTITY_INVALID", message: "x", requestId: "r", details: { reason: "expired" } } });

  it("identity_invalid 차단 뒤 newChat · wc:boot 재전송은 시작을 늘리지 않고 blocked 를 유지한다", async () => {
    const server = installServer({ webhook: [invalid401] });
    installEventSources();
    const { result } = renderHook(() => useWidget());
    boot({ identity: ID_A });
    await waitFor(() => expect(result.current.config).not.toBeNull());
    act(() => result.current.actions.open());
    await waitFor(() => expect(result.current.state.phase).toBe("blocked"));

    act(() => result.current.actions.newChat());
    act(() => {
      void result.current.actions.start();
    });
    boot({ identity: ID_A_RESIGNED });
    await flushAsync();

    expect(server.startBodies()).toHaveLength(1);
    expect(result.current.state.phase).toBe("blocked");
    expect(result.current.state.error).toBe("identity_invalid");
  });

  it("identity_required 차단 뒤 newChat · wc:boot 재전송(identity 있음)은 시작을 늘리지 않고 blocked 를 유지한다", async () => {
    const server = installServer({ identityRequired: true });
    installEventSources();
    const { result } = renderHook(() => useWidget());
    boot();
    await waitFor(() => expect(result.current.state.phase).toBe("blocked"));

    act(() => result.current.actions.newChat());
    act(() => {
      void result.current.actions.start();
    });
    boot({ identity: ID_A });
    await flushAsync();

    expect(server.startBodies()).toEqual([]);
    expect(result.current.state.phase).toBe("blocked");
    expect(result.current.state.error).toBe("identity_required");
  });

  it("identity_required 차단 뒤 identity 없는 wc:boot 재전송은 설정 조회도 하지 않는다", async () => {
    const server = installServer({ identityRequired: true });
    installEventSources();
    const { result } = renderHook(() => useWidget());
    boot();
    await waitFor(() => expect(result.current.state.phase).toBe("blocked"));
    expect(server.embedCheckCount()).toBe(1);

    boot();
    await flushAsync();

    // 조회 뒤의 차단 확인만으로도 화면은 그대로다. 조회 전 가드는 요청 수로만 드러난다.
    expect(server.embedCheckCount()).toBe(1);
    expect(server.startBodies()).toEqual([]);
    expect(result.current.state.phase).toBe("blocked");
    expect(result.current.state.error).toBe("identity_required");
  });

  it("설정 조회를 기다리던 다른 회원의 부팅은 그 사이 시작이 401 을 받으면 설정을 바꾸지 않고 cancel · 새 시작도 내지 않는다", async () => {
    const gate: { current: Promise<void> | null } = { current: null };
    const server = installServer({ identityRequired: false, webhook: [async () => started(), invalid401], embedGate: gate });
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());
    await establish(result, opened, ID_A);
    // 기준선은 다음 부팅 전에 잡는다. 부팅이 조회 전에 무언가 보내도 아래 단언에 걸린다.
    const commandsBefore = server.commands().length;
    const startsBefore = server.startBodies().length;

    // 1. 다른 회원(ID_B)의 부팅을 보내고 그 설정 조회를 붙잡는다.
    let release!: () => void;
    gate.current = new Promise<void>((r) => {
      release = r;
    });
    boot({ identity: ID_B });
    // 2. 붙잡힌 사이 newChat 이 지금 설정(ID_A)으로 이전 실행을 cancel 하고 다시 시작한다. 그 시작이 401 을 받아 막힌다.
    act(() => result.current.actions.newChat());
    await waitFor(() => expect(result.current.state.phase).toBe("blocked"));
    // 3. 조회를 풀어 준다. 부팅은 차단을 보고 멈춘다. 새 회원의 설정도 세우지 않는다.
    await act(async () => {
      release();
    });
    await flushAsync();

    expect(result.current.config?.identity).toEqual(ID_A);
    // newChat 이 보낸 cancel 하나와 시작 하나만 있다. 부팅의 회원 변경 cancel(identity_changed)과 새 회원 시작은 없다.
    expect(server.commands().slice(commandsBefore).map((c) => c.body)).toEqual([
      { command: "cancel", reason: "user_new_chat" },
    ]);
    const starts = server.startBodies().slice(startsBefore);
    expect(starts).toHaveLength(1);
    expect(starts[0].identity).toEqual(ID_A);
    expect(result.current.state.phase).toBe("blocked");
    expect(result.current.state.error).toBe("identity_invalid");
  });

  it("identityRequired 차단은 이미 끝난 대화에 cancel 을 보내지 않는다", async () => {
    const server = installServer({ identityRequired: true });
    const opened = installEventSources();
    const { result } = renderHook(() => useWidget());
    await establish(result, opened, ID_A);
    await act(async () => {
      result.current.actions.endConversation();
    });
    await flushAsync();
    const cancelsBefore = server.cancelCount();

    boot();
    await waitFor(() => expect(result.current.state.phase).toBe("blocked"));

    expect(server.cancelCount()).toBe(cancelsBefore);
  });
});
