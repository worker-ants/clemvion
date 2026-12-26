import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, renderHook } from "@testing-library/react";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { definitionAnchorId } from "../definition-model";
import { useIssueNavigation } from "../use-issue-navigation";

const issue: ProcedureBookCheckIssue = {
  severity: "error",
  code: "unknown-tool",
  kind: "procedure",
  target: "refund",
  path: "action.toolId",
  message: "m",
};

/** 탭은 상세 화면이 주소에서 읽어 준다. 여기서는 상태로 대신한다. */
function useNavigation(initialTab: string) {
  const [tab, setTab] = useState(initialTab);
  return { tab, setTab, ...useIssueNavigation(tab, setTab) };
}

let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
const cancelSpy = vi.fn();

function flushFrames() {
  const pending = [...frames.entries()];
  frames.clear();
  for (const [, cb] of pending) cb(0);
}

function mountTarget() {
  const item = document.createElement("div");
  item.id = definitionAnchorId("procedure", "refund");
  const field = document.createElement("input");
  field.dataset.fieldPath = "action.toolId";
  item.appendChild(field);
  document.body.appendChild(item);
  const scroll = vi.fn();
  field.scrollIntoView = scroll;
  const focus = vi.spyOn(field, "focus");
  return { item, field, scroll, focus };
}

beforeEach(() => {
  frames = new Map();
  nextFrame = 1;
  cancelSpy.mockClear();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    cancelSpy(id);
    frames.delete(id);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("useIssueNavigation", () => {
  it("항목을 고르면 그 종류의 탭을 연다", () => {
    const { result } = renderHook(() => useNavigation("guides"));
    expect(result.current.tab).toBe("guides");
    act(() => result.current.selectIssue(issue));
    expect(result.current.tab).toBe("procedures");
  });

  it("다음 프레임에 대상 필드로 스크롤하고 초점을 둔다", () => {
    const { field, scroll, focus } = mountTarget();
    const { result } = renderHook(() => useNavigation("procedures"));
    act(() => result.current.selectIssue(issue));
    expect(scroll).not.toHaveBeenCalled();
    act(() => flushFrames());
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement).toBe(field);
  });

  it("같은 항목을 다시 골라도 다시 이동한다", () => {
    const { scroll } = mountTarget();
    const { result } = renderHook(() => useNavigation("procedures"));
    act(() => result.current.selectIssue(issue));
    act(() => flushFrames());
    act(() => result.current.selectIssue(issue));
    act(() => flushFrames());
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it("대상이 없으면 아무것도 하지 않는다", () => {
    const { result } = renderHook(() => useNavigation("procedures"));
    act(() => result.current.selectIssue(issue));
    expect(() => act(() => flushFrames())).not.toThrow();
  });

  it("scrollIntoView 가 없는 환경에서도 초점은 둔다", () => {
    const { field, focus } = mountTarget();
    (field as { scrollIntoView?: unknown }).scrollIntoView = undefined;
    const { result } = renderHook(() => useNavigation("procedures"));
    act(() => result.current.selectIssue(issue));
    act(() => flushFrames());
    expect(focus).toHaveBeenCalled();
  });

  it("언마운트하면 예약한 프레임을 취소한다", () => {
    const { scroll } = mountTarget();
    const { result, unmount } = renderHook(() => useNavigation("procedures"));
    act(() => result.current.selectIssue(issue));
    unmount();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    flushFrames();
    expect(scroll).not.toHaveBeenCalled();
  });

  it("탭이 늦게 바뀌면 바뀐 뒤에 초점을 둔다", () => {
    const { scroll } = mountTarget();
    const openTab = vi.fn();
    const { result, rerender } = renderHook(({ tab }) => useIssueNavigation(tab, openTab), {
      initialProps: { tab: "graph" },
    });
    act(() => result.current.selectIssue(issue));
    expect(openTab).toHaveBeenCalledWith("procedures");
    act(() => flushFrames());
    expect(scroll).not.toHaveBeenCalled();
    rerender({ tab: "procedures" });
    act(() => flushFrames());
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("초점을 둔 뒤 다른 탭에 다녀와도 다시 초점을 옮기지 않는다", () => {
    const { scroll } = mountTarget();
    const { result } = renderHook(() => useNavigation("procedures"));
    act(() => result.current.selectIssue(issue));
    act(() => flushFrames());
    act(() => result.current.setTab("usages"));
    act(() => result.current.setTab("procedures"));
    act(() => flushFrames());
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("openItem 은 그 항목의 탭을 열고 항목 카드로 스크롤한다(그래프 「탭에서 열기」)", () => {
    const { item } = mountTarget();
    const scroll = vi.fn();
    item.scrollIntoView = scroll;
    const focus = vi.spyOn(item, "focus");
    const { result } = renderHook(() => useNavigation("graph"));
    act(() => result.current.openItem("procedure", "refund"));
    expect(result.current.tab).toBe("procedures");
    act(() => flushFrames());
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
    expect(focus).toHaveBeenCalled();
  });

  it("openItem 으로 관계 간선을 열면 개념 체계 탭으로 간다", () => {
    const { result } = renderHook(() => useNavigation("graph"));
    act(() => result.current.openItem("edge", "order-hasItem->refund"));
    expect(result.current.tab).toBe("ontology");
  });
});
