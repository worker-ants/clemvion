import type { SopInbox, SopInboxGroup, SopInboxItem } from "@/lib/api/sop-inbox";

/** 보강함 화면 시험이 함께 쓰는 값. 테스트 파일이 아니라 vitest 가 따로 돌리지 않는다. */

export function makeInboxItem(id: number, overrides: Partial<SopInboxItem> = {}): SopInboxItem {
  return {
    id,
    status: "new",
    dismissReason: null,
    text: `message ${id}`,
    textState: "full",
    at: new Date(Date.UTC(2026, 11, 1, 0, id)).toISOString(),
    bookVersion: 1,
    workflowId: "wf-1",
    executionId: `exec-${id}`,
    sessionId: "session-1",
    turnIndex: 1,
    changedBy: null,
    changedAt: null,
    result: null,
    lastFailureReason: null,
    ...overrides,
  };
}

/** 서버처럼 최신 항목부터 싣는다. */
export function makeInboxGroup(
  items: SopInboxItem[],
  overrides: Partial<Omit<SopInboxGroup, "items">> = {},
): SopInboxGroup {
  return { kind: "concept", concept: null, ...overrides, items: [...items].sort((a, b) => b.id - a.id) };
}

export function makeInbox(groups: SopInboxGroup[], overrides: Partial<SopInbox> = {}): SopInbox {
  return {
    latestVersion: 2,
    limited: false,
    similarity: { state: "ready", missing: 0 },
    groups,
    ...overrides,
  };
}
