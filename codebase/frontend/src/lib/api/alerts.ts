import { apiClient } from "./client";

/** SOP 제품 지표를 감시하는 유형. 대상은 워크플로우가 아니라 절차집으로 좁힌다. */
export type SopAlertRuleType = "sop_violation" | "sop_tool_failure_rate";
export type AlertRuleType =
  | "failure_rate"
  | "duration"
  | "llm_cost"
  | SopAlertRuleType;
export type AlertChannel = "in_app" | "email";

export interface AlertRule {
  id: string;
  workspaceId: string;
  workflowId: string | null;
  /** SOP 유형의 대상 절차집. `null` 이면 워크스페이스의 모든 절차집이다. */
  procedureBookId: string | null;
  type: AlertRuleType;
  threshold: string;
  window: string;
  channel: AlertChannel;
  enabled: boolean;
  lastTriggeredAt: string | null;
  createdAt: string;
}

export interface CreateAlertRulePayload {
  type: AlertRuleType;
  threshold: number;
  window?: string;
  channel?: AlertChannel;
  workflowId?: string;
  procedureBookId?: string;
  enabled?: boolean;
}

export const isSopAlertRuleType = (
  type: AlertRuleType,
): type is SopAlertRuleType =>
  type === "sop_violation" || type === "sop_tool_failure_rate";

export const alertsApi = {
  list: async (): Promise<AlertRule[]> => {
    const { data } = await apiClient.get("/alerts");
    return data.data ?? [];
  },
  create: async (payload: CreateAlertRulePayload): Promise<AlertRule> => {
    const { data } = await apiClient.post("/alerts", payload);
    return data.data;
  },
  update: async (
    id: string,
    payload: Partial<CreateAlertRulePayload>,
  ): Promise<AlertRule> => {
    const { data } = await apiClient.patch(`/alerts/${id}`, payload);
    return data.data;
  },
  remove: async (id: string): Promise<void> => {
    await apiClient.delete(`/alerts/${id}`);
  },
};
