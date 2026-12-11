"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { initialState, widgetReducer } from "@/lib/widget-state";
import { createIframeBridge, type BootMessage } from "./host-bridge";
import { useEiaSession } from "./use-eia-session";
import type { WcResizePayload } from "./wc-protocol";

// 토큰 갱신 헬퍼는 use-token-refresh 로 이동. 기존 import 경로(`./use-widget`) 사용처 보호를 위한
// **영구 하위호환 re-export** — 신규 코드는 use-token-refresh 에서 직접 import 권장.
export { refreshDelayMs, TOKEN_REFRESH_LEAD_MS, TOKEN_REFRESH_MIN_DELAY_MS } from "./use-token-refresh";

/**
 * `apiBase` 를 **http(s) URL 로만** 허용한다. **두 입력 경로 모두**에 적용한다.
 *
 * `javascript:`/`data:`/상대경로 등 비-http(s) 값을 fetch base 로 쓰지 않도록 스킴을 검증해
 * 거른다. (localhost 개발은 `http://` 허용 — 스킴만 제한.) path/query 는 보존한다 —
 * `apiBase` 는 `https://host/api` 처럼 경로를 포함하는 것이 정상이다.
 *
 * ## 왜 boot 경로에도 거는가 (2026-08-11)
 *
 * 종전에는 쿼리(`?apiBase=`)에만 걸었다. 근거는 "쿼리는 외부 통제 입력이고 `wc:boot` 은
 * host SDK 계약이라 신뢰 경계 안" 이었다. **그 비대칭이 하드닝을 무력화한다** — 실측:
 *
 * 1. SDK 는 같은 `apiBase` 를 **양쪽으로** 보낸다. iframe src 쿼리
 *    (`resolveIframeTarget`, `web-chat-sdk/src/bridge.ts`)와 `wc:boot` postMessage
 *    (`web-chat-sdk/src/index.ts`) 둘 다에 실린다.
 * 2. 병합은 `{ ...configFromQuery(), ...bootMessage }` 라 **boot 이 나중에 덮는다.**
 *
 * 즉 쿼리 쪽 검증은 boot 이 오는 순간 **덮여서 사라진다**. 부재가 아니라 무력화였다.
 *
 * **정당한 비-http(s) 배포는 없다**(실측): 위젯은 CDN origin 의 iframe 에서 돈다
 * (`widgetOrigin: originOf(base)`). 상대 `apiBase` 는 host 가 아니라 **CDN origin** 으로
 * 해소되므로 애초에 동작하지 않는다. SDK 자신도 이 값을 `URLSearchParams` 에 실어 쿼리
 * 검증을 통과시켜야 하므로, 정상 배포는 이미 이 술어를 만족한다.
 *
 * 거절 시 **그 필드만 버린다**(부팅 자체를 막지 않는다) — 쿼리 경로의 기존 동작과 대칭이다.
 *
 * 거절한 필드는 여기서 `console.warn` 으로 남긴다. `apiBase` 가 결국 없으면 `applyBootConfig`(`use-eia-session.ts`) 가
 * 빠진 필드 이름으로 한 번 더 `console.warn` 을 남기고 반환한다. 상태 전이는 하지 않는다
 * (부팅은 계속한다. 이유는 `applyBootConfig` JSDoc, CLE-T-6AFCCP).
 *
 * > 첫 판은 "`applyConfig` 가 자기 자리에서 실패한다" 고 적었다 — **거짓이다.**
 * > 정정 이력은 CLE-WEBCHAT-SECURITY Rationale 「`apiBase` 스킴 검증은 두 입력 경로 모두에 건다」
 * > 참고(같은 서술을 여기 되풀이하지 않는다).
 *
 * @param raw - `apiBase` 원본(null/undefined 가능).
 * @param source - 경고 문구용 입력 경로 이름.
 * @returns http(s) URL 이면 원본 그대로, 아니면 `undefined`(빈 값 외에는 console.warn).
 */
export function safeApiBase(
  raw: string | null | undefined,
  source: "configFromQuery" | "wc:boot",
): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol === "http:" || url.protocol === "https:") return raw;
  } catch {
    /* 파싱 불가 — 아래 경고 후 무시 */
  }
  console.warn(`[widget] ${source}: apiBase 가 http(s) URL 이 아니어서 무시합니다:`, raw);
  return undefined;
}

/**
 * boot config 를 query param 으로 해석.
 *
 * **"샘플/개발 전용" 이 아니다.** SDK 의 `resolveIframeTarget` 이 정상 임베드에서도 같은
 * `apiBase` 를 iframe src 쿼리에 싣으므로 이 경로는 **모든 임베드에서 발동한다**
 * (`wc:boot` 이 뒤이어 도착해 세대 판정으로 대체할 뿐이다). SoT: `4-security.md` §1.
 */
function configFromQuery(): Partial<BootMessage> {
  if (typeof window === "undefined") return {};
  const q = new URLSearchParams(window.location.search);
  const apiBase = safeApiBase(q.get("apiBase"), "configFromQuery");
  const triggerEndpointPath = q.get("trigger") ?? undefined;
  const locale = (q.get("locale") as "ko" | "en" | null) ?? undefined;
  return { apiBase, triggerEndpointPath, locale } as Partial<BootMessage>;
}

/**
 * `wc:boot` 메시지와 쿼리 폴백을 병합한다. **boot 의 `apiBase` 는 스킴 검증을 거친다.**
 *
 * 검증에서 떨어지면 그 필드를 **넘기지 않으므로** 쿼리가 준 값(있다면)이 살아남는다 —
 * 종전에는 반대로 검증되지 않은 boot 값이 검증된 쿼리 값을 덮었다.
 */
export function mergeBootConfig(
  fromQuery: Partial<BootMessage>,
  boot: Partial<BootMessage>,
): BootMessage {
  const merged = { ...fromQuery, ...boot } as BootMessage;
  // **spread 에 맡기지 않는다.** `boot.apiBase` 가 명시적 `undefined` 면 spread 가 쿼리 값을
  // 덮어 지운다(선재 동작 — 회귀 테스트가 이 자리를 잡았다). 거절이든 부재든 결론은 같다:
  // 쿼리가 준 검증된 값으로 되돌린다.
  merged.apiBase = (safeApiBase(boot.apiBase, "wc:boot") ??
    fromQuery.apiBase) as BootMessage["apiBase"];
  return merged;
}

/**
 * 위젯 훅 — 리듀서 상태, 표시용 config, 호스트 브리지 배선만 둔다.
 *
 * EIA 세션(시작 · 복원 · 상태 조회 시드 · SSE · 토큰 갱신 · 명령 전송 · 정리)은 `useEiaSession` 에 있다
 * (CLE-T-9FTSZW). 이 훅은 마운트 effect 에서 브리지를 만들고 부팅 진입점(`applyBootConfig`)과 세대 래치
 * (`markMounted` · `markUnmounted`)만 부른다.
 */
export function useWidget() {
  const [state, dispatch] = useReducer(widgetReducer, initialState);
  const [config, setConfig] = useState<BootMessage | null>(null);

  const bridgeRef = useRef<ReturnType<typeof createIframeBridge> | null>(null);

  /** host 로 `wc:event` 를 보낸다. 브리지가 아직 없으면 아무것도 하지 않는다. */
  const sendHostEvent = useCallback((name: string, data?: unknown) => {
    bridgeRef.current?.sendEvent(name, data);
  }, []);

  const {
    applyBootConfig,
    markMounted,
    markUnmounted,
    start,
    submitMessage,
    clickButton,
    submitForm,
    respondToSopCard,
    newChat,
    endConversation,
    updateProfile,
    closeStream,
  } = useEiaSession({
    phase: state.phase,
    pending: state.pending,
    open: state.open,
    dispatch,
    sendHostEvent,
    onConfigChange: setConfig,
  });

  /**
   * 패널 open. **네트워크 부작용 주의(W3)**: eager 시작(§R6)이라 open 시 `start()` 가
   * webhook `POST /api/hooks/:path` 를 발행해 execution 을 시작한다(중복/세션복원은 start 가드).
   */
  const open = useCallback(() => {
    dispatch({ type: "OPEN" });
    bridgeRef.current?.sendEvent("open");
    void start();
  }, [start]);
  const close = useCallback(() => {
    dispatch({ type: "CLOSE" });
    bridgeRef.current?.sendEvent("close");
  }, []);
  // 위젯(런처) 가시성 — open/close 와 직교한 축(§3.2). hide 해도 대화·SSE 유지.
  const show = useCallback(() => dispatch({ type: "SHOW" }), []);
  const hide = useCallback(() => dispatch({ type: "HIDE" }), []);
  // host(loader/미리보기)가 iframe 박스를 위젯 상태(collapsed↔expanded)에 맞춰 조절하도록 알린다
  // (2-sdk §3 필수). 박스 크기 산정은 호출부(widget-app)가 위젯 레이아웃 상수로 결정한다.
  const sendResize = useCallback((payload: WcResizePayload) => {
    bridgeRef.current?.sendResize(payload);
  }, []);

  // host 명령은 1회 등록 핸들러에서 최신 함수를 참조해야 함(stale closure 회피).
  // ref 갱신은 render 중이 아니라 effect 에서(매 렌더).
  const apiRef = useRef({ open, close, submitMessage, closeStream, show, hide, updateProfile, newChat });
  useEffect(() => {
    apiRef.current = { open, close, submitMessage, closeStream, show, hide, updateProfile, newChat };
  });

  // 마운트: bridge + config + 세션 복원.
  useEffect(() => {
    // **래치 해제** — StrictMode 재마운트에서 두 번째 마운트가 영구히 stale 로 판정되지 않게 한다
    // (근거는 `useSessionGenerations` 의 `markMounted` JSDoc).
    markMounted();

    const bridge = createIframeBridge();
    bridgeRef.current = bridge;

    // `applyBootConfig` 는 실패를 스스로 받는다(unhandled rejection 으로 토큰 URL 이 새지 않게).
    // 호출부가 둘(bridge boot · 직접 로드 폴백)이라 그 함수 하나로 묶었다.
    bridge.onBoot((c) => {
      applyBootConfig(mergeBootConfig(configFromQuery(), c), "wc:boot");
    });
    bridge.onCommand((cmd) => {
      switch (cmd.action) {
        case "open":
          apiRef.current.open();
          break;
        case "close":
          apiRef.current.close();
          break;
        case "sendMessage":
          if (typeof cmd.text === "string") apiRef.current.submitMessage(cmd.text);
          break;
        case "shutdown":
          apiRef.current.closeStream();
          break;
        case "show":
          apiRef.current.show();
          break;
        case "hide":
          apiRef.current.hide();
          break;
        case "updateProfile":
          if (cmd.profile && typeof cmd.profile === "object")
            apiRef.current.updateProfile(cmd.profile as Record<string, unknown>);
          break;
        case "resetSession":
          // 라이브 미리보기 등 host 가 대화를 처음부터 다시 시작 — closeStream→clearSession→start.
          apiRef.current.newChat();
          break;
      }
    });

    // query param 만으로 부팅 시도 — host 유무를 **검사하지 않는다**. 정상 임베드에서도
    // SDK 가 iframe src 쿼리에 같은 값을 실으므로 여기서 먼저 뜨고, 뒤이어 도착하는
    // `wc:boot` 이 세대 판정으로 대체한다. "샘플 전용" 으로 읽고 지우면 전부 깨진다.
    const fallback = configFromQuery();
    if (fallback.apiBase && fallback.triggerEndpointPath) {
      // 쿼리에는 `identity` 가 없다. 이 부팅은 회원을 모르므로 회원 비교 · 고객 식별 차단은 `wc:boot` 이 한다.
      applyBootConfig(fallback as BootMessage, "configFromQuery");
    }

    return () => {
      // **언마운트도 세계 교체다** — 래치를 세우고 world 를 무효화한 뒤 스트림을 닫는다. 이게 없으면
      // in-flight `getStatus`/`interact` 가 언마운트 뒤 resolve 해 새 EventSource 를 열고 SSE 가 leak 된다
      // (근거는 `useSessionGenerations` 의 `markUnmounted` JSDoc). 갱신 타이머 정리는 useTokenRefresh 자체
      // unmount cleanup 이 단일 소유한다.
      markUnmounted();
      bridge.destroy();
    };
    // 마운트 1회. 핸들러는 ref 기반이고 세션 훅의 세 함수는 stable 이라 deps 생략.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    state,
    config,
    // I3: start 는 open() 이 자동 호출 — 외부 직접 호출 불필요. 하위 호환 목적으로 노출 유지.
    actions: {
      open,
      close,
      start,
      submitMessage,
      clickButton,
      submitForm,
      respondToSopCard,
      newChat,
      endConversation,
      show,
      hide,
      updateProfile,
      sendResize,
    },
  };
}
