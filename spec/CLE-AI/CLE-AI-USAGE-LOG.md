---
id: "CLE-AI-USAGE-LOG"
title: "LLM 사용량 기록 — 적재와 호출 목록"
type: "design"
version: 1
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-AI-USAGE"
ancestors: ["CLE-VISION", "CLE-AI", "CLE-AI-USAGE"]
area: "CLE-AI"
content_hash: "7c52f61eced85f8efb39bd221f5e59aad89663b8a1503e323978ac5a30ee87a8"
read_as: "approved_fallback"
task: "CLE-T-VY0N5B"
source_paths: []
mirror_sha256: "3ddcc385616fb150ddee213f783adb4863e48bbc38f7136353c6227fa928cb48"
etag: "sha256-e137a68ea3edf57542188372df1c761a446975a94443de207f1e19da1c62e10d"
---
## 개요

이 문서는 [LLM 사용량 기록](CLE-AI-USAGE.md) 의 하위 문서로 `llm_usage_log` 에 행을 쌓는 흐름과 호출하는 쪽을 다룬다. 테이블의 필드는 [LLM 사용량 엔티티](CLE-AI-USAGE.md#llm-사용량-엔티티)가 정한다.

## 사용량 적재

호출하는 쪽이 설정을 해석해 `chat` 을 부르면, 응답을 받은 뒤 `LlmUsageLogService.record` 가 비동기로 한 행을 쌓는다.

```mermaid
sequenceDiagram
  autonumber
  participant Caller as 호출하는 쪽
  participant LL as LlmService
  participant Cf as ModelConfigService
  participant Fac as LlmClientFactory
  participant Prov as 프로바이더
  participant PG as Postgres
  participant Log as LlmUsageLogService

  Caller->>LL: resolveConfig(llmConfigId?, workspaceId)
  LL->>Cf: findEntity 또는 findDefault(kind=chat)
  Cf->>PG: SELECT model_config WHERE id=? OR (kind='chat' AND is_default=true)
  Cf-->>LL: 설정 (api_key 는 암호문 그대로)
  LL-->>Caller: 설정 (Chat 종류 모델 설정)
  Caller->>LL: chat(config, params, context?, opts?)
  LL->>Fac: createClient (이때 api_key 복호화, 클라이언트 캐시)
  LL->>LL: source 마커 제거
  LL->>Prov: chat completions (rate limit 재시도, timeoutMs, signal)
  Prov-->>LL: content, usage
  LL--)Log: record(...) fire-and-forget
  Log->>PG: INSERT llm_usage_log
  LL-->>Caller: 응답
```

- **실패 흡수**: `record` 는 fire-and-forget 이다. 기록이 실패해도 호출 결과에 영향이 없고 경고 로그만 남긴다(`llm-usage-log.service.ts`).
- **스트리밍**: `chatStream` 은 `done` 이벤트에 usage 가 실려 오고 `totalTokens > 0` 일 때만 기록한다. 취소나 에러로 끝난 불완전한 응답이 0건 행으로 남지 않게 하려는 것이다.
- **사용량 귀속**: `workflowId`·`executionId`·`nodeExecutionId` 는 호출하는 쪽이 사용량 귀속(`LlmCallContext`)으로 넘길 때만 채운다.
- **임베딩**: `embed` 는 같은 창구(20개 단위 배치, 배치별 타임아웃·재시도, `inputType` 힌트)를 지나지만 사용량을 기록하지 않는다.
- **미리보기**: `LlmPreviewService` 는 모델 목록만 조회하고 `chat` 을 부르지 않으므로 사용량 행을 만들지 않는다.
- **리랭킹**: Rerank 종류 설정과 `RerankClientFactory`(`tei`·`cohere`)는 `LlmService` 를 거치지 않는 전용 `/rerank` 외부 호출이라 사용량을 쌓지 않는다. 단 `cross_encoder_llm` 모드의 LLM 그레이딩은 `LlmService.chat` 을 쓰므로 사용량이 쌓인다.

### 호출하는 쪽 목록

Chat 계열(사용량 적재):

| 호출하는 쪽 | 호출 종류 | 사용량 귀속 필드 |
| --- | --- | --- |
| AI 에이전트 노드(`ai-turn-executor.ts`: 단일 턴 `executeSingleTurn`, 멀티턴 재개 `processMultiTurnMessage` 의 메인 chat 과 도구 호출 뒤 chat) | chat (도구 호출 포함) | `workflow_id`·`execution_id`·`node_execution_id` 를 채운다. 단일 턴은 `context.*`, 멀티턴은 이어받은 첫 턴도 `state.*`(재개 턴은 엔진 `buildRetryReentryState` 가 현재 턴의 노드 실행 행 PK 를 state 에 넣는다) |
| 텍스트 분류기 노드(`text-classifier.handler.ts`) / 정보 추출기 노드(`information-extractor.handler.ts` `traceChat`) | chat | 채운다. 텍스트 분류기는 단일 턴(`context.*`), 정보 추출기는 첫 턴(`context.*`)과 재개 턴(`state.*`) |
| AI 에이전트 롤링 요약 압축(`nodes/ai/shared/agent-memory-injection.ts`) | chat | 채운다. 단일 턴은 `context.*`, 멀티턴은 `state.*`. `AiMemoryManager.injectMemoryContext` 가 `buildSummaryBufferUpdate` 로 `llmContext` 를 넘긴다 |
| SOP 에이전트 노드의 SOP LLM 어댑터 | chat. 연산마다 한 행이다. 분류 · 값 추출 · 판정은 판단용 설정(`llmConfigId`), 응답 작성은 응답 작성용 설정(`replyLlmConfigId`, 비면 판단용)으로 부른다. `timeoutMs` 와 `disableInnerRetry` 를 쓰고 어댑터의 재시도도 한 행씩 남는다([LLM 연산 「사용량 기록」](../CLE-SOP/CLE-SOP-TURN-LLM.md#사용량-기록)) | 채운다. 첫 턴과 재개 턴 모두 매 턴 받은 턴 맥락의 `workflowId` · `executionId` · `nodeExecutionId` 를 쓴다. 크래시 재구동으로 노드 실행 행이 바뀌면 그 뒤 호출은 새 행 ID 로 남는다([SOP 에이전트 노드 — 실행 「사용량 기록」](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#사용량-기록)) |
| `WorkflowAssistantStreamService`(`workflow-assistant-stream.service.ts`) | chatStream | `workflow_id` 만 채운다(`{ workflowId: session.workflowId }`). 사용량은 어시스턴트 메시지 행(`AssistantTurnPersistenceService.persistAssistantTurn` → `appendMessage.usage`)과 사용량 로그 양쪽에 쌓인다 |
| `GraphExtractionService`(그래프 추출, `knowledge-base/graph/graph-extraction.service.ts`) | chat | 모두 NULL. `timeoutMs` 와 `disableInnerRetry` 를 쓴다(바깥 `retryWithBackoff` 가 재시도를 맡는다) |
| `RerankService` LLM 그레이딩(`cross_encoder_llm` 에스컬레이션, `knowledge-base/search/rerank.service.ts`) | chat | 모두 NULL |
| 에이전트 메모리 추출 processor(BullMQ, `agent-memory/queues/agent-memory-extraction.processor.ts`) | chat | 모두 NULL |
| 보강함의 다시 분류([SOP 보강함](../CLE-SOP/CLE-SOP-INBOX.md#다시-분류)) | chat. SOP LLM 어댑터의 분류 연산만 부른다 | 모두 NULL. 원래 실행에 귀속하지 않는다 |
| [시나리오 테스트](../CLE-SOP/CLE-SOP-SCENARIO.md#모델과-임베딩) | chat. SOP LLM 어댑터의 연산을 모두 부른다 | 모두 NULL |
| [작성 어시스턴트](../CLE-SOP/CLE-SOP-AUTHOR.md#모델) | chat | 모두 NULL. 토큰 합계는 작성 실행 행에도 적는다 |

임베딩 계열(사용량 미적재):

| 호출하는 쪽 | inputType | 모델 설정 선택 |
| --- | --- | --- |
| `EmbeddingService`(지식 저장소 청크 적재, `knowledge-base/embedding/embedding.service.ts`) | `document` | `resolveEmbedding(kb.embeddingModelConfigId)`. 1급 Embedding 설정이고, NULL 이면 워크스페이스 기본 Embedding 설정 |
| 지식 저장소 차원 probe(`knowledge-base.service.ts` `probeEmbedding`) | `document` | 요청에서 지정한 설정 또는 워크스페이스 기본 설정 |
| RAG 검색 query 임베딩(`knowledge-base/search/rag-search.service.ts`, 두 곳) | `query` | 그 지식 저장소(그룹)가 청크 임베딩에 쓴 설정. 차원 불일치를 막는다. SOP 의 지식 저장소 검색도 같은 경로다 |
| 에이전트 메모리 저장·회수(`agent-memory/agent-memory.service.ts`) | 저장 `document` / 회수 `query` | 정의가 갈린다. [에이전트 메모리 §미결 사항](CLE-AI-MEMORY.md#미결-사항) 참조 |
| 절차집 승인의 개념 · 진입 절차 · 안내 문서 임베딩 | `document` | 워크스페이스 기본 Embedding 설정. 벡터를 그 설정 ID · 모델과 함께 승인 버전에 저장한다([절차집 「임베딩 저장」](../CLE-SOP/CLE-SOP-BOOK.md#임베딩-저장)) |
| SOP 턴 처리의 고객 메시지 임베딩 | `query` | 승인 버전에 기록한 Embedding 설정. 개념이나 진입 절차 후보가 `SOP_CANDIDATE_CLASSIFY_LIMIT` 를 넘을 때만 부른다([후보 절차 검색](../CLE-SOP/CLE-SOP-TURN-CASE-SELECT.md#후보-절차-검색-2단계)) |
| SOP 도구 실행기의 안내 문서 검색어 임베딩. 절차집 안에서 찾을 때만 | `query` | 승인 버전에 기록한 Embedding 설정. 검색어 앞 1,000자만 쓰고 벡터는 저장하지 않는다([안내 문서 임베딩](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#안내-문서-임베딩)) |
| 보강함의 항목 임베딩과 다시 분류의 메시지 임베딩 | `query` | 최신 승인 버전에 기록한 Embedding 설정([보강함 「임베딩」](../CLE-SOP/CLE-SOP-INBOX.md#임베딩)) |
| [시나리오 테스트](../CLE-SOP/CLE-SOP-SCENARIO.md#모델과-임베딩)의 초안 임베딩 · 메시지 | `document` / `query` | 초안은 워크스페이스 기본 설정, 승인 버전은 기록한 설정 |

### 사용량 귀속 현황

- 노드에서 나온 호출(AI 에이전트와 그 롤링 요약 압축, 텍스트 분류기, 정보 추출기, SOP 에이전트)은 `workflow_id`·`execution_id`·`node_execution_id` 를 채운다. 멀티턴 노드는 첫 턴과 재개 턴 모두 채운다. ID 를 어디서 읽는지는 위 표에 있다.
- 남은 NULL 은 두 종류다. (a) 워크플로우 밖 호출이라 노드 컨텍스트가 처음부터 없는 `GraphExtractionService`·에이전트 메모리 추출 processor·보강함의 다시 분류·시나리오 테스트·작성 어시스턴트는 의도한 누락이다. (b) 노드 실행 중이지만 사용량 귀속을 아직 배선하지 않은 `RerankService` LLM 그레이딩은 나중에 배선할 여지가 있다.

## 구현 위치

- `codebase/backend/src/modules/llm/llm-usage-log.service.ts` (Chat 계열 사용량 적재)
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-approval.service.ts` (절차집 승인의 임베딩 호출. 사용량을 적재하지 않는다)
- `codebase/backend/src/modules/sop/llm/sop-llm.adapter.ts` (SOP LLM 어댑터. 연산마다 턴 맥락의 세 ID 로 사용량을 남긴다)
- `codebase/backend/src/modules/sop/node/sop-embedding.adapter.ts` · `codebase/backend/src/modules/sop/tool/sop-query-embedder.ts` (SOP 고객 메시지 · 안내 문서 검색어 임베딩. 사용량을 적재하지 않는다)
- 보강함 · 시나리오 테스트 · 작성 어시스턴트의 호출은 [SOP 보강함](../CLE-SOP/CLE-SOP-INBOX.md#구현-위치) · [SOP 시나리오 테스트](../CLE-SOP/CLE-SOP-SCENARIO.md#구현-위치) · [SOP 작성 어시스턴트](../CLE-SOP/CLE-SOP-AUTHOR.md#구현-위치)에 적는다

## Rationale

### SOP 에이전트 호출을 기존 적재 규칙에 그대로 올렸다

결정일: 2026-12-03

[SOP 에이전트](../CLE-SOP/CLE-SOP.md) 영역이 Chat 호출과 임베딩 호출을 새로 만든다. 사용량 행의 모양과 적재 규칙은 바꾸지 않고 호출하는 쪽 목록에 줄만 더했다.

- 연산 이름(분류 · 값 추출 · 판정 · 작성)을 담을 컬럼을 두지 않는다. 호출 출처 컬럼이 없는 기존 원칙과 같다. 연산 이름은 절차 추적의 `llm` 이벤트에 남는다([출력과 절차 추적 「LLM 호출 기록」](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md#llm-호출-기록)).
- 임베딩 호출 셋도 사용량을 쌓지 않는다. [「임베딩 사용량을 기록하지 않는 이유」](CLE-AI-USAGE.md#임베딩-사용량을-기록하지-않는-이유)와 같은 한계이고 SOP 쪽도 같은 전제로 적었다([LLM 연산 「사용량 기록」](../CLE-SOP/CLE-SOP-TURN-LLM.md#사용량-기록)).
- 한 대화가 여러 노드 실행 행에 걸칠 수 있다. 크래시 재구동이 새 행을 만들기 때문이다. 대화 단위 비용은 사용량 행에 대화 ID 를 더하지 않고 [SOP 추적과 평가](../CLE-SOP/CLE-SOP-EVAL.md)가 대화의 노드 실행 ID 를 모아 계산한다.
- 재개 턴도 재구성 `state` 를 쓰지 않고 매 턴 받은 실행 맥락에서 세 ID 를 읽는다. SOP 노드는 턴마다 턴 맥락을 만들 때 실행 맥락의 ID 를 다시 넣고 체크포인트에서 읽지 않는다([SOP 에이전트 노드 — 실행 「턴 맥락」](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#턴-맥락)). 그래서 AI 노드 재개 턴처럼 엔진이 `state` 에 ID 를 넣어 줄 필요가 없다.
- 사용량 행은 턴 끝 저장을 기다리지 않고 호출마다 바로 쌓인다. 그래서 크래시로 끊긴 턴과 실행이 종결돼 저장이 반영되지 않은 턴의 LLM 비용도 사용량에는 남고 절차 추적에는 없다([추적 이벤트 「저장 시점」](../CLE-SOP/CLE-SOP-EVAL-TRACE.md#저장-시점)).
