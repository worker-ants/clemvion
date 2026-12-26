import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { setDetailUrl } from "./procedure-book-fixtures";

vi.mock("next/navigation", async () =>
  (await import("./procedure-book-fixtures")).mockDetailNavigationModule(),
);

import { useDetailTab } from "../use-detail-tab";

const TABS = ["procedures", "usages", "approvals"] as const;
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const render = () => renderHook(() => useDetailTab(TABS));

beforeEach(() => setDetailUrl());

describe("useDetailTab", () => {
  it("주소의 tab 으로 탭을 열고 없거나 모르는 값이면 첫 탭이다", () => {
    expect(render().result.current.tab).toBe("procedures");
    setDetailUrl("?tab=usages");
    expect(render().result.current.tab).toBe("usages");
    setDetailUrl("?tab=nope");
    expect(render().result.current.tab).toBe("procedures");
  });

  it("탭을 바꾸면 주소가 따라가고 다른 쿼리는 남긴다", () => {
    setDetailUrl("?from=mail");
    const { result } = render();
    act(() => result.current.openTab("usages"));
    expect(result.current.tab).toBe("usages");
    expect(window.location.search).toBe("?from=mail&tab=usages");
    // 첫 탭은 주소를 깨끗하게 둔다
    act(() => result.current.openTab("procedures"));
    expect(window.location.search).toBe("?from=mail");
  });

  it("잇달아 바꾸면 마지막 탭이 남는다", () => {
    const { result } = render();
    act(() => {
      result.current.openTab("usages");
      result.current.openTab("approvals");
    });
    expect(result.current.tab).toBe("approvals");
    expect(window.location.search).toBe("?tab=approvals");
  });

  it("보던 중에 주소가 바뀌면 그 탭과 요청으로 옮긴다", () => {
    const { result } = render();
    act(() => setDetailUrl(`?tab=approvals&request=${REQUEST_ID}`));
    expect(result.current.tab).toBe("approvals");
    expect(result.current.approvalRequestId).toBe(REQUEST_ID);
  });

  it("다른 탭으로 가거나 목록으로 돌아가면 주소에서 요청을 지운다", () => {
    setDetailUrl(`?tab=approvals&request=${REQUEST_ID}`);
    const { result } = render();
    act(() => result.current.closeApprovalRequest());
    expect(result.current.approvalRequestId).toBeNull();
    expect(window.location.search).toBe("?tab=approvals");

    act(() => setDetailUrl(`?tab=approvals&request=${REQUEST_ID}`));
    act(() => result.current.openTab("usages"));
    expect(window.location.search).toBe("?tab=usages");
  });

  it("UUID 가 아닌 요청 ID 는 쓰지 않는다", () => {
    setDetailUrl("?tab=approvals&request=../../me");
    expect(render().result.current.approvalRequestId).toBeNull();
  });
});
