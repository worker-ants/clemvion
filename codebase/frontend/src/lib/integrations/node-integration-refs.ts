import type { Node } from "@xyflow/react";
import type { IntegrationScope } from "@/lib/api/integrations";

/*
 * 에디터가 노드 `config` 안의 통합 참조를 고르는 규칙(CLE-INT-MANAGE 「개인 통합 사용 판정」 의 고르는 화면).
 *
 * - 통합 선택기는 지금 사용자가 워크플로우 작성자가 아니면 자기 개인 통합을 고를 수 없는 항목으로 보인다(REQ-INTMGMT-056).
 * - 붙여넣기와 복제는 지금 사용자가 그 워크플로우에서 고를 수 없는 참조를 비운다(REQ-EDITOR-059).
 *
 * 둘 다 사용자 편의이고 권위는 서버의 저장 검사다. 참조의 자리는 CLE-PLAT-DATA-INTREF 「통합 참조」 목록을 따르고
 * 백엔드 `modules/integrations/node-integration-refs.ts` 와 같게 둔다. 지금은 두 패키지에 한 벌씩 있어서 백엔드
 * `node-integration-refs.spec.ts` 가 이 파일의 목록을 읽어 백엔드 목록과 맞춰 본다. 노드 유형 목록은 아래 상수의
 * `new Set([...])` 리터럴로, 연결 키는 배열 리터럴로 두어야 그 테스트가 읽는다. 목록과 순수 함수를 `codebase/packages/` 의
 * 공유 패키지로 옮기는 일은 CLE-T-9CYAA4 가 맡는다.
 */

/** `config.integrationId` 로 통합을 참조하는 노드. */
export const INTEGRATION_ID_REF_NODE_TYPES: ReadonlySet<string> = new Set([
  "send_email",
  "database_query",
  "http_request",
  "cafe24",
  "makeshop",
]);

/** `config.mcpServers[].integrationId` 로 통합을 참조하는 노드. */
export const MCP_SERVER_REF_NODE_TYPES: ReadonlySet<string> = new Set([
  "ai_agent",
]);

/** `config.connections.{http,cafe24,makeshop,email,webhook,mcp}` 로 통합을 참조하는 노드. 키마다 그 서비스 유형의 통합 하나다. */
export const CONNECTION_REF_NODE_TYPES: ReadonlySet<string> = new Set([
  "sop_agent",
]);

/** `config.connections` 의 키. */
export const CONNECTION_REF_KEYS = ["http", "cafe24", "makeshop", "email", "webhook", "mcp"] as const;

/**
 * `config.procedureBookId` 로 절차집을 참조하는 노드. 에디터는 절차집 목록을 들고 있지 않아 문자열 값은 비우지 않는다.
 * 다른 워크스페이스의 절차집이나 없는 절차집은 서버의 저장 검사가 막고, 복제 · 가져오기는 서버가 비운다.
 */
export const PROCEDURE_BOOK_REF_NODE_TYPES: ReadonlySet<string> = new Set([
  "sop_agent",
]);

/** 지금 사용자가 볼 수 있는 통합. 목록 조회는 남의 개인 통합을 돌려주지 않는다. */
export interface VisibleIntegration {
  scope: IntegrationScope;
  createdBy: string;
}

/**
 * 지금 사용자가 이 워크플로우의 노드에 이 통합을 넣을 수 있는지. 조직 통합은 누구나 넣는다. 개인 통합은 지금 사용자가 그
 * 통합의 소유자이면서 워크플로우 작성자일 때만 넣는다(저장 검사의 저장자 조건과 워크플로우 작성자 조건).
 */
export function canUseIntegrationInWorkflow(
  integration: VisibleIntegration,
  currentUserId: string,
  workflowAuthorId: string,
): boolean {
  if (integration.scope === "organization") return true;
  return (
    integration.createdBy === currentUserId && currentUserId === workflowAuthorId
  );
}

export interface IntegrationRefFilterContext {
  currentUserId: string | null;
  workflowAuthorId: string | null;
  /** 지금 사용자가 볼 수 있는 통합 전체(id 별). 불러오는 중이거나 전체를 받지 못했으면 `null` 이다. */
  integrations: ReadonlyMap<string, VisibleIntegration> | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 이 자리의 참조를 비워야 하는지. 고르지 않은 자리와 표현식 참조는 비우지 않는다. */
function shouldClear(
  value: unknown,
  integrations: ReadonlyMap<string, VisibleIntegration>,
  currentUserId: string,
  workflowAuthorId: string,
): boolean {
  if (value === undefined || value === null || value === "") return false;
  // 문자열이 아닌 값은 어느 통합도 가리키지 못한다. 저장 검사는 없는 통합과 같이 거절한다.
  if (typeof value !== "string") return true;
  if (value.includes("{{")) return false;
  const integration = integrations.get(value);
  return (
    integration === undefined ||
    !canUseIntegrationInWorkflow(integration, currentUserId, workflowAuthorId)
  );
}

/**
 * 노드 하나의 `config` 에서 지금 사용자가 고를 수 없는 통합 참조를 비운다. `config.integrationId` 는 키를 지우고 MCP 서버
 * 항목은 항목째 뺀다. 연결은 그 키를 지운다(CLE-PLAT-DATA-INTREF 「통합 참조」 의 «비울 때»). 절차집은 문자열이 아닌 값만
 * `procedureBookName` 과 함께 비운다. 비운 것이 없으면 받은 `config` 를 그대로 돌려준다.
 *
 * 통합 목록 · 지금 사용자 · 워크플로우 작성자 가운데 하나라도 모르면 비우지 않는다. 모르는 참조를 비우면 쓸 수 있는 참조까지
 * 잃는다. 남긴 참조가 쓸 수 없는 통합이면 저장 검사가 막는다(CLE-WF-EDITOR Rationale R-5).
 */
export function clearUnusableIntegrationRefs(
  type: string,
  config: unknown,
  ctx: IntegrationRefFilterContext,
): { config: unknown; cleared: boolean } {
  const { integrations, currentUserId, workflowAuthorId } = ctx;
  if (
    integrations === null ||
    currentUserId === null ||
    workflowAuthorId === null ||
    !isRecord(config)
  ) {
    return { config, cleared: false };
  }
  const clear = (value: unknown) =>
    shouldClear(value, integrations, currentUserId, workflowAuthorId);

  let next: Record<string, unknown> = config;
  // HTTP Request 는 `authentication='integration'` 일 때만 이 값을 쓴다. 저장 검사도 그때만 본다.
  const usesIntegrationId =
    INTEGRATION_ID_REF_NODE_TYPES.has(type) &&
    (type !== "http_request" || config.authentication === "integration");
  if (usesIntegrationId && clear(config.integrationId)) {
    next = { ...next };
    delete next.integrationId;
  }
  const servers = config.mcpServers;
  if (MCP_SERVER_REF_NODE_TYPES.has(type) && Array.isArray(servers)) {
    const kept = servers.filter(
      (item) => !isRecord(item) || !clear(item.integrationId),
    );
    if (kept.length !== servers.length) next = { ...next, mcpServers: kept };
  }
  const connections = config.connections;
  // 그릇이 객체가 아니면 자리를 판정하지 않는다. 그 모양은 서버의 노드 설정 검사가 거절한다.
  if (CONNECTION_REF_NODE_TYPES.has(type) && isRecord(connections)) {
    const cleared = CONNECTION_REF_KEYS.filter((key) => clear(connections[key]));
    if (cleared.length > 0) {
      const kept = { ...connections };
      for (const key of cleared) delete kept[key];
      next = { ...next, connections: kept };
    }
  }
  const bookId = config.procedureBookId;
  if (
    PROCEDURE_BOOK_REF_NODE_TYPES.has(type) &&
    bookId !== undefined &&
    bookId !== null &&
    typeof bookId !== "string"
  ) {
    next = { ...next };
    delete next.procedureBookId;
    delete next.procedureBookName;
  }
  return { config: next, cleared: next !== config };
}

/**
 * 붙여넣거나 복제한 노드들에 `clearUnusableIntegrationRefs` 를 건다. 비운 노드의 레이블을 순서대로 돌려준다. 경고 토스트가
 * 이 레이블을 적는다.
 */
export function clearUnusableIntegrationRefsInNodes<T extends Node>(
  nodes: T[],
  ctx: IntegrationRefFilterContext,
): { nodes: T[]; clearedLabels: string[] } {
  const clearedLabels: string[] = [];
  const out = nodes.map((node) => {
    const data = (node.data as Record<string, unknown> | undefined) ?? {};
    const type = typeof data.type === "string" ? data.type : "";
    const result = clearUnusableIntegrationRefs(type, data.config, ctx);
    if (!result.cleared) return node;
    clearedLabels.push(typeof data.label === "string" ? data.label : type);
    return { ...node, data: { ...data, config: result.config } };
  });
  return { nodes: out, clearedLabels };
}
