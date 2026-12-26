---
id: "CLE-WF-WARN"
title: "그래프 경고 규칙"
type: "convention"
version: 17
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-WF"
ancestors: ["CLE-VISION", "CLE-WF"]
area: "CLE-WF"
content_hash: "d3ad927f131f1ec44c24941628c9cb9704fa93455eabe6d56921b0f89e5559aa"
read_as: "approved_fallback"
task: "CLE-T-H04HYM"
source_paths: ["spec/conventions/cross-node-warning-rules.md"]
mirror_sha256: "510564242d7b233deb9274611e6f8b752f7feb66c2cf0526d32f54511697b001"
etag: "sha256-ed628c420286e23e48250d487b196e1f8d02c297d31eaf4a88f61e06bc9837e5"
---
> 구현 상태: 구현됨 · 원문: `spec/conventions/cross-node-warning-rules.md` · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

노드 경고 규칙(`warningRules`)은 노드 하나의 설정만 평가하는 mini-DSL 이다(예: `branchCount < 2 || branchCount > 16`). 문법 정의는 `@workflow/node-summary` 패키지에 있다. 이 방식으로는 부모와 자식을 함께 봐야 하는 조건을 표현할 수 없다. 예를 들어 바깥 Parallel 의 `maxConcurrency` 와 안쪽 Parallel 의 `maxConcurrency` 를 곱한 값, 바깥 Parallel 병렬 분기 본문 안에 또 Parallel 이 있는지 같은 조건이다.

이 규약은 그래프 전체를 함수 인자로 받아 평가하는 그래프 경고 규칙(`graphWarningRules`) 메커니즘을 정한다. Parallel 노드의 동시성 상한 조정 경고와 중첩 깊이 검사의 3중 가드(저장 거부, 캔버스 사전 경고, 실행 시 거부)가 이 규약을 따른다.

범위 밖:

- 노드 하나의 설정만 보는 노드 경고 규칙과 캔버스의 미설정 경고 표시는 [워크플로우 에디터와 캔버스](CLE-WF-EDITOR.md) 와 각 노드 문서가 정한다. 다만 두 메커니즘을 견주려고 노드 경고 규칙의 심각도와 `advisory` 노드 경고 규칙 목록은 이 문서에 둔다([노드 경고 규칙의 심각도](#노드-경고-규칙의-심각도)).
- 탈출 불가 순환 경고의 에디터 판정 규칙은 [연결선](CLE-WF-EDGE.md) 이 정한다.
- Parallel 의 제한 값과 근거는 [Parallel 노드](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL.md), 도구 정의 크기 예산은 [AI 에이전트 노드 — 도구와 조건](../CLE-NODE-AI/CLE-NODE-AGENT-TOOLS.md#도구-정의-크기-예산) 이 정한다.
- 경고 문구의 한국어 매핑 의무와 자동 가드는 [다국어와 화면 문구](../CLE-UI/CLE-UI-I18N.md) 가 정한다.

## 규칙

1. 노드 하나의 설정만으로 평가할 수 있으면 노드 경고 규칙(`warningRules`)을 먼저 쓴다. 표현이 간결하고 프론트엔드와 백엔드가 같은 평가 엔진을 쓴다는 보장이 있다. 부모·자식·그래프 전역 정보가 필요할 때만 그래프 경고 규칙(`graphWarningRules`)을 쓴다.
2. 그래프 경고 규칙의 타입, 평가 유틸, 규칙 정의는 공유 패키지 `@workflow/graph-warning-rules`(`codebase/packages/graph-warning-rules/`) 한곳에 둔다. 백엔드와 프론트엔드 모두 이 패키지를 import 한다.
3. 패키지는 TypeORM 이나 앱에 기대지 않는 순수 형태(`GraphRuleNode`, `GraphRuleEdge`)로 정의한다. 백엔드는 얇은 어댑터로 엔티티를 이 형태로 바꾸고, 프론트엔드는 store·캔버스의 노드와 연결선을 같은 형태로 바꿔 같은 함수를 실행한다.
4. 결과의 `message` 는 영문이 기준이자 대체 문구다. 노드 레이블이나 수치처럼 동적인 값은 `params` 로 분리해 내보낸다. 새 그래프 경고 규칙을 추가할 때는 `params` 노출과 한국어 템플릿(`GRAPH_WARNING_KO`) 매핑을 같은 PR 에서 한다.
5. 특정 노드 유형에 속한 규칙은 `NodeComponentMetadata.graphWarningRules` 에 두고 패키지의 `GRAPH_WARNING_RULES_BY_TYPE` 맵에 올린다.
6. 특정 노드 유형에 속하지 않고 그래프 전체를 한 번 돌아 평가하는 그래프 수준 규칙은 독립 함수 `(GraphRuleGraph) => GraphWarningRuleResult[]` 로 내보낸다. 호출하는 쪽이 유형별 결과 배열에 이어 붙여 같은 `GraphWarningRuleResult[]` 로 만든다. 이 규칙은 `GRAPH_WARNING_RULES_BY_TYPE` 밖에 있으므로 다국어 매핑 자동 검사가 그 `ruleId` 를 따로 열거해 매핑을 강제한다.
7. 그래프 경고 규칙 중 심각도 `error` 규칙은 저장 요청을 거부하고 캔버스에서 저장 버튼을 막는다. `warning` 규칙은 저장을 통과시키고 캔버스에 노란 배지만 붙인다([심각도 정책](#심각도-정책)). 백엔드 전용 규칙의 표시는 [평가 시점과 3중 가드](#평가-시점과-3중-가드)의 예외를 따른다. 노드 경고 규칙의 `blocking` · `advisory` 는 [노드 경고 규칙의 심각도](#노드-경고-규칙의-심각도) 가 정한다.
8. 그래프 경고 규칙 중 심각도 `error` 규칙이 지키는 불변식은 저장 요청, 프론트엔드 캔버스, 실행 세 시점에서 모두 지킨다([평가 시점과 3중 가드](#평가-시점과-3중-가드)).
9. 평가에 비동기 외부 조회가 필요한 규칙은 공유 패키지에 넣지 않고 백엔드 전용 규칙으로 둔다. 이때 캔버스 사전 평가는 생략하고 강한 실행 시 가드를 반드시 둔다. 심각도가 `error` 일 수 있는 규칙은 저장 요청 가드도 함께 둔다.
10. 평가 유틸은 같은 그래프에 늘 같은 결과를 내는 순수 함수다. debounce 와 memoization 은 호출하는 쪽이 책임진다.
11. 규칙 함수를 직렬화해 프론트엔드에서 eval 하지 않는다(보안).

## 두 메커니즘 비교

| 항목 | 노드 경고 규칙 `warningRules`(mini-DSL) | 그래프 경고 규칙 `graphWarningRules` |
| --- | --- | --- |
| 입력 | `config`(노드 하나) | `(node, { nodes, edges })`(그래프 전체) |
| 표현 | mini-DSL 문자열(`branchCount < 2`) | JS 함수(`evaluate: (node, graph) => result \| null`) |
| 평가 위치 | 프론트엔드 캔버스와 백엔드 `handler.validate`(`@workflow/node-summary` 가 기준) | 워크플로우 저장 요청, 프론트엔드 캔버스, 실행 시(의무) |
| 심각도 | `blocking`(기본값), `advisory`. 뜻은 [노드 경고 규칙의 심각도](#노드-경고-규칙의-심각도) | `error`, `warning`. 뜻은 [심각도 정책](#심각도-정책) |
| 쓰는 곳 | 노드 하나의 설정 위반. 가장 흔한 경우이고 모든 노드의 기본 경로다. | 부모·자식이나 형제 노드 관계 위반(그래프 수준 규칙) |

## 타입 정의

타입, 평가 유틸, Parallel 규칙의 기준은 공유 패키지 `@workflow/graph-warning-rules` 다.

```ts
// @workflow/graph-warning-rules
export interface GraphRuleNode {
  id: string;
  type: string;
  config?: Record<string, unknown>;
  label?: string;
}
export interface GraphRuleEdge {
  source: string;
  sourceHandle?: string | null;
  target: string;
  targetHandle?: string | null;
}

export interface GraphWarningRule {
  id: string;
  severity: 'error' | 'warning';
  evaluate: (
    node: GraphRuleNode,
    graph: { nodes: readonly GraphRuleNode[]; edges: readonly GraphRuleEdge[] },
  ) => { message: string; params?: Record<string, string | number> } | null;
}

export interface GraphWarningRuleResult {
  ruleId: string;
  severity: 'error' | 'warning';
  nodeId: string;
  /** 영문 기준·대체 문구. ko 표시 문자열은 frontend 가 ruleId 로 바꾼다. */
  message: string;
  /** 동적 메시지의 보간 값(노드 레이블·수치 등). frontend 가 GRAPH_WARNING_KO[ruleId] 템플릿의 {{name}} 에 넣는다. */
  params?: Record<string, string | number>;
}
```

- **메시지 번역**: ko 로케일의 캔버스 배지나 저장 거부 안내 같은 사용자 표시 문자열은 프론트엔드 `translateGraphWarning(result, locale)` 가 만든다. `ruleId` 로 한국어 템플릿을 고르고 `params` 를 `{{name}}` 자리에 넣는다. 매핑의 기준·의무·자동 가드는 [다국어와 화면 문구](../CLE-UI/CLE-UI-I18N.md) 가 정한다.
- `NodeComponentMetadata.graphWarningRules?: readonly GraphWarningRule[]` 필드를 둔다. Parallel 노드는 패키지의 `parallelGraphWarningRules` 를 가리킨다.
- 백엔드는 얇은 어댑터(`graph-warning-rule.ts`)가 TypeORM `Node`·`Edge` 엔티티를 `GraphRuleNode`·`GraphRuleEdge` 로 바꾼 뒤(`toRuleNode`, `toRuleEdge`) 패키지 유틸에 넘긴다.
- 프론트엔드는 캔버스·store 의 노드와 연결선을 같은 순수 형태로 바꿔(`mapToRuleGraph`) 패키지 유틸을 **로컬에서 실행**한다.
- 프론트엔드가 규칙을 노드 유형으로 찾도록 패키지가 `GRAPH_WARNING_RULES_BY_TYPE: Readonly<Record<string, readonly GraphWarningRule[]>>` 맵을 내보낸다.
- 그래프 수준 규칙(예: 탈출 불가 순환을 찾는 `evaluateGraphCycleWarnings`, `rules/cycle.ts`)은 [규칙](#규칙) 6에 따라 독립 함수로 내보낸다. 호출하는 쪽(백엔드 `getGraphWarnings`, 프론트엔드 `evaluateGraphWarningsLocal`)이 유형별 결과와 합친다.

## 심각도 정책

그래프 경고 규칙(`graphWarningRules`)의 심각도는 다음 두 가지다.

| 심각도 | 워크플로우 저장 요청 | 프론트엔드 캔버스 | 쓰는 경우 |
| --- | --- | --- | --- |
| `error` | 저장 거부(400, 응답에 규칙 메시지 포함) | 빨간 배지. 로컬 평가 결과면 저장 버튼도 비활성 | 깊이 위반(`parallel:nested-depth-exceeded`), 명백한 불변식 위반. 그래프 수준 탈출 불가 순환(`graph:unescapable-cycle`)은 `error` 가 아니라 `warning` 이다([연결선](CLE-WF-EDGE.md)의 경고만 하고 막지 않는 결정). |
| `warning` | 저장 통과. 응답에 싣는 규칙은 [예외 문단](#평가-시점과-3중-가드)이 정한다 | 노란 배지, 저장 가능 | 운영 위험은 있지만 실행 시 안전장치가 있는 경우(예: 동시성 상한을 말없이 낮추는 조정) |

### 노드 경고 규칙의 심각도

노드 경고 규칙(`warningRules`)은 심각도로 `blocking` 과 `advisory` 를 쓴다. 규칙에 `severity` 를 적지 않으면 `blocking` 이다([노드 아키텍처 §노드 정의 속성](../CLE-NODE/CLE-NODE-ARCH.md#노드-정의-속성)).

| 심각도 | 캔버스 | `handler.validate` | 쓰는 경우 |
| --- | --- | --- | --- |
| `blocking` | 설정 요약 줄 대신 노드 헤더에 경고 아이콘을 띄우고 툴팁에 문구를 보인다(미설정 경고) | 에러 목록에 들어간다(`evaluateMetadataBlockingErrors`) | 필수 설정이 비었거나 고치지 않으면 노드가 동작하지 않는 경우 |
| `advisory` | 설정 요약 줄은 그대로 두고 노드 헤더에 경고 아이콘만 띄운다. `blocking` 경고가 함께 있으면 숨긴다 | 에러 목록에 들어가지 않는다. 그래서 실행을 막지 않는다 | 값은 유효하지만 이름과 동작이 달라 오해하기 쉬운 경우(예: Merge `strategy` 의 `first` · `append`) |

캔버스 표시의 세부 규칙은 [워크플로우 에디터와 캔버스 §미설정 경고와 경고 배지](CLE-WF-EDITOR.md#미설정-경고와-경고-배지) 가 정한다. `advisory` 규칙을 쓰는 노드는 아래 [등록된 규칙](#등록된-규칙) 의 노드 경고 규칙 표에 적는다.

## 평가 시점과 3중 가드

같은 불변식을 세 시점에서 지킨다. 특히 심각도 `error` 규칙이 그렇다.

1. **워크플로우 저장 요청**: `WorkflowsService.saveCanvas` 가 노드·연결선 동기화(`syncNodes`, `syncEdges`)와 같은 트랜잭션에서 `evaluateGraphWarnings` 를 부른다. 심각도 `error` 가 있으면 `BadRequestException(GRAPH_VALIDATION_FAILED)` 을 던져 되돌린다. 백엔드 전용 규칙은 아래 「예외: 백엔드 전용 비동기 규칙」 문단을 따른다. 구현됨.
2. **프론트엔드 캔버스**: 그래프가 바뀔 때마다 `evaluateGraphWarningsLocal` 로 로컬에서 평가해 노드별 배지를 붙이고 저장 버튼을 제어한다. 에디터는 500ms debounce 로 평가한다. 구현됨.
3. **실행 시**: 노드 핸들러나 엔진의 그래프 검사 단계에서 자기 노드를 중심으로 평가한다. 이 규약과 별개로 실행 시 직접 짠 검사(예: `PARALLEL_NESTED_DEPTH_EXCEEDED` 던지기)와 메시지 뜻이 일치해야 한다.

```mermaid
flowchart LR
  G[그래프 변경] --> C[캔버스 로컬 평가]
  C -->|error| B[빨간 배지와 저장 버튼 비활성]
  C -->|warning| Y[노란 배지]
  S[저장 요청] --> V[saveCanvas 안에서 평가]
  V -->|error| R[400 GRAPH_VALIDATION_FAILED, 되돌림]
  V -->|warning 또는 없음| OK[저장]
  X[실행] --> H[핸들러·엔진 검사]
```

**보조 조회 API**: `GET /workflows/:id/graph-warnings`(REST, 뷰어 이상). `WorkflowsService.getGraphWarnings` 가 저장된 노드와 연결선을 불러 `evaluateGraphWarningRulesForGraph` 로 서버 기준 평가를 하고 `{ results, hasError, hasWarning }` 를 돌려준다(`workflows.controller.ts`, `workflows.service.ts`). 3중 가드에 들지 않는 조회 전용 API 다. 편집기는 열 때 이 API 를 한 번 부르고 백엔드 전용 경고만 쓴다([편집기의 백엔드 전용 경고 표시](#편집기의-백엔드-전용-경고-표시)). 공유 패키지 규칙은 가드 ②의 로컬 평가 결과로 표시한다. 디버그 도구와 외부 클라이언트도 이 API 를 쓴다.

**예외: 백엔드 전용 비동기 규칙(가드 ② 생략)**: 평가에 **비동기 외부 조회**(예: 통합에 허용된 권한 범위, 지금의 MCP 도구 목록)가 필요한 규칙은 순수·동기이고 프론트엔드와 백엔드가 함께 쓰는 공유 패키지로 표현할 수 없다.

- 이런 규칙은 공유 패키지에 넣지 않는다. 규칙 묶음마다 백엔드 전용 평가기를 만들어 `WorkflowsModule` 의 등록부(`BACKEND_GRAPH_WARNING_EVALUATORS`)에 등록한다. `WorkflowsService` 는 등록부의 평가기를 등록 순서대로 불러 결과 배열 끝에 **덧붙인다**.
- 평가기는 저장 · 복원 응답에 실을지(`inSaveResponse`)와 저장을 막을지(`evaluateInSaveTransaction`)를 선언한다. SOP 에이전트 노드 평가기는 다른 도메인의 값을 그 도메인 모듈의 읽기 포트로 받는다.
- 프론트엔드는 비동기 조회를 할 수 없으므로 가드 ②(캔버스 사전 평가)는 구조적으로 **생략**한다. 가드 ①(`saveCanvas`)과 노드별 **실행 시 가드 ③**(자기 노드를 실행할 때 사전 검증 에러를 던짐)이 안전망이다.
- 심각도 `error` 규칙에도 이 예외를 적용할 수 있다. 그때는 반드시 강한 실행 시 가드 ③을 함께 둔다.
- 백엔드 전용 규칙은 평가 시점에 심각도를 계산할 수 있다(예: 환경 변수로 `warning` 을 `error` 로 올림). 고정 `severity` 필드 모델과 달리 `GraphWarningRuleResult` 를 직접 만들기 때문이다.
- 백엔드 전용 규칙은 `ai_agent:tool-payload-budget` 과 SOP 에이전트 노드의 백엔드 전용 경고다([등록된 규칙](#등록된-규칙)). 같은 노드의 `sop_agent:no-procedure-book` 은 노드 경고 규칙이라 이 예외에 들지 않는다.
- 백엔드 전용 규칙은 캔버스 저장 · 버전 복원 응답의 `data.graphWarnings` 와 그래프 경고 조회(`GET /workflows/:id/graph-warnings`) 결과에 모두 싣는다. 항목 모양은 [`GraphWarningRuleResult`](#타입-정의)이고 경고가 없으면 빈 배열이다. `ai_agent:tool-payload-budget` 이 앞에 오고 SOP 에이전트 노드 경고가 뒤에 온다.
- 응답에 싣는 평가는 저장 트랜잭션이 커밋된 뒤에 한다. 평가기 하나가 실패하면 로그를 남기고 그 평가기의 경고만 뺀다. 저장과 조회는 성공한다. 저장을 막는 판정(`AI_AGENT_TOOL_BUDGET_STRICT_SAVE`)은 따로 트랜잭션 안에서 한다.
- `graphWarnings` 에는 공유 패키지 규칙 결과를 싣지 않는다. 프론트엔드가 로컬로 평가하기 때문이다. 편집기가 이 값을 보이는 규칙은 [편집기의 백엔드 전용 경고 표시](#편집기의-백엔드-전용-경고-표시)가 정한다. 근거는 [Rationale](#rationale) 에 있다.
- 다국어 동등성: 백엔드 전용 규칙은 `GRAPH_WARNING_RULES_BY_TYPE` 밖이라 다국어 매핑 자동 검사에 잡히지 않는다. `backend-labels.test.ts` 의 백엔드 전용 `ruleId` 명시 목록과 `GRAPH_WARNING_KO` 한국어 매핑에 손으로 등록해야 한다.

### 편집기의 백엔드 전용 경고 표시

편집기는 가드 ② 로컬 평가 결과와 따로 백엔드 전용 경고 목록을 둔다. 이 목록은 저장된 그래프를 서버가 판정한 결과다.

**받는 때**

- 캔버스 저장이 성공하면 응답의 `data.graphWarnings` 로 목록을 통째로 바꾼다. 저장이 실패하면 목록을 그대로 둔다.
- 편집기를 열 때 그래프 경고 조회(`GET /workflows/:id/graph-warnings`)를 한 번 부른다. 결과 가운데 백엔드 전용 규칙만 목록에 넣는다.
- 조회가 실패하면 목록은 비어 있고 브라우저 콘솔에 경고만 남긴다.
- 조회가 끝나기 전에 저장 응답이 오면 조회 결과는 버린다.
- 버전 복원은 페이지를 다시 불러온다([버전 기록](CLE-WF-VERSION.md) REQ-WFVER-016). 그래서 복원 응답의 `graphWarnings` 는 따로 넘겨 두지 않는다. 다시 연 편집기가 그래프 경고 조회로 같은 판정을 받는다.

**보이는 곳**

- 백엔드 전용 경고는 캔버스 노드 배지와 툴팁에 로컬 평가 결과와 함께 보인다. 배지 색은 받은 심각도를 따른다([심각도 정책](#심각도-정책)).
- SOP 에이전트 노드 설정 패널은 `sop_agent:connection-permission` 을 연결 묶음에 보인다([SOP 에이전트 노드 — 설정과 포트 「설정 화면」](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md#설정-화면)).

**숨기는 때**

- 각 경고는 판정한 때의 그 노드 설정을 기준으로 한다. 노드를 지우거나 그 노드의 설정을 바꾸면 그 노드의 백엔드 전용 경고를 숨긴다.
- 설정을 판정한 때의 값으로 되돌리면 경고가 다시 보인다.
- 다음 저장 응답이 목록을 새로 채운다.
- 다른 노드를 고쳐야 풀리는 경고는 다음 저장까지 남는다. 예를 들어 `sop_agent:member-source-mismatch` 는 웹채팅 트리거의 회원 ID 출처를 고쳐야 풀린다.

**저장 버튼**

백엔드 전용 경고는 심각도와 상관없이 저장 버튼 상태(`hasError`)에 들지 않는다. 저장 버튼은 로컬 평가 결과만 본다.

## 단일 기준 보장

그래프 경고 규칙의 `evaluate` 는 JS 함수라서 프론트엔드와 백엔드가 같은 함수 정의를 실행해야 평가 결과가 일치한다. 그래서 **공유 패키지 `@workflow/graph-warning-rules`** 를 단일 기준으로 골랐다.

- 규칙 정의(타입, 평가 유틸, Parallel 규칙, `GRAPH_WARNING_RULES_BY_TYPE` 맵)가 패키지에 있다. 백엔드와 프론트엔드가 모두 `file:` 의존으로 import 하므로 어긋남이 없다.
- 패키지는 순수 형태만 받고 백엔드와 프론트엔드가 각자 그래프를 이 형태로 바꿔 넘긴다([타입 정의](#타입-정의)).

## 평가 유틸

```ts
// 노드 하나 평가(자기 메타데이터의 규칙을 모두 평가)
evaluateGraphWarningRules(node, graph, rules) → GraphWarningRuleResult[]

// 그래프 전체 평가(resolver 가 node.type → rules 매핑을 제공)
evaluateGraphWarningRulesForGraph(graph, resolver) → GraphWarningRuleResult[]
```

순수 함수라 같은 그래프 스냅샷에 늘 같은 결과를 낸다. 노드 N 개에 규칙 M 개를 평가하므로 debounce 와 memoization 은 호출하는 쪽이 책임진다.

## 등록된 규칙

그래프 경고 규칙은 다음과 같다.

| 노드 | 규칙 id | 심각도 | 뜻 |
| --- | --- | --- | --- |
| Parallel | `parallel:nested-depth-exceeded` | `error` | 바깥 Parallel 의 병렬 분기 본문에 안쪽 Parallel 이 있고 그 분기 본문에 또 Parallel 이 있으면 깊이 3이라 거부한다. Background 의 `background` 연결선 뒤 본문은 병렬 분기 본문으로 세지 않는다. 그 본문의 Parallel 은 깊이 1 부터 검사한다([Parallel 노드 — 놓인 위치와 중첩 §저장 규칙과 실행 검사의 범위](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL-NEST.md#저장-규칙과-실행-검사의-범위)). |
| Parallel | `parallel:nested-concurrency-cap` | `warning` | 바깥 유효 동시성 × 안쪽 유효 동시성이 32를 넘으면 경고한다. 실행 시 말없이 상한을 낮추는 조정이 안전망이다. 병렬 분기 본문의 범위는 위 규칙과 같아서 Background 본문의 Parallel 은 곱하지 않는다. |
| 그래프 수준 | `graph:unescapable-cycle` | `warning` | 빠져나갈 출구가 있는 노드가 하나도 없는 순환에 경고한다. 에디터는 경고만 하고 막지 않는다. 출구 판정, 경고를 붙이는 노드, 컨테이너 연결선 예외는 [연결선](CLE-WF-EDGE.md#순환은-경고만-하고-막지-않는다) 이 정한다. |
| AI 에이전트 노드(**백엔드 전용**, 예외 규칙) | `ai_agent:tool-payload-budget` | `warning`. `AI_AGENT_TOOL_BUDGET_STRICT_SAVE=true` 면 hard 초과분을 `error` 로 올린다. | 노드의 도구 정의(스키마) payload 가 예산(`AI_AGENT_TOOL_PAYLOAD_SOFT_BYTES`, `_HARD_BYTES`)을 넘는다. 통합 권한 범위를 비동기로 조회해야 해서 백엔드 전용으로 평가한다(가드 ② 생략, 실행 시 `TOOL_DEFINITION_PAYLOAD_EXCEEDED` 가 안전망). 저장 트랜잭션에서 심각도가 `error` 면 막는다. 기준은 [AI 에이전트 노드 — 도구와 조건](../CLE-NODE-AI/CLE-NODE-AGENT-TOOLS.md#도구-정의-크기-예산) 이다. |
| SOP 에이전트 노드 | `sop_agent:out-of-scope-not-connected` | `warning` | 범위 밖 문의 넘기기(`outOfScopePort`)를 켰는데 `out_of_scope` 포트에 연결선이 없다. 실행하면 설정을 끈 노드와 같다([근거](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#연결하지-않은-out_of_scope-포트는-끈-것으로-본다)). |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:book-not-approved` | `warning` | 고른 절차집이 지워졌거나 승인 버전이 하나도 없다. 실행 시 노드가 첫 진입과 턴마다 같은 조건을 다시 보고 `SOP_BOOK_NOT_FOUND` · `SOP_BOOK_NOT_APPROVED` 로 `error` 포트에 간다. 기준은 [SOP 에이전트 노드 — 설정과 포트 「그래프 경고」](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md#그래프-경고) 다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:connection-missing` | `warning` | 최신 승인 버전이 쓰는 서비스 유형에 연결이 없거나 그 통합이 지워졌다. 실행 시 `SOP_CONNECTION_MISSING` 이 안전망이다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:connection-permission` | `warning` | Cafe24 연결의 권한 범위에 최신 승인 버전이 바인딩한 operation 의 권한 범위가 없다. 실행 시 도구 실행기가 요청을 보내지 않고 `SOP_TOOL_SCOPE_MISSING` 으로 돌려준다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:member-source-mismatch` | `warning` | 최신 승인 버전에 소유자 확인이나 `$principal.userId` 를 쓰는 Cafe24 바인딩이 있는데 대상 웹채팅 트리거 가운데 회원 ID 출처(`memberSource`)가 없거나 노드의 Cafe24 연결과 다른 것이 있다. 실행 시 도구 실행기가 쇼핑몰 ID 를 다시 대조해 맞지 않으면 `SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH` 로 돌려준다. 기준은 [SOP 에이전트 노드 — 설정과 포트 「그래프 경고」](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md#그래프-경고) 와 [SOP 도구 실행기 「회원 ID 출처 확인」](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인) 이다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:knowledge-base-missing` | `warning` | 최신 승인 버전이 지식 저장소에서 찾는데 노드가 저장소를 고르지 않았거나 그 저장소가 없다. 실행 시 검색 결과 없이 답한다. 기준은 [지식 저장소 「그래프 경고」](../CLE-NODE-AI/CLE-NODE-SOP-KB.md#그래프-경고)다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:workflow-missing` | `warning` | 최신 승인 버전의 워크플로우 바인딩이 쓰는 이름표에 고른 워크플로우가 없거나 지워졌다. 실행 시 `SOP_WORKFLOW_MISSING` 이 안전망이다. 기준은 [워크플로우 「그래프 경고」](../CLE-NODE-AI/CLE-NODE-SOP-WF.md#그래프-경고)이고 아래 두 규칙도 같다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:workflow-waits-input` | `warning` | 고른 워크플로우에 입력을 기다리는 노드가 있다. 실행 시 부르지 않는다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:workflow-params` | `warning` | 고른 워크플로우의 수동 트리거 파라미터와 바인딩의 이름이 맞지 않는다. 실행 시 부르지 않는다. |

심각도가 `advisory` 인 노드 경고 규칙은 다음과 같다. `blocking` 노드 경고 규칙은 노드가 많아 이 표에 적지 않고 각 노드 문서의 에러 절이 적는다.

| 노드 | 규칙 id | 심각도 | 뜻 |
| --- | --- | --- | --- |
| Merge | `merge:strategy-first-not-arrival-order` | `advisory` | `strategy` 가 `first` 면 먼저 도착한 입력이 아니라 ID 순으로 첫 선행 노드의 입력을 남긴다고 알린다([Merge 노드](../CLE-NODE-LOGIC/CLE-NODE-MERGE.md) REQ-MERGE-018). |
| Merge | `merge:strategy-append-same-as-wait-all` | `advisory` | `strategy` 가 `append` 면 `wait_all` 과 결과가 같다고 알린다([Merge 노드](../CLE-NODE-LOGIC/CLE-NODE-MERGE.md) REQ-MERGE-018). |

## 향후 확장

이 규약의 범위 밖이다.

- Loop·ForEach 의 중첩 깊이 정책: **도입하지 않기로 확정했다**(2026-07-08). 근거는 [컨테이너 편집 §Rationale](CLE-WF-EDITOR-CONTAINER.md#rationale) 에 있다.
- Map·Filter 의 부모 컨테이너 맥락 검사
- 워크플로우 수준 그래프 검사: 순환은 `graph:unescapable-cycle` 로 **구현했다**(에디터는 경고만 하고 막지 않음). 도달할 수 없는 노드 탐지(`unreachable`)는 도입하지 않았다.

## 구현 위치

- `codebase/packages/graph-warning-rules/**`
- `codebase/packages/node-summary/**`
- `codebase/backend/src/nodes/core/graph-warning-rule.ts`
- `codebase/backend/src/nodes/core/node-component.interface.ts`
- `codebase/backend/src/nodes/logic/parallel/parallel.schema.ts`
- `codebase/backend/src/modules/workflows/workflows.service.ts`
- `codebase/backend/src/modules/workflows/workflows.module.ts` (평가기 등록부)
- `codebase/backend/src/modules/workflows/backend-graph-warning-evaluator.ts`
- `codebase/backend/src/modules/workflows/ai-agent-tool-budget-warning.evaluator.ts`
- `codebase/backend/src/modules/workflows/sop-agent-graph-warning.evaluator.ts`
- `codebase/backend/src/nodes/ai/ai-agent/tool-payload-save-warning.ts`
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-graph-warnings.ts`
- `codebase/backend/src/modules/workflows/sop-agent-graph-warning-facts.ts`
- `codebase/backend/src/modules/workflows/workflow-input-wait.ts`
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-approved-facts.query.ts`
- `codebase/backend/src/modules/integrations/integration-granted-scopes.query.ts`
- `codebase/backend/src/modules/triggers/webchat-identity-triggers.*.ts`
- `codebase/frontend/src/components/editor/workflow-editor.tsx`
- `codebase/frontend/src/lib/stores/editor-store.ts`
- `codebase/frontend/src/lib/stores/backend-graph-warnings.ts`
- `codebase/frontend/src/app/(editor)/w/[slug]/workflows/[id]/editor-loader.tsx`
- `codebase/frontend/src/components/editor/canvas/custom-node.tsx`
- `codebase/frontend/src/components/editor/toolbar/editor-toolbar.tsx`
- `codebase/frontend/src/components/editor/settings-panel/node-configs/sop-agent-config.tsx`

## Rationale

### 함수형 규칙을 새로 만든 이유

Parallel 노드의 동시성 상한 경고와 중첩 깊이 검사에 노드 사이 평가가 필요했다. mini-DSL 을 넓히는 대신 함수형 규칙을 고른 근거다.

- **표현력**: mini-DSL 로는 순환, 형제, 깊이처럼 그래프 구조에 기대는 불변식을 표현하기 어렵다.
- **확장성**: 노드 사이 정책이 더해질 때마다 mini-DSL 을 다시 넓히지 않아도 된다.
- **단일 기준 비용**: mini-DSL 을 넓혀도 양쪽에 같은 평가 엔진이 필요하다. 함수형 규칙은 함수 정의를 공유 패키지로 빼면 된다.

노드 하나를 평가하는 mini-DSL 은 표현이 간결하므로 그대로 둔다. 그래프 경고 규칙은 노드 사이 평가가 필요한 경우에만 쓴다.

### 평가 결과에 `params` 를 더한 이유

결정일: 2026-06-02

규칙 메시지가 `Parallel "${node.label}" ... > cap=${product}` 처럼 노드 레이블과 수치를 실행 시 끼워 넣는 **동적 문자열**이었다. 결과가 매번 달라 영문 문자열 전체를 키로 쓰는 기존 `WARNING_KO` 정적 매핑으로는 번역할 수 없었다. 그래서 영문 기준 원칙([다국어와 화면 문구](../CLE-UI/CLE-UI-I18N.md))을 지키면서 번역하도록 표시 문자열과 보간 값을 나눴다. `message` 는 영문 기준·대체 문구로 두고 보간 값을 `params` 로 내보내 프론트엔드가 `ruleId` 별 로케일 템플릿에 끼워 넣게 했다. 백엔드가 `Accept-Language` 로 서버에서 번역하는 안은 응답에 한국어를 박아 영문 기준 원칙을 깨고 사전을 두 벌 만들므로 기각했다. `params` 는 선택 항목이라 기존 정적 메시지 규칙과 호환된다.

### SOP 에이전트 노드 경고는 저장 응답에 싣고 커밋 뒤에 평가한다

결정일: 2026-12-10

SOP 에이전트 노드의 백엔드 전용 경고는 절차집의 최신 승인 버전, 연결의 자격 증명, 웹채팅 트리거, 지식 저장소, 워크플로우를 읽어야 판정할 수 있다. 공유 동기 패키지로는 계산할 수 없어 백엔드가 판정한다. [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md) 요구사항은 저장은 받고 노드별 경고를 응답에 싣도록 정한다.

- 저장 트랜잭션이 커밋된 뒤에 평가한다. 워크플로우 행을 잠근 채 여러 테이블을 읽으면 같은 워크플로우의 다른 저장이 그만큼 기다린다.
- 조회가 실패하면 그 평가기의 경고만 빼고 저장은 성공으로 돌려준다. 이 경고는 저장을 막지 않는 `warning` 이고, 실행할 때 노드와 도구 실행기가 같은 조건을 다시 확인한다.
- 공유 패키지 규칙은 싣지 않는다. 프론트엔드가 이미 로컬로 평가한다.
- 도구 예산 경고는 그때 조회에만 실었고 2026-12-24 에 [바꿨다](#도구-예산-경고도-저장--복원-응답에-싣는다).
- 기각: 그래프 경고 조회 API 로만 돌려주는 안. 저장 응답에 싣는다는 요구사항과 맞지 않고 편집기가 저장마다 한 번 더 요청해야 한다.
- 기각: 저장 트랜잭션 안에서 평가하는 안. 행 잠금이 그만큼 길어진다.
- 기각: 조회가 실패하면 저장도 실패시키는 안. 경고 때문에 저장이 막힌다.
- 남은 한계: 커밋과 평가 사이에 바뀐 승인이나 연결은 다음 저장 · 조회가 판정한다.

### 백엔드 전용 평가기는 등록부로 받고 SOP 경고의 사실은 읽기 포트로 받는다

결정일: 2026-12-19

처음에는 `WorkflowsService` 가 두 규칙 묶음을 직접 불렀고 SOP 에이전트 노드의 사실 조회가 절차집 · 통합 · 트리거 테이블을 직접 읽었다. 그러면 규칙 묶음이 늘 때마다 서비스가 바뀌고 다른 도메인의 테이블 구조에 묶인다.

- 규칙 묶음을 더할 때 평가기와 등록 한 줄만 더한다.
- 읽기 포트는 워크스페이스를 필수 인자로 받는다.
- 도구 예산 평가기는 저장 트랜잭션의 커넥션으로도 읽어야 해서 통합 저장소를 직접 쓴다.
- 트리거의 읽기 포트는 별도 모듈에 둔다.
- 기각: `TriggersModule` 을 import 하는 안. 채팅 채널 · WebSocket 모듈을 거쳐 `WorkflowsModule` 로 돌아오는 순환이 생긴다.
- 기각: SOP 에이전트 노드 평가기가 세 도메인의 저장소를 주입받는 안. 테이블 구조에 묶이는 문제가 남는다.

### 편집기는 백엔드 전용 경고를 따로 두고 설정을 바꾼 노드의 경고만 숨긴다

결정일: 2026-12-10

편집기는 저장 응답과 그래프 경고 조회로 받은 백엔드 전용 경고를 로컬 평가 결과와 다른 목록에 둔다. 설정을 바꾼 노드의 경고만 숨기고 다른 경고는 다음 저장까지 남긴다([편집기의 백엔드 전용 경고 표시](#편집기의-백엔드-전용-경고-표시)).

- 로컬 평가는 그래프가 바뀔 때마다 결과를 통째로 다시 쓰므로 목록을 나눈다.
- 새 설정의 판정은 저장해야 알 수 있다. 옛 설정의 경고를 계속 보이면 사용자를 잘못 안내하므로 설정을 바꾼 노드의 경고는 숨긴다.
- 어느 노드가 판정 입력인지는 규칙마다 다르고 편집기는 모른다. 그래서 다른 노드를 고쳐 풀리는 경고는 다음 저장까지 남긴다.
- 저장된 설정의 문제는 편집기를 열자마자 보여야 한다. 그래서 열 때와 버전 복원 뒤에 그래프 경고 조회를 한 번 부른다.
- 기각: 다음 저장까지 모든 경고를 그대로 두는 안. 연결을 고친 뒤에도 옛 경고가 남는다.
- 기각: 편집할 때마다 조회를 다시 부르는 안. 서버는 저장하지 않은 설정을 판정할 수 없다.
- 기각: 복원 응답의 경고를 `sessionStorage` 로 넘기는 안. 다시 연 편집기의 조회가 같은 판정을 준다.
- 기각: 백엔드 전용 경고를 저장 버튼 상태에 넣는 안. 이미 저장된 그래프의 판정이다. 저장을 막는 백엔드 전용 규칙은 서버가 저장 요청에서 거부한다.

### 도구 예산 경고도 저장 · 복원 응답에 싣는다

결정일: 2026-12-24

`ai_agent:tool-payload-budget` 은 그래프 경고 조회에만 실렸다. 편집기가 열 때 받아도 첫 저장 뒤에 사라져서 배지로 보일 수 없었고 사용자는 실행이 실패한 뒤에야 알았다. 그 계약을 바꿔 저장 · 복원 응답에도 싣는다.

- 받는 때와 숨기는 때가 SOP 에이전트 노드 경고와 같아진다.
- 판정은 저장된 통합과 정적 카탈로그만 읽고 외부 MCP 를 부르지 않는다.
- 2026-12-24 측정: Cafe24 operation 485개를 모두 여는 AI 에이전트 노드 1 · 5 · 10개에서 평가 시간 p95 는 6.7 · 32.6 · 49.9ms 다(Apple M3 Pro, Node 26, 노드마다 다른 통합, 50회, 통합 조회 시간 제외). AI 에이전트 노드가 없으면 통합을 조회하지 않는다.
- 이 평가가 실패하면 조회도 저장 응답처럼 경고만 빼고 성공한다. 실행할 때 다시 판정한다.
- 기각: 저장 뒤 편집기가 조회를 다시 부르는 안. 저장마다 요청이 는다.
