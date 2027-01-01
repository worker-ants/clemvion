import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

const mockReplace = vi.fn();
let currentSearchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ replace: mockReplace, push: vi.fn() }),
  usePathname: () => "/workflows",
  useSearchParams: () => currentSearchParams,
}));

import { useClampPageToRange, usePageParam } from "../use-page-param";

describe("usePageParam", () => {
  beforeEach(() => {
    mockReplace.mockClear();
    currentSearchParams = new URLSearchParams();
  });

  it("defaults to page 1 when ?page is absent", () => {
    const { result } = renderHook(() => usePageParam());
    expect(result.current.page).toBe(1);
  });

  it("parses page from URL", () => {
    currentSearchParams = new URLSearchParams("page=4");
    const { result } = renderHook(() => usePageParam());
    expect(result.current.page).toBe(4);
  });

  it("clamps invalid page values to 1", () => {
    currentSearchParams = new URLSearchParams("page=abc");
    const { result } = renderHook(() => usePageParam());
    expect(result.current.page).toBe(1);
  });

  it("clamps negative page values to 1", () => {
    currentSearchParams = new URLSearchParams("page=-5");
    const { result } = renderHook(() => usePageParam());
    expect(result.current.page).toBe(1);
  });

  it("setPage(2) writes ?page=2 via router.replace and preserves other params", () => {
    currentSearchParams = new URLSearchParams("q=hello&filter=active");
    const { result } = renderHook(() => usePageParam());
    act(() => result.current.setPage(2));
    expect(mockReplace).toHaveBeenCalledTimes(1);
    const url = mockReplace.mock.calls[0][0] as string;
    expect(url).toContain("page=2");
    expect(url).toContain("q=hello");
    expect(url).toContain("filter=active");
  });

  it("setPage(1) removes ?page from URL (page=1 is the default)", () => {
    currentSearchParams = new URLSearchParams("page=3&q=hello");
    const { result } = renderHook(() => usePageParam());
    act(() => result.current.setPage(1));
    const url = mockReplace.mock.calls[0][0] as string;
    expect(url).not.toContain("page=");
    expect(url).toContain("q=hello");
  });

  it("setPage uses pathname from usePathname()", () => {
    const { result } = renderHook(() => usePageParam());
    act(() => result.current.setPage(2));
    const url = mockReplace.mock.calls[0][0] as string;
    expect(url.startsWith("/workflows")).toBe(true);
  });

  // 같은 주소로 가는 `router.replace` 도 진행 중인 화면 이동을 취소한다(CLE-T-N1FDSZ).
  it("setPage(1) 은 이미 1페이지면 주소를 건드리지 않는다", () => {
    currentSearchParams = new URLSearchParams("q=hello");
    const { result } = renderHook(() => usePageParam());
    act(() => result.current.setPage(1));
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("다른 페이지로 가는 이동이 끝나기 전이면 setPage(1) 이 첫 페이지로 되돌린다", () => {
    const { result } = renderHook(() => usePageParam());
    // 주소는 아직 1페이지다(mock 은 replace 로 주소를 바꾸지 않는다).
    act(() => result.current.setPage(2));
    act(() => result.current.setPage(1));
    expect(mockReplace.mock.calls.map(([url]) => url)).toEqual([
      "/workflows?page=2",
      "/workflows",
    ]);
  });

  it("주소가 밖에서 2페이지로 바뀐 뒤에도 setPage(1) 이 첫 페이지로 되돌린다", () => {
    const { result, rerender } = renderHook(() => usePageParam());
    currentSearchParams = new URLSearchParams("page=2");
    rerender();
    act(() => result.current.setPage(1));
    expect(mockReplace).toHaveBeenCalledExactlyOnceWith("/workflows");
  });

  it("2페이지로 갔다가 주소가 1페이지로 돌아온 뒤에는 setPage(1) 이 주소를 건드리지 않는다", () => {
    const { result, rerender } = renderHook(() => usePageParam());
    act(() => result.current.setPage(2));
    currentSearchParams = new URLSearchParams("page=2");
    rerender();
    currentSearchParams = new URLSearchParams();
    rerender();
    mockReplace.mockClear();
    act(() => result.current.setPage(1));
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

// 결과가 있는데 `?page=` 가 마지막 페이지보다 크면 마지막 페이지로 옮긴다(CLE-T-4D54B5).
describe("useClampPageToRange", () => {
  const settled = { isSuccess: true, isFetching: false, isPlaceholderData: false };
  const setPage = vi.fn();

  beforeEach(() => {
    setPage.mockClear();
  });

  it.each([
    [99, 3, 3],
    [4, 3, 3],
    [2, 1, 1],
  ])("%i페이지인데 마지막이 %i페이지면 마지막 페이지로 옮긴다", (page, totalPages, target) => {
    renderHook(() => useClampPageToRange({ page, setPage }, settled, totalPages));
    expect(setPage).toHaveBeenCalledExactlyOnceWith(target);
  });

  it.each([
    ["범위 안이면", 2, 3, settled],
    ["마지막 페이지면", 3, 3, settled],
    ["결과가 0건이면", 99, 0, settled],
    ["조회가 실패했으면", 99, 3, { ...settled, isSuccess: false }],
    ["조회가 끝나지 않았으면", 99, 3, { ...settled, isFetching: true }],
    ["앞 조회의 데이터를 보이는 중이면", 99, 3, { ...settled, isPlaceholderData: true }],
  ])("%s 옮기지 않는다", (_label, page, totalPages, query) => {
    renderHook(() => useClampPageToRange({ page, setPage }, query, totalPages));
    expect(setPage).not.toHaveBeenCalled();
  });
});
