import { describe, expect, it } from "vitest";
import { readProcedureBookError } from "../procedure-book-errors";
import { apiError } from "./procedure-book-fixtures";

describe("readProcedureBookError", () => {
  it.each([
    ["undefined", undefined],
    ["null", null],
    ["문자열", "boom"],
    ["일반 Error", new Error("x")],
  ])("axios 에러가 아니면 빈 객체: %s", (_label, input) => {
    expect(readProcedureBookError(input)).toEqual({});
  });

  it("상태 · 코드 · details 를 읽는다", () => {
    const errors = [{ code: "x" }];
    const usages = [{ id: "u" }];
    const check = { ok: false };
    const result = readProcedureBookError(
      apiError(409, { code: "IN_USE", details: { errors, usages, check } }),
    );
    expect(result.status).toBe(409);
    expect(result.code).toBe("IN_USE");
    expect(result.definitionErrors).toEqual(errors);
    expect(result.usages).toEqual(usages);
    expect(result.check).toEqual(check);
  });

  it("감싼 error.details 도 읽는다", () => {
    const usages = [{ id: "u" }];
    const result = readProcedureBookError(
      apiError(409, { error: { code: "IN_USE", details: { usages } } }),
    );
    expect(result.usages).toEqual(usages);
  });

  it.each([
    ["details 없음", { code: "A" }],
    ["details null", { code: "A", details: null }],
    ["details 문자열", { code: "A", details: "text" }],
    ["배열이 아닌 errors · usages", { code: "A", details: { errors: "no", usages: {} } }],
  ])("%s 이면 목록 필드는 undefined", (_label, body) => {
    const result = readProcedureBookError(apiError(400, body));
    expect(result.definitionErrors).toBeUndefined();
    expect(result.usages).toBeUndefined();
    expect(result.check).toBeUndefined();
    expect(result.status).toBe(400);
  });

  it("응답이 없는 axios 에러는 status 가 undefined", () => {
    const error = apiError(500, {});
    error.response = undefined;
    expect(readProcedureBookError(error).status).toBeUndefined();
  });
});
