import type {
  SopApprovalRequest,
  SopApprovalRequestAction,
  SopApprovalRequestCheck,
} from "@/lib/api/sop-approval-requests";
import type { PagedResult } from "@/lib/api/paginated";

export const REQUEST_ID = "22222222-2222-4222-8222-222222222222";

export function makeCheck(overrides: Partial<SopApprovalRequestCheck> = {}): SopApprovalRequestCheck {
  return { kind: "intent", target: "return-order", verdict: "true", reason: "", ...overrides };
}

type RequestOverrides = Partial<Omit<SopApprovalRequest, "action">> & {
  action?: Partial<SopApprovalRequestAction>;
};

export function makeApprovalRequest({ action, ...overrides }: RequestOverrides = {}): SopApprovalRequest {
  return {
    id: REQUEST_ID,
    status: "pending",
    closeReason: null,
    approverRole: "editor",
    createdAt: "2026-12-27T00:00:00.000Z",
    expiresAt: "2026-12-28T00:00:00.000Z",
    decidedBy: null,
    decidedAt: null,
    memo: null,
    customerMessage: null,
    result: null,
    appliedAt: null,
    dryRun: false,
    workflowId: "wf-1",
    executionId: "ex-1",
    ...overrides,
    action: {
      procedureId: "return-order",
      procedureLabel: "Return an order",
      toolContractId: "return.create",
      toolLabel: "Request a return",
      effect: "create",
      api: "cafe24 return.create",
      params: [
        { name: "orderNo", label: "Order number", value: "ORDER-1", source: "user", internal: false },
        { name: "grade", label: "Customer grade", value: null, source: "api", internal: true },
      ],
      checks: [makeCheck()],
      ...action,
    },
  };
}

export function makeApprovalPage(
  items: SopApprovalRequest[],
  overrides: Partial<PagedResult<SopApprovalRequest>> = {},
): PagedResult<SopApprovalRequest> {
  return { items, page: 1, totalItems: items.length, totalPages: 1, ...overrides };
}
