"use client";

import { useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { sanitizeUuid } from "@/lib/websocket/execution-event-payload";

const TAB_PARAM = "tab";
const REQUEST_PARAM = "request";

/**
 * 주소의 쿼리만 바꾼다. `router.replace` 는 서버에 다시 요청하고 그 요청이 실패하면 화면을 새로 읽어서 저장하지 않은
 * 초안이 사라진다. `history.replaceState` 로 바꾼 주소도 Next 가 `useSearchParams` 에 알려 준다.
 */
function replaceQuery(change: (params: URLSearchParams) => void) {
  const params = new URLSearchParams(window.location.search);
  change(params);
  const query = params.toString();
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
  );
}

/**
 * 절차집 상세의 탭을 주소의 `tab` 쿼리에서 읽는다(CLE-SOP-BOOK-UI 「상세」). 알림은
 * `?tab=approvals&request=<승인 요청 ID>` 로 이 화면을 연다.
 *
 * @param tabs 열 수 있는 탭. 첫 탭이 기본이고 주소에 적지 않는다. 렌더마다 같은 배열을 준다
 */
export function useDetailTab<T extends string>(tabs: readonly T[]) {
  const searchParams = useSearchParams();
  const raw = searchParams.get(TAB_PARAM);
  const tab = tabs.find((value) => value === raw) ?? tabs[0];
  const approvalRequestId = sanitizeUuid(searchParams.get(REQUEST_PARAM)) ?? null;

  const openTab = useCallback(
    (next: string) =>
      replaceQuery((params) => {
        if (next === tabs[0]) params.delete(TAB_PARAM);
        else params.set(TAB_PARAM, next);
        params.delete(REQUEST_PARAM);
      }),
    [tabs],
  );
  const closeApprovalRequest = useCallback(
    () => replaceQuery((params) => params.delete(REQUEST_PARAM)),
    [],
  );

  return { tab, openTab, approvalRequestId, closeApprovalRequest };
}
