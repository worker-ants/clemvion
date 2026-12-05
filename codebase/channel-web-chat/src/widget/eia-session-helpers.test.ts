import { afterEach, describe, it, expect, vi } from "vitest";

import { WIDGET_STRINGS } from "@/lib/i18n";
import {
  checkEmbed,
  decideAfterSeed,
  errMessage,
  redactedMessage,
  sseErrorDetail,
  type SeedOutcome,
  type SeedTailDecision,
} from "./eia-session-helpers";

const API_BASE = "https://api.test";
const ENDPOINT = "wc/abc";
const SHOP = "https://shop.example";

/** `detectHostOrigin` 이 읽는 두 값만 둔 가짜 창. `host` 가 null 이면 호스트 origin 을 찾지 못한다. */
function fakeWindow(host: string | null): Window {
  return {
    location: { ancestorOrigins: host ? [host] : [] },
    document: { referrer: "" },
  } as unknown as Window;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/**
 * 임베드 soft 검증(4-security §3-①)의 분기. soft 컨트롤이라 fail-open 이고 막는 갈래는 "enforce 켜짐 ·
 * allowlist 있음 · 호스트 탐지됨 · 불일치" 하나뿐이다. 통합 테스트는 허용 경로만 지나가서 이 분기들을 가르지 못한다.
 */
describe("checkEmbed — 임베드 soft 검증 분기", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each<[string, () => Promise<Response>, string | null, boolean]>([
    ["설정 조회가 실패하면(네트워크) 허용한다", () => Promise.reject(new TypeError("Failed to fetch")), "https://evil.example", true],
    ["응답이 ok 가 아니면 허용한다", async () => jsonResponse({ message: "boom" }, 500), "https://evil.example", true],
    ["enforce 가 꺼져 있으면 허용한다", async () => jsonResponse({ data: { allowlist: [SHOP], enforce: false } }), "https://evil.example", true],
    ["allowlist 가 비어 있으면 허용한다", async () => jsonResponse({ data: { allowlist: [], enforce: true } }), "https://evil.example", true],
    ["호스트 origin 을 찾지 못하면 허용한다", async () => jsonResponse({ data: { allowlist: [SHOP], enforce: true } }), null, true],
    ["호스트가 allowlist 에 없으면 막는다", async () => jsonResponse({ data: { allowlist: [SHOP], enforce: true } }), "https://evil.example", false],
    ["호스트가 allowlist 에 있으면 허용한다", async () => jsonResponse({ data: { allowlist: [SHOP], enforce: true } }), SHOP, true],
    ["`{ data }` 래핑이 없는 응답도 읽는다(불일치 → 막는다)", async () => jsonResponse({ allowlist: [SHOP], enforce: true }), "https://evil.example", false],
  ])("%s", async (_name, respond, host, expected) => {
    vi.stubGlobal("fetch", vi.fn(respond));
    await expect(checkEmbed(API_BASE, ENDPOINT, fakeWindow(host))).resolves.toMatchObject({ allowed: expected });
  });

  it("apiBase 끝의 `/` 를 떼고 endpoint 경로를 인코딩해 조회한다", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: { allowlist: [], enforce: false } }));
    vi.stubGlobal("fetch", fetchMock);
    await checkEmbed(`${API_BASE}/`, ENDPOINT, fakeWindow(SHOP));
    expect(fetchMock).toHaveBeenCalledWith(`${API_BASE}/api/hooks/wc%2Fabc/embed-config`);
  });
});

/**
 * 고객 식별 필수 여부(REQ-WCIDENT-032 · 033). 서버는 필수 모드에만 `true` 를 싣는다. 위젯은 `true` 일 때만 필수로 본다.
 * 조회가 실패하면 필수로 보지 않는다(fail-open). 그때는 시작 요청의 `401 WEBCHAT_IDENTITY_INVALID` 가 막는다.
 */
describe("checkEmbed — identityRequired", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each<[string, () => Promise<Response>, boolean]>([
    ["identityRequired: true 면 필수", async () => jsonResponse({ data: { allowlist: [], enforce: false, identityRequired: true } }), true],
    ["identityRequired: false 면 필수 아님", async () => jsonResponse({ data: { allowlist: [], enforce: false, identityRequired: false } }), false],
    ["필드가 없으면(옛 서버) 필수 아님", async () => jsonResponse({ data: { allowlist: [], enforce: false } }), false],
    ["true 가 아닌 값(문자열 \"true\")은 필수 아님", async () => jsonResponse({ data: { allowlist: [], enforce: false, identityRequired: "true" } }), false],
    ["조회 실패면 필수 아님(fail-open)", () => Promise.reject(new TypeError("Failed to fetch")), false],
    ["응답이 ok 가 아니면 필수 아님", async () => jsonResponse({ message: "boom" }, 500), false],
  ])("%s", async (_name, respond, expected) => {
    vi.stubGlobal("fetch", vi.fn(respond));
    await expect(checkEmbed(API_BASE, ENDPOINT, fakeWindow(SHOP))).resolves.toEqual({
      allowed: true,
      identityRequired: expected,
    });
  });

  it("origin 이 막혀도 identityRequired 는 응답 값대로 돌려준다", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ data: { allowlist: [SHOP], enforce: true, identityRequired: true } })),
    );
    await expect(checkEmbed(API_BASE, ENDPOINT, fakeWindow("https://evil.example"))).resolves.toEqual({
      allowed: false,
      identityRequired: true,
    });
  });
});

describe("redactedMessage — 경고 로그에 찍을 문자열", () => {
  it("Error 는 message 를 쓰고 토큰을 지운다", () => {
    const out = redactedMessage(new Error("GET https://api.test/stream?token=iext_secret&lastEventId=0 failed"));
    expect(out).not.toContain("iext_secret");
    expect(out).toContain("token=<redacted>");
    expect(out).toContain("lastEventId=0");
  });

  it("Error 가 아니면 String() 으로 바꾼 뒤 토큰을 지운다", () => {
    expect(redactedMessage("boom ?token=iext_secret")).toBe("boom ?token=<redacted>");
    expect(redactedMessage(42)).toBe("42");
  });
});

/**
 * 진단 원문은 console 로만 남기고 화면에는 generic 문구를 돌려준다(4-security §1 표 "에러 메시지 노출").
 * `openStream` 의 동기 throw 메시지에는 토큰이 실린 SSE URL 이 들어 있다.
 */
describe("errMessage — 토큰을 지운 경고와 generic 문구", () => {
  afterEach(() => vi.restoreAllMocks());

  it("console 경고에서 토큰을 지우고 GENERIC 문구를 돌려준다", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const out = errMessage(new Error("EventSource https://api.test/stream?token=iext_secret failed"));

    expect(out).toBe(WIDGET_STRINGS.ko["error.generic"]);
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls[0].map(String).join(" ");
    expect(logged).toContain("[widget] conversation error:");
    expect(logged).toContain("token=<redacted>");
    expect(logged).not.toContain("iext_secret");
  });
});

/**
 * SSE `error` 로그의 **내용**을 직접 겨냥한다.
 *
 * 통합 쪽 회귀(`use-widget-eager-start.test.ts`)는 "토큰이 안 나온다" 만 본다. 그래서
 * `readyState` 추출을 통째로 `return "error"` 로 뭉개도 위젯 스위트 75건이 전부 GREEN 이었다
 * (실측, ai-review `10_24_54` testing) — **없애려던 결함(진단 정보 0)이 그대로 돌아와도
 * 아무도 모른다.** 두 축(토큰 미노출 / 진단 정보 보존)은 서로 다른 테스트가 잡아야 한다.
 */
describe("sseErrorDetail — 토큰 없이 진단 정보만", () => {
  it("`readyState` 를 담는다 — 일시적 끊김과 확정 실패를 가르는 유일한 신호", () => {
    expect(sseErrorDetail({ type: "error", target: { readyState: 0 } })).toContain("readyState=0");
    expect(sseErrorDetail({ type: "error", target: { readyState: 2 } })).toContain("readyState=2");
  });

  it("URL·토큰은 담지 않는다 — `target.url` 이 있어도", () => {
    const out = sseErrorDetail({
      type: "error",
      target: { readyState: 0, url: "https://api.test/stream?token=iext_secret" },
    });
    expect(out).not.toContain("iext_secret");
    expect(out).not.toContain("token=");
  });

  /**
   * **키는 있는데 값이 `undefined`** — `"readyState" in target` 존재검사를 `?? null` 로 바꾸는
   * 리팩터가 이 축 없이는 조용히 통과한다(ai-review `10_41_08` testing INFO).
   */
  it("`readyState` 키가 있고 값이 undefined 면 그 사실을 담는다", () => {
    expect(sseErrorDetail({ type: "error", target: { readyState: undefined } })).toContain("readyState=undefined");
  });

  it("`readyState` 가 없으면 담지 않는다(문자열은 여전히 반환)", () => {
    expect(sseErrorDetail({ type: "error" })).toBe("error");
    expect(sseErrorDetail(null)).toBe("error");
    expect(sseErrorDetail("boom")).toBe("error");
  });
});

/**
 * seed 뒤 꼬리 블록의 판정(CLE-T-9FTSZW). 두 호출부(`start()` · `applyConfig`)가 이 함수 하나로 정한다.
 *
 * 통합 테스트만으로는 이 함수의 오판정을 못 가른다. `"stale"` 을 `"continue"` 로 바꾸는 뮤턴트가 위젯
 * 스위트를 전부 통과했다(실측). `start()` 호출부는 후행 `isStale(gen)` 재검사가 우연히 덮어 주지만
 * `applyConfig` 는 다른 축(`isAttemptStale`)이라 같은 동치가 서지 않는다. `"refresh_deferred"` 와
 * `"continue"` 의 차이(스트림만 건너뛰고 갱신 예약은 건다)도 통합 테스트로는 따로 가르기 어렵다.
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

  /**
   * **fail-closed 축** — 갈래가 늘면 컴파일이 먼저 깨지지만, 타입을 우회한 값은 런타임에 "중단" 으로
   * 떨어져야 한다. 이 단언은 타입을 우회해야만 쓸 수 있다(그게 요점이다).
   */
  it("모르는 갈래는 중단으로 떨어진다(fail-closed)", () => {
    expect(decideAfterSeed("bogus" as SeedOutcome)).toBe("abort");
  });
});
