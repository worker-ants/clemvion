"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ProcedureBookCheckIssue, ProcedureBookCheckKind } from "@/lib/api/procedure-books";
import { locateIssue, tabForKind } from "./definition-model";

interface NavigationRequest {
  tab: string;
  issue: Pick<ProcedureBookCheckIssue, "kind" | "target" | "path">;
}

/**
 * 「검증 항목 → 편집 위치」 이동. 항목을 고르면 그 종류의 탭을 열고, 탭이 그려진 다음
 * 프레임에 대상(`path` 가 있으면 그 필드)으로 스크롤하고 초점을 둔다(CLE-SOP-BOOK-UI 「승인 검증 탭」).
 * `openItem` 은 그래프 옆 패널의 「탭에서 열기」다. 같은 길로 항목 카드를 연다(CLE-SOP-BOOK-UI-GRAPH).
 *
 * 탭은 주소에서 읽어서 `openTab` 을 부른 뒤 조금 늦게 바뀔 수 있다. 감춘 탭의 칸에는 초점을 둘 수 없으므로 `tab` 이
 * 그 탭이 될 때까지 기다린다.
 */
export function useIssueNavigation(tab: string, openTab: (tab: string) => void) {
  const [request, setRequest] = useState<NavigationRequest | null>(null);
  const handled = useRef<NavigationRequest | null>(null);

  useEffect(() => {
    if (!request || request.tab !== tab || handled.current === request) return;
    const frame = requestAnimationFrame(() => {
      handled.current = request;
      const element = locateIssue(request.issue);
      if (!element) return;
      element.scrollIntoView?.({ block: "center" });
      element.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [request, tab]);

  const go = useCallback(
    (issue: NavigationRequest["issue"]) => {
      const target = tabForKind(issue.kind);
      openTab(target);
      // 같은 항목을 다시 눌러도 이동하도록 매번 새 객체를 둔다.
      setRequest({ tab: target, issue });
    },
    [openTab],
  );

  const selectIssue = useCallback((issue: ProcedureBookCheckIssue) => go(issue), [go]);

  const openItem = useCallback(
    (kind: ProcedureBookCheckKind, target: string) => go({ kind, target }),
    [go],
  );

  return { selectIssue, openItem };
}
