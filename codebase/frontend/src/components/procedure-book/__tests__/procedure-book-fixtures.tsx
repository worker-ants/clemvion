import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AxiosError, AxiosHeaders, type AxiosResponse } from "axios";
import { useWorkspaceStore, type WorkspaceRole } from "@/lib/stores/workspace-store";
import type {
  ProcedureBookCheckResult,
  ProcedureBookDetail,
} from "@/lib/api/procedure-books";

/** 절차집 화면 테스트가 함께 쓰는 픽스처. 테스트 파일이 아니라 vitest 가 따로 돌리지 않는다. */

export const BOOK_ID = "11111111-1111-4111-8111-111111111111";

export function makeBook(overrides: Partial<ProcedureBookDetail> = {}): ProcedureBookDetail {
  return {
    id: BOOK_ID,
    name: "CS 표준",
    description: "주문 · 배송 문의",
    templateKey: null,
    latestVersion: {
      version: 2,
      versionId: "v-2",
      approvedAt: "2026-12-01T00:00:00.000Z",
      approvedBy: { id: "u-1", name: "Kim" },
      services: ["cafe24"],
      warningCount: 1,
      embeddingModel: "text-embedding-3-small",
      needsReapproval: false,
    },
    hasUnapprovedChanges: true,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    updatedBy: { id: "u-1", name: "Kim" },
    draft: {
      revision: 7,
      definition: {
        formatVersion: 1,
        ontology: {
          classes: [{ id: "order", label: "주문" }],
          instances: [],
          relations: [],
          edges: [],
        },
        procedures: [
          { id: "base", label: "기본", next: ["refund"] },
          {
            id: "refund",
            label: "환불",
            entry: true,
            extends: "base",
            action: { toolId: "refund.create", type: "create" },
          },
        ],
        tools: [{ id: "refund.create", type: "create", binding: { service: "cafe24" } }],
        guides: [{ id: "policy", title: "환불 정책", body: "7일 안에 환불해요" }],
      },
    },
    embeddingConfigured: true,
    ...overrides,
  };
}

export const CHECK_WITH_ISSUES: ProcedureBookCheckResult = {
  ok: false,
  errorCount: 1,
  warningCount: 1,
  issues: [
    {
      severity: "error",
      code: "unknown-tool",
      kind: "procedure",
      target: "refund",
      path: "action.toolId",
      message: "없는 도구를 가리켜요",
    },
    {
      severity: "warning",
      code: "guide-unused",
      kind: "guide",
      target: "policy",
      message: "어디에서도 쓰지 않는 안내 문서예요",
    },
  ],
};

export const CHECK_WARNINGS_ONLY: ProcedureBookCheckResult = {
  ok: true,
  errorCount: 0,
  warningCount: 1,
  issues: [CHECK_WITH_ISSUES.issues[1]],
};

export function apiError(status: number, body: unknown): AxiosError {
  const response = {
    status,
    data: body,
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
  } as AxiosResponse;
  return new AxiosError("Request failed", String(status), undefined, undefined, response);
}

export function setRole(role: WorkspaceRole) {
  useWorkspaceStore.setState({
    workspaces: [{ id: "ws-1", name: "Test", type: "team", slug: "team-1", role }],
    currentWorkspaceId: "ws-1",
    loaded: true,
  });
}

export function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}
