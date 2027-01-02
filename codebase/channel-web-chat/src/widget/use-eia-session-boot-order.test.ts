import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

import type { BootIdentity } from "@/lib/eia-types";
import type { BootMessage } from "./host-bridge";
import { useEiaSession, type BootSource, type EiaSessionDeps } from "./use-eia-session";

/**
 * 부팅 설정을 적용하는 순서(CLE-T-ERKZMS).
 *
 * 임베드 설정 조회(`await`) 뒤부터 대화를 버리고 설정을 세우고 대기 중인 리셋이나 복원을 시작하기까지는 **동기
 * 구간**이다. 그 사이에 `await` 가 끼면 다른 콜백이 반쯤 바뀐 상태를 본다. 이 파일은 그 구간을 이렇게 본다.
 * 훅이 밖으로 내는 일(dispatch · 설정 반영 · 요청)마다 마이크로태스크를 하나 예약해 `tick` 을 적는다. 구간이
 * 동기면 모든 일이 첫 `tick` 보다 앞에 적힌다. 구간 안에 `await` 를 넣으면 `tick` 이 일 사이에 끼어든다.
 * 첫 일보다 앞(세대 검사와 첫 일 사이)에 낀 `await` 는 이 기록에 보이지 않아, 끼어드는 시점을 마이크로태스크 하나씩
 * 옮겨 보는 시험이 따로 본다.
 */

const ENDPOINTS = {
  stream: "/api/external/executions/e1/stream",
  submit: "/api/external/executions/e1/interact",
  status: "/api/external/executions/e1",
  cancel: "/api/external/executions/e1/cancel",
  refresh: "/api/external/executions/e1/refresh-token",
};
const STORE_KEY = "clemvion-web-chat:session:t1";
const HOUR_MS = 60 * 60 * 1000;
const ID_A: BootIdentity = { userId: "member-a", issuedAt: 1764720000, signature: "sig-a" };
const ID_B: BootIdentity = { userId: "member-b", issuedAt: 1764720000, signature: "sig-b" };

const BOOT: BootMessage = { apiBase: "http://api.test/api", triggerEndpointPath: "t1", profile: {} };
const bootOf = (fields: Partial<BootMessage> = {}): BootMessage => ({ ...BOOT, ...fields });

interface Gate {
  promise: Promise<void>;
  open: () => void;
}
function gate(): Gate {
  let open!: () => void;
  const promise = new Promise<void>((r) => {
    open = r;
  });
  return { promise, open };
}

/** 훅 하나와 기록 장치. `embedGates` 에 든 문을 부팅마다 하나씩 꺼내 임베드 설정 조회를 붙잡는다. */
function setup(opts: { open?: boolean; identityRequired?: boolean } = {}) {
  const log: string[] = [];
  const embedGates: Gate[] = [];
  const statusGates: Gate[] = [];
  const note = (entry: string) => {
    log.push(entry);
    queueMicrotask(() => log.push("tick"));
  };
  const respond = (status: number, body: unknown = {}) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

  vi.stubGlobal(
    "fetch",
    vi.fn((url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/embed-config")) {
        const res = respond(200, {
          data: { allowlist: [], enforce: false, identityRequired: opts.identityRequired ?? false },
        });
        const g = embedGates.shift();
        return g ? g.promise.then(() => res) : Promise.resolve(res);
      }
      if (u.includes("/api/hooks/")) {
        const identity = (JSON.parse(String(init?.body)) as { identity?: BootIdentity }).identity;
        note(`POST start ${identity?.userId ?? "익명"}`);
        const expiresAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();
        return Promise.resolve(
          respond(202, {
            data: { executionId: "e1", status: "pending", interaction: { token: "iext_1", expiresAt, endpoints: ENDPOINTS } },
          }),
        );
      }
      if (u.includes("/interact")) {
        note(`POST ${(JSON.parse(String(init?.body)) as { command: string }).command}`);
        return Promise.resolve(respond(202));
      }
      note("GET status");
      const g = statusGates.shift();
      const res = respond(200, { data: { executionId: "e1", status: "running" } });
      return g ? g.promise.then(() => res) : Promise.resolve(res);
    }),
  );
  vi.stubGlobal(
    "EventSource",
    class {
      constructor() {
        note("SSE open");
      }
      addEventListener() {}
      close() {
        note("SSE close");
      }
    } as unknown as typeof EventSource,
  );

  const deps: EiaSessionDeps = {
    phase: "collapsed",
    pending: null,
    open: opts.open ?? false,
    dispatch: (action) => note(action.type),
    sendHostEvent: () => {},
    onConfigChange: (cfg) => note(`config ${cfg.identity?.userId ?? "익명"}`),
  };
  const { result } = renderHook(() => useEiaSession(deps));
  result.current.markMounted();

  return {
    log,
    embedGates,
    statusGates,
    session: result.current,
    /** 기록을 비우고 `run` 을 돌린 뒤, 첫 `tick` 앞에 적힌 일(동기 구간)과 그 뒤의 일을 나눠 돌려준다. */
    async record(run: () => void) {
      // 앞 단계가 예약한 `tick` 이 이 기록에 섞이지 않게 먼저 흘려보낸다.
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      log.length = 0;
      await act(async () => {
        run();
        await new Promise((r) => setTimeout(r, 0));
      });
      const firstTick = log.indexOf("tick");
      return {
        sync: firstTick < 0 ? [...log] : log.slice(0, firstTick),
        later: firstTick < 0 ? [] : log.slice(firstTick).filter((e) => e !== "tick"),
      };
    },
    async boot(cfg: BootMessage, source: BootSource = "wc:boot") {
      await act(async () => {
        result.current.applyBootConfig(cfg, source);
        await new Promise((r) => setTimeout(r, 0));
      });
    },
  };
}

function storeSession(userId: string | null) {
  window.sessionStorage.setItem(
    STORE_KEY,
    JSON.stringify({
      executionId: "e0",
      token: "iext_prev",
      expiresAt: new Date(Date.now() + 2 * HOUR_MS).toISOString(),
      apiBase: BOOT.apiBase,
      endpoints: ENDPOINTS,
      userId,
    }),
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("임베드 설정 조회 뒤의 동기 구간", () => {
  it("설정을 세우고 대기 중이던 리셋을 이어서 이행한다", async () => {
    const h = setup();
    const g = gate();
    h.embedGates.push(g);
    await h.boot(BOOT);
    act(() => h.session.newChat());

    const { sync, later } = await h.record(g.open);

    expect(sync).toEqual(["config 익명", "NEW_CHAT", "START", "POST start 익명"]);
    expect(later).toEqual(["BOOTED", "GET status", "SSE open"]);
  });

  it("저장 세션을 복원할 때 설정 · RESTORED · 상태 조회가 이어진다", async () => {
    storeSession(null);
    const h = setup();
    const g = gate();
    h.embedGates.push(g);
    await h.boot(BOOT);

    const { sync, later } = await h.record(g.open);

    expect(sync).toEqual(["config 익명", "RESTORED", "GET status"]);
    expect(later).toEqual(["SSE open"]);
  });

  it("회원이 바뀌면 대화를 버린 뒤에 새 설정을 세우고, 패널이 열려 있으면 이어서 시작한다", async () => {
    const h = setup({ open: true });
    await h.boot(bootOf({ identity: ID_A }));
    await act(() => h.session.start());
    const g = gate();
    h.embedGates.push(g);
    await h.boot(bootOf({ identity: ID_B }));

    const { sync } = await h.record(g.open);

    expect(sync).toEqual([
      "SSE close",
      "IDENTITY_CHANGED",
      "POST cancel",
      "config member-b",
      "START",
      "POST start member-b",
    ]);
  });

  it("다른 회원의 저장 세션은 설정을 세운 뒤 버리고 cancel 을 보낸다", async () => {
    storeSession("member-a");
    const h = setup();
    const g = gate();
    h.embedGates.push(g);
    await h.boot(bootOf({ identity: ID_B }));

    const { sync, later } = await h.record(g.open);

    expect(sync).toEqual(["config member-b", "POST cancel"]);
    expect(later).toEqual([]);
    expect(window.sessionStorage.getItem(STORE_KEY)).toBeNull();
  });

  it("고객 식별로 막히면 남은 대화를 닫고 이어서 막는다. 설정은 세우지 않는다", async () => {
    const required = setup({ identityRequired: true });
    // 쿼리 폴백은 막지 않으므로 익명 대화가 먼저 생긴다.
    await required.boot(BOOT, "configFromQuery");
    await act(() => required.session.start());
    const g = gate();
    required.embedGates.push(g);
    await required.boot(BOOT);

    const { sync, later } = await required.record(g.open);

    expect(sync).toEqual(["SSE close", "BLOCKED"]);
    expect(later).toEqual([]);
  });
});

describe("기다리는 사이 바뀐 것을 다시 본다", () => {
  it("회원은 조회가 끝난 뒤의 대화와 비교한다 — 조회 중에 시작한 대화도 버린다", async () => {
    const h = setup();
    await h.boot(bootOf({ identity: ID_A }));
    const g = gate();
    h.embedGates.push(g);
    await h.boot(bootOf({ identity: ID_B }));
    // 조회를 보낼 때는 대화가 없었다. 붙잡힌 사이 지금 설정(회원 A)으로 대화가 생긴다.
    await act(() => h.session.start());

    const { sync } = await h.record(g.open);

    expect(sync).toEqual(["SSE close", "IDENTITY_CHANGED", "POST cancel", "config member-b"]);
  });

  it("조회 중에 더 새 부팅이 오면 앞선 부팅은 아무것도 하지 않는다", async () => {
    const h = setup();
    const first = gate();
    h.embedGates.push(first);
    await h.boot(bootOf({ identity: ID_A }));
    await h.boot(bootOf({ identity: ID_B }));
    expect(h.log).toContain("config member-b");

    const { sync, later } = await h.record(first.open);

    expect([...sync, ...later]).toEqual([]);
  });

  it("조회 중에 언마운트하면 설정을 세우지 않는다", async () => {
    storeSession(null);
    const h = setup();
    const g = gate();
    h.embedGates.push(g);
    await h.boot(BOOT);
    act(() => h.session.markUnmounted());

    const { sync, later } = await h.record(g.open);

    expect([...sync, ...later]).toEqual([]);
  });

  it("조회가 끝난 직후 어느 마이크로태스크에서 언마운트해도 그 뒤에는 설정을 세우지 않는다", async () => {
    const before: number[] = [];
    const after: number[] = [];
    for (let turns = 0; turns < 20; turns += 1) {
      const h = setup();
      const g = gate();
      h.embedGates.push(g);
      await h.boot(BOOT);
      await h.record(() => {
        g.open();
        void (async () => {
          for (let i = 0; i < turns; i += 1) await null;
          h.log.push("unmount");
          h.session.markUnmounted();
        })();
      });
      const config = h.log.indexOf("config 익명");
      if (config < 0) before.push(turns);
      else {
        expect(config, `${turns}번째 마이크로태스크`).toBeLessThan(h.log.indexOf("unmount"));
        after.push(turns);
      }
    }
    // 설정보다 앞선 시점과 뒤의 시점이 모두 들어 있어야 그 사이를 지나온 것이다.
    expect(before.length).toBeGreaterThan(0);
    expect(after.length).toBeGreaterThan(0);
  });

  it("복원의 상태 조회 중에 더 새 부팅이 오면 앞선 부팅은 스트림을 열지 않고 마지막 부팅이 연다", async () => {
    storeSession(null);
    const h = setup();
    const [firstStatus, secondStatus] = [gate(), gate()];
    h.statusGates.push(firstStatus, secondStatus);
    await h.boot(BOOT);
    await h.boot(BOOT);

    const first = await h.record(firstStatus.open);
    expect([...first.sync, ...first.later]).toEqual([]);

    const second = await h.record(secondStatus.open);
    expect([...second.sync, ...second.later]).toEqual(["SSE open"]);
  });
});
