import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ProcedureBookCheckIssue, ProcedureBookCheckResult } from "@/lib/api/procedure-books";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { IssueNotes } from "../binding-fields";
import { CheckResultsPanel } from "../check-results-panel";
import { indexIssues, readDefinition } from "../definition-model";
import { ProceduresView } from "../definition-views";
import { DANGLING_NEXT, DANGLING_NEXT_KO, makeBook, STORED_WARNING } from "./procedure-book-fixtures";

/**
 * 승인 검증 문구를 보이는 자리가 화면 언어를 따르는지 본다(CLE-UI-I18N-BACKEND 규칙 5).
 * 승인 대화상자와 절차 그래프는 `approve-dialog.test.tsx` · `definition-graph-tab.test.tsx` 에서 본다.
 */

const definition = readDefinition(makeBook().draft.definition);

function result(issue: ProcedureBookCheckIssue): ProcedureBookCheckResult {
  const errorCount = issue.severity === "error" ? 1 : 0;
  return { ok: errorCount === 0, errorCount, warningCount: 1 - errorCount, issues: [issue] };
}

const SURFACES: [name: string, show: (issue: ProcedureBookCheckIssue) => void, find: (text: string) => unknown][] = [
  [
    "승인 검증 탭",
    (issue) => render(<CheckResultsPanel result={result(issue)} onSelect={vi.fn()} />),
    (text) => screen.queryByText(text),
  ],
  ["바인딩 편집기의 칸", (issue) => render(<IssueNotes issues={[issue]} />), (text) => screen.queryByText(text)],
  [
    "정의 보기의 항목 표시",
    (issue) => render(<ProceduresView definition={definition} issues={indexIssues([issue])} />),
    (text) => screen.queryByTitle(text),
  ],
];

afterEach(cleanup);

describe.each(SURFACES)("%s", (_name, show, find) => {
  it("한국어 화면에는 한국어 문장을 보인다", () => {
    useLocaleStore.setState({ locale: "ko" });
    show(DANGLING_NEXT);
    expect(find(DANGLING_NEXT_KO)).not.toBeNull();
    expect(find(DANGLING_NEXT.message)).toBeNull();
  });

  it("영어 화면에는 서버가 보낸 영문을 보인다", () => {
    useLocaleStore.setState({ locale: "en" });
    show(DANGLING_NEXT);
    expect(find(DANGLING_NEXT.message)).not.toBeNull();
  });

  it.each(["ko", "en"] as const)("params 없이 저장된 한국어 경고는 %s 화면에도 그대로 보인다", (locale) => {
    useLocaleStore.setState({ locale });
    show(STORED_WARNING);
    expect(find(STORED_WARNING.message)).not.toBeNull();
  });
});
