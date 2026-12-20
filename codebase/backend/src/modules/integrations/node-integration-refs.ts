/*
 * 노드 `config` 안의 통합 참조(CLE-PLAT-DATA-INTREF 「통합 참조」). 참조의 자리는 그 목록 하나가 정하고 백엔드는
 * 참조를 꺼내는 코드를 이 파일에 둔다. 저장 검사(노드 생성 · 수정, 캔버스 저장)와 참조 비우기(복제 · 가져오기 · 버전 복원)가
 * 모두 이 함수들로 참조를 꺼내고 비운다. 절차집 참조(`config.procedureBookId`)도 같은 규칙으로 함께 다룬다. 노드가 통합이나
 * 절차집을 참조하는 자리가 새로 생기면 여기와 스펙 목록에 함께 더한다.
 *
 * 노드 스키마에서 `integration-selector` · `mcp-server-selector` 위젯이 붙은 필드가 이 자리와 같은지는
 * `node-integration-refs.spec.ts` 가 노드 스키마 전체를 돌며 확인한다.
 */

import { SOP_AGENT_CONNECTION_KEYS } from '../../nodes/ai/sop-agent/sop-agent.schema';

const MCP_SERVERS_FIELD = 'mcpServers';
const CONNECTIONS_FIELD = 'connections';

/** `config.integrationId` 로 통합을 참조하는 노드. */
export const INTEGRATION_ID_REF_NODE_TYPES: ReadonlySet<string> = new Set([
  'send_email',
  'database_query',
  'http_request',
  'cafe24',
  'makeshop',
]);

/** `config.mcpServers[].integrationId` 로 통합을 참조하는 노드. */
export const MCP_SERVER_REF_NODE_TYPES: ReadonlySet<string> = new Set([
  'ai_agent',
]);

/** `config.connections.<키>` 로 통합을 참조하는 노드. 키(`CONNECTION_REF_KEYS`)마다 그 서비스 유형의 통합 하나다. */
export const CONNECTION_REF_NODE_TYPES: ReadonlySet<string> = new Set([
  'sop_agent',
]);

/** `config.connections` 의 키. 정본은 SOP 에이전트 노드 스키마의 `SOP_AGENT_CONNECTION_KEYS` 다. */
export const CONNECTION_REF_KEYS = SOP_AGENT_CONNECTION_KEYS;
export type ConnectionRefKey = (typeof CONNECTION_REF_KEYS)[number];

/**
 * `config.procedureBookId` 로 절차집을 참조하는 노드. 절차집은 통합이 아닌 워크스페이스 자원이지만 같은 규칙으로 검사하고
 * 비운다. 개인 통합 판정은 없다.
 */
export const PROCEDURE_BOOK_REF_NODE_TYPES: ReadonlySet<string> = new Set([
  'sop_agent',
]);

/**
 * 참조 자리의 노드 안 경로. 응답의 `field`(`ClearedIntegrationRef.field`)와 {@link clearNodeIntegrationRefs} 의 `fields` 가 이
 * 형식을 쓰므로 경로 문자열은 여기서만 만든다.
 */
export const INTEGRATION_ID_FIELD = 'config.integrationId';

/** `config.mcpServers[index].integrationId` 의 경로. `index` 는 비우기 전 순서다. */
export function mcpServerRefField(index: number): string {
  return `config.${MCP_SERVERS_FIELD}[${index}].integrationId`;
}

/** `config.connections.<key>` 의 경로. */
export function connectionRefField(key: ConnectionRefKey): string {
  return `config.${CONNECTIONS_FIELD}.${key}`;
}

/**
 * `config.connections.<key>` 가 `integrationId` 인 노드 `config` 가 담는 JSONB 조각. 사용처 조회가 `config @> <조각>` 으로
 * 이 자리를 찾는다(CLE-INT-MANAGE 「사용처 추적과 삭제 차단」).
 */
export function connectionRefContainment(
  key: ConnectionRefKey,
  integrationId: string,
): Record<string, Record<string, string>> {
  return { [CONNECTIONS_FIELD]: { [key]: integrationId } };
}

/** `config.procedureBookId` 의 경로. 이 자리를 비우면 표시용 `procedureBookName` 도 함께 지운다. */
export const PROCEDURE_BOOK_ID_FIELD = 'config.procedureBookId';

/**
 * 참조가 선 자리 — `config.integrationId` 는 `integrationId`, `config.mcpServers[]` 의 항목은 `mcpServer`,
 * `config.connections.<key>` 는 `connection`, `config.procedureBookId` 는 `procedureBook` 이다. 사용처 조회의 `usageKind`
 * (`direct` · `mcp` · `connection`)와는 다른 집합이다.
 */
export type NodeIntegrationRefKind =
  'integrationId' | 'mcpServer' | 'connection' | 'procedureBook';

/** 노드 안의 통합 참조 하나. */
export interface NodeIntegrationRef {
  kind: NodeIntegrationRefKind;
  /**
   * 노드 안의 경로. {@link INTEGRATION_ID_FIELD} · {@link mcpServerRefField}(첨자는 비우기 전 순서) ·
   * {@link connectionRefField} · {@link PROCEDURE_BOOK_ID_FIELD} 넷 중 하나다.
   */
  field: string;
  /**
   * 참조가 가리키는 대상의 id. 어느 자원인지는 `kind` 가 정한다(`procedureBook` 이면 절차집, 나머지는 통합). 값이 문자열이
   * 아니면 `null` 이다. 어느 대상도 가리키지 못하므로 부르는 쪽은 없는 대상과 같이 다룬다.
   */
  targetId: string | null;
  /** 참조 값이 표현식(`{{ }}`)이다. 저장할 때는 어느 대상을 가리키는지 알 수 없어 판정하지 않는다. */
  expression: boolean;
}

/** 저장된 같은 id 의 노드. 바뀐 참조를 가릴 때 기준선이다. */
export interface StoredNodeConfig {
  type: string;
  config: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 고르지 않은 자리(키 없음 · `null` · 빈 문자열)면 `undefined`, 아니면 참조 하나. */
function refAt(
  kind: NodeIntegrationRefKind,
  field: string,
  value: unknown,
): NodeIntegrationRef | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    return { kind, field, targetId: null, expression: false };
  }
  return {
    kind,
    field,
    targetId: value,
    expression: value.includes('{{'),
  };
}

/**
 * 바뀐 참조를 가릴 때 쓰는 값. 문자열이 아닌 값도 그 값 그대로 견주려고 JSON 으로 바꾼다. 문자열도 따옴표가 붙은 채라
 * 숫자 `123` 과 문자열 `"123"` 이 같은 값으로 보이지 않는다.
 */
function comparable(value: unknown): string {
  return JSON.stringify(value);
}

function usesIntegrationIdRef(type: string, config: Record<string, unknown>) {
  if (!INTEGRATION_ID_REF_NODE_TYPES.has(type)) return false;
  // HTTP Request 는 `authentication='integration'` 일 때만 이 값을 실행에 쓴다.
  return type !== 'http_request' || config.authentication === 'integration';
}

/** 참조와 그 자리의 원본 값. 바뀐 참조를 가릴 때 정규화 전의 값을 견주려고 함께 들고 다닌다. */
interface RefEntry {
  ref: NodeIntegrationRef;
  /** 저장된 `config` 에 있던 그대로의 값. `ref.targetId` 는 문자열이 아니면 `null` 로 정규화된 값이다. */
  raw: unknown;
}

function collectRefEntries(type: string, config: unknown): RefEntry[] {
  if (!isRecord(config)) return [];
  const entries: RefEntry[] = [];
  const push = (ref: NodeIntegrationRef | undefined, raw: unknown) => {
    if (ref) entries.push({ ref, raw });
  };
  if (usesIntegrationIdRef(type, config)) {
    push(
      refAt('integrationId', INTEGRATION_ID_FIELD, config.integrationId),
      config.integrationId,
    );
  }
  if (MCP_SERVER_REF_NODE_TYPES.has(type)) {
    const servers = config[MCP_SERVERS_FIELD];
    // 목록 자체가 표현식이면 항목을 알 수 없다. 저장 검사도 비우기도 판정하지 않는다.
    if (Array.isArray(servers)) {
      servers.forEach((item, j) => {
        if (!isRecord(item)) return;
        push(
          refAt('mcpServer', mcpServerRefField(j), item.integrationId),
          item.integrationId,
        );
      });
    }
  }
  if (CONNECTION_REF_NODE_TYPES.has(type)) {
    const connections = config[CONNECTIONS_FIELD];
    // 그릇이 객체가 아니면 자리를 판정하지 않는다. 그 모양은 노드 설정 검사가 거절한다.
    if (isRecord(connections)) {
      for (const key of CONNECTION_REF_KEYS) {
        push(
          refAt('connection', connectionRefField(key), connections[key]),
          connections[key],
        );
      }
    }
  }
  if (PROCEDURE_BOOK_REF_NODE_TYPES.has(type)) {
    push(
      refAt('procedureBook', PROCEDURE_BOOK_ID_FIELD, config.procedureBookId),
      config.procedureBookId,
    );
  }
  return entries;
}

/** 노드의 통합 참조를 모두 꺼낸다. 표현식 참조도 `expression: true` 로 함께 돌려준다. */
export function extractNodeIntegrationRefs(
  type: string,
  config: unknown,
): NodeIntegrationRef[] {
  return collectRefEntries(type, config).map((entry) => entry.ref);
}

/**
 * 새로 넣거나 바꾼 참조만 돌려준다(CLE-PLAT-DATA-INTREF 「통합 참조」). `stored` 가 없으면(새 노드) 모든 참조가 새 참조다.
 *
 * - 값이 하나인 자리(`config.integrationId` · `config.connections.<key>` · `config.procedureBookId`)는 같은 자리의 저장된
 *   값과 다르면 바뀐 참조다. HTTP Request 가 `authentication` 을 `integration` 으로 바꾸면 남아 있던 값이 그때부터 쓰이므로
 *   바뀐 참조로 본다. 같은 통합을 다른 연결 키로 옮긴 것도 바뀐 참조다.
 * - `config.mcpServers` 는 항목들의 `integrationId` 집합을 비교하고 순서는 보지 않는다. 저장된 집합에 없던 값만 돌려준다.
 */
export function changedNodeIntegrationRefs(
  type: string,
  config: unknown,
  stored: StoredNodeConfig | undefined,
): NodeIntegrationRef[] {
  const current = collectRefEntries(type, config);
  if (!stored) return current.map((entry) => entry.ref);
  const before = collectRefEntries(stored.type, stored.config);
  // 문자열이 아닌 값도 바뀐 값으로 가르려고 두 갈래 모두 정규화 전의 원본 값을 견준다.
  const beforeByField = new Map(
    before
      .filter((entry) => entry.ref.kind !== 'mcpServer')
      .map((entry) => [entry.ref.field, comparable(entry.raw)]),
  );
  const beforeServerValues = new Set(
    before
      .filter((entry) => entry.ref.kind === 'mcpServer')
      .map((entry) => comparable(entry.raw)),
  );
  return current
    .filter((entry) =>
      entry.ref.kind === 'mcpServer'
        ? !beforeServerValues.has(comparable(entry.raw))
        : beforeByField.get(entry.ref.field) !== comparable(entry.raw),
    )
    .map((entry) => entry.ref);
}

/**
 * `fields` 에 든 참조를 비운 `config` 사본을 돌려준다(CLE-PLAT-DATA-INTREF 「통합 참조」 의 «비울 때»). `config.integrationId` 는
 * 키를 지우고, MCP 서버 항목은 항목째 뺀다. 그 항목의 노출 도구 목록과 토글도 함께 빠진다. 연결은 그 키를 지우고, 절차집은
 * `procedureBookId` 와 `procedureBookName` 을 함께 지운다. 입력은 바꾸지 않는다.
 */
export function clearNodeIntegrationRefs(
  config: Record<string, unknown>,
  fields: ReadonlySet<string>,
): Record<string, unknown> {
  if (fields.size === 0) return config;
  const next: Record<string, unknown> = { ...config };
  if (fields.has(INTEGRATION_ID_FIELD)) delete next.integrationId;
  const servers = next[MCP_SERVERS_FIELD];
  if (Array.isArray(servers)) {
    next[MCP_SERVERS_FIELD] = servers.filter(
      (_item, j) => !fields.has(mcpServerRefField(j)),
    );
  }
  const connections = next[CONNECTIONS_FIELD];
  if (isRecord(connections)) {
    const cleared = CONNECTION_REF_KEYS.filter((key) =>
      fields.has(connectionRefField(key)),
    );
    if (cleared.length > 0) {
      const kept = { ...connections };
      for (const key of cleared) delete kept[key];
      next[CONNECTIONS_FIELD] = kept;
    }
  }
  if (fields.has(PROCEDURE_BOOK_ID_FIELD)) {
    delete next.procedureBookId;
    delete next.procedureBookName;
  }
  return next;
}
