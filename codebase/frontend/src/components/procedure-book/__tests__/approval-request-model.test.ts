import { describe, expect, it } from "vitest";
import {
  SOP_APPROVAL_REQUEST_CLOSE_REASONS,
  SOP_APPROVAL_REQUEST_RESULTS,
  SOP_APPROVAL_REQUEST_STATUSES,
} from "@/lib/api/sop-approval-requests";
import { translate } from "@/lib/i18n/core";
import type { TFunction } from "@/lib/i18n";
import {
  decideFailure,
  isApprovalInProgress,
  remainingTimeText,
  splitChecks,
} from "../approval-request-model";
import { makeApprovalRequest, makeCheck } from "./approval-request-fixtures";
import { apiError } from "./procedure-book-fixtures";

const t: TFunction = (key, params) => translate("en", key, params);
const AT = "2026-12-27T01:00:00.000Z";

describe("isApprovalInProgress", () => {
  it.each(["approved", "rejected", "expired"] as const)(
    "%s 는 반영한 시각과 처리 결과가 모두 비었을 때만 처리 중이다",
    (status) => {
      expect(isApprovalInProgress(makeApprovalRequest({ status }))).toBe(true);
      expect(isApprovalInProgress(makeApprovalRequest({ status, appliedAt: AT }))).toBe(false);
      expect(isApprovalInProgress(makeApprovalRequest({ status, result: "not_applied" }))).toBe(false);
    },
  );

  it("승인 대기와 종료는 처리 중이 아니다", () => {
    expect(isApprovalInProgress(makeApprovalRequest())).toBe(false);
    expect(isApprovalInProgress(makeApprovalRequest({ status: "closed" }))).toBe(false);
  });
});

describe("remainingTimeText", () => {
  const until = (ms: number) => remainingTimeText(t, new Date(1_000_000 + ms).toISOString(), 1_000_000);
  it.each([
    [23 * 3_600_000 + 5 * 60_000 + 59_000, "23h 5m left"],
    [72 * 3_600_000, "72h 0m left"],
    [60_000, "1m left"],
    [59_999, "Less than 1m left"],
    [0, "The deadline has passed"],
    [-1, "The deadline has passed"],
  ])("%i ms 남으면 %s", (ms, text) => expect(until(ms)).toBe(text));
});

describe("splitChecks", () => {
  it("맞지 않는 것과 판정하지 못한 것을 가른다", () => {
    const failed = makeCheck({ verdict: "false" });
    const undecidable = makeCheck({ verdict: "undecidable" });
    expect(splitChecks([makeCheck(), failed, undecidable])).toEqual({
      failed: [failed],
      undecidable: [undecidable],
      passed: false,
    });
  });

  it("모두 맞으면 통과이고 검증하지 않았으면 통과라고 하지 않는다", () => {
    expect(splitChecks([makeCheck()]).passed).toBe(true);
    expect(splitChecks([]).passed).toBe(false);
  });
});

describe("decideFailure", () => {
  const notPending = (status: string | undefined) =>
    apiError(409, { error: { code: "SOP_APPROVAL_NOT_PENDING", details: status ? { status } : undefined } });

  it.each([
    ["approved", /already been decided/],
    ["rejected", /already been decided/],
    ["expired", /deadline has passed, so/],
    ["closed", /already closed/],
    // 정리 작업이 돌기 전이면 서버에 저장된 상태가 아직 `pending` 이다
    ["pending", /or the run has ended/],
    [undefined, /already been decided/],
  ])("409 의 저장된 상태가 %s 면 그 까닭을 알린다", (status, text) => {
    const failure = decideFailure(t, notPending(status));
    expect(failure.message).toMatch(text);
    expect(failure).toMatchObject({ close: true, showLatest: true });
  });

  it("역할 부족과 없는 요청은 문구가 따로 있고 창을 닫는다", () => {
    const failure = (status: number, code: string) => decideFailure(t, apiError(status, { error: { code } }));
    expect(failure(403, "ADMIN_REQUIRED")).toEqual({
      message: "Only an admin can decide on this request",
      close: true,
      showLatest: false,
    });
    expect(failure(403, "EDITOR_REQUIRED").message).toMatch(/editor role or higher/);
    expect(failure(404, "RESOURCE_NOT_FOUND")).toMatchObject({ close: true, showLatest: false });
    expect(failure(404, "RESOURCE_NOT_FOUND").message).toMatch(/not found/);
  });

  it("다시 보낼 수 있는 실패는 적은 글이 남도록 창을 닫지 않는다", () => {
    expect(decideFailure(t, apiError(400, { error: { code: "VALIDATION_ERROR" } }))).toMatchObject({
      message: expect.stringMatching(/up to 500 characters/),
      close: false,
    });
    expect(decideFailure(t, apiError(503, {}))).toMatchObject({
      message: expect.stringMatching(/Couldn't confirm that the decision was saved/),
      close: false,
    });
    expect(decideFailure(t, new Error("offline")).close).toBe(false);
  });
});

describe("값마다 화면 문구가 있다", () => {
  it.each([
    ...SOP_APPROVAL_REQUEST_STATUSES.map((v) => `status.${v}` as const),
    ...SOP_APPROVAL_REQUEST_CLOSE_REASONS.map((v) => `closeReason.${v}` as const),
    ...SOP_APPROVAL_REQUEST_RESULTS.map((v) => `result.${v}` as const),
  ])("%s", (key) => {
    for (const locale of ["ko", "en"] as const) {
      const text = translate(locale, `procedureBooks.approvalRequests.${key}`);
      expect(text).toBeTruthy();
      expect(text).not.toContain("approvalRequests");
    }
  });
});
