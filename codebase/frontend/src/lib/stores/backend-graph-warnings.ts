import type { Node } from "@xyflow/react";
import type { GraphWarningResultData } from "@/lib/api/workflows";

/**
 * 편집기의 백엔드 전용 그래프 경고 목록(CLE-WF-WARN 「편집기의 백엔드 전용 경고 표시」).
 *
 * 캔버스 저장 응답(`data.graphWarnings`)과 편집기를 열 때 한 번 부르는 `GET /workflows/:id/graph-warnings` 에서 받는다.
 * 로컬 평가(`evaluateGraphWarningsLocal`)가 덮어쓰지 않도록 store 의 `graphWarnings` 와 다른 목록에 둔다.
 * 경고마다 판정한 때의 그 노드 config 를 기억하고, 노드가 지워졌거나 config 가 달라지면 보이지 않는다.
 */

/** 그래프 경고 결과 하나. 저장 응답 · 그래프 경고 조회 · 로컬 평가가 같은 모양이다. */
export type GraphWarningResult = GraphWarningResultData;

/** 백엔드 전용 경고와 판정한 때의 그 노드 config 직렬화 값. */
export interface BackendGraphWarning extends GraphWarningResult {
  configKey: string;
}

/**
 * 백엔드만 판정하는 규칙. 저장 응답 `graphWarnings` 가 싣는 규칙과 같다. 그래프 경고 조회 결과에서는 이 규칙만 받는다.
 * 조회 결과의 나머지는 로컬 평가와 겹친다.
 */
export const BACKEND_ONLY_GRAPH_WARNING_RULE_IDS: ReadonlySet<string> =
  new Set([
    "ai_agent:tool-payload-budget",
    "sop_agent:book-not-approved",
    "sop_agent:connection-missing",
    "sop_agent:connection-permission",
    "sop_agent:knowledge-base-missing",
    "sop_agent:member-source-mismatch",
    "sop_agent:workflow-missing",
    "sop_agent:workflow-params",
    "sop_agent:workflow-waits-input",
  ]);

/** SOP 에이전트 연결 권한 부족 경고 규칙. 설정 패널 연결 칸이 이 규칙만 골라 보인다. */
export const CONNECTION_PERMISSION_RULE_ID = "sop_agent:connection-permission";

/**
 * config 를 키 순서와 무관한 문자열로 바꾼다. 값이 `undefined` 인 키는 `JSON.stringify` 처럼 빠진다.
 * 판정한 때의 config 와 지금 config 가 같은지 견줄 때 쓴다.
 */
export function stableConfigKey(value: unknown): string {
  return JSON.stringify(normalize(value)) ?? "";
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = normalize(record[key]);
    }
    return sorted;
  }
  return value;
}

function nodeConfig(node: Node): unknown {
  return (node.data as { config?: unknown } | undefined)?.config ?? {};
}

/** 노드마다 config 직렬화 값을 뽑는다. 판정을 요청한 때의 스냅샷으로 쓴다. */
export function snapshotNodeConfigKeys(
  nodes: ReadonlyArray<{ id: string; config: unknown }>,
): Map<string, string> {
  return new Map(nodes.map((n) => [n.id, stableConfigKey(n.config)]));
}

/** 편집기 노드 목록에서 {@link snapshotNodeConfigKeys} 의 입력을 만든다. */
export function nodeConfigEntries(
  nodes: ReadonlyArray<Node>,
): Array<{ id: string; config: unknown }> {
  return nodes.map((n) => ({ id: n.id, config: nodeConfig(n) }));
}

/**
 * 판정 결과에 판정한 때의 config 직렬화 값을 붙인다. 스냅샷에 없는 노드의 경고는 버린다.
 */
export function attachConfigKeys(
  results: ReadonlyArray<GraphWarningResult>,
  configKeys: ReadonlyMap<string, string>,
): BackendGraphWarning[] {
  const out: BackendGraphWarning[] = [];
  for (const r of results) {
    const configKey = configKeys.get(r.nodeId);
    if (configKey === undefined) continue;
    out.push({
      ruleId: r.ruleId,
      severity: r.severity,
      nodeId: r.nodeId,
      message: r.message,
      ...(r.params ? { params: r.params } : {}),
      configKey,
    });
  }
  return out;
}

/**
 * 한 노드의 경고 가운데 지금 config 와 맞는 것만 남긴다. 캔버스 노드 · 설정 패널처럼 노드 하나를 그릴 때 쓴다.
 * `config` 는 그 노드의 지금 config 다(설정 패널은 아직 저장하지 않은 편집 중 config 를 넘긴다).
 */
export function backendGraphWarningsForConfig(
  warnings: ReadonlyArray<BackendGraphWarning>,
  nodeId: string,
  config: unknown,
): BackendGraphWarning[] {
  const forNode = warnings.filter((w) => w.nodeId === nodeId);
  if (forNode.length === 0) return forNode;
  const key = stableConfigKey(config ?? {});
  return forNode.filter((w) => w.configKey === key);
}
