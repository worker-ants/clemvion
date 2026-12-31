---
id: "CLE-NODE-OUTPUT-WAITING"
title: "노드 출력 규약 — 입력 대기 상태의 출력"
type: "convention"
version: 1
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-OUTPUT-FLOW"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-OUTPUT", "CLE-NODE-OUTPUT-FLOW"]
area: "CLE-NODE"
content_hash: "20242f6b0199079626ec82c85f9d75bc6979e768165c5ad89129cc5a31476b45"
read_as: "approved_fallback"
task: "CLE-T-VY0N5B"
source_paths: []
mirror_sha256: "527a3f1833ed840af396647b6e93ea3d5e9bb3c04540aa971ca00ba5ae374e57"
etag: "sha256-55b63086ea44bce126d8e9724f54f454de0502a25fc6e64ed6f153b72554f961"
---
## 개요

이 문서는 [노드 출력 규약 — 포트 · 흐름 상태 · 에러](CLE-NODE-OUTPUT-FLOW.md) 의 하위 문서로 Principle 4 가운데 입력 대기에 관한 두 절을 다룬다. 4.2.1 은 재개에 쓰는 내부 필드의 보존 예외이고 4.3 은 노드별 입력 대기 출력 값이다.

## 4.2.1 보존 예외 — `_resumeCheckpoint` / `_retryState`

`_resumeState` 전체는 DB 에 저장할 때 AI 턴 처리(`AiTurnOrchestratorService`)가 반드시 지운다. 그 자격 증명 제외 부분집합인 `_resumeCheckpoint` 와 `_retryState` 는 지우지 않는다. 다음 노드에는 구조화 출력의 `output` 만 넘어가므로 세 필드 모두 다음 노드 입력에 들어가지 않는다.

| 필드 | 제거 정책 | 저장 위치 |
| --- | --- | --- |
| `_resumeState` | DB 저장 때 지운다. 자격 증명·원본 설정·턴 디버그를 담을 수 있다. | 한 턴을 처리하는 동안 메모리에만 있다. 다음 턴은 `_resumeCheckpoint` 에서 다시 만든다. |
| `_resumeCheckpoint` | 입력 대기에 들어갈 때와 매 턴 저장할 때 남긴다. | `NodeExecution.outputData._resumeCheckpoint`(DB JSONB) |
| `_retryState` | 재시도 가능 에러로 끝날 때 남긴다. `output.error.details.retryable === true` 일 때만 AI 에이전트(멀티턴)는 `buildMultiTurnFinalOutput`, SOP 에이전트는 `buildSopRetryState` 가 싣는다. 정보 추출기는 싣지 않는다. | `NodeExecution.outputData._retryState`(DB JSONB) |

`_retryState` 의 저장 위치는 원본 행 기준이다. 마지막 턴 재시도가 만드는 재진입 행의 `inputData._retryState` 는 보존 대상이 아니라 중복 배달을 막는 표시이고 `applyRetryLastTurn` 이 조건부 UPDATE 로 원자적으로 소비한다([실행 상태 머신과 대기·재개](../CLE-EXEC/CLE-EXEC-STATE.md)).

`_resumeCheckpoint` 는 서버 재시작 · 다른 인스턴스 재개에 쓴다. `_retryState` 와 부분집합 · 제외 정책이 같지만 아래 1번에서 더하는 필드가 없다. AI 에이전트의 앞 턴 표시물은 `allPresentations` 에 싣는다([멀티턴 표시물 모으기](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#멀티턴-표시물-모으기)). AI 에이전트와 정보 추출기의 턴별 LLM 호출 기록은 같은 출력의 `meta.turnDebug` 에서 읽는다([멀티턴 기록의 보관 범위](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#멀티턴-기록의-보관-범위)). 적용 노드 · 필드 합집합 · 스키마 버전 · 초기화(`RESUME_INCOMPATIBLE_STATE`) · 재구성(`buildRetryReentryState`) 규칙은 [입력 대기와 재개 상태](../CLE-EXEC/CLE-EXEC-STATE-RESUME.md)가 정한다.

`_retryState` 의 규칙은 다음과 같다.

1. AI 에이전트의 필드는 `_resumeState` 와 같은 형태(messages, turnCount, model, temperature, maxTokens, knowledgeBases, RAG, MCP, allPresentations, pendingFormToolCall?, 메모리 등)에 네 필드를 더한다. SOP 에이전트는 [재개 체크포인트](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#재개-체크포인트) 필드와 messages · turnCount 에 같은 네 필드를 더한다. 네 필드와 `approval` 을 뺀 값은 실패하기 전의 것이다.
   - `expiresAt`: ISO 8601. TTL 기본 60분.
   - `lastUserMessage?`: 실패한 턴의 사용자 메시지 원문. 자르지 않고 그대로 다시 보낸다. `messages` 에는 실패한 메시지가 없어 따로 둔다.
   - `lastUserMessageSource?`: `'ai_message'` 또는 `'form_submitted'`. 다시 보낼 메시지의 출처다.
   - `callDepth?`: 실패한 턴의 `recursionDepth`. 엔진이 저장할 때 싣고 재진입 상태에서는 뺀다. [호출 경로 확인](../CLE-EXEC/CLE-EXEC-STATE-RETRY.md#서브-워크플로우-안의-노드)에만 쓴다.
   - `approval?`: SOP 에이전트에만 있다. 승인 요청의 결정을 반영하던 턴이면 `lastUserMessage` 대신 `{ approvalRequestId }` 를 싣는다([SOP 승인 요청 「LLM 에러」](../CLE-SOP/CLE-SOP-APPROVAL.md#llm-에러)).
2. 자격 증명은 `_resumeState` 와 같은 방식으로 뺀다. `buildRetryState`·`buildResumeState`·`buildSopRetryState` 가 옮길 키를 나열하는 allow-list 방식이다.
3. 표현식 해석기와 자동완성에 노출하지 않는다.
4. `lastUserMessage` 와 `approval` 이 모두 없으면(옛 페이로드) 다시 보내지 않고 대기 루프에 들어간다.
5. 소비: WebSocket 명령 `execution.retry_last_turn`([WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md))이 한 번만 소비한다. 순서와 거절 조건은 [보존 예외 `_retryState`](../CLE-EXEC/CLE-EXEC-STATE-RETRY.md#보존-예외-_retrystate)가 정한다.

## 4.3 입력 대기 상태의 출력 값 (노드별)

`output` 에는 이 실행 시점에 계산한 런타임 값만 둔다. 리터럴 설정 필드는 다시 싣지 않는다([Principle 1.1](CLE-NODE-OUTPUT.md#principle-11-설정과-출력-값은-겹치지-않는다)).

| 노드 | 입력 대기 `output` | 런타임 필드 설명 |
| --- | --- | --- |
| `form` | `{}` | 폼을 그리는 데 계산할 값이 없다. fields, title, submitLabel 은 모두 `config` 에서 읽는다. |
| `carousel`(정적 모드) | `{}` | `items` 가 리터럴 설정이다. 다음 노드는 `config.items` 를 읽는다. |
| `carousel`(동적 모드) | `{ items }` | `source` 표현식을 해석하고 `titleField`·`descriptionField`·`imageField` 로 매핑해 실행 중에 만든 배열. `config.items` 와 별개다. |
| `table` | `{ rows, totalRows, columns? }` | `rows` 는 정적 모드면 `columns[*].field` 기준으로 걸러 낸 행, 동적 모드면 `dataSource` 항목마다 평가한 행이다. `totalRows` 는 출력 크기 한도를 적용하기 전 데이터셋 크기(pageSize·정렬 적용 후)다. `columns` 는 동적 모드에서 `label` 표현식을 평가한 컬럼이다. 기준은 [Table 노드](../CLE-NODE-PRES/CLE-NODE-TABLE.md)다. |
| `chart` | `{ data }` | 입력을 xAxis 기준으로 실행 중에 집계한 `{ x, y?, series? }[]`. `groupBy` 를 쓰는 bar·line·area 는 X 값과 시리즈를 함께 기준으로 집계한다. `series` 는 포인트마다 붙는 시리즈 이름 문자열이고 `groupBy` 를 쓸 때만 있다. chartType, title, colors 는 `config` 에 있다. 기준은 [Chart 노드](../CLE-NODE-PRES/CLE-NODE-CHART.md#출력-구조)다. |
| `template` | `{ rendered }` | 템플릿 문자열을 엔진의 표현식 해석기로 평가한 결과. `content`, `format` 은 `config` 에 있다. |
| `ai_agent`(멀티턴) | `{ result: { messages, message, turnCount }, interaction? }` | 도메인 결과는 `output.result.*` 아래에 모은다. `messages` 는 대화 누적, `turnCount` 는 지금까지 진행한 턴 수다. `maxTurns` 는 설정 전용이라 싣지 않는다. 진행률은 화면이 `config.maxTurns` 를 직접 읽는다. `interaction` 은 `render_form` 대기에만 있다([4.4](CLE-NODE-OUTPUT-FLOW.md#44-재개-출력의-출력-값)). |
| `information_extractor`(멀티턴) | `{ result: { messages, message, turnCount }, partial? }` | 위와 같고 부분 수집한 추출 필드가 있으면 `output.partial.*` 에 둔다. |
| `sop_agent` | `{ result: { sessionId, messages, message, turnCount, cases, principal, … } }` | 위와 같고, 요청 건 목록 `cases` 와 검증된 고객 `principal` 을 더한다. 기준은 [SOP 에이전트 노드 — 출력](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md)이다. 확인 카드가 있으면 `meta.interactionType` 은 `sop_confirmation`(`ai_conversation` 의 하위 표면)이다. 핸들러는 카드 · 선택지를 `_resumeState` 에 싣는다. 엔진이 대기를 저장 · 발행할 때 `nodeOutput.conversationConfig` 의 `pendingConfirmations` · `pendingChoices` 로 얹는다. `conversationConfig` 는 다섯 필드(`config` · `output` · `meta` · `port` · `status`) 밖의 wire 전용 키다. |

## 구현 위치

- `codebase/backend/src/nodes/ai/ai-agent/ai-turn-executor.ts` (AI 에이전트의 `_retryState`)
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-retry.ts` (`buildSopRetryState`)
- `codebase/backend/src/modules/execution-engine/ai-turn-orchestrator.service.ts` (AI 턴 처리와 재개 상태 저장)
- `codebase/backend/src/modules/execution-engine/retry-turn.service.ts` (마지막 턴 재시도)

## Rationale

`_resumeState` · `_retryState` 에서 자격 증명을 빼는 방식과 그 이유는 부모 문서의 [`_resumeState` · `_retryState` 의 자격 증명 제외 방식](CLE-NODE-OUTPUT-FLOW.md#_resumestate--_retrystate-의-자격-증명-제외-방식)에 있다.

### 다시 보낼 메시지는 자르지 않는다

결정일: 2026-12-27

`lastUserMessage` 를 500자에서 잘라 저장해서 재시도한 턴이 뒷부분 없는 글을 읽었다. 폼 제출은 JSON 이라 자르면 읽지 못했다. 원문을 덜 저장하려는 규칙이었지만 같은 `_retryState` 의 `messages` 에 앞 턴의 원문이 같은 기간 남는다. 10,000자 제한은 대기 중에 받는 채팅 입력에만, 폼 제출의 10KB 제한은 LLM 에 넣을 때만 적용한다. 대화 스레드에서 읽는 방법은 `excludeFromConversationThread` 를 켠 노드에 쓸 수 없다.
