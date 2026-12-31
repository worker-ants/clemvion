---
id: "CLE-EXEC-STATE-RESUME"
title: "실행 상태 머신과 대기·재개 — 입력 대기와 재개 상태"
type: "design"
version: 14
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC-STATE"
ancestors: ["CLE-VISION", "CLE-EXEC", "CLE-EXEC-STATE"]
area: "CLE-EXEC"
content_hash: "67f2c90a18526d050865c6c22a9347d9434e8818c24f12080be324762461214c"
read_as: "approved_fallback"
task: "CLE-T-8MR72P"
source_paths: []
mirror_sha256: "e5f30a2cde15e14708c47a04c76be3482c0011bf277b4b037a3ce52973d7fbdb"
etag: "sha256-907c20849510739d6a455a967504dc9cd6e8dd6d88984f599d2aea8cfd44db30"
---
## 개요

이 문서는 [실행 상태 머신과 대기·재개](CLE-EXEC-STATE.md) 의 하위 문서로 입력 대기와 재개의 출력 흐름, 대기 진입 직전 읽기 창의 정규화, 멀티턴 AI 노드의 재개 상태(`_resumeState`)와 DB 에 남기는 보존 예외 `_resumeCheckpoint` 를 정한다. 재개 상태에 싣는 MCP 서버의 표현식 여부는 [MCP 서버 표현식 여부 보존](CLE-EXEC-STATE-MCPEXPR.md) 이, `_retryState` 와 마지막 턴 재시도는 [마지막 턴 재시도](CLE-EXEC-STATE-RETRY.md) 가 정한다. rehydration 절차는 [장애 복구와 안전 종료](CLE-EXEC-RECOVERY.md) 에 있다.

## 대기 진입 직전의 읽기 창 정규화

`executeNode` 의 입력 대기 분기는 핸들러 출력(`NodeHandlerOutput.status='waiting_for_input'`)을 `NodeExecution.outputData` 에 **먼저** 저장한다. 이때 `NodeExecution.status` 컬럼은 `running` 그대로다. 바로 뒤에 `waitForButtonInteraction`·`waitForFormSubmission`·`waitForAiConversation` 이 상태를 원자 전이한다.

두 저장 사이에 스냅샷을 조회하면 같은 행이 `status='running'` 인데 `outputData.status='waiting_for_input'` 인 행 내부 불일치로 보인다. 실행 ↔ 노드 실행 원자성([원자성 보장](CLE-EXEC-STATE.md#원자성-보장))은 이 창을 막지 못한다. `findById` 의 REPEATABLE READ 트랜잭션도 두 조회에 걸친 불일치만 막고 같은 행 안의 컬럼과 출력 사이 불일치는 잡지 못한다.

이 창은 두 층에서 막는다.

1. **백엔드 읽기 정규화** (`ExecutionsService.findById` 의 `reconcilePreParkWaitingStatus`): 스냅샷 응답 직전에 `status` 가 `running`·`pending` 이면서 `outputData.status==='waiting_for_input'` 인 행(아래 AI 대화 재개 스냅샷 포함)은 응답 상태를 `waiting_for_input` 으로 올린다. DB 쓰기와 엔진 원자성은 바꾸지 않는다. 모든 스냅샷 소비자(웹 앱, 웹채팅, External Interaction API)에 똑같이 적용된다.
2. **프론트엔드 이중 방어** (`codebase/frontend/src/lib/websocket/apply-execution-snapshot.ts` 의 `isNodeWaitingForInput`): WebSocket `execution.snapshot` 이벤트, read replica, 옛 응답 모양처럼 백엔드 정규화가 닿지 않는 경로에서도 불일치를 잡는다. `ne.status` 하나만 믿지 않고 `running`·`pending` 행에 한해 `ne.outputData.status==='waiting_for_input'`(아래 AI 대화 재개 스냅샷 포함)도 본다. 종결 행은 제외한다.

**AI 대화 재개 턴**: AI 대화 재개 턴의 창도 같은 두 층에서 막는다. 멀티턴 AI 노드(AI 에이전트, 정보 추출기, SOP 에이전트)는 재개 턴에서 LLM 을 부르기 전에 재개 스냅샷(`outputData.status==='resumed'`, `outputData.meta.interactionType==='ai_conversation'`)을 저장한다([AI 에이전트 노드 출력과 디버그](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT.md) 의 재개 절). 재개 claim 이 행을 `running` 으로 바꾼 뒤라 LLM 응답이 올 때까지 행 상태는 `running` 이다. 두 층은 `running`·`pending` 행의 출력이 이 재개 스냅샷이어도 대기로 본다. 그래서 실행 상세 화면은 LLM 호출 동안에도 대기 화면을 유지한다. form · buttons 의 `resumed` 는 그 노드의 마지막 출력이라 대기로 보지 않는다. 둘은 `meta.interactionType` 으로 가른다. SOP 에이전트 노드는 확인 카드 대기(`sop_confirmation`)에서 재개할 때도 재개 스냅샷의 `meta.interactionType` 을 `ai_conversation` 으로 둔다. 그래서 두 판정의 조건은 바뀌지 않는다.

두 층의 판정 조건(노드 상태, 출력 상태와 재개 스냅샷의 `meta.interactionType`, 종결 제외)은 일부러 똑같이 둔다. 한쪽만 바꾸면 불일치 창이 다시 열리므로 `reconcilePreParkWaitingStatus` 와 `isNodeWaitingForInput` 은 반드시 함께 바꾼다.

## 입력 대기와 재개의 출력 흐름

```mermaid
stateDiagram-v2
  [*] --> waiting: 입력 대기 노드 도달
  waiting --> resumed: 사용자 입력 수신
  resumed --> ended: 멀티턴 종료 조건 도달
  resumed --> [*]: 단발 대기 노드
  ended --> [*]
  note right of waiting
    status waiting_for_input
    output 에는 런타임 계산 값만
  end note
  note right of resumed
    status resumed
    대기 시점 필드와 interaction
  end note
  note right of ended
    status ended, port 는 종료 사유
    output 은 result 또는 error
  end note
```

- **입력 대기**: `status: "waiting_for_input"`. `output` 에는 런타임에 계산한 값만 둔다.
- **첫 턴의 입력이 함께 온 대기**: 핸들러가 재개 상태에 첫 턴의 입력을 함께 돌려주면 엔진은 `waiting_for_input` 으로 전이하지 않는다. 대화 스레드 · 사용자 변수 · 호출 체인을 저장한 뒤 재개 턴 경로로 그 턴을 돌린다. Background 본문에서는 돌리지 않는다. 실행은 `running` 그대로고 크래시 재구동도 재개 턴과 같다. [고객 메시지 이어받기](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#첫-턴)가 쓴다.
- **재개 출력**: `status: "resumed"`. `output` 은 대기 시점의 런타임 필드를 그대로 두고 `interaction: { type, data, receivedAt }` 를 더한다. `type` 은 `form_submitted`·`button_click`·`button_continue`·`message_received`·`approval_decided` 중 하나다. `approval_decided` 는 SOP 승인 요청의 결정이나 시한 만료이고 사용자 메시지로 기록하지 않는다([SOP 승인 요청 「결정 턴」](../CLE-SOP/CLE-SOP-APPROVAL.md#결정-턴)). 타입별 `data` 모양과 적용 노드는 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 의 `interaction.data` 규격이 정한다. AI 대화 노드의 재개 출력이 다른 점(사용자 메시지를 `output.result.messages` 에 더하고 `meta.interactionType` 을 고정한다)은 [노드 출력 규약 4.1](../CLE-NODE/CLE-NODE-OUTPUT.md#41-상태-전이) 에 있다.
- **대화 종료**: 멀티턴 LLM 이 종료 조건에 닿으면 `status: "ended"` 와 종료 사유에 따른 `port`, `output: { result }` 또는 `output: { error }` 를 낸다.
- **단일 턴 AI 에이전트 종료**: 입력 대기 없이 한 번에 끝나는 단일 턴 AI 에이전트도 `status: "ended"` 를 낸다. `port` 는 정상 완료면 `out`, 조건 분기면 그 조건의 포트, LLM 호출 실패 · 도구 정의 크기 예산 초과면 `error` 다([AI 에이전트 노드 출력과 디버그](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT.md)).

Presentation 노드의 재개 출력도 `status: 'resumed'` 를 쓴다. 사용자가 무엇을 했는지는 `interaction.type` 으로만 나타낸다.

Presentation 노드의 `interaction` 과 멀티턴 AI 노드의 `message_received` 는 모두 [대화 스레드](../CLE-IX/CLE-IX-THREAD.md) 에 자동으로 쌓인다. 뒤의 AI 에이전트가 이를 자동으로 주입받을 수 있다. 쌓는 시점은 `nodeOutputCache` 갱신과 같은 트랜잭션이다.

## 재개 상태 `_resumeState`

- 멀티턴 AI 노드(AI 에이전트, 정보 추출기, SOP 에이전트) 핸들러가 다음 턴을 처리하려고 들고 있는 내부 상태다. 노드 출력 다섯 필드 밖의 최상위 필드로 허용된 예외다.
- 엔진은 `_resumeState` 를 읽어 다음 턴을 다시 만든다.
- 표현식 resolver 는 이 필드를 노출하지 않는다.
- `NodeExecution.outputData` 에 저장할 때 AI 턴 처리(`AiTurnOrchestratorService`)가 `_resumeState` 를 지운다. 턴마다 저장하는 대기 출력과 최종 출력이 모두 그렇다. 다음 노드에는 구조화 출력의 `output` 만 넘어가므로 이 필드는 다음 노드 입력에도 들어가지 않는다.

## 보존 예외 `_resumeCheckpoint`

`_resumeCheckpoint` 는 서버가 다시 시작된 뒤나 다른 인스턴스에서 멀티턴 대화를 이어 가려고 DB 에 남기는 재개 상태의 일부다.

- **적용 범위**: `ai_agent` · `information_extractor` · `sop_agent` 의 멀티턴(`ai_conversation`). 저장 허용 목록은 세 핸들러 런타임 상태의 합집합이다. `ai_agent` 는 messages·turnCount·토큰·도구 호출 수·RAG·MCP·`pendingFormToolCall`·`allPresentations`([표시물](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#멀티턴-표시물-모으기))를, `information_extractor` 는 여기서 표시물을 빼고 `partialResult`·`collectionRetryCount`를 더한다. `sop_agent` 는 `sopStateVersion`·`state`(runner 상태)·`sessionId`·`tokens`·`turnDebugHistory` 를 싣는다([SOP 에이전트 노드 — 재개 체크포인트](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#재개-체크포인트)). 고객 메시지를 이어받은 노드는 `carriedOver`·`carriedMessage` 도 싣는다. 설정 필드는 노드마다 다르고 재구성 때 공통 함수 `resolveRetryNodeConfig` 가 `node.config` 에서 다시 만든다. `buildRetryReentryState` 는 세 모양의 합집합을 채우고 각 핸들러의 `processMultiTurnMessage` 가 자기 필드만 읽는다. 그 밖의 `ai_conversation` 핸들러는 고유 런타임 상태가 허용 목록에 없어 체크포인트를 남기지 않는다. 이런 노드는 재시작 뒤 재개하면 `RESUME_INCOMPATIBLE_STATE` 로 정리된다.
- **턴별 LLM 호출 기록**: `ai_agent` · `information_extractor` 의 `turnDebugHistory` 는 체크포인트에 싣지 않는다. 체크포인트를 꺼낸 같은 출력의 `meta.turnDebug` 를 `_resumeState` 에 넣는다. 마지막 턴 재시도는 실패한 행의 출력에서 읽고 `turnCount` 뒤의 턴은 뺀다. 옛 행처럼 배열이 없으면 빈 기록으로 시작한다([보관 범위](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#멀티턴-기록의-보관-범위)).
- **SOP 상태 버전**: `sopStateVersion` 은 runner 상태 형식의 버전이고 아래 `CHECKPOINT_SCHEMA_VERSION` 과 따로 센다. 모르는 값이면 체크포인트를 읽을 수 없는 재개로 보고 다른 노드와 같이 엔진의 재개 정리를 따른다(`RESUME_INCOMPATIBLE_STATE`, 실행 `cancelled` · 노드 실행 `failed`. [실행 상태 머신 Rationale](CLE-EXEC-STATE.md#rehydration-실패의-종결-상태를-실행-cancelled-노드-실행-failed-로-나눈다)). 노드 `error` 포트로는 가지 않는다. 절차집 본문 · 연결 맵 · principal 은 싣지 않고 재개할 때 승인 버전 · `node.config` · 실행 입력에서 다시 구한다.
- **저장 시점**: 입력 대기에 들어갈 때(`emitAiWaitingForInput`)와 턴마다(`handleAiMessageTurn`) 엔진이 `_resumeState` 의 자격 증명을 뺀 부분집합을 `_resumeCheckpoint` 로 옮겨 `NodeExecution.outputData._resumeCheckpoint` 에 저장한다. 재개 턴에는 LLM 을 부르기 전에 저장하는 재개 스냅샷에도 직전 대기와 같은 재개 상태로 만든 체크포인트를 싣는다. LLM 호출 중 서버가 재시작해도 체크포인트가 남는다.
- **저장 예외**: 저장할 때 `_resumeState` 만 지우고 `_resumeCheckpoint` 는 남긴다. 다음 노드 입력에는 둘 다 들어가지 않는다.
- **모양**: `_retryState` 와 같은 부분집합이다. 다만 `expiresAt`(TTL)과 `lastUserMessage` 가 없다. 재개할 때 도착한 사용자 메시지를 그대로 첫 턴으로 처리한다.
- **자격 증명 제외**: 자격 증명과 컨텍스트 결속 필드는 싣지 않는다. `buildRetryState`·`buildResumeState` 가 옮길 키를 하나씩 열거하는 허용 목록 방식이다.
- **두 재유도 경로**: 재개할 때 **조작 필드**(`llmConfigId`·`maxTurns`·`conditions`·메모리 설정 등)는 `node.config` 를 다시 평가해 만들고 기본값은 노드의 첫 턴과 같다. **식별 필드**는 호출하는 쪽 컨텍스트에서 다시 만든다. `workflowId` 는 `execution.workflowId`, `nodeId` 는 재개할 노드 행의 `node.id`, 재개 대상 `nodeExecutionId` 는 대기·재시도 노드 실행 행의 PK(`buildRetryReentryState` 옵션), `workspaceId` 는 실행 컨텍스트에서 가져온다. dry-run 여부 `dryRun` 은 실행 컨텍스트의 `variables.__dryRun` 에서 가져온다. `workflowId` 는 실행의 루트 워크플로우라서 서브 워크플로우 안의 노드에서는 그 노드가 속한 워크플로우와 다르다. 노드가 속한 워크플로우가 필요하면 `nodeId` 로 찾는다.
- **MCP 서버의 표현식 여부**: `_resumeState` · `_resumeCheckpoint` · `_retryState` 는 서버 목록(`mcpServers`)과 표현식 여부 배열 `mcpServerFromExpression` 을 함께 싣는다. 저장 · 판정 규칙, 배열이 없는 옛 체크포인트와 서버 목록이 통째로 없는 체크포인트의 처리는 [MCP 서버 표현식 여부 보존](CLE-EXEC-STATE-MCPEXPR.md) 이 정한다.
- **메모리 상태**: 메모리 범위 키(`memoryScopeKey`) · 추출 기준점(`memoryState`) · 대화 맥락 주입 기록(`contextInjection`)은 다시 만들 수 없어 함께 싣는다([멀티턴 대화의 메모리 설정](../CLE-AI/CLE-AI-MEMORY.md#멀티턴-대화의-메모리-설정)).
- **스키마 버전**: 체크포인트는 정수 `CHECKPOINT_SCHEMA_VERSION` 을 함께 싣는다. 재개할 때 버전이 없거나(기능 배포 전 행) 현재 코드 버전 이하이면 빠진 필드를 기본값으로 채워 다시 만든다. 현재 코드 버전보다 크면(롤링 배포 중 옛 인스턴스가 새 형식을 받음) 안전하게 만들 수 없으므로 `RESUME_INCOMPATIBLE_STATE` 로 정리한다. MCP 서버의 `mcpServerFromExpression` 처럼 값이 없을 때의 뜻이 정해진 필드는 버전을 올리지 않고 더한다([Rationale](CLE-EXEC-STATE-MCPEXPR.md#mcp-서버-항목에-표현식-여부를-저장하고-스키마-버전을-올리지-않는다), [Rationale](CLE-EXEC-STATE-MCPEXPR.md#표현식-여부를-서버-항목-밖-배열로-옮긴다)).
- **소비**: rehydration 이 `outputData._resumeCheckpoint` 를 읽고 버전을 검사한 뒤 `buildRetryReentryState`(`_retryState` 와 공유)로 `_resumeState` 를 다시 만든다. 핵심 필드가 빠졌으면 기본값으로 채운다. `driveResumeAwaited`·`driveResumeFrame` 이 도착한 재개 페이로드를 `dispatchResumeTurn` 을 거쳐 `handleAiResumeTurn` → `processAiResumeTurn`(한 턴 처리기)에 넘긴다. 체크포인트가 없거나(기능 배포 전 행) 손상됐거나 미래 버전이면 `RESUME_INCOMPATIBLE_STATE` 로 정리한다. 이 정리는 사용자 입력이 도착한 재개(case A)에 적용한다. 크래시 재구동(case B)의 결손 처리는 [크래시 재구동에서 처리 중이던 턴을 다시 돌린다](#크래시-재구동에서-처리-중이던-턴을-다시-돌린다) 를 따른다.
- **재개 payload 기준**: 재개 큐 `'continue'` 메시지 payload 의 표시 값(폼 제출이면 `{ type: 'form_submitted', formData }`)과 `processAiResumeTurn` 이 이 값으로 나누는 분기는 [Presentation 노드 공통](../CLE-NODE-PRES/CLE-NODE-PRES-COMMON.md#폼-제출-wire-format) 이 기준이다.

```mermaid
sequenceDiagram
  participant Q as 재개 큐 워커
  participant E as 엔진
  participant DB as NodeExecution.outputData
  participant H as 멀티턴 핸들러
  Q->>E: 재개 명령 도착
  E->>DB: _resumeCheckpoint 읽기
  E->>E: 버전 검사
  E->>E: buildRetryReentryState 로 _resumeState 재구성
  E->>H: dispatchResumeTurn → processAiResumeTurn
  H-->>E: 턴 결과
  E->>DB: 새 _resumeCheckpoint 저장 또는 종료
```

### 식별 필드 불변식

**사용량 귀속 불변식**: 재개·재시도 턴의 provider 도구 `logUsage` 귀속(`IntegrationUsageLog.node_execution_id`)은 위 식별 필드 `nodeExecutionId`·`workflowId` 가 `buildRetryReentryState` 재구성 결과에 다시 들어가야 성립한다. 두 필드는 자격 증명 제외 허용 목록(`CREDENTIAL_CONTEXT_FIELDS`)에 따라 체크포인트에서 빠진다. 재구성 때 호출 쪽 컨텍스트에서 다시 넣지 않으면 provider 도구의 사용 로그 조건(`ctx.nodeExecutionId && ctx.workflowId`)이 거짓이 돼 재개·재시도 턴의 통합 사용 로그가 조용히 빠진다.

소비하는 곳은 노드 유형마다 다르다. `ai_agent` 의 provider 도구 `IntegrationUsageLog` 는 조건부라 필드가 없으면 로그가 빠진다. 두 노드의 LLM 호출이 남기는 `llm_usage_log`(`LlmUsageLogService.record`, `?? null`)는 조건이 없어 필드가 없거나 틀리면 로그가 빠지지 않고 귀속이 오염된다. provider 도구가 없는 `information_extractor` 재개가 이 경우다. 현재 이 불변식은 회귀 테스트로만 강제되므로 `CREDENTIAL_CONTEXT_FIELDS`·`resumeStateSchema` 를 고칠 때 반드시 지킨다. 사용량 기록 구조는 [LLM 사용량 기록](../CLE-AI/CLE-AI-USAGE.md) 과 [통합 노드 공통](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md) 에 있다.

**dry-run 여부**: 재개·재시도 턴의 도구 프로바이더는 재구성 결과의 `dryRun` 을 `ProviderExecCtx.dryRun` 으로 받아 부수효과 도구를 모의 응답으로 대신한다([재실행 — dry-run 의 AI 에이전트 도구](CLE-EXEC-RERUN-AGENT.md)). `dryRun` 도 `CREDENTIAL_CONTEXT_FIELDS` 에 있어 체크포인트에서 빠진다. 재구성 때 다시 넣지 않으면 dry-run 재실행의 재개·재시도 턴이 부수효과 도구를 실제로 부른다.

**개인 통합 판정의 식별 필드**: 재개·재시도 턴의 도구 프로바이더는 재구성 결과의 `nodeId` 를 개인 통합 조회에 넘긴다. `nodeId` 도 `CREDENTIAL_CONTEXT_FIELDS` 에 있어 체크포인트에서 빠지므로 위 귀속 불변식처럼 재구성 때 다시 넣어야 한다. 이 값이 빠지면 통합 서비스가 워크플로우 작성자를 구하지 못해 개인 통합을 쓰는 서버가 모두 거절된다. 남의 개인 통합이 쓰이지는 않지만 워크플로우 작성자 자신의 개인 통합도 쓰지 못한다.

### 크래시 재구동에서 처리 중이던 턴을 다시 돌린다

재개 턴의 LLM 호출 중 서버가 죽어 [크래시 재구동](CLE-EXEC-RECOVERY-REDRIVE.md#경계와-마감)(case B)이 멀티턴 AI 노드를 새 행으로 다시 실행할 때의 규칙이다.

- **대상**: 옛 행 출력이 AI 대화 재개 스냅샷(출력 상태 `resumed`, `meta.interactionType` 이 `ai_conversation`)인 경우다. 스냅샷은 LLM 을 부르기 전에 저장되므로 체크포인트와 재개 입력(`output.interaction`)이 함께 남는다.
- **대상 고르기**: 실행 아래 `running` 행([Background 본문의 행](CLE-EXEC-RECOVERY-RESTORE.md#background-본문의-행) 제외) 가운데 AI 대화 재개 스냅샷이 하나일 때만 다시 돌린다. 여럿이거나 그 밖의 `running` 행이 호출 체인(`resume_call_stack` 의 호출 노드)과 맞지 않으면 처음부터 다시 실행한다.
- **재구성**: 옛 행의 `_resumeCheckpoint` 를 case A 와 같은 방법(위 스키마 버전 · 소비 항목)으로 버전 검사한 뒤 `buildRetryReentryState` 로 새 행의 `_resumeState` 를 만든다. 식별 필드 `nodeExecutionId` 는 새 행의 PK 다. case B 진입 때의 옛 행 마감(`failOrphanRunningNodeExecutions`)은 상태 · 에러 · 종료 시각만 쓰고 출력을 지우지 않으므로 마감 뒤에도 스냅샷을 읽을 수 있다.
- **턴 다시 돌리기**: 스냅샷의 재개 입력을 `processAiResumeTurn` 에 넘긴다. 새 사용자 메시지를 기다리지 않는다. 새 행의 출력은 턴 이전 대기 출력으로 되돌려 둔다(그 턴의 재개가 더한 사용자 메시지와 `output.interaction` 을 뺀다). 그래서 그 메시지가 대화에 두 번 들어가지 않는다.
- **SOP 에이전트 노드**: 다시 돌린 턴의 입력은 `output.interaction` 의 메시지 · 선택 응답 · 카드 응답 `formData` 를 보통 턴과 같은 규칙으로 runner 입력으로 바꿔 만든다([SOP 턴 처리 — 크래시 재구동](../CLE-SOP/CLE-SOP-TURN-RESIL.md#크래시-재구동)). `approval_decided` 면 `approvalRequestId` 로 승인 요청을 다시 읽어 만든다. 생성 · 수정 호출은 크래시 전과 같은 실행 키를 쓴다. 이미 나간 호출을 도구 실행기가 다시 보내지 않는다([한도 · 체크포인트 · 모듈 경계](../CLE-SOP/CLE-SOP-TURN-RESIL.md#실행-키)).
- **서브 워크플로우 안의 노드**: 호출 체인이 있으면 옛 행만 마감하고 호출 노드(Workflow 노드) 행은 park 중처럼 `running` 으로 둔다. 새 행은 옛 행과 같은 부모 아래에 만들고 case A 의 프레임 재진입으로 합류한다.
- **되돌아가기**: 스냅샷이나 체크포인트가 없거나 손상됐거나 미래 버전이면 case A 와 달리 `RESUME_INCOMPATIBLE_STATE` 로 끝내지 않고 그 노드를 처음부터 다시 실행한다. 재구동의 기존 동작이다.
- **다시 크래시할 때**: 옛 행 마감과 새 행 생성은 한 트랜잭션이 아니다. 옛 행을 마감한 뒤 새 행에 재개 스냅샷이 다시 저장되기 전에 서버가 다시 죽으면 다음 재구동은 다시 돌릴 스냅샷을 찾지 못한다. 새 행이 `running` 이고 출력이 없거나 턴 이전 대기 출력뿐인 경우다. 그때는 위 되돌아가기처럼 그 노드를 처음부터 다시 실행한다. 데이터는 깨지지 않고 그 턴의 재료만 잃는다.
- 근거와 기각안은 [재개 턴 중 크래시한 멀티턴 AI 노드는 그 턴을 다시 돌린다](CLE-EXEC-RECOVERY-REDRIVE.md#재개-턴-중-크래시한-멀티턴-ai-노드는-그-턴을-다시-돌린다) 에 있다. 대상 고르기 · 출력 되돌림 · 서브 워크플로우 규칙의 근거는 [Rationale](#크래시-재구동-재생은-대상을-하나로-좁히고-턴-이전-출력에서-다시-시작한다) 에 있다.

## 구현 위치

- `codebase/backend/src/modules/execution-engine/utils/resume-state.schema.ts` (`resumeStateSchema` · `resumeCheckpointSchema`)
- `codebase/backend/src/modules/execution-engine/ai-turn-orchestrator.service.ts`
- `codebase/backend/src/modules/execution-engine/execution-engine.service.ts` (`findCrashedAiTurn` · `replayCrashedAiTurn`, case B 진입 `redriveStuckExecution`)
- `codebase/backend/src/modules/execution-engine/ai-conversation-helpers.ts` (`readCrashedAiTurn`)
- `codebase/backend/src/shared/execution-resume/park-release-signal.ts` (park 해제 신호 `ParkReleaseSignal`)
- `codebase/backend/src/shared/execution-resume/process-turn-result.ts` (턴 처리 결과 `ProcessTurnResult` · `PARK_RELEASED`)
- `codebase/backend/src/shared/execution-resume/resume-call-stack.types.ts` (중첩 재개 호출 스택 `ResumeCallStack` · `CALL_STACK_SCHEMA_VERSION`)
- `codebase/backend/src/modules/executions/executions.service.ts` (`findById`, `reconcilePreParkWaitingStatus`)
- `codebase/frontend/src/lib/websocket/apply-execution-snapshot.ts` (`isNodeWaitingForInput`)

## Rationale

### 대기 진입 직전 읽기 창은 읽기 쪽에서 정규화한다

입력 대기 노드(Carousel·Form·AI)는 핸들러 출력을 먼저 저장하고 노드 실행 상태 컬럼은 바로 뒤 대기 함수의 원자 트랜잭션에서 바꾼다. 프론트엔드 `applyExecutionSnapshot` 은 `ne.status` 하나를 대기 판정의 기준으로 믿었다. 그래서 불일치 스냅샷이 오면 대기 화면이 채워지지 않거나, 먼저 도착한 `waiting_for_input` 이벤트가 만든 대기 상태를 재개로 오해해 지웠다. 그 결과 Carousel 버튼이 콜백 없이 비활성으로 멈췄다.

- **쓰기 쪽 전이를 앞당기지 않는다**: 출력을 저장하는 순간 노드 실행 상태를 `waiting_for_input` 으로 올리면 짝 실행 상태 전이는 아직 대기 함수에서 일어난다. 그 사이 서버가 죽으면 실행은 `running`, 노드 실행은 `waiting_for_input` 인 불일치가 저장돼 원자성 보장이 깨진다. 그래서 쓰기 경로와 엔진 원자성은 그대로 두고 읽기 경로에서 출력 상태를 올린다.
- **백엔드 정규화를 1차로 둔다**: 스냅샷이 다시 실행 `running`·노드 실행 `waiting_for_input` 형태가 되므로 프론트엔드의 검증된 조정 경로가 그대로 동작한다.
- **프론트엔드 판정을 2차로 둔다**: 백엔드 정규화가 닿지 않는 경로를 위해 한 층에만 기대는 단일 실패 지점을 없앤다.

읽기 창 자체를 없애는 일(출력 저장과 상태 전이를 한 트랜잭션으로 묶기)은 별도 작업으로 남긴다.

### AI 대화 재개 스냅샷도 대기로 정규화한다

결정일: 2026-11-12

AI 대화 경로가 재개 스냅샷을 노드 실행 행에 저장하게 됐다([AI 에이전트 노드 출력과 디버그](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT.md) Rationale 의 2026-11-12 항목). 그 전에는 재개 턴의 LLM 호출 동안 행에 직전 대기 출력(`outputData.status==='waiting_for_input'`)이 남아 있어 두 판정이 이 행을 대기로 봤다. 저장 뒤에는 출력 상태가 `resumed` 다. 판정을 그대로 두면 실행 상세의 2초 폴링이 대기가 끝났다고 보고 대화 화면을 비운다.

- **두 판정을 함께 넓힌다(사람 결정)**: 백엔드 `reconcilePreParkWaitingStatus` 와 프런트 `isNodeWaitingForInput` 이 `running`·`pending` 행의 AI 대화 재개 스냅샷도 대기로 본다.
- **`meta.interactionType` 으로 가른다**: form · buttons 의 `resumed` 는 그 노드의 마지막 출력이다. 이를 대기로 보면 끝난 노드가 계속 대기로 보인다. AI 재개 스냅샷은 `meta.interactionType` 을 늘 `ai_conversation` 으로 두므로 이 값으로 가를 수 있다.
- **쓰기 쪽 전이는 여기서도 앞당기지 않는다**: 재개 턴 동안 노드 실행 행의 상태 컬럼은 `running` 이고 이번 변경은 출력 컬럼만 저장한다. 상태 컬럼을 `waiting_for_input` 으로 되돌리면 실행 상태 `running` 과 짝이 어긋나는 행이 저장된다. 그래서 [대기 진입 직전 읽기 창은 읽기 쪽에서 정규화한다](#대기-진입-직전-읽기-창은-읽기-쪽에서-정규화한다) 항목의 원칙대로 읽기 쪽 판정만 넓혔다.
- **기각한 대안**: 메모리 캐시에만 싣는 안은 화면 회귀가 없지만 실행 내역 어디에서도 스냅샷이 보이지 않는다. 저장만 하고 판정을 그대로 두는 안은 채팅 턴마다 대화 화면이 깜빡인다. 둘 다 사람 결정으로 택하지 않았다.

### `_resumeCheckpoint` 를 남긴다 (옛 메모리 전용 결정 번복)

도입 초기에는 `_resumeState` 가 원본 설정·턴 디버그·모델 상태 같은 잠재 자격 증명을 담을 수 있다는 우려로 DB 에 남기지 않고 메모리에만 두었다. 그러자 배포·오토스케일·크래시로 인스턴스가 다시 시작되면 진행 중인 멀티턴 대화를 영원히 이어 갈 수 없었다(`RESUME_INCOMPATIBLE_STATE`). 텔레그램처럼 오래 이어지는 채널에서는 대화 중 백엔드가 한 번 배포되면 그 대화가 끝나 버렸다.

자격 증명을 뺀 부분집합 `_resumeCheckpoint` 를 평문으로 남기는 안을 골랐다.

- **암호화(`ENCRYPTION_KEY` 기반 시크릿 저장소) 기각**: 대화 메시지는 이미 `output.result.messages` 로 평문 저장되고 있어 암호화가 더 지켜 주는 것이 적다. `_resumeState` 는 원시 시크릿을 담지 않고 `llmConfigId` 같은 참조 ID 만 담는다. provider 시크릿은 시크릿 저장소 참조로 따로 있다. 매 턴 시크릿 저장소 쓰기와 대화 종료 뒤 정리도 복잡도를 더한다.
- **선례 일반화**: `_retryState` 가 같은 일(자격 증명을 뺀 부분집합을 평문으로 남기고 재개 때 다시 만들기)을 재시도 경로에서 이미 검증된 채로 하고 있었다. `_resumeCheckpoint` 는 이 선례를 매 대기 턴 경로로 넓힌 것이다.
- **재구성기 공유**: 두 필드는 자격 증명을 뺀 부분집합과 `node.config` 재유도라는 같은 재구성 형태로 모이므로 `buildRetryReentryState` 를 함께 쓴다. 차이(재시작 재개인지 재시도 명령인지, `lastUserMessage`·`expiresAt` 유무)는 재구성 결과에 영향이 없다. 체크포인트에는 `lastUserMessage` 가 없어 다시 돌리지 않고 도착한 재개 페이로드를 다음 턴으로 처리한다(`resumeMode` 플래그로 재시도 전용 경고만 나눈다).
- **TTL 을 두지 않는다**: 입력 대기 실행은 기한 없이 보존되므로 대화는 오래 쉰 뒤에도 이어져야 한다. 시간이 지나는 것만으로 만료되면 이 결함의 원형이 다시 생긴다.
- **정보 추출기로 넓힌다**: 처음에는 `ai_agent` 에만 냈다. 엔진 dispatch 가 이미 `handler.processMultiTurnMessage` 로 다형적이고 `resolveRetryNodeConfig`·`buildRetryReentryState` 가 노드 유형과 무관해 설정 재유도가 정보 추출기에도 그대로 동작한다. 정보 추출기 고유 상태(`partialResult`·`collectionRetryCount`)는 자격 증명이 없고 작아 허용 목록에 더하는 비용이 낮다. 새 멀티턴 핸들러는 자기 런타임 상태를 허용 목록에 등록해야 지원된다.
- **별도 컬럼 `_continuationCheckpoint` 기각**: 기존 기준인 `NodeExecution.outputData`(JSONB)에 키로 남겨 스키마 변경과 마이그레이션을 피한다.

체크포인트가 없거나 재구성이 실패하면 `RESUME_INCOMPATIBLE_STATE` 로 끝내고 채널 어댑터는 원시 에러 대신 "대화 세션 만료, 새로 시작" 안내를 보인다.

### SOP 에이전트 노드는 runner 상태를 따로 버전 매긴다

결정일: 2026-12-03

`sop_agent` 의 runner 상태를 체크포인트 허용 목록에 더하고 형식 버전은 `sopStateVersion` 으로 따로 둔다.

- runner 상태(요청 건 · 잠금 · 카운터 · 대화 이력)는 자격 증명이 없는 JSON 이라 정보 추출기와 같은 이유로 허용 목록에 넣을 수 있다.
- runner 상태의 모양은 턴 처리 규칙을 따라 엔진 체크포인트와 따로 바뀐다. 엔진 버전 하나로 묶으면 턴 처리가 바뀔 때마다 다른 노드의 체크포인트 버전도 올라간다.
- 기각: SOP 상태를 별도 테이블에 두는 안. 대기 출력과 한 트랜잭션으로 저장하려면 쓰기가 둘이 되고 마이그레이션이 는다.

### 재개·재시도 턴의 식별 필드를 다시 넣는다 (2026-07)

체크포인트 항목을 "`node.config` 에서 다시 만든다" 고만 적으면 갭이 가려진다. 실제로 `node.config` 재평가로 다시 만들어지는 것은 조작 필드뿐이고 식별 필드는 호출 쪽 컨텍스트에서 다시 만들어야 한다. 그래서 `buildRetryReentryState` 가 `workflowId`(실행)와 `nodeExecutionId`(옵션)를 재구성 결과에 다시 넣도록 하고 이를 불변식으로 적었다. 재구성기는 `nodeId` 도 `node.id` 로 다시 넣는다. 2026-10-25 에 개인 통합 판정이 이 값을 쓰게 되어 식별 필드 목록에 더했다.

정보 추출기는 provider 도구가 없어(도구는 `finalize_extraction` 하나) 유일한 소비처가 `llm_usage_log` 다. 교정 전에는 재개 `llmContext` 가 `nodeExecutionId=state.nodeId`(노드 정의 ID)이고 `workflowId` 가 빠져 귀속이 오염됐다.

**기각한 대안: 재개 식별 필드 전용 헬퍼**. 두 노드의 재개 `llmContext` 조립부를 공용 타입 `ResumeIdentificationFields` 와 `pickResumeIdentificationFields()` 로 뽑는 안을 검토했지만 택하지 않았다.

- 오탈자를 컴파일 때 막는 목적은 이미 이뤘다. `ai_agent` 는 `narrowResumeState(state)` 가 `resumeStateSchema` 에서 나온 `ResumeState` 로 필드 이름을 검사하고 소비 쪽은 `LlmCallContext` 타입 주석이 받친다. `information_extractor` 는 자체 `MultiTurnState` interface 가 필드를 강제한다.
- 두 노드의 타입 구조가 이미 다르다. 공용 헬퍼는 서로 다른 구조 위에 억지 공통 타입을 얹어 표면을 늘린다.
- 세 조립 지점의 모양이 실제로 다르다(3필드, 5필드와 `?? ''` 대체값과 `workspaceId`, 조건부 `undefined` 3필드). 헬퍼 하나로 묶으면 이 차이를 인자로 되살려야 해 이득이 작다.
- 막 안정된 코드를 흔드는 비용이 작은 이득보다 크다.

### 크래시 재구동 재생은 대상을 하나로 좁히고 턴 이전 출력에서 다시 시작한다

결정일: 2026-11-19

[크래시 재구동에서 처리 중이던 턴을 다시 돌린다](#크래시-재구동에서-처리-중이던-턴을-다시-돌린다) 의 세 규칙(대상 고르기, 새 행 출력 되돌림, 서브 워크플로우 안의 노드)의 근거다. 턴을 다시 돌린다는 결정 자체의 근거는 [크래시 재구동](CLE-EXEC-RECOVERY-REDRIVE.md#재개-턴-중-크래시한-멀티턴-ai-노드는-그-턴을-다시-돌린다) 에 있다.

- **대상을 하나로 좁힌다**: 컨테이너 본문에서는 입력 대기를 금지하므로 한 실행에서 park 하는 노드는 하나다. 그래서 재개 턴 중 크래시하면 `running` 행은 재개 스냅샷 행 하나와 호출 체인의 Workflow 노드 행만 남는다. 이와 다르면 크래시 때 무엇이 진행 중이었는지 정할 수 없다. 기각한 대안은 가장 최근 스냅샷 행을 재생하는 안이다. 다른 `running` 행의 진행을 버리게 된다.
- **턴 이전 대기 출력에서 다시 시작한다**: 재개 스냅샷은 그 턴의 사용자 메시지를 `output.result.messages` 끝에 이미 더해 두었다. 재생 턴은 일반 재개 턴처럼 직전 대기 출력에 그 메시지를 더해 새 스냅샷을 만든다. 옛 스냅샷을 새 행 출력으로 그대로 쓰면 같은 메시지가 두 번 들어간다. 기각한 대안은 한 턴 처리기에 재생 플래그를 두어 메시지 추가를 건너뛰는 안이다. case A 와 함께 쓰는 처리기에 재생 전용 분기가 생긴다.
- **서브 워크플로우 안의 노드도 다시 돌린다(사람 결정)**: 최상위 노드만 다시 돌리고 중첩 노드는 처음부터 다시 실행하는 안을 권했지만 사람이 중첩까지 이번에 구현하기로 정했다(2026-11-19). 호출 노드 행까지 마감하면 프레임 재진입이 호출 노드부터 다시 실행해 서브 워크플로우 앞쪽 노드가 다시 돈다. 그래서 호출 노드 행은 park 중처럼 `running` 으로 두고 새 행만 같은 부모 아래에 만든다.
- **마감과 새 행 생성을 한 트랜잭션으로 묶지 않는다**: 묶어도 새 행에 재개 스냅샷이 저장되기까지 LLM 호출 앞뒤로 창이 남는다. 그 창에서 다시 크래시하면 처음부터 다시 실행하는 기존 동작으로 돌아갈 뿐 데이터는 깨지지 않는다. 그래서 줄어드는 창에 비해 트랜잭션을 넓히는 비용이 크다고 보고 묶지 않았다.
