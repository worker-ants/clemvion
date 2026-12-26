import { type EntityManager, In } from 'typeorm';
import {
  type InvalidReference,
  throwInvalidReferences,
} from '../../common/utils/reference-in-scope';
import { isUuidShaped } from '../../common/utils/uuid';
import {
  collectSopAgentConfigIssues,
  sopAgentNodeMetadata,
} from '../../nodes/ai/sop-agent/sop-agent.schema';
import { Integration } from './entities/integration.entity';
import {
  CONNECTION_REF_KEYS,
  type ConnectionRefKey,
  type StoredNodeConfig,
  changedNodeIntegrationRefs,
  connectionRefField,
} from './node-integration-refs';
import { isUnreadableCredentials } from './services/credentials-transformer';

/*
 * SOP 에이전트 노드의 저장 검증(CLE-NODE-SOP-CONFIG 「저장 검증」).
 *
 * - 설정의 모양: 노드 스키마와 `collectSopAgentConfigIssues` 가 보는 타입 · 범위 · `connections` 키 · 표현식 위치. 저장하는 SOP
 *   에이전트 노드 모두에 건다.
 * - 연결의 서비스 유형과 기준 URL: 새로 넣거나 바꾼 `connections.<key>` 만 본다. 통합의 서비스 유형이 키와 달라야 하고
 *   `connections.http` 의 통합에는 기준 URL(`credentials.base_url`)이 있어야 한다.
 *
 * 거절 응답은 400 `VALIDATION_ERROR` + `details[].code='INVALID_FIELD'` 이다. 요청 검증 파이프와 통합 참조 검사가 내는 모양과 같다.
 * 연결 검사는 통합 참조 검사(`assertNodeIntegrationRefsUsable`) 뒤에 부른다. 그래서 여기 닿는 통합은 저장자가 쓸 수 있는 통합이고,
 * 서비스 유형 · 기준 URL 로 거절해도 남의 개인 통합에 대한 정보가 드러나지 않는다.
 */

const SOP_AGENT_TYPE = sopAgentNodeMetadata.type;

/** 키에 다른 서비스 유형의 통합을 넣었을 때의 문구. 키와 받는 통합의 `service_type` 은 같은 문자열이다. */
const CONNECTION_SERVICE_TYPE_MESSAGE: Readonly<
  Record<ConnectionRefKey, string>
> = {
  http: 'Select an HTTP integration for this connection.',
  cafe24: 'Select a Cafe24 integration for this connection.',
  makeshop: 'Select a MakeShop integration for this connection.',
  email: 'Select an email integration for this connection.',
  webhook: 'Select a webhook integration for this connection.',
  mcp: 'Select an MCP integration for this connection.',
};

export const HTTP_CONNECTION_BASE_URL_MESSAGE =
  'Select an HTTP integration that has a base URL.';

export function connectionServiceTypeMessage(key: ConnectionRefKey): string {
  return CONNECTION_SERVICE_TYPE_MESSAGE[key];
}

/** 검사할 노드 하나. `stored` 는 같은 id 로 저장된 노드이고 없으면 새 노드다(모든 연결이 새 연결). */
export interface SopAgentConfigCheckNode {
  type: string;
  config: unknown;
  stored?: StoredNodeConfig;
  /** 응답 `field` 앞에 붙인다. 캔버스 저장 · 가져오기는 `nodes[i].`, 노드 생성 · 수정은 빈 문자열이다. */
  fieldPrefix: string;
}

function shapeIssues(
  nodes: readonly SopAgentConfigCheckNode[],
): InvalidReference[] {
  return nodes
    .filter((node) => node.type === SOP_AGENT_TYPE)
    .flatMap((node) =>
      collectSopAgentConfigIssues(node.config).map((issue) => ({
        field: `${node.fieldPrefix}${issue.field}`,
        message: issue.message,
      })),
    );
}

function hasBaseUrl(credentials: Record<string, unknown>): boolean {
  const baseUrl = credentials.base_url;
  return typeof baseUrl === 'string' && baseUrl.trim() !== '';
}

/** 판정할 연결 하나. 표현식 · 문자열이 아닌 값 · UUID 모양이 아닌 값은 모양 검사와 통합 참조 검사가 이미 거절한다. */
interface ChangedConnection {
  key: ConnectionRefKey;
  integrationId: string;
  field: string;
}

function changedConnections(
  nodes: readonly SopAgentConfigCheckNode[],
): ChangedConnection[] {
  const keyByField = new Map(
    CONNECTION_REF_KEYS.map((key) => [connectionRefField(key), key]),
  );
  return nodes
    .filter((node) => node.type === SOP_AGENT_TYPE)
    .flatMap((node) =>
      changedNodeIntegrationRefs(node.type, node.config, node.stored).flatMap(
        (ref) => {
          const key = keyByField.get(ref.field);
          const id = ref.targetId;
          if (ref.kind !== 'connection' || !key || ref.expression) return [];
          if (id === null || !isUuidShaped(id)) return [];
          return [
            {
              key,
              integrationId: id,
              field: `${node.fieldPrefix}${ref.field}`,
            },
          ];
        },
      ),
    );
}

async function connectionIssues(
  manager: EntityManager,
  workspaceId: string,
  nodes: readonly SopAgentConfigCheckNode[],
): Promise<InvalidReference[]> {
  const connections = changedConnections(nodes);
  if (connections.length === 0) return [];
  const ids = [...new Set(connections.map((c) => c.integrationId))];
  // 자격 증명은 엔티티로 읽어야 복호화된다. 기준 URL 이 그 안에 있다.
  const rows = await manager.find(Integration, {
    where: { id: In(ids), workspaceId },
    select: { id: true, serviceType: true, credentials: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const issues: InvalidReference[] = [];
  for (const connection of connections) {
    const row = byId.get(connection.integrationId);
    // 워크스페이스에 없는 통합은 통합 참조 검사가 이미 거절했다.
    if (!row) continue;
    if (row.serviceType !== connection.key) {
      issues.push({
        field: connection.field,
        message: connectionServiceTypeMessage(connection.key),
      });
      continue;
    }
    // 복호화하지 못한 자격 증명은 재인증 표시로 드러난다. 기준 URL 이 없다고 단정하지 않는다.
    if (
      connection.key === 'http' &&
      !isUnreadableCredentials(row.credentials) &&
      !hasBaseUrl(row.credentials ?? {})
    ) {
      issues.push({
        field: connection.field,
        message: HTTP_CONNECTION_BASE_URL_MESSAGE,
      });
    }
  }
  return issues;
}

/**
 * 노드 생성 · 수정과 캔버스 저장의 SOP 에이전트 저장 검증. 모양 문제와 연결 문제를 모아 한 번에 거절한다. 버전 복원은 부르지
 * 않는다. 저장할 때 통과한 설정이고 복원은 참조를 비울 뿐 거절하지 않는다(CLE-PLAT-DATA-INTREF).
 */
export async function assertSopAgentConfigsSavable(
  manager: EntityManager,
  args: { workspaceId: string; nodes: readonly SopAgentConfigCheckNode[] },
): Promise<void> {
  const issues = [
    ...shapeIssues(args.nodes),
    ...(await connectionIssues(manager, args.workspaceId, args.nodes)),
  ];
  if (issues.length > 0) throwInvalidReferences(issues);
}

/**
 * 가져오기의 SOP 에이전트 모양 검증. 가져온 JSON 은 새 데이터라 모양이 틀린 노드를 만들지 않는다. 연결은 가져오기가 참조를
 * 비우는 규칙(CLE-PLAT-DATA-INTREF)을 따르고 서비스 유형 · 기준 URL 은 보지 않는다.
 */
export function assertSopAgentConfigShapes(
  nodes: readonly SopAgentConfigCheckNode[],
): void {
  const issues = shapeIssues(nodes);
  if (issues.length > 0) throwInvalidReferences(issues);
}
