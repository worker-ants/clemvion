---
id: "CLE-SOP-TOOL-IFACE"
title: "SOP 도구 실행기 — 호출 인터페이스"
type: "design"
version: 6
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TOOL"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TOOL"]
area: "CLE-SOP"
content_hash: "7f305fc2c30adb266e1439cfe982cdd6dda9e16a4363f57c54fb81692537b634"
read_as: "approved_fallback"
task: "CLE-T-H04HYM"
source_paths: []
mirror_sha256: "9c580eac59d30908e6f8573e914f458614c6355f0a46a49611499ec609491602"
etag: "sha256-91455f2d133f862b7c6e911c872002ca310536e4e7e39488f4f03e6cf2121587"
---
## 개요

[SOP 도구 실행기](CLE-SOP-TOOL.md)를 runner 가 부를 때 넘기는 입력과 돌려받는 결과의 모양을 정한다. runner 의 [`ToolPort`](CLE-SOP-TURN-RESIL.md#포트)가 이 모양을 쓴다. 이 문서가 맡는 요구사항은 부모 문서의 [하위 문서](CLE-SOP-TOOL.md#하위-문서) 절에 있다.

실행 순서는 부모 문서의 [실행 7단계](CLE-SOP-TOOL.md#실행-7단계)에 있다. 에러를 분류하는 기준은 [에러 분류 기준](CLE-SOP-TOOL-OWNER-ERROR.md)에, 분류마다의 코드는 [실행기 코드](CLE-SOP-TOOL-OWNER.md#실행기-코드)에 있다.

## 호출 인터페이스

```ts
interface SopToolCall {
  workspaceId: string;
  bookVersionId: string;
  contractId: string;
  args: Record<string, { value: unknown; source: SopValueSource; readFromResponse?: true }>;
  principal: { userId: string; source: { service: 'cafe24'; mallId: string } | null } | null;
  connections: Partial<Record<'http' | 'cafe24' | 'makeshop' | 'email' | 'webhook' | 'mcp',
    { integrationId: string; fromExpression: boolean; mallId?: string }>>;
  knowledgeBase: { id: string; threshold: number } | null;
  workflows: Record<string, string>;
  dryRun: boolean;
  signal: AbortSignal;
  actionKey?: { executionId: string; nodeId: string; caseId: string; pendingActionId: string };
  targetKey?: string[];
  executionId: string;
  recursionDepth: number;
  nodeExecutionId: string;
  workflowId: string;
  nodeId: string;
}

type SopToolResult = (SopToolSuccess | SopToolFailure) & {
  effect: 'read' | 'create' | 'update' | 'delete';
  owner: { required: boolean; method: 'path' | 'check' | null;
           result: 'matched' | 'mismatched' | 'no_principal' | null };
  dryRun: boolean;
  durationMs: number;
  calls: SopToolCallRecord[];
};

interface SopToolSuccess { ok: true; output: Record<string, unknown>; replayed: boolean; droppedRows: number }
interface SopToolFailure { ok: false; errorClass: SopErrorClass; code: string; message: string;
                           sourceCode?: string; retryAfterMs?: number }
```

### 입력

| 필드 | 뜻 |
| --- | --- |
| `workspaceId` | 실행의 워크스페이스. 승인 버전과 연결이 이 워크스페이스에 속해야 한다 |
| `bookVersionId` | 턴이 쓰는 승인 버전 ID(`procedure_book_version.id`). 실행기는 그 버전의 `compiled` 를 읽는다 |
| `contractId` | 부를 도구 계약 ID |
| `args` | 계약 입력 필드마다 값과 출처 태그. 태그 목록은 [값 출처와 검증](CLE-SOP-TURN-VALID.md#값-출처-태그)이 정한다. `readFromResponse` 는 조회 응답에서 읽은 값에만 있고 [이메일의 받는 주소](CLE-SOP-TOOL-SERVICE-MSG.md#받는-주소) 검사에 쓴다. 붙는 조건은 [참조값 확인](CLE-SOP-TURN-VALID-ACCESS.md#참조값-확인)이 정한다 |
| `principal` | 엔진이 `verified=true` 인 고객 식별에서만 만들어 노드를 거쳐 넘긴다([값 출처와 검증](CLE-SOP-TURN-VALID.md#principal)). 실행기는 서명을 다시 검증하지 않는다. 없으면 null. `source` 는 회원 ID 가 속한 쇼핑몰이고 트리거 출력 `identity.source` 그대로다([회원 ID 출처](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#회원-id-출처)). `method` 는 실행기가 쓰지 않는다 |
| `connections` | 노드 설정의 서비스 유형별 연결. `fromExpression` 은 설정 값이 표현식이었는지이고 개인 통합 사용 판정에 쓴다. `mallId` 는 Cafe24 연결에만 있는 쇼핑몰 ID 다. 노드가 연결 행의 평문 `mall_id` 열([통합 데이터](../CLE-INT/CLE-INT-DATA.md))에서 읽어 넣는다. [출처 대조](CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)에 쓰고 `acquire` 전에 대조하므로 dry-run 에서도 같다 |
| `knowledgeBase` | 노드 설정에서 고른 지식 저장소의 ID 와 점수 하한. 고르지 않았으면 null 이다. [지식 저장소 검색](CLE-SOP-TOOL-SERVICE-KB.md) 계약에만 쓴다 |
| `workflows` | 노드 설정에서 이름표마다 고른 워크플로우 ID. 고르지 않은 이름표는 넣지 않는다. [워크플로우 바인딩](CLE-SOP-TOOL-SERVICE-WF.md)에만 쓴다 |
| `dryRun` | dry-run 실행인가 |
| `signal` | runner 가 도구 호출 시한(기본 30초)으로 만든 신호. 엔진이 턴에 신호를 넘기는 경우 그 신호와 묶는다(지금은 넘기는 쪽이 없다). 시한으로 끊기면 중단 이유가 `TimeoutError` 다 |
| `actionKey` | 실행 키. 쓰기 계약이면 꼭 있어야 하고 읽기 계약에서는 쓰지 않는다. 구성은 [실행 키](CLE-SOP-TURN-RESIL.md#실행-키)가 정한다 |
| `targetKey` | action 의 `idempotencyKey` 가 가리키는 필요 값을 그 순서대로 문자열로 넣은 목록. 없으면 대상 잠금을 하지 않는다 |
| `executionId` · `recursionDepth` | 부른 실행의 ID 와 재귀 깊이. 워크플로우 바인딩이 자식 실행의 부모와 깊이를 정하는 데 쓴다 |
| `nodeExecutionId` · `workflowId` · `nodeId` | 활동 로그 귀속과 서버 경고 로그. `nodeExecutionId` 는 자식 실행의 표시에도 쓴다([시작](../CLE-EXEC/CLE-EXEC-AWAIT.md#시작)) |

### 결과

| 필드 | 뜻 |
| --- | --- |
| `ok` | 성공인가 |
| `output` | 성공이면 계약 출력 필드만 싣는다. 목록 계약의 행은 `output.rows` 다. 안내 문서 검색의 행도 `output.rows` 이고 지식 저장소에서 찾았으면 `output.knowledgeBase` 를 함께 싣는다. `internal` 필드도 싣고 LLM 입력에서 빼는 일은 runner 가 한다 |
| `replayed` | 같은 실행 키로 성공한 기록의 출력을 다시 돌려줬는가 |
| `droppedRows` | 소유자가 달라 뺀 목록 행 수 |
| `errorClass` | `not_found` · `invalid_input` · `rejected` · `auth` · `unavailable` · `unknown_outcome` · `output_mismatch` 가운데 하나 |
| `code` · `message` | 실행기 코드(`SOP_TOOL_*`)와 코드마다 정한 고정 문장. 외부 응답 원문은 싣지 않는다 |
| `sourceCode` | 분류의 근거가 된 실행 층 코드. 워크플로우 바인딩은 자식 실행의 `error.code` 다. `not_found` 에는 싣지 않는다 |
| `retryAfterMs` | 429 응답의 `Retry-After` |
| `effect` | 계약의 `type` |
| `owner` | [추적 이벤트의 도구 호출](CLE-SOP-EVAL-TRACE.md#도구-호출) `owner` 와 같은 모양. `required` 는 `access: owner` 인가, `method` 는 쓴 확인 방법, `result` 는 대조 결과다 |
| `dryRun` | 모의 응답인가. dry-run 실행이어도 실제로 보낸 읽기 호출은 false 다 |
| `durationMs` | 실행기에 들어가서 나올 때까지 걸린 시간 |
| `calls` | 아래 「외부 호출 기록」 |

- `owner` 와 `calls` 는 추적용이다. runner 는 이 둘을 LLM 입력과 응답 작성 재료에 넣지 않는다. 남의 대상과 없는 대상이 고객 응답에서 갈리지 않게 하기 위해서다.
- 예외는 신호의 중단 하나다. 신호가 시한이 아닌 이유로 끊기면 실행 층이 던진 취소 예외를 그대로 다시 던진다. 끝낼 상태는 엔진이 중단 이유로 가른다([노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md#취소-에러-분류)).
- 그 밖의 실패는 시한과 구성 문제를 포함해 모두 결과로 돌려준다.

### 외부 호출 기록

| 필드 | 뜻 |
| --- | --- |
| `purpose` | `owner_check`(사전 조회) · `state_check`(클레임 상태 확인) · `main`(주 호출) |
| `contractId` | 그 호출의 계약. 사전 조회면 조회 계약이고 상태 확인이면 그 확인을 부른 쓰기 계약이다(`operation` 은 `order_items_list`) |
| `service` · `operation` | 서비스 유형과 operation ID. HTTP 는 메서드와 경로 템플릿이고 이메일 · 웹훅은 `send`, MCP 는 도구 이름, 워크플로우는 이름표다 |
| `outcome` | `response`(응답을 받음) · `mocked`(모의 응답으로 대신함) · `failed`(실행 층 실패나 자식 실행의 실패 · 취소) |
| `status` · `code` | 응답의 HTTP 상태 코드와 실행 층 실패 코드. 워크플로우의 `code` 는 자식 실행의 `error.code` 다. 이메일 · MCP · 워크플로우의 성공에는 `status` 가 없다 |
| `droppedContent` | MCP 응답에서 읽지 않은 content 의 종류와 개수(`{ image: 2 }`). 없으면 싣지 않는다([MCP 바인딩 「응답」](CLE-SOP-TOOL-SERVICE-MCP.md#응답)) |
| `childExecutionId` | 워크플로우 바인딩이 만든 자식 실행의 ID. 자식을 만들지 않았으면 싣지 않는다 |
| `durationMs` | 실행 층 호출에 걸린 시간 |

- 주 호출 전에 끝났거나 같은 실행 키의 성공 기록을 되돌려 준 실행기 호출에는 `main` 기록이 없다. 사전 조회나 상태 확인을 보냈으면 그 기록만 있다.

## 구현 위치

- `codebase/backend/src/modules/sop/tool/sop-tool.types.ts` (입력 `SopToolCall`, 결과 `SopToolResult`, 외부 호출 기록 `SopToolCallRecord`)

## Rationale

### 결과에는 계약 출력만 싣는다

결정일: 2026-12-03

- 바인딩 출력 매핑에 적은 필드만 옮긴다. 응답의 다른 필드가 LLM 입력과 추적에 들어갈 길이 없다.
- runner 가 보는 모양은 계약 출력 규격 하나다. 바인딩을 바꿔도 절차는 그대로다.
- 기각: 응답 본문을 통째로 돌려주고 runner 가 고르는 안. 계약 밖의 개인 정보가 체크포인트와 추적에 남는다.
