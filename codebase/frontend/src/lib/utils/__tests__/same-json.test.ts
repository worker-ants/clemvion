import { describe, expect, it } from "vitest";
import { isSameJson } from "../same-json";

describe("isSameJson", () => {
  it.each([
    ["원시값", 1, 1],
    ["NaN", NaN, NaN],
    ["중첩 객체", { a: [1, { b: null }] }, { a: [1, { b: null }] }],
    ["키 순서만 다른 객체", { a: 1, b: 2 }, { b: 2, a: 1 }],
  ])("%s 는 같다", (_name, a, b) => {
    expect(isSameJson(a, b)).toBe(true);
  });

  it.each([
    ["값", { a: 1 }, { a: 2 }],
    ["타입", 1, "1"],
    ["깊은 곳의 값", { a: [{ b: 1 }] }, { a: [{ b: 2 }] }],
    ["배열 길이", [1], [1, 2]],
    ["키 수", { a: 1 }, { a: 1, b: 2 }],
    ["키 이름(값은 undefined)", { a: undefined }, { b: undefined }],
    ["배열과 객체", [], {}],
    ["객체와 배열", {}, []],
    ["null 과 객체", null, {}],
    ["JSON 이 아닌 객체", new Date(0), new Date(1)],
  ])("%s 이(가) 다르면 다르다", (_name, a, b) => {
    expect(isSameJson(a, b)).toBe(false);
  });
});
