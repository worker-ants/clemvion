import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useLeaveGuard } from "../use-leave-guard";

const seen = vi.fn();

function Harness({ active }: { active: boolean }) {
  useLeaveGuard(active, "떠날까요?");
  return (
    <div>
      {/* next/link 도 결국 <a> 를 그린다. 가드는 그 <a> 클릭을 가로채므로 여기서는 맨 <a> 로 확인한다. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/w/team-1/procedure-books">목록</a>
      <a href="#section">같은 화면</a>
      <a href="/w/team-1/procedure-books" target="_blank">새 탭</a>
      <a href="https://example.com/docs">바깥</a>
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/w/team-1/procedure-books" onClick={(event) => seen(event.defaultPrevented)}>핸들러</a>
    </div>
  );
}

/** 링크를 눌렀을 때 이동이 막혔는지(`defaultPrevented`)를 돌려준다. */
function click(name: string, init: MouseEventInit = {}): boolean {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  fireEvent(screen.getByText(name), event);
  return event.defaultPrevented;
}

describe("useLeaveGuard", () => {
  const confirmSpy = vi.spyOn(window, "confirm");

  beforeEach(() => {
    confirmSpy.mockReset();
  });
  afterEach(cleanup);

  it("저장하지 않은 변경이 있으면 앱 안 링크로 떠나기 전에 묻고, 거절하면 이동을 막아요", () => {
    render(<Harness active />);

    confirmSpy.mockReturnValue(false);
    expect(click("목록")).toBe(true);
    expect(confirmSpy).toHaveBeenCalledWith("떠날까요?");

    confirmSpy.mockReturnValue(true);
    expect(click("목록")).toBe(false);
  });

  it("React onClick 앵커도 이동을 거절하면 핸들러가 defaultPrevented 를 보고 이동하지 않을 수 있어요", () => {
    seen.mockReset();
    render(<Harness active />);

    confirmSpy.mockReturnValue(false);
    click("핸들러");
    expect(seen).toHaveBeenCalledWith(true);

    confirmSpy.mockReturnValue(true);
    click("핸들러");
    expect(seen).toHaveBeenLastCalledWith(false);
  });

  it("같은 화면 안 이동 · 새 탭 · 수정 키 클릭 · 다른 출처 링크는 묻지 않아요", () => {
    render(<Harness active />);

    expect(click("같은 화면")).toBe(false);
    expect(click("새 탭")).toBe(false);
    expect(click("목록", { metaKey: true })).toBe(false);
    expect(click("바깥")).toBe(false);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("변경이 없으면 묻지 않고, 새로고침 · 탭 닫기 확인도 붙이지 않아요", () => {
    render(<Harness active={false} />);

    expect(click("목록")).toBe(false);
    expect(confirmSpy).not.toHaveBeenCalled();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });

  it("변경이 있으면 새로고침 · 탭 닫기에 브라우저 확인을 붙여요", () => {
    render(<Harness active />);

    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });
});
