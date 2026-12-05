/**
 * @jest-environment jsdom
 */
import { boot, validateBootConfig, setWidgetBase, resolveIframeTarget } from "./index";
import { DEFAULT_Z_INDEX } from "./bridge";
import type { BootConfig } from "./types";

const valid: BootConfig = {
  apiBase: "https://api.example.com",
  triggerEndpointPath: "a1b2c3",
};

beforeEach(() => {
  document.body.innerHTML = "";
  setWidgetBase("https://cdn.example.com");
});

describe("validateBootConfig", () => {
  it("유효한 config 는 통과", () => {
    expect(() => validateBootConfig(valid)).not.toThrow();
  });
  it("apiBase 누락 시 throw", () => {
    expect(() => validateBootConfig({ ...valid, apiBase: "" })).toThrow(/apiBase/);
  });
  it("triggerEndpointPath 누락 시 throw", () => {
    expect(() => validateBootConfig({ ...valid, triggerEndpointPath: "" })).toThrow(
      /triggerEndpointPath/,
    );
  });
  it("과대 profile → throw", () => {
    const big = { blob: "x".repeat(20_000) };
    expect(() => validateBootConfig({ ...valid, profile: big })).toThrow(/너무 큽니다/);
  });
});

describe("resolveIframeTarget", () => {
  it("widgetBase + config 로 iframe URL·origin 해석", () => {
    const t = resolveIframeTarget({ ...valid, locale: "ko" }, "https://cdn.example.com/");
    expect(t.widgetOrigin).toBe("https://cdn.example.com");
    expect(t.iframeSrc).toContain("https://cdn.example.com/web-chat/v1/app/?");
    expect(t.iframeSrc).toContain("apiBase=https%3A%2F%2Fapi.example.com");
    expect(t.iframeSrc).toContain("trigger=a1b2c3");
    expect(t.iframeSrc).toContain("locale=ko");
  });
});

describe("boot", () => {
  it("appearance.position/zIndex 를 iframe 코너 고정에 반영(host anchor)", () => {
    boot({ ...valid, appearance: { position: "bottom-left", zIndex: 777 } });
    const iframe = document.querySelector("iframe")!;
    expect(iframe.style.position).toBe("fixed");
    expect(iframe.style.bottom).toBe("0px");
    expect(iframe.style.left).toBe("0px"); // bottom-left
    expect(iframe.style.zIndex).toBe("777");
  });

  it("appearance 미지정 시 기본 bottom-right(right:0) 코너 고정", () => {
    boot(valid);
    const iframe = document.querySelector("iframe")!;
    expect(iframe.style.right).toBe("0px");
    expect(iframe.style.bottom).toBe("0px");
    expect(iframe.style.zIndex).toBe(String(DEFAULT_Z_INDEX));
  });

  it("iframe 을 body 에 주입하고 인스턴스 반환", () => {
    const chat = boot(valid);
    const iframe = document.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe!.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-same-origin");
    expect(typeof chat.open).toBe("function");
  });

  it("invalid config 는 throw + iframe 미생성", () => {
    expect(() => boot({ ...valid, apiBase: "" })).toThrow();
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("widgetBase 미해석 시 명확한 에러", () => {
    setWidgetBase("");
    // override 빈 문자열 → falsy → build 상수/script 도 없음 → throw
    expect(() => boot(valid)).toThrow(/위젯 CDN base/);
  });

  it("shutdown 은 iframe 제거", () => {
    const chat = boot(valid);
    expect(document.querySelector("iframe")).not.toBeNull();
    chat.shutdown();
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("on: iframe 의 wc:event → 콜백 위임(통합)", () => {
    const chat = boot(valid);
    const cb = jest.fn();
    chat.on("message", cb);
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    // iframe 측에서 ready 후 wc:event 발신 시뮬레이션 (origin = 위젯 origin)
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "wc:event", payload: { name: "message", data: { text: "응답" } } },
        origin: "https://cdn.example.com",
        source: iframe.contentWindow,
      }),
    );
    expect(cb).toHaveBeenCalledWith({ text: "응답" });
  });

  it("identity 는 wc:boot 으로만 넘기고 iframe 주소(쿼리)에는 싣지 않는다", () => {
    const identity = { userId: "member-1", issuedAt: 1764720000, signature: "a".repeat(64) };
    boot({ ...valid, identity });
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    expect(iframe.src).not.toContain("member-1");
    expect(iframe.src).not.toContain(identity.signature);

    const spy = jest.spyOn(iframe.contentWindow as Window, "postMessage");
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "wc:ready" },
        origin: "https://cdn.example.com",
        source: iframe.contentWindow,
      }),
    );
    expect(spy).toHaveBeenCalledWith(
      { type: "wc:boot", payload: expect.objectContaining({ identity }) },
      "https://cdn.example.com",
    );
  });

  it("off: 구독 해제 후 wc:event 무시(통합)", () => {
    const chat = boot(valid);
    const cb = jest.fn();
    chat.on("message", cb);
    chat.off("message");
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "wc:event", payload: { name: "message", data: { text: "x" } } },
        origin: "https://cdn.example.com",
        source: iframe.contentWindow,
      }),
    );
    expect(cb).not.toHaveBeenCalled();
  });
});
