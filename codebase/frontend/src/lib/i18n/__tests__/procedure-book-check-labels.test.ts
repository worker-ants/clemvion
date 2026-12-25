import { describe, expect, it } from "vitest";
import {
  PROCEDURE_BOOK_CHECK_KINDS,
  type ProcedureBookCheckIssue,
} from "@/lib/api/procedure-books";
import {
  CONDITION_SYNTAX_CODES,
  PROCEDURE_BOOK_CHECK_KO,
  translateProcedureBookCheckIssue,
} from "../procedure-book-check-labels";
import {
  backendCheckSourceAvailable,
  countBackendCheckMessageKeys,
  readBackendCheckMessages,
  readBackendConditionSyntaxCodes,
} from "./procedure-book-check-source";

/**
 * 승인 검증 한국어 표의 동등성 가드와 번역 함수 시험. 근거: CLE-UI-I18N-BACKEND 「코드와 동적 메시지 매핑 (규칙 5)」.
 *
 * 백엔드 표가 실제 검사에서 나오는 문장만 담는지, 호출하는 곳이 표에 적힌 값을 모두 싣는지는 백엔드
 * `procedure-book-check-messages.spec.ts` 가 본다. 여기서는 두 표의 키와 끼우는 값 이름이 같은지 본다.
 */

function placeholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]))].sort();
}

function issue(
  code: string,
  params?: Record<string, string | number>,
  message = "English message.",
): ProcedureBookCheckIssue {
  return { severity: "error", code, kind: "procedure", target: "refund", message, ...(params && { params }) };
}

describe.skipIf(!backendCheckSourceAvailable)("백엔드 영문 표와의 동등성", () => {
  it("백엔드 표를 빠짐없이 읽었다", () => {
    const count = Object.keys(readBackendCheckMessages()).length;
    expect(count).toBeGreaterThan(0);
    expect(count).toBe(countBackendCheckMessageKeys());
  });

  it("두 표의 문장 키가 같다", () => {
    expect(Object.keys(PROCEDURE_BOOK_CHECK_KO).sort()).toEqual(
      Object.keys(readBackendCheckMessages()).sort(),
    );
  });

  it("문장마다 끼우는 값의 이름이 같다", () => {
    const names = (table: Record<string, string>) =>
      Object.fromEntries(Object.entries(table).map(([key, template]) => [key, placeholders(template)]));
    expect(names(PROCEDURE_BOOK_CHECK_KO)).toEqual(names(readBackendCheckMessages()));
  });

  it("조건식 문장을 함께 쓰는 코드 목록이 같다", () => {
    const codes = readBackendConditionSyntaxCodes();
    expect(codes.length).toBeGreaterThan(0);
    expect([...CONDITION_SYNTAX_CODES].sort()).toEqual(codes.sort());
  });
});

describe("한국어 표", () => {
  it("모든 문장이 해요체다", () => {
    // 문장이 끝나는 자리는 마침표, 끼운 값 앞의 쌍점, 값을 설명하는 괄호 앞, 글의 끝이다.
    const others = Object.entries(PROCEDURE_BOOK_CHECK_KO).filter(
      ([, template]) => !/요(?=[.:]| \(|$)/.test(template) || /다(?=[.:]| \(|$)/.test(template),
    );
    expect(others).toEqual([]);
  });

  it("문장에 reason 을 끼우지 않는다", () => {
    const withReason = Object.entries(PROCEDURE_BOOK_CHECK_KO).filter(([, template]) =>
      placeholders(template).includes("reason"),
    );
    expect(withReason).toEqual([]);
  });
});

describe("translateProcedureBookCheckIssue", () => {
  it("한국어 화면에서 검사 코드로 문장을 고르고 값을 끼운다", () => {
    expect(translateProcedureBookCheckIssue(issue("dangling-next", { procedure: "환불 접수" }), "ko")).toBe(
      "다음 절차를 찾을 수 없어요 (next: '환불 접수')",
    );
  });

  it("문장이 여럿인 코드는 params.reason 으로 고른다", () => {
    const text = (reason: string) =>
      translateProcedureBookCheckIssue(issue("binding-output-unmapped", { reason, field: "상태" }), "ko");
    expect(text("output")).toContain("상태");
    expect(text("rows")).toContain("상태");
    expect(text("output")).not.toBe(text("rows"));
  });

  it("조건식 코드 넷은 같은 문장을 쓴다", () => {
    const params = { reason: "unknown-operator", location: "and[0]", operator: "xor" };
    const texts = CONDITION_SYNTAX_CODES.map((code) =>
      translateProcedureBookCheckIssue(issue(code, params), "ko"),
    );
    expect(new Set(texts)).toEqual(new Set(["and[0]: 알 수 없는 연산자예요 ('xor')"]));
  });

  it("종류 이름만 한국어로 바꾸고 나머지 값은 그대로 끼운다", () => {
    for (const kind of PROCEDURE_BOOK_CHECK_KINDS) {
      const text = translateProcedureBookCheckIssue(issue("duplicate-id", { id: kind, firstKind: kind }), "ko");
      expect(text).toContain(`'${kind}'`);
      expect(text).toMatch(/먼저 쓴 곳: [가-힣 ]+\)$/);
    }
    // 화면이 아직 모르는 종류는 받은 값을 그대로 보인다.
    expect(
      translateProcedureBookCheckIssue(issue("duplicate-id", { id: "a", firstKind: "constructor" }), "ko"),
    ).toContain("먼저 쓴 곳: constructor");
  });

  it("끼운 값 안의 {{이름}} 은 다시 바꾸지 않는다", () => {
    expect(translateProcedureBookCheckIssue(issue("dangling-next", { procedure: "{{id}} $&" }), "ko")).toContain(
      "'{{id}} $&'",
    );
  });

  it("다른 언어의 화면에는 message 를 그대로 보인다", () => {
    expect(translateProcedureBookCheckIssue(issue("dangling-next", { procedure: "a" }), "en")).toBe(
      "English message.",
    );
  });

  it.each([
    ["모르는 코드", issue("not-a-code", { procedure: "a" })],
    ["객체 기본 속성 이름과 같은 코드", issue("constructor", { procedure: "a" })],
    ["모르는 reason", issue("binding-output-unmapped", { reason: "later", field: "상태" })],
    ["reason 이 빠진 이슈", issue("binding-output-unmapped", { field: "상태" })],
    ["끼울 값이 빠진 이슈", issue("binding-output-unmapped", { reason: "output" })],
    ["모르는 조건식 reason", issue("bad-condition", { reason: "later" })],
    ["공용 문장 키를 코드로 보낸 이슈", issue("condition-syntax:no-key", { location: "and" })],
  ])("%s 는 한국어 화면에도 message 를 보인다", (_name, value) => {
    expect(translateProcedureBookCheckIssue(value, "ko")).toBe("English message.");
  });

  it("params 없이 저장된 한국어 경고는 두 언어 모두 저장된 문장을 보인다", () => {
    const stored = issue(
      "unfillable-need",
      undefined,
      "필수 값인데 얻을 단계가 없습니다 (needs.주문번호)",
    );
    expect(translateProcedureBookCheckIssue(stored, "ko")).toBe(stored.message);
    expect(translateProcedureBookCheckIssue(stored, "en")).toBe(stored.message);
  });
});
