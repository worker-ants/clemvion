"use client";

import { useEffect } from "react";
import { useUnsavedChangesWarning } from "@/lib/hooks/use-unsaved-changes-warning";

/**
 * 저장하지 않은 변경이 있을 때 화면을 떠나기 전에 묻는다. 새로고침 · 탭 닫기는 브라우저 확인
 * (`useUnsavedChangesWarning`)이, 앱 안 링크로 옮겨 가는 것은 `window.confirm` 이 묻는다.
 *
 * App Router 에는 이동을 막는 공용 API 가 없어 문서의 캡처 단계에서 같은 출처 링크 클릭을 가로챈다.
 * 같은 경로 안 이동(`#앵커`)과 새 탭 · 수정 키 클릭은 묻지 않는다. 브라우저 뒤로 가기는 막지 못한다.
 *
 * @param active 저장하지 않은 변경이 있는지
 * @param message 확인 창에 보일 문구
 */
export function useLeaveGuard(active: boolean, message: string): void {
  useUnsavedChangesWarning(active);
  useEffect(() => {
    if (!active) return;
    const handler = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      const anchor = target?.closest<HTMLAnchorElement>("a[href]");
      if (!anchor || anchor.hasAttribute("download")) return;
      if (anchor.target && anchor.target !== "_self") return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      if (!window.confirm(message)) {
        // next/link 의 onClick 은 defaultPrevented 면 router.push 를 부르지 않으므로 preventDefault 만으로 이동이 막힌다.
        // 이 계약은 use-leave-guard 테스트가 React onClick 앵커로 고정한다.
        event.preventDefault();
      }
    };
    document.addEventListener("click", handler, true);
    return () => document.removeEventListener("click", handler, true);
  }, [active, message]);
}
