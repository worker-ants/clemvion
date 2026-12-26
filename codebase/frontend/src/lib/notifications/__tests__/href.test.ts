import { describe, it, expect } from "vitest";
import { notificationHref, type NotificationLite } from "../href";

function notif(overrides: Partial<NotificationLite>): NotificationLite {
  return {
    type: undefined,
    resourceType: null,
    resourceId: null,
    ...overrides,
  };
}

describe("notificationHref", () => {
  describe("integration_action_required", () => {
    it("deep-links to /integrations/<id> when resourceId is present", () => {
      expect(
        notificationHref(
          notif({
            type: "integration_action_required",
            resourceType: "integration",
            resourceId: "int-abc",
          }),
        ),
      ).toBe("/integrations/int-abc");
    });

    it("falls back to /integrations list when resourceId is null", () => {
      // Defensive: even though emitter always sets resource_id, the row could
      // be migrated or hand-crafted. Don't 404 the user — land on the list.
      expect(
        notificationHref(
          notif({
            type: "integration_action_required",
            resourceType: "integration",
            resourceId: null,
          }),
        ),
      ).toBe("/integrations");
    });
  });

  describe("integration_expired", () => {
    it("deep-links to /integrations/<id> when resourceId is present", () => {
      expect(
        notificationHref(
          notif({
            type: "integration_expired",
            resourceType: "integration",
            resourceId: "int-xyz",
          }),
        ),
      ).toBe("/integrations/int-xyz");
    });

    it("falls back to /integrations list when resourceId is null", () => {
      expect(
        notificationHref(
          notif({ type: "integration_expired", resourceId: null }),
        ),
      ).toBe("/integrations");
    });
  });

  describe("execution_failed / background_failed / schedule_failed", () => {
    it.each([
      ["execution_failed", "wf-1", "/workflows/wf-1"],
      ["background_failed", "wf-2", "/workflows/wf-2"],
      ["schedule_failed", "wf-3", "/workflows/wf-3"],
    ])("%s with resourceId → %s", (type, resourceId, expected) => {
      expect(notificationHref(notif({ type, resourceId }))).toBe(expected);
    });

    it.each(["execution_failed", "background_failed", "schedule_failed"])(
      "falls back to /workflows when resourceId missing (%s)",
      (type) => {
        expect(notificationHref(notif({ type, resourceId: null }))).toBe(
          "/workflows",
        );
      },
    );
  });

  // CLE-OBS-NOTIFY-INBOX 딥링크 표, CLE-T-86E38Q. resourceId 는 초대 id 다.
  describe("team_invite", () => {
    it("opens the accept page in invitation-id mode", () => {
      const id = "0b9d6f0e-1c2a-4b8e-9a51-3f2d7c6e8a10";
      expect(
        notificationHref(notif({ type: "team_invite", resourceId: id })),
      ).toBe(`/invitations/accept?invitationId=${id}`);
    });

    it.each([
      ["missing", undefined],
      ["empty", ""],
      ["unsafe", "../x?y"],
    ])("falls back to /profile when resourceId is %s", (_l, resourceId) => {
      expect(notificationHref(notif({ type: "team_invite", resourceId }))).toBe(
        "/profile",
      );
    });
  });

  describe("unknown / missing type", () => {
    it("returns null when type missing", () => {
      expect(notificationHref(notif({ type: undefined }))).toBeNull();
    });

    it("returns null for unknown type", () => {
      expect(
        notificationHref(notif({ type: "marketplace_update" })),
      ).toBeNull();
    });
  });

  describe("resourceId SAFE_ID validation", () => {
    it("falls back to list when resourceId is empty string", () => {
      expect(
        notificationHref(
          notif({ type: "integration_action_required", resourceId: "" }),
        ),
      ).toBe("/integrations");
    });

    it("falls back to list when resourceId contains path traversal (..)", () => {
      expect(
        notificationHref(
          notif({
            type: "integration_action_required",
            resourceId: "../../etc/passwd",
          }),
        ),
      ).toBe("/integrations");
    });

    it("falls back to list when resourceId contains protocol-relative URL", () => {
      expect(
        notificationHref(
          notif({
            type: "integration_action_required",
            resourceId: "//evil.com",
          }),
        ),
      ).toBe("/integrations");
    });

    it("accepts valid UUID-like resourceId", () => {
      expect(
        notificationHref(
          notif({
            type: "integration_action_required",
            resourceId: "550e8400-e29b-41d4-a716-446655440000",
          }),
        ),
      ).toBe("/integrations/550e8400-e29b-41d4-a716-446655440000");
    });

    it("accepts alphanumeric + hyphen + underscore resourceId", () => {
      expect(
        notificationHref(
          notif({
            type: "execution_failed",
            resourceId: "workflow_abc-123",
          }),
        ),
      ).toBe("/workflows/workflow_abc-123");
    });

    it("falls back when resourceId exceeds 128 chars", () => {
      const longId = "a".repeat(129);
      expect(
        notificationHref(
          notif({ type: "integration_action_required", resourceId: longId }),
        ),
      ).toBe("/integrations");
    });
  });

  // 근거: CLE-SOP-APPROVAL-DATA 「알림」
  describe("고객 요청 승인", () => {
    const BOOK = "11111111-1111-4111-8111-111111111111";
    const REQUEST = "22222222-2222-4222-8222-222222222222";
    const href = (resourceId: string | null, approvalRequestId?: string | null) =>
      notificationHref(
        notif({ type: "sop_approval_requested", resourceId, approvalRequestId }),
      );

    it("절차집의 고객 요청 승인 탭에서 그 요청을 연다", () => {
      expect(href(BOOK, REQUEST)).toBe(
        `/procedure-books/${BOOK}?tab=approvals&request=${REQUEST}`,
      );
    });

    it("요청 ID 가 없거나 비정상이면 탭만 연다", () => {
      const tab = `/procedure-books/${BOOK}?tab=approvals`;
      expect(href(BOOK)).toBe(tab);
      expect(href(BOOK, null)).toBe(tab);
      expect(href(BOOK, "x&tab=check")).toBe(tab);
    });

    it("절차집 ID 가 없거나 비정상이면 목록으로 간다", () => {
      expect(href(null, REQUEST)).toBe("/procedure-books");
      expect(href("../../etc", REQUEST)).toBe("/procedure-books");
    });
  });
});
