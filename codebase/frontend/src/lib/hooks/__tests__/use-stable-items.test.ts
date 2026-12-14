import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { reuseUnchanged, samePlain, useStableItems } from "../use-stable-items";

/** 렌더마다 새로 만드는 목록에서 내용이 같은 항목은 이전 객체를 쓴다(절차 그래프 탭의 노드 · 간선 목록). */

describe("samePlain", () => {
  it("값 · 배열 · 객체를 안까지 비교한다", () => {
    expect(samePlain(1, 1)).toBe(true);
    expect(samePlain("a", "b")).toBe(false);
    expect(samePlain({ a: [1, { b: "x" }] }, { a: [1, { b: "x" }] })).toBe(true);
    expect(samePlain({ a: [1, { b: "x" }] }, { a: [1, { b: "y" }] })).toBe(false);
    expect(samePlain([1, 2], [1, 2, 3])).toBe(false);
  });

  it("키 목록이 다르면 다르다. 값이 undefined 인 키도 키로 센다", () => {
    expect(samePlain({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(samePlain({ a: undefined }, {})).toBe(false);
    expect(samePlain({ a: undefined }, { a: undefined })).toBe(true);
  });

  it("배열과 객체, null 과 객체를 같다고 보지 않는다", () => {
    expect(samePlain([], {})).toBe(false);
    expect(samePlain(null, {})).toBe(false);
    expect(samePlain(undefined, null)).toBe(false);
  });
});

describe("reuseUnchanged", () => {
  const a = { id: "a", label: "가" };
  const b = { id: "b", label: "나" };

  it("내용이 모두 같으면 이전 배열을 그대로 돌려준다", () => {
    const previous = [a, b];
    expect(reuseUnchanged(previous, [{ id: "a", label: "가" }, { id: "b", label: "나" }])).toBe(previous);
  });

  it("바뀐 항목만 새 객체이고 나머지는 이전 객체다", () => {
    const changed = { id: "b", label: "다" };
    const result = reuseUnchanged([a, b], [{ id: "a", label: "가" }, changed]);
    expect(result[0]).toBe(a);
    expect(result[1]).toBe(changed);
  });

  it("항목이 늘거나 줄면 새 배열이고 같은 항목은 이전 객체다", () => {
    const c = { id: "c", label: "라" };
    const grown = reuseUnchanged([a, b], [{ id: "a", label: "가" }, { id: "b", label: "나" }, c]);
    expect(grown).toEqual([a, b, c]);
    expect(grown[0]).toBe(a);
    expect(grown[1]).toBe(b);
    const shrunk = reuseUnchanged([a, b], [{ id: "b", label: "나" }]);
    expect(shrunk).toHaveLength(1);
    expect(shrunk[0]).toBe(b);
  });

  it("순서만 바뀌어도 새 배열이다", () => {
    const previous = [a, b];
    const result = reuseUnchanged(previous, [{ id: "b", label: "나" }, { id: "a", label: "가" }]);
    expect(result).not.toBe(previous);
    expect(result[0]).toBe(b);
    expect(result[1]).toBe(a);
  });
});

describe("useStableItems", () => {
  it("내용이 같은 목록으로 다시 그리면 같은 배열을, 하나가 바뀌면 그 항목만 새 객체인 배열을 준다", () => {
    const { result, rerender } = renderHook(({ items }) => useStableItems(items), {
      initialProps: { items: [{ id: "a", n: 1 }, { id: "b", n: 2 }] },
    });
    const first = result.current;
    rerender({ items: [{ id: "a", n: 1 }, { id: "b", n: 2 }] });
    expect(result.current).toBe(first);
    rerender({ items: [{ id: "a", n: 1 }, { id: "b", n: 3 }] });
    expect(result.current).not.toBe(first);
    expect(result.current[0]).toBe(first[0]);
    expect(result.current[1]).toEqual({ id: "b", n: 3 });
    const second = result.current;
    rerender({ items: [{ id: "a", n: 1 }, { id: "b", n: 3 }] });
    expect(result.current).toBe(second);
  });
});
