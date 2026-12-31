# @workflow/graph-warning-rules

graph 구조 전체를 보고 평가하는 cross-node warning/error rule(`graphWarningRules`)의 SSOT.
노드 설정에서 출력 포트 ID 를 정하는 규칙(`src/port-id.ts`)도 여기에 있다.

- 백엔드: workflow save validate + `GET /workflows/:id/graph-warnings` 엔드포인트
- 프론트엔드: 캔버스 graph 변경 시점 사전 평가 + severity 별 배지

같은 규칙을 두 layer 가 공유해야 spec 변경 시 자동으로 정렬된다.

## 빌드

```bash
npm run build
npm test
```

`codebase/backend` / `codebase/frontend` 가 `file:` dep 로 import 하므로 두 앱 실행 전 build 가 선행되어야 한다.

## 순수 shape (boundary)

본 패키지는 TypeORM / ReactFlow / DOM / Node API 에 의존하지 않는 **최소 순수 shape** 만 정의한다. 각 앱은 자신의 graph 표현을 아래로 매핑해서 평가한다.

```ts
interface GraphRuleNode { id: string; type: string; config?: Record<string, unknown>; label?: string }
interface GraphRuleEdge { source: string; sourceHandle?: string | null; target: string; targetHandle?: string | null }
```

백엔드 `Edge` entity 는 `sourceNodeId/targetNodeId/sourcePort/targetPort` 명명이므로 caller 가 `source/target/sourceHandle/targetHandle` 로 매핑해서 넘긴다. 백엔드 `Node` entity 는 구조적으로 `GraphRuleNode` 와 호환된다.

## 주요 export

| Symbol | 설명 |
|--------|------|
| `evaluateGraphWarningRules(node, graph, rules)` | 단일 노드 평가 → `GraphWarningRuleResult[]` |
| `evaluateGraphWarningRulesForGraph(graph, rulesResolver)` | graph 전체 평가 (per-node-type rule) |
| `GRAPH_WARNING_RULES_BY_TYPE` | `Record<nodeType, rules>` — frontend 가 type 만으로 resolver 구성 |
| `evaluateGraphCycleWarnings(graph)` | **graph-level 규칙** (per-node-type 아님) — 출구가 있는 노드가 하나도 없는 순환을 `warning` 으로. 출구가 있는 노드를 빼고 남은 순환도 다시 본다. 판정 기준은 `CLE-WF-EDGE` 「순환은 경고만 하고 막지 않는다」. caller 가 per-type 결과와 spread 병합 |
| `UNESCAPABLE_CYCLE_RULE_ID` | `'graph:unescapable-cycle'` ruleId 상수 |
| `NODE_ROUTING` | 노드 유형마다 출력 포트가 어떻게 열리는지 적은 표. 새 노드 유형을 등록하면 여기에도 넣는다. 빠지면 백엔드 `node-routing-parity.spec.ts` 가 실패한다 |
| `resolveStablePortId` · `resolveButtonPortId` | 노드 설정의 케이스 · 카테고리 · 조건 · 버튼에서 출력 포트 ID 를 정하는 규칙. 에디터 캔버스, AI 어시스턴트, 순환 경고, 백엔드 텍스트 분류기 핸들러가 함께 쓴다 |
| `isValidStablePortId` · `PORT_ID_SLUG_REGEX` | 포트 ID 의 글자 형식 검사와 그 정규식 |
| `ERROR_PORT_ID` · `routesToErrorPort` | 에러 포트 ID 와 에러 처리 정책이 「에러 포트로 라우팅」인지 보는 함수 |
| `parallelGraphWarningRules` | Parallel 노드의 2개 rule (`nested-depth-exceeded` error, `nested-concurrency-cap` warning) |
| `sopAgentGraphWarningRules` | SOP 에이전트 노드의 rule 1개 (`sop_agent:out-of-scope-not-connected` warning). 범위 밖 문의를 넘기도록 켰는데 `out_of_scope` 포트에 연결선이 없을 때 |
| `collectParallelBranchBodyNodeIds` | Parallel 분기 body BFS 헬퍼 |
| `PARALLEL_NESTED_CONCURRENCY_CAP` | 32 |

> **graph-level 규칙**: `GRAPH_WARNING_RULES_BY_TYPE` 의 per-node-type rule 과 달리 특정 node type 에 귀속되지 않고 그래프 전체를 한 번에 평가하는 규칙(예: `evaluateGraphCycleWarnings`)은 독립 함수 `(GraphRuleGraph) => GraphWarningRuleResult[]` 로 export 한다. caller(backend `getGraphWarnings` / frontend `evaluateGraphWarningsLocal`)가 per-type 결과 배열과 spread 로 병합해 동일 surface 로 노출한다.

SoT: `spec/conventions/cross-node-warning-rules.md`.
