"use client";

import { useCallback, useEffect, useState } from "react";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { locateIssue, tabForKind } from "./definition-model";

/**
 * 탭 상태와 「검증 항목 → 편집 위치」 이동. 항목을 고르면 그 종류의 탭을 열고, 탭이 그려진 다음
 * 프레임에 대상(`path` 가 있으면 그 필드)으로 스크롤하고 초점을 둔다(CLE-SOP-BOOK-UI 「승인 검증 탭」).
 */
export function useIssueNavigation<T extends string>(initialTab: T) {
  const [tab, setTab] = useState<string>(initialTab);
  const [request, setRequest] = useState<{ issue: ProcedureBookCheckIssue } | null>(null);

  useEffect(() => {
    if (!request) return;
    const frame = requestAnimationFrame(() => {
      const element = locateIssue(request.issue);
      if (!element) return;
      element.scrollIntoView?.({ block: "center" });
      element.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [request]);

  const selectIssue = useCallback((issue: ProcedureBookCheckIssue) => {
    setTab(tabForKind(issue.kind));
    // 같은 항목을 다시 눌러도 이동하도록 매번 새 객체를 둔다.
    setRequest({ issue });
  }, []);

  return { tab, setTab, selectIssue };
}
