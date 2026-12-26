import { QueryClient } from "@tanstack/react-query";
import { vi } from "vitest";
import type { WorkspaceRole } from "@/lib/stores/workspace-store";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import type {
  SharedProcedureBookTemplate,
  SharedProcedureBookTemplateDetail,
  SharedTemplatePublishReview,
} from "@/lib/api/shared-procedure-book-templates";
import { BOOK_ID } from "./procedure-book-fixtures";

/** 공유 템플릿 화면 테스트가 함께 쓰는 픽스처. 테스트 파일이 아니라 vitest 가 따로 돌리지 않는다. */

export const TEMPLATE_ID = "33333333-3333-4333-8333-333333333333";

/** 지금 워크스페이스가 `BOOK_ID` 절차집으로 게시한 템플릿 */
export function makeSharedTemplate(
  overrides: Partial<SharedProcedureBookTemplate> = {},
): SharedProcedureBookTemplate {
  return {
    id: TEMPLATE_ID,
    name: "본사 CS 표준",
    description: "환불 정책까지 담았어요",
    publisherName: "본사",
    publishVersion: 3,
    publishedAt: "2026-12-20T00:00:00.000Z",
    services: ["cafe24"],
    workflowLabels: [],
    usesKnowledgeBase: false,
    owned: true,
    procedureBookId: BOOK_ID,
    shareCount: 2,
    ...overrides,
  };
}

/** 다른 워크스페이스가 게시해 지금 워크스페이스에 공유한 템플릿 */
export function makeReceivedTemplate(
  overrides: Partial<SharedProcedureBookTemplate> = {},
): SharedProcedureBookTemplate {
  return makeSharedTemplate({ owned: false, procedureBookId: null, shareCount: null, ...overrides });
}

export function makeSharedTemplateDetail(
  overrides: Partial<SharedProcedureBookTemplateDetail> = {},
): SharedProcedureBookTemplateDetail {
  return {
    ...makeSharedTemplate(),
    shares: [
      { workspaceId: "ws-shop", workspaceName: "2호점" },
      { workspaceId: "ws-unknown-1", workspaceName: null },
    ],
    ...overrides,
  };
}

export function makeReview(
  overrides: Partial<SharedTemplatePublishReview> = {},
): SharedTemplatePublishReview {
  return {
    approvedVersion: 2,
    items: [
      { kind: "http", element: { type: "tool", id: "refund.create" }, path: "binding.path", value: "/refunds" },
      { kind: "guide", element: { type: "guide", id: "policy" }, path: "title", value: "환불 정책" },
      { kind: "guide", element: { type: "guide", id: "policy" }, path: "body", value: "7일 안에 환불해요" },
      { kind: "procedure", element: { type: "procedure", id: "cancel-order" }, path: "", value: "cancel-order" },
    ],
    ...overrides,
  };
}

/** 다시 읽게 한 조회의 키를 모은다. 게시와 공유가 바뀌면 {@link REFRESHED_KEYS} 를 모두 다시 읽어야 한다. */
export function spyOnRefresh() {
  const spy = vi.spyOn(QueryClient.prototype, "invalidateQueries");
  return () => spy.mock.calls.map(([filters]) => filters?.queryKey);
}

/** 공유 템플릿 목록과, 「새 버전 있음」을 보이는 절차집 목록 · 상세 */
export const REFRESHED_KEYS = [
  ["procedure-books", "shared-templates"],
  ["procedure-books", "list"],
  ["procedure-books", "detail"],
];

/** 응답이 오지 않는 요청 */
export const neverAnswers = () => new Promise<never>(() => {});

/** 지금 워크스페이스(ws-1)와 함께 공유 대상 후보를 가르는 워크스페이스들을 둔다. */
export function setWorkspaces(role: WorkspaceRole) {
  const workspace = (id: string, name: string, own: WorkspaceRole) => ({
    id,
    name,
    type: "team" as const,
    slug: id,
    role: own,
  });
  useWorkspaceStore.setState({
    workspaces: [
      { ...workspace("ws-1", "본사", role), slug: "team-1" },
      workspace("ws-shop", "2호점", "editor"),
      workspace("ws-new", "3호점", "admin"),
      workspace("ws-view", "구경만", "viewer"),
    ],
    currentWorkspaceId: "ws-1",
    loaded: true,
  });
}
