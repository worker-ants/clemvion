import { describe, expect, it } from "vitest";
import { readProcedureBookError, yamlRequestErrorKey } from "../procedure-book-errors";
import { YamlFileReadError } from "../read-yaml-files";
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
    expect(result.definitionErrors?.errors).toEqual(errors);
    expect(result.usages).toEqual(usages);
    expect(result.check).toEqual(check);
  });

  it("정의 형식 에러의 전체 수를 읽는다", () => {
    const details = { errors: [{ path: "a", message: "m" }], totalErrors: 201, totalErrorsExact: false };
    expect(readProcedureBookError(apiError(400, { code: "X", details })).definitionErrors).toEqual(details);
  });

  it("전체 수를 보내지 않는 옛 서버면 실린 에러가 전부다", () => {
    const errors = [{ path: "a", message: "m" }];
    expect(readProcedureBookError(apiError(400, { code: "X", details: { errors } })).definitionErrors).toEqual({
      errors,
      totalErrors: 1,
      totalErrorsExact: true,
    });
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

  it("형식 검사에 걸린 칸 이름을 겹치지 않게 모은다", () => {
    const details = [
      { field: "definition.tools", message: "a" },
      { field: "definition.tools", message: "b" },
      { field: "name", message: "c" },
      { message: "칸 이름 없음" },
      null,
    ];
    const result = readProcedureBookError(apiError(400, { error: { code: "VALIDATION_ERROR", details } }));
    expect(result.invalidFields).toEqual(["definition.tools", "name"]);
    expect(readProcedureBookError(apiError(400, { code: "VALIDATION_ERROR" })).invalidFields).toBeUndefined();
  });

  it("먼저 돌고 있는 시나리오 실행은 절차집과 실행을 모두 알 때만 읽는다", () => {
    const read = (details: unknown) => readProcedureBookError(apiError(409, { code: "X", details })).activeRun;
    expect(read({ runId: "run-9", procedureBookId: "book-1" })).toEqual({ runId: "run-9", procedureBookId: "book-1" });
    expect(read({ runId: "run-9" })).toBeUndefined();
    expect(read({ runId: 9, procedureBookId: "book-1" })).toBeUndefined();
    expect(read(undefined)).toBeUndefined();
  });

  it("응답이 없는 axios 에러는 status 가 undefined", () => {
    const error = apiError(500, {});
    error.response = undefined;
    expect(readProcedureBookError(error).status).toBeUndefined();
  });
});

describe("yamlRequestErrorKey", () => {
  it.each([
    ["파일 읽기 실패", new YamlFileReadError("a.yaml"), "procedureBooks.files.readFailed"],
    ["413", apiError(413, { code: "PAYLOAD_TOO_LARGE" }), "procedureBooks.files.tooLarge"],
    ["처리 시간 초과", apiError(422, { code: "PROCEDURE_BOOK_IMPORT_TIMEOUT" }), "procedureBooks.files.timedOut"],
    ["503", apiError(503, { code: "SERVICE_UNAVAILABLE" }), "errors.codes.serviceUnavailable"],
  ])("%s 는 할 일을 알리는 문구를 고른다", (_label, error, key) => {
    expect(yamlRequestErrorKey(error)).toBe(key);
  });

  it.each([
    ["다른 코드", apiError(409, { code: "PROCEDURE_BOOK_REVISION_CONFLICT" })],
    ["코드 없는 500", apiError(500, {})],
    ["일반 Error", new Error("x")],
  ])("%s 는 고르지 않는다", (_label, error) => {
    expect(yamlRequestErrorKey(error)).toBeUndefined();
  });
});
