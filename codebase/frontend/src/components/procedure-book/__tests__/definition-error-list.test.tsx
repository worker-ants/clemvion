import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ProcedureBookDefinitionError } from "@/lib/api/procedure-books";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { DefinitionErrorList } from "../definition-error-list";

/** 정의 형식 에러 목록의 설명이 화면 언어를 따르는지 본다(CLE-UI-I18N-BACKEND 규칙 5). */

const ERROR: ProcedureBookDefinitionError = {
  file: "book.yaml",
  line: 5,
  column: 12,
  path: "procedures[0].entry",
  code: "wrong-type",
  message: "The value must be of type boolean (received: string).",
  params: { expected: "boolean", received: "string" },
};
/** `code` · `params` 를 보내기 전 서버의 응답 */
const OLD_ERROR: ProcedureBookDefinitionError = { path: "tools", message: "배열이어야 합니다 (받은 값: 문자열)" };

function show(locale: "ko" | "en", errors: ProcedureBookDefinitionError[]) {
  useLocaleStore.setState({ locale });
  render(<DefinitionErrorList errors={errors} />);
}

afterEach(cleanup);

describe("DefinitionErrorList", () => {
  it("한국어 화면에는 한국어 문장을 보인다", () => {
    show("ko", [ERROR]);
    expect(screen.queryByText("불리언 형식이어야 해요 (받은 값: 문자열)")).not.toBeNull();
    expect(screen.queryByText(ERROR.message)).toBeNull();
  });

  it("영어 화면에는 서버가 보낸 영문을 보인다", () => {
    show("en", [ERROR]);
    expect(screen.queryByText(ERROR.message)).not.toBeNull();
  });

  it.each(["ko", "en"] as const)("code 가 없는 에러는 %s 화면에도 message 를 그대로 보인다", (locale) => {
    show(locale, [OLD_ERROR]);
    expect(screen.queryByText(OLD_ERROR.message)).not.toBeNull();
  });

  it("파일 · 줄 · 열 · 경로를 받은 순서대로 보인다", () => {
    show("ko", [ERROR, OLD_ERROR]);
    const items = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toHaveLength(2);
    expect(items[0]).toContain("book.yaml");
    expect(items[0]).toContain("procedures[0].entry");
    expect(items[1]).toContain("tools");
  });
});
