import { apiClient } from "./client";
import { collectAllPages, normalizePagedResponse } from "./paginated";

export interface WorkflowData {
  id: string;
  name: string;
  description?: string;
  isActive: boolean;
  tags: string[];
  settings: Record<string, unknown>;
  currentVersion: number;
  /** 워크플로우 작성자 사용자 id. 통합 선택기와 붙여넣기 필터가 지금 사용자와 견준다. */
  createdBy?: string;
}

/**
 * 그래프 경고 결과 하나(CLE-WF-WARN 「평가 시점과 3중 가드」). 캔버스 저장 · 버전 복원 응답의 `graphWarnings` 와
 * 그래프 경고 조회의 `results` 가 같은 모양이다. `params` 는 `translateGraphWarning` 이 한국어 템플릿에 넣는 값이다.
 */
export interface GraphWarningResultData {
  ruleId: string;
  severity: "error" | "warning";
  nodeId: string;
  message: string;
  params?: Record<string, string | number>;
}

/**
 * 복제 · 가져오기 · 버전 복원이 비운 노드 통합 참조 하나(CLE-PLAT-DATA-INTREF 「통합 참조」). 비운 이유는 없다.
 * `field` 는 노드 안의 경로(`config.integrationId` · `config.mcpServers[j].integrationId` · `config.connections.<키>` ·
 * `config.procedureBookId`)다.
 */
export interface ClearedIntegrationRef {
  nodeId: string;
  nodeLabel: string;
  field: string;
}

/** 복제 · 가져오기 결과. 새 워크플로우에 비운 통합 참조를 더한 것이다. */
export type WorkflowCopyResult = WorkflowData & {
  clearedIntegrationRefs: ClearedIntegrationRef[];
};

export interface NodeData {
  id: string;
  workflowId: string;
  type: string;
  category: string;
  label: string;
  positionX: number;
  positionY: number;
  config: Record<string, unknown>;
  isDisabled: boolean;
  description?: string;
  containerId?: string;
}

export interface EdgeData {
  id: string;
  workflowId: string;
  sourceNodeId: string;
  sourcePort: string;
  targetNodeId: string;
  targetPort: string;
  type: string;
}

export interface ExportedNode {
  type: string;
  category: string;
  label: string;
  positionX: number;
  positionY: number;
  config: Record<string, unknown>;
  isDisabled: boolean;
  description?: string;
  containerIndex: number | null;
  toolOwnerIndex: number | null;
}

export interface ExportedEdge {
  sourceNodeIndex: number;
  sourcePort: string;
  targetNodeIndex: number;
  targetPort: string;
  type: string;
  condition: Record<string, unknown> | null;
}

export interface ExportedWorkflow {
  name: string;
  description?: string;
  tags: string[];
  settings: Record<string, unknown>;
  nodes: ExportedNode[];
  edges: ExportedEdge[];
}

export interface VersionSnapshotNode {
  id: string;
  type: string;
  category: string;
  label: string;
  positionX: number;
  positionY: number;
  config: Record<string, unknown>;
  isDisabled: boolean;
  description: string | null;
  containerId: string | null;
  toolOwnerId: string | null;
}

export interface VersionSnapshotEdge {
  id: string;
  sourceNodeId: string;
  sourcePort: string;
  targetNodeId: string;
  targetPort: string;
  type: string;
  condition: Record<string, unknown> | null;
}

export interface VersionSnapshot {
  name: string;
  description: string | null;
  nodes: VersionSnapshotNode[];
  edges: VersionSnapshotEdge[];
}

export interface WorkflowVersionSummary {
  id: string;
  workflowId: string;
  version: number;
  changeSummary: string | null;
  createdBy: string;
  createdAt: string;
  creator?: { id: string; name?: string; email?: string } | null;
}

/**
 * **백엔드 대응 타입은 `WorkflowVersionDetailProjection`** —
 * `codebase/backend/src/modules/workflow-versions/workflow-versions.service.ts`.
 * 공유 타입 패키지를 거치지 않는 **손으로 맞춘 미러**이므로, 이 타입을 바꾸면 저쪽도 연다.
 *
 * 두 선언은 형태가 다르다 (의도된 것이고 합치지 않았다): 여기 `creator` 는 옵셔널·nullable
 * 이고 `createdAt` 은 `string` 인데, 백엔드는 `creator` 를 `{ id, name, email }` **3필드
 * 고정**으로 좁혔고 `createdAt` 은 `Date` 다. 백엔드가 더 좁으므로 런타임 오류는 안 난다.
 *
 * **종전에는 이름까지 같았다.** 그래서 `grep` 이 두 자리를 같은 것으로 보여 줬고 한 세션에서
 * 세 라운드 연속 "유일 정의" 오판이 났다 (`review/consistency/2026/09/06/16_29_00` W5).
 * 2026-09-08 에 백엔드를 개명해 그 축을 닫았다 — 공유 패키지화는 wire 계약을 한쪽으로
 * 맞춰야 해서 하지 않았다.
 */
export interface WorkflowVersionDetail extends WorkflowVersionSummary {
  snapshot: VersionSnapshot;
}

/**
 * 워크플로우 하나를 고르는 자리(SOP 에이전트 노드 설정)가 쓰는 쿼리. 워크스페이스의 워크플로우가 이름순으로 모두 들어 있다.
 * `["workflows", "options"]` 는 웹채팅 만들기 창(`use-web-chat.ts`)이 모양이 다른 값을 넣는 키라서 쓰지 않는다.
 */
export const workflowOptionsQuery = {
  queryKey: ["workflows", "all-options"] as const,
  queryFn: () => workflowsApi.listOptions(),
};

export const workflowsApi = {
  /** 워크스페이스의 워크플로우를 끝 페이지까지 읽는다. 한 페이지는 백엔드 상한인 100개다. */
  async listOptions(): Promise<{ items: WorkflowData[] }> {
    return {
      items: await collectAllPages(async (page) => {
        const { data } = await apiClient.get("/workflows", {
          params: { limit: 100, sort: "name", order: "asc", page },
        });
        return normalizePagedResponse<WorkflowData>(data, page);
      }),
    };
  },

  list: (params?: Record<string, string>) =>
    apiClient.get("/workflows", { params }),

  get: (id: string) => apiClient.get<{ data: WorkflowData }>(`/workflows/${id}`),

  create: (data: { name: string; description?: string }) =>
    apiClient.post<{ data: WorkflowData }>("/workflows", data),

  update: (id: string, data: Partial<WorkflowData>) =>
    apiClient.patch<{ data: WorkflowData }>(`/workflows/${id}`, data),

  delete: (id: string) => apiClient.delete(`/workflows/${id}`),

  duplicate: (id: string) =>
    apiClient.post<{ data: WorkflowCopyResult }>(`/workflows/${id}/duplicate`),

  getNodes: (workflowId: string) =>
    apiClient.get<{ data: NodeData[] }>(`/workflows/${workflowId}/nodes`),

  createNode: (workflowId: string, data: Partial<NodeData>) =>
    apiClient.post<{ data: NodeData }>(`/workflows/${workflowId}/nodes`, data),

  updateNode: (nodeId: string, data: Partial<NodeData>) =>
    apiClient.patch<{ data: NodeData }>(`/nodes/${nodeId}`, data),

  deleteNode: (nodeId: string) => apiClient.delete(`/nodes/${nodeId}`),

  getEdges: (workflowId: string) =>
    apiClient.get<{ data: EdgeData[] }>(`/workflows/${workflowId}/edges`),

  createEdge: (workflowId: string, data: Partial<EdgeData>) =>
    apiClient.post<{ data: EdgeData }>(`/workflows/${workflowId}/edges`, data),

  deleteEdge: (edgeId: string) => apiClient.delete(`/edges/${edgeId}`),

  saveCanvas: (
    workflowId: string,
    data: {
      name?: string;
      nodes: Array<{
        id: string;
        type: string;
        category: string;
        label: string;
        positionX: number;
        positionY: number;
        config?: Record<string, unknown>;
        isDisabled?: boolean;
        containerId?: string | null;
        toolOwnerId?: string | null;
      }>;
      edges: Array<{
        sourceNodeId: string;
        sourcePort?: string;
        targetNodeId: string;
        targetPort?: string;
        type?: string;
      }>;
    },
  ) =>
    apiClient.post<{
      data: {
        workflow: WorkflowData;
        nodes: NodeData[];
        edges: EdgeData[];
        /** 백엔드 전용 그래프 경고(SOP 에이전트 노드). 편집기의 백엔드 전용 경고 목록을 이 값으로 바꾼다. */
        graphWarnings: GraphWarningResultData[];
      };
    }>(`/workflows/${workflowId}/save`, data),

  execute: (
    workflowId: string,
    options?: {
      input?: Record<string, unknown>;
      parameterValues?: Record<string, unknown>;
    },
  ) =>
    apiClient.post(`/workflows/${workflowId}/execute`, {
      input: options?.input,
      parameterValues: options?.parameterValues,
    }),

  /**
   * 단일 노드 실행 (§1.3). 대상 노드 1개만 실행하고 downstream 으로 진행하지 않는다.
   * previousExecutionId 의 상류 노드 출력을 입력으로 자동 주입(미지정 시 input 으로
   * 대체). 결과는 일반 실행과 동일하게 WS 이벤트 → Run Results 드로어로 surface 되며
   * GET /executions/:id 로도 조회 가능하다.
   */
  executeNode: (
    workflowId: string,
    nodeId: string,
    options?: {
      previousExecutionId?: string;
      input?: Record<string, unknown>;
    },
  ) =>
    apiClient.post(`/workflows/${workflowId}/nodes/${nodeId}/execute`, {
      previousExecutionId: options?.previousExecutionId,
      input: options?.input,
    }),

  /**
   * 그래프 경고 조회(`GET /workflows/:id/graph-warnings`). 저장된 그래프를 서버가 판정한다(CLE-WF-WARN 「평가 시점과 3중 가드」).
   * 편집기는 열 때 한 번 불러 백엔드 전용 경고만 쓴다(`loadBackendGraphWarnings`). 캔버스의 공유 패키지 규칙은 로컬 평가가 맡는다.
   * `signal` 로 진행 중인 요청을 취소한다.
   */
  graphWarnings: (workflowId: string, options?: { signal?: AbortSignal }) =>
    apiClient.get<{
      data: {
        results: GraphWarningResultData[];
        hasError: boolean;
        hasWarning: boolean;
      };
    }>(`/workflows/${workflowId}/graph-warnings`, { signal: options?.signal }),

  exportWorkflow: (id: string) =>
    apiClient.get<{ data: ExportedWorkflow }>(`/workflows/${id}/export`),

  importWorkflow: (data: object) =>
    apiClient.post<{ data: WorkflowCopyResult }>("/workflows/import", data),

  listVersions: (workflowId: string) =>
    apiClient.get<{ data: WorkflowVersionSummary[] }>(
      `/workflows/${workflowId}/versions`,
    ),

  getVersion: (workflowId: string, versionId: string) =>
    apiClient.get<{ data: WorkflowVersionDetail }>(
      `/workflows/${workflowId}/versions/${versionId}`,
    ),

  restoreVersion: (workflowId: string, versionId: string) =>
    apiClient.post<{
      data: {
        workflow: WorkflowData;
        nodes: NodeData[];
        edges: EdgeData[];
        clearedIntegrationRefs: ClearedIntegrationRef[];
        /** 복원한 그래프의 백엔드 전용 그래프 경고. 복원 뒤 페이지를 다시 불러오므로 편집기는 쓰지 않는다. */
        graphWarnings: GraphWarningResultData[];
      };
    }>(`/workflows/${workflowId}/versions/${versionId}/restore`),
};
