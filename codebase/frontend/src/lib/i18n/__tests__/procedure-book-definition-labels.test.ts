import { describe, expect, it } from "vitest";
import type { ProcedureBookDefinitionError } from "@/lib/api/procedure-books";
import {
  PROCEDURE_BOOK_DEFINITION_KO,
  PROCEDURE_BOOK_TYPE_NAME_KO,
  translateProcedureBookDefinitionError,
} from "../procedure-book-definition-labels";
import {
  backendSourceAvailable,
  countBackendMessageKeys,
  readBackendMessages,
  readBackendTypeNames,
} from "./procedure-book-message-source";

/**
 * 정의 형식 에러 한국어 표의 동등성 가드와 번역 함수 시험. 근거: CLE-UI-I18N-BACKEND 「코드와 동적 메시지 매핑 (규칙 5)」.
 *
 * 백엔드 표가 실제 검사에서 나오는 문장만 담는지는 백엔드 `procedure-book-definition-messages.spec.ts` 가 본다. 여기서는 두 표의
 * 키와 끼우는 값 이름이 같은지 본다.
 */

function placeholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]))].sort();
}

function error(
  code: string | undefined,
  params?: Record<string, string | number>,
): ProcedureBookDefinitionError {
  return { path: "procedures[0]", ...(code && { code }), message: "English message.", ...(params && { params }) };
}

describe.skipIf(!backendSourceAvailable)("백엔드 영문 표와의 동등성", () => {
  it("백엔드 표를 빠짐없이 읽었다", () => {
    const count = Object.keys(readBackendMessages("definition")).length;
    expect(count).toBeGreaterThan(0);
    expect(count).toBe(countBackendMessageKeys("definition"));
  });

  it("두 표의 코드가 같다", () => {
    expect(Object.keys(PROCEDURE_BOOK_DEFINITION_KO).sort()).toEqual(
      Object.keys(readBackendMessages("definition")).sort(),
    );
  });

  it("문장마다 끼우는 값의 이름이 같다", () => {
    const names = (table: Record<string, string>) =>
      Object.fromEntries(Object.entries(table).map(([code, template]) => [code, placeholders(template)]));
    expect(names(PROCEDURE_BOOK_DEFINITION_KO)).toEqual(names(readBackendMessages("definition")));
  });

  it("값의 종류 이름이 같다", () => {
    const names = readBackendTypeNames();
    expect(names.length).toBeGreaterThan(0);
    expect(Object.keys(PROCEDURE_BOOK_TYPE_NAME_KO).sort()).toEqual(names.sort());
  });
});

describe("한국어 표", () => {
  it("모든 문장이 해요체다", () => {
    // 문장이 끝나는 자리는 마침표, 끼운 값 앞의 쌍점, 받은 값을 적는 괄호 앞, 글의 끝이다.
    const others = Object.entries(PROCEDURE_BOOK_DEFINITION_KO).filter(
      ([, template]) => !/요(?=[.:]| \(|$)/.test(template) || /다(?=[.:]| \(|$)/.test(template),
    );
    expect(others).toEqual([]);
  });
});

describe("translateProcedureBookDefinitionError", () => {
  it("한국어 화면에서 코드로 문장을 고르고 값을 끼운다", () => {
    expect(translateProcedureBookDefinitionError(error("too-short", { min: 1 }), "ko")).toBe("1자 이상이어야 해요");
    expect(
      translateProcedureBookDefinitionError(error("duplicate-top-level-key", { key: "tools", file: "a.yaml" }), "ko"),
    ).toBe("최상위 키 'tools' 가 'a.yaml' 에도 있어요");
  });

  it("끼울 값이 없는 문장은 params 없이 고른다", () => {
    expect(translateProcedureBookDefinitionError(error("missing-required"), "ko")).toBe("필수 항목이 없어요");
  });

  it.each([
    ["string", "문자열"],
    ["number", "숫자"],
    ["integer", "정수"],
    ["boolean", "불리언"],
    ["object", "객체"],
    ["array", "배열"],
    ["null", "null"],
  ])("값의 종류 %s 는 %s 로 바꾼다", (type, name) => {
    expect(translateProcedureBookDefinitionError(error("wrong-type", { expected: type, received: type }), "ko")).toBe(
      `${name} 형식이어야 해요 (받은 값: ${name})`,
    );
  });

  it("종류가 여럿이면 이름마다 바꾼다", () => {
    expect(
      translateProcedureBookDefinitionError(
        error("unlisted-type", { expected: "string, number, object", received: "null" }),
        "ko",
      ),
    ).toBe("문자열, 숫자, 객체 가운데 하나여야 해요 (받은 값: null)");
  });

  it("모르는 종류는 받은 값을 그대로 보인다", () => {
    expect(
      translateProcedureBookDefinitionError(error("wrong-type", { expected: "map", received: "constructor" }), "ko"),
    ).toBe("map 형식이어야 해요 (받은 값: constructor)");
  });

  it("정의나 파일에서 온 값과 라이브러리 문구는 종류 이름과 같아도 바꾸지 않는다", () => {
    const text = (code: string, params: Record<string, string>) =>
      translateProcedureBookDefinitionError(error(code, params), "ko");
    expect(text("forbidden-key", { key: "string" })).toBe("'string' 는 키로 쓸 수 없어요");
    expect(text("yaml-custom-tag", { tag: "object" })).toBe("사용자 정의 태그는 쓸 수 없어요: object");
    expect(text("yaml-syntax", { detail: "array" })).toBe("YAML 로 읽지 못했어요: array");
    expect(text("unlisted-value", { allowed: '"string", "number"' })).toBe('"string", "number" 가운데 하나여야 해요');
  });

  it("끼운 값 안의 {{이름}} 은 다시 바꾸지 않는다", () => {
    expect(translateProcedureBookDefinitionError(error("yaml-syntax", { detail: "{{max}} $&" }), "ko")).toBe(
      "YAML 로 읽지 못했어요: {{max}} $&",
    );
  });

  it("다른 언어의 화면에는 message 를 그대로 보인다", () => {
    expect(translateProcedureBookDefinitionError(error("too-short", { min: 1 }), "en")).toBe("English message.");
  });

  it.each([
    ["code 가 없는 응답", error(undefined)],
    ["모르는 코드", error("not-a-code", { min: 1 })],
    ["객체 기본 속성 이름과 같은 코드", error("constructor")],
    ["끼울 값이 빠진 에러", error("wrong-type", { expected: "string" })],
    ["params 가 없는 에러", error("too-short")],
  ])("%s 는 한국어 화면에도 message 를 보인다", (_name, value) => {
    expect(translateProcedureBookDefinitionError(value, "ko")).toBe("English message.");
  });
});
