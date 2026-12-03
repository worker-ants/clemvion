import { afterEach, describe, it, expect, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

import { decideAfterSeed, type SeedOutcome, type SeedTailDecision } from "./eia-session-helpers";
import type { BootMessage } from "./host-bridge";
import { useEiaSession, type EiaSessionDeps } from "./use-eia-session";

/**
 * seed 뒤 꼬리 블록의 판정(CLE-T-9FTSZW). 두 호출부(`start()` · `applyConfig`)가 이 함수 하나로 정한다.
 * 네 갈래를 모두 겨눈다. 통합 테스트로는 `"refresh_deferred"` 와 `"continue"` 의 차이(스트림만 건너뛰고
 * 갱신 예약은 건다)를 따로 가르기 어렵다.
 */
describe("decideAfterSeed — 꼬리 블록 결정", () => {
  it.each<[SeedOutcome, SeedTailDecision]>([
    ["ended", "abort"],
    ["stale", "abort"],
    ["refresh_deferred", "defer"],
    ["continue", "open"],
  ])("%s → %s", (outcome, expected) => {
    expect(decideAfterSeed(outcome)).toBe(expected);
  });
});

/**
 * `useWidget` 의 마운트 effect 는 한 번만 돌고(deps `[]`) 첫 렌더의 `applyBootConfig` · `markMounted` ·
 * `markUnmounted` 를 붙잡는다. 브리지 명령은 `apiRef` 로 최신 함수를 부르지만 부팅 진입점은 그렇지 않다.
 * 그래서 이 셋과 그 아래 사슬(`applyConfig` → `establishConfig` → `newChat` → `start`)은 렌더가 바뀌어도
 * 같은 참조여야 한다. 의존성 하나가 매 렌더 바뀌면 첫 렌더의 옛 클로저가 부팅을 처리한다.
 */
describe("useEiaSession — 부팅 진입점 참조 안정성", () => {
  it("phase · pending 이 바뀌어도 부팅 진입점과 세션 함수의 참조가 유지된다", () => {
    const deps: Omit<EiaSessionDeps, "phase" | "pending"> = {
      dispatch: vi.fn(),
      sendHostEvent: vi.fn(),
      onConfigChange: vi.fn(),
    };
    const { result, rerender } = renderHook(
      (props: Pick<EiaSessionDeps, "phase" | "pending">) => useEiaSession({ ...deps, ...props }),
      { initialProps: { phase: "collapsed", pending: null } },
    );
    const before = { ...result.current };

    rerender({ phase: "awaiting_user_message", pending: { type: "ai_conversation", nodeId: "n1" } });

    for (const key of [
      "applyBootConfig",
      "markMounted",
      "markUnmounted",
      "start",
      "newChat",
      "updateProfile",
      "closeStream",
      "sendUserMessage",
      "sendCommand",
    ] as const) {
      expect(result.current[key], key).toBe(before[key]);
    }
    // phase · pending 을 읽는 함수는 바뀌는 것이 맞다. `useWidget` 은 이것들을 `apiRef` 로 최신값을 부른다.
    expect(result.current.submitMessage).not.toBe(before.submitMessage);
    expect(result.current.endConversation).not.toBe(before.endConversation);
  });
});

const ENDPOINTS = {
  stream: "/api/external/executions/e1/stream",
  submit: "/api/external/executions/e1/interact",
  status: "/api/external/executions/e1",
  cancel: "/api/external/executions/e1/cancel",
  refresh: "/api/external/executions/e1/refresh-token",
};
const BOOT: BootMessage = { apiBase: "http://api.test/api", triggerEndpointPath: "t1", profile: {} };
const TEXT_PENDING = { type: "ai_conversation", nodeId: "n1" } as const;

/**
 * 시작 · 상태 조회 · 명령만 받는 가짜 서버. 상태 조회는 늘 `running` 이라 표면을 시드하지 않는다.
 * `failMessages` 에 든 글을 담은 `submit_message` 만 `500` 으로 거절한다.
 */
function installServer(failMessages: string[] = []) {
  const respond = (status: number, body: unknown = {}) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
  const fetchMock = vi.fn((url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/embed-config")) return Promise.reject(new Error("no embed-config"));
    if (u.includes("/api/hooks/") && init?.method === "POST") {
      const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
      return Promise.resolve(
        respond(202, {
          data: { executionId: "e1", status: "pending", interaction: { token: "iext_1", expiresAt, endpoints: ENDPOINTS } },
        }),
      );
    }
    if (u.endsWith("/api/external/executions/e1") && (init?.method ?? "GET") === "GET") {
      return Promise.resolve(respond(200, { data: { executionId: "e1", status: "running" } }));
    }
    if (u.includes("/interact")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { message?: string };
      return Promise.resolve(respond(body.message && failMessages.includes(body.message) ? 500 : 202));
    }
    return Promise.reject(new Error(`unexpected fetch ${u}`));
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", class {
    addEventListener() {}
    close() {}
  } as unknown as typeof EventSource);
  return fetchMock;
}

function makeDeps(): Omit<EiaSessionDeps, "phase" | "pending"> {
  return { dispatch: vi.fn(), sendHostEvent: vi.fn(), onConfigChange: vi.fn() };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

/**
 * 소유자가 넘기는 콜백(`dispatch` · `sendHostEvent` · `onConfigChange`)의 참조가 바뀌어도 세션 훅은 최신 것을 쓴다.
 *
 * `useWidget` 의 마운트 effect 는 첫 렌더의 `applyBootConfig` · `markMounted` 를 붙잡는다. 세션 훅이 콜백을
 * 클로저로 잡으면 그 뒤 렌더에서 넘긴 콜백은 부팅 경로에 닿지 않는다. 오늘 `useWidget` 이 넘기는 셋은
 * 모두 stable 이라 드러나지 않지만, 그 전제를 타입이 강제하지 않는다.
 */
describe("useEiaSession — 의존성 콜백이 바뀌어도 최신 것을 쓴다", () => {
  it("dispatch · sendHostEvent · onConfigChange 참조가 바뀌어도 함수 참조가 유지된다", () => {
    const { result, rerender } = renderHook(
      (deps: Omit<EiaSessionDeps, "phase" | "pending">) =>
        useEiaSession({ phase: "awaiting_user_message", pending: TEXT_PENDING, ...deps }),
      { initialProps: makeDeps() },
    );
    const before = { ...result.current };

    rerender(makeDeps());

    for (const key of Object.keys(before) as Array<keyof typeof before>) {
      expect(result.current[key], key).toBe(before[key]);
    }
  });

  it("첫 렌더의 applyBootConfig · start 가 마지막 렌더의 콜백을 부른다", async () => {
    installServer();
    const first = makeDeps();
    const { result, rerender, unmount } = renderHook(
      (deps: Omit<EiaSessionDeps, "phase" | "pending">) =>
        useEiaSession({ phase: "collapsed", pending: null, ...deps }),
      { initialProps: first },
    );
    const firstRender = result.current;
    const latest = makeDeps();
    rerender(latest);

    firstRender.markMounted();
    act(() => firstRender.applyBootConfig(BOOT));
    await waitFor(() => expect(latest.onConfigChange).toHaveBeenCalledWith(BOOT));
    await act(() => firstRender.start());

    expect(latest.dispatch).toHaveBeenCalledWith({ type: "START" });
    expect(latest.dispatch).toHaveBeenCalledWith({ type: "BOOTED", executionId: "e1" });
    expect(latest.sendHostEvent).toHaveBeenCalledWith("conversationStarted", { executionId: "e1" });
    expect(first.onConfigChange).not.toHaveBeenCalled();
    expect(first.dispatch).not.toHaveBeenCalled();
    expect(first.sendHostEvent).not.toHaveBeenCalled();
    unmount();
  });
});

/**
 * 즉시 전송 경로의 `localId`(CLE-T-9FTSZW). 같은 훅 인스턴스에서 보낸 두 메시지는 서로 다른 `localId` 를 받고,
 * 실패한 전송의 `COMMAND_FAILED` 는 그 전송의 `USER_MESSAGE` 와 같은 값을 싣는다. 값이 겹치면 리듀서가 다른
 * 전송의 말풍선을 거둔다(`applyCommandFailure` 는 `localId` 가 같을 때만 되돌린다).
 */
describe("useEiaSession — 즉시 전송의 localId", () => {
  it("두 번 보내면 localId 가 다르고 실패한 전송의 localId 만 COMMAND_FAILED 에 실린다", async () => {
    installServer(["둘째"]);
    const deps = makeDeps();
    const { result, rerender, unmount } = renderHook(
      (props: Pick<EiaSessionDeps, "phase" | "pending">) => useEiaSession({ ...deps, ...props }),
      { initialProps: { phase: "collapsed", pending: null } as Pick<EiaSessionDeps, "phase" | "pending"> },
    );
    result.current.markMounted();
    act(() => result.current.applyBootConfig(BOOT));
    await waitFor(() => expect(deps.onConfigChange).toHaveBeenCalled());
    await act(() => result.current.start());
    rerender({ phase: "awaiting_user_message", pending: TEXT_PENDING });

    act(() => result.current.submitMessage("첫째"));
    act(() => result.current.submitMessage("둘째"));

    const dispatch = deps.dispatch as ReturnType<typeof vi.fn>;
    await waitFor(() =>
      expect(dispatch.mock.calls.some(([a]) => (a as { type: string }).type === "COMMAND_FAILED")).toBe(true),
    );
    const actions = dispatch.mock.calls.map(([a]) => a as { type: string; text?: string; localId?: string });
    const sent = actions.filter((a) => a.type === "USER_MESSAGE");
    expect(sent.map((a) => a.text)).toEqual(["첫째", "둘째"]);
    const [firstId, secondId] = sent.map((a) => a.localId);
    expect(firstId).toBeTruthy();
    expect(secondId).toBeTruthy();
    expect(firstId).not.toBe(secondId);
    const failed = actions.filter((a) => a.type === "COMMAND_FAILED");
    expect(failed.map((a) => a.localId)).toEqual([secondId]);
    unmount();
  });
});
