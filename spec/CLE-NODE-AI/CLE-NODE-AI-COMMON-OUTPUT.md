---
id: "CLE-NODE-AI-COMMON-OUTPUT"
title: "AI 노드 공통 — 출력 · 에러 · 토큰 회계"
type: "convention"
version: 14
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-AI-COMMON"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-AI-COMMON"]
area: "CLE-NODE-AI"
content_hash: "cf4d3ceceb93cc8f398225ee15f812bfadfc30da8a73cfcc8376eef2830e6bee"
read_as: "approved_fallback"
task: "CLE-T-BHBXYK"
source_paths: []
mirror_sha256: "31f93a45d7d85f2a257ecf391374371c0d2ffac6eb7bf3a88260f391b4263fa2"
etag: "sha256-ef789c096b964cc1e67e65945a405f8eb790f0fc2c8fc90e626558634d580bc6"
---
## 개요

이 문서는 [AI 노드 공통](CLE-NODE-AI-COMMON.md) 의 하위 문서로 AI 노드의 출력 묶음, 에러 계약, 토큰 회계, 진단 누적, 출력 구조 색인, 캔버스 요약 형식을 정한다.

## 출력 형태

AI 노드는 `output.result.*`·`output.error.*`·`output.interaction.*` 세 묶음을 함께 쓴다. 근거는 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 의 Principle 1.1(설정·출력 직교), 3.2(에러 계약), 4.4~4.5(interaction 존재와 payload 형태), 8.2(result·category 1차 이름)다. Principle 11 은 출력 예시 문서화 서식 규칙이라 이 계약의 근거가 아니다.

| 묶음 | 용도 |
|------|------|
| `output.result.*` | 성공 시 도메인 결과(`extracted`, `response`, `category` 등) |
| `output.error.{code, message, details?}` | LLM 호출 실패, JSON 파싱 실패, 재시도 소진 등. `details.retryable: boolean` 필수, `details.retryAfterSec?: number` 선택 |
| `output.interaction.{type, data, receivedAt}` | 멀티턴 재개 직후 한 번 내는 사용자 입력 기록. AI 에이전트가 `render_form` 폼 제출을 기다리는 출력에서는 폼 요청(`type: 'ai_form_render'`)이다([노드 출력 규약 — 포트 · 흐름 상태 · 에러 「4.4 재개 출력의 출력 값」](../CLE-NODE/CLE-NODE-OUTPUT-FLOW.md#44-재개-출력의-출력-값)의 예외) |

멀티턴이 `max_retries` 같은 사유로 끝나면 후속 노드가 부분 결과를 쓸 수 있도록 `output.error` 와 `output.result` 를 함께 남긴다. 에러인지는 `output.error` 가 있는지로 판단한다.

SOP 에이전트의 재개 턴 에러도 그때까지의 `output.result` 를 `output.error` 와 함께 남기고 턴 처리가 만든 고정 안내를 `output.result.message` 와 대화의 마지막 assistant 메시지로 싣는다([SOP 에이전트 노드 — 실행 「에러 코드」](CLE-NODE-SOP-EXEC.md#에러-코드)).

## 에러 계약

- AI 노드의 `output.error.details` 에는 재시도 가능 여부(`retryable: boolean`)가 반드시 있다. `retryAfterSec` 은 `retryable === true` 일 때만 싣는다. 이 필드의 의미와 분류 원칙은 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 에서 정한다.
- 에러 코드 등록은 [에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md) 가 맡는다. 노드별 코드 표는 각 노드 문서에 있다.
- 인증 실패(HTTP 401·403)의 재시도 가능 분류는 노드마다 다르다. [미결 사항](CLE-NODE-AI-COMMON.md#미결-사항) 참조. 에러 출력에 싣는 `meta` 는 [에러 출력의 `meta`](#에러-출력의-meta) 에 있다.
- 노드 취소로 끝난 LLM 호출은 `output.error` 로 보내지 않는다. 노드는 `AbortError` 를 던지고 엔진이 노드 실행을 `cancelled` 로 기록한다. 규칙은 [AI 노드 공통](CLE-NODE-AI-COMMON.md#규칙) 규칙 17 에 있다.

| 노드 | 쓰는 코드 |
|------|-----------|
| AI 에이전트 | `LLM_CALL_FAILED`, `LLM_RATE_LIMIT`, `LLM_RESPONSE_INVALID`, `TOOL_DEFINITION_PAYLOAD_EXCEEDED` |
| 텍스트 분류기 | `LLM_CALL_FAILED`, `LLM_RATE_LIMIT`, `LLM_RESPONSE_INVALID` |
| 정보 추출기 | `LLM_CALL_FAILED`, `LLM_RATE_LIMIT`, `LLM_RESPONSE_INVALID`, `MAX_COLLECTION_RETRIES_EXCEEDED` |
| SOP 에이전트 | `LLM_CALL_FAILED`, `LLM_RATE_LIMIT`, `LLM_RESPONSE_INVALID`, `SOP_BOOK_NOT_FOUND`, `SOP_BOOK_NOT_APPROVED`, `SOP_CONNECTION_MISSING`, `SOP_TURN_FAILED`. 도구 실행기 코드(`SOP_TOOL_*`)는 `output.error` 로 쓰지 않는다([SOP 에이전트 노드 — 실행 「에러 코드」](CLE-NODE-SOP-EXEC.md#에러-코드)). 체크포인트를 읽을 수 없는 재개는 노드 에러가 아니고 엔진의 재개 정리를 따른다(실행 `cancelled`, 노드 실행 `failed`. [실행 상태 머신과 대기·재개](../CLE-EXEC/CLE-EXEC-STATE.md#rehydration-실패의-종결-상태를-실행-cancelled-노드-실행-failed-로-나눈다)) |

표에는 노드가 실제로 내는 코드만 적는다. AI 에이전트의 `TOOL_EXECUTION_FAILED`·`MAX_TOOL_CALLS_EXCEEDED` 는 이름만 정해 둔 예약 코드이고 내지 않는다([에러 코드](CLE-NODE-AGENT-ERROR.md#에러-코드)).

## 토큰 회계

모든 AI 노드의 정상 출력 `meta` 에는 다음 필드가 들어간다.

| 필드 | 필수 여부 | 설명 |
|------|-----------|------|
| `meta.model` | 필수 | 실제로 부른 모델 ID. AI 에이전트가 노드 LLM 설정을 조회하지 못하면 노드에 적은 모델이고 없으면 빈 문자열이다 |
| `meta.inputTokens` | 필수 | 입력 토큰 수 |
| `meta.outputTokens` | 필수 | 출력 토큰 수 |
| `meta.totalTokens` | 필수 | 입력과 출력의 합 |
| `meta.thinkingTokens` | 선택 | 모델이 thinking 토큰을 보고할 때. AI 에이전트 단일 턴 예외는 아래 문단 |
| `meta.durationMs` | 필수 | 실행 소요 시간 |
| `meta.turnDebug` | 선택 | 턴별 LLM 호출 기록. `[{ turnIndex, llmCalls, totalDurationMs, toolCalls?, ragSources?, ragDiagnostics? }, ...]` |

텍스트 분류기는 턴이 없는 노드라 `turnDebug` 대신 평면 배열 `meta.llmCalls` 에 호출 기록을 싣는다.

SOP 에이전트는 모델을 둘(판단용 · 응답 작성용) 쓰지만 `meta.model` 에는 판단용 모델을 싣는다. 토큰은 두 모델 호출을 모두 더한다. `meta.turnDebug` 항목은 기본형 `{ turnIndex, llmCalls, totalDurationMs }` 만 쓰고 진단 delta 를 싣지 않는다. 저장 시점과 보관 턴 수는 [출력과 절차 추적 — LLM 호출 기록](CLE-NODE-SOP-OUTPUT.md#llm-호출-기록)이 정한다.

AI 에이전트 단일 턴이 LLM 호출 단계까지 간 출력(정상 완료 `out`, 조건 분기 `<조건 id>`, LLM 호출 실패 `error`)은 `meta.inputTokens` · `meta.outputTokens` · `meta.totalTokens` · `meta.thinkingTokens` 네 값을 늘 싣는다. 보고가 없는 값은 구현이 `0` 으로 채워 출력 경로와 상관없이 같은 키를 싣는다. 그래서 단일 턴의 `thinkingTokens` 가 `0` 이면 모델이 0 을 보고했는지 보고하지 않았는지 가르지 않는다. 네 값은 그 턴에서 성공한 LLM 호출 usage 의 합이다. 도구 루프로 LLM 을 여러 번 부르면 앞선 호출도 모두 더한다. 정상 완료와 조건 분기는 마지막 호출까지 더한다. LLM 호출 실패는 실패 전에 성공한 호출만 더한다. 성공한 호출이 없으면 네 값은 모두 `0` 이다. 롤링 요약 호출의 사용량은 `meta` 토큰에 넣지 않는다. 그래서 롤링 요약 호출이 실패하거나 요약 모델 설정(`summaryModelConfigId`)·노드 LLM 설정(`llmConfigId`)을 조회하지 못해 나온 `error` 출력은 네 값을 싣되 모두 `0` 이다([AI 에이전트 노드 §출력 포트](CLE-NODE-AGENT.md#출력-포트)). 도구 정의 크기 예산 초과 에러(`TOOL_DEFINITION_PAYLOAD_EXCEEDED`)는 LLM 을 부르기 전에 끝나므로 토큰 필드 없이 `model` · `durationMs` 만 싣는다([에러 출력의 `meta`](#에러-출력의-meta)).

이 절이 AI 에이전트 단일 턴 `meta` 토큰 기준의 정본이다. [AI 에이전트 노드](CLE-NODE-AGENT.md) 와 [AI 에이전트 노드 출력과 디버그](CLE-NODE-AGENT-OUTPUT.md) 는 링크와 한 줄 요약만 둔다.

AI 에이전트와 정보 추출기의 멀티턴 토큰은 대화에서 성공한 턴 응답 LLM 호출의 합이다. LLM 호출 실패로 끝난 에러 출력은 실패한 턴에서 먼저 성공한 호출까지 더한다. 정보 추출기가 [불완전한 답](../CLE-AI/CLE-AI-LLM-IFACE.md#응답-종료-사유)으로 끝나면 응답이 온 그 호출도 더한다. 호출 기록과 메시지를 함께 싣는 규칙은 [실패한 턴의 기록](CLE-NODE-AGENT-OUTPUT-DEBUG.md#실패한-턴의-기록)이 정한다. 정보 추출기 단일 턴의 에러 출력은 호출 기록만 싣고 토큰은 싣지 않는다([에러 출력의 `meta`](#에러-출력의-meta)).

**공통 타입의 단일 기준**: `LlmCallRecord` 와 `TurnDebugEntry` 의 타입 정의는 `codebase/backend/src/shared/llm-tracing/llm-call-record.ts` 하나다. AI 에이전트와 정보 추출기가 함께 쓰고 SOP 에이전트도 쓴다.

- `LlmCallRecord` 는 필드가 모두 선택인 상위 집합이다. `requestPayload?`·`responsePayload?`·`durationMs?`·`startedAt?`·`finishedAt?` 를 갖고, `startedAt`·`finishedAt` 은 ISO 8601 wall-clock 시각이다.
- `TurnDebugEntry` 의 기본형은 `{ turnIndex, llmCalls?, totalDurationMs? }` 다. AI 에이전트는 실행 중 여기에 턴별 진단 delta(`toolCalls?`·`ragSources?`·`ragDiagnostics?`)를 더해 싣는다. 공유 타입은 기본형이고, 진단 필드는 AI 노드 런타임의 확장이다.

필드 의미는 [AI 에이전트 노드 출력과 디버그](CLE-NODE-AGENT-OUTPUT.md) 에서 정한다.

### 에러 출력의 meta

위 표는 정상 출력의 규칙이다. 에러 출력에 싣는 모델과 토큰은 노드마다 다르다. SOP 에이전트는 [출력과 절차 추적](CLE-NODE-SOP-OUTPUT.md) 이 정한다.

| 노드 | `meta.model` | 토큰 | 호출 기록 |
| --- | --- | --- | --- |
| AI 에이전트 단일 턴 · LLM 호출 실패 | 싣는다 | 실패하기 전에 성공한 호출의 합. 없으면 `0` | `turnDebug` |
| AI 에이전트 · `TOOL_DEFINITION_PAYLOAD_EXCEEDED` | 싣는다 | 없음 | 없음 |
| 정보 추출기 단일 턴 | 성공한 호출이 있을 때만 | 없음 | `turnDebug` |
| AI 에이전트 · 정보 추출기 멀티턴 | 싣는다 | 응답이 온 호출까지의 대화 누적. 없으면 `0` | `turnDebug` |
| 텍스트 분류기 | 싣는다 | 응답을 못 받으면 `0`. [불완전한 답](../CLE-AI/CLE-AI-LLM-IFACE.md#응답-종료-사유)이면 그 호출의 사용량 | `llmCalls` |

## 진단 누적

지식 저장소·MCP·일반 provider 도구 호출이 일어난 노드는 `meta.ragSources`·`meta.ragDiagnostics` 누적치와 `meta.mcpDiagnostics` 를 싣는다. 멀티턴에서는 `ragSources`·`ragDiagnostics` 의 턴 단위 delta 도 `meta.turnDebug[i]` 에 따로 싣는다. `mcpDiagnostics` 는 노드의 `meta` 에만 있고 멀티턴에서는 마지막 턴의 값이다([LLM 호출 기록 (meta.turnDebug)](CLE-NODE-AGENT-OUTPUT-DEBUG.md#llm-호출-기록-metaturndebug)). 오래된 턴은 [보관 범위](CLE-NODE-AGENT-OUTPUT-DEBUG.md#멀티턴-기록의-보관-범위)를 넘으면 지우고 지운 턴이 없으면 delta 의 합은 전체 누적과 같다. `mcpDiagnostics.serverSummaries[]` 는 도구 목록을 만든 결과의 정적 스냅샷이다. 도구 목록을 만들 때 정해진다.

SOP 에이전트는 provider 도구를 부르지 않으므로 진단 누적이 없다. 외부 서비스 호출은 추적 이벤트 `tool_call` 에 남는다([SOP 추적과 평가 — 추적 이벤트](../CLE-SOP/CLE-SOP-EVAL-TRACE.md)).

필드 의미는 다음 문서에서 정한다.

- RAG 진단(`ragSources`·`ragDiagnostics`): [RAG 검색](../CLE-KB/CLE-KB-SEARCH.md)
- MCP 진단(`mcpDiagnostics`, `serverSummaries[].skipReason` 어휘 포함): [MCP 클라이언트](../CLE-INT/CLE-INT-MCP.md)

필드마다 어느 조건에서 싣는지는 [AI 에이전트 노드](CLE-NODE-AGENT.md) 의 진단 메타 절에서 정한다.

## 출력 구조 색인

AI 노드는 정상·분기·에러·입력 대기·재개·종결로 출력 케이스가 가장 다양하다. 모든 케이스는 [출력 형태](#출력-형태) 절을 따른다. 노드 취소는 이 표에 없다. 노드가 `AbortError` 를 던지고 엔진이 노드 실행을 `cancelled` 로 기록하며 출력을 남기지 않는다([AI 노드 공통](CLE-NODE-AI-COMMON.md#규칙) 규칙 17).

| 노드 | 정상 | 분기 | 에러 | 입력 대기 / 재개 | 종결 |
|------|------|------|------|------------------|------|
| [AI 에이전트 단일 턴](CLE-NODE-AGENT-OUTPUT.md) | `out` | `<조건 id>` | `error` | 없음 | 없음 |
| [AI 에이전트 멀티턴](CLE-NODE-AGENT-OUTPUT.md) | 없음 | `<조건 id>` | `error` | `waiting_for_input` / `resumed`(일시) | `user_ended` / `max_turns` |
| [텍스트 분류기](CLE-NODE-CLASSIFIER.md) | 단일 레이블 `<카테고리 포트>` 또는 `fallback` | 다중 레이블 포트 배열(fan-out) 또는 `fallback` | `error` | 없음 | 없음 |
| [정보 추출기 단일 턴](CLE-NODE-EXTRACTOR.md) | `out` | 없음 | `error` | 없음 | 없음 |
| [정보 추출기 멀티턴](CLE-NODE-EXTRACTOR.md) | 없음 | 없음 | `error` | `waiting_for_input` / `resumed`(일시) | `completed` / `user_ended` / `max_turns` / `max_retries`(`error` 포트) |
| [SOP 에이전트](CLE-NODE-SOP-OUTPUT.md) | 없음 | 없음 | `error` | `waiting_for_input`(`ai_conversation` · `sop_confirmation`) / `resumed`(일시) | `completed` / `handoff` / `user_ended` / `max_turns` / `out_of_scope` |

## 캔버스 요약

> 구현 현황: 캔버스 요약은 `getConfigSummary`(`node-config-summary.ts`)가 노드 메타데이터의 `summaryTemplate`(mustache)을 렌더해 만든다. 지금은 텍스트 분류기와 SOP 에이전트가 `summaryTemplate` 을 갖는다. AI 에이전트와 정보 추출기는 요약이 표시되지 않는다(미구현). 아래 두 노드의 형식은 목표 계약이다. 조건부 세그먼트(`· {N} KB` 등)와 `Multi Turn` 접두어 조합은 현재 `summaryTemplate` DSL 로 표현할 수 없어, 전용 요약 빌더나 DSL 확장을 후속으로 남긴다.

| 노드 | 요약 형식 | 예시 |
|------|-----------|------|
| AI 에이전트 | 미구현. 목표는 `{mode} · {model}`. 지식 저장소를 연결하면 `· {N} KB`, MCP 지원 통합이 있으면 `· {N} MCP`, 조건이 있으면 `· {N} cond` 를 덧붙인다. 멀티턴이면 `Multi Turn` 을 표기한다. MCP 수는 외부 MCP 서버와 내부 브리지 통합을 합산한다 | (목표) `gpt-4o · 1 KB · 1 MCP · 3 cond` (단일 턴), `Multi Turn · gpt-4o · 1 KB · 2 MCP · 2 cond` (멀티턴) |
| 텍스트 분류기 | 구현됨(`summaryTemplate`). `{model} · {N} categories` | `gpt-4o-mini · 3 categories` |
| 정보 추출기 | 미구현. 목표는 `{model} · {N} fields`(출력 스키마 필드 수). 멀티턴이면 앞에 `Multi Turn` 을 붙인다 | (목표) `claude-sonnet · 4 fields`, `Multi Turn · claude-sonnet · 4 fields` |
| SOP 에이전트 | 구현됨(`summaryTemplate`). `{절차집 이름} · {판단용 모델}`. 늘 멀티턴이라 `Multi Turn` 을 붙이지 않는다. 절차집 이름이 없을 때의 표시는 [SOP 에이전트 노드 — 설정과 포트](CLE-NODE-SOP-CONFIG.md#캔버스-요약)가 정한다 | `자사몰 CS 표준 · gpt-4o-mini` |

MCP 수를 합산하는 이유는 사용자 입장에서 외부 MCP 서버와 내부 브리지가 모두 "AI 가 부르는 외부 도구 출처" 이기 때문이다. AI 에이전트 요약에 표시 도구 수 세그먼트를 넣을지는 [미결 사항](CLE-NODE-AI-COMMON.md#미결-사항) 참조.

## 구현 위치

- `codebase/backend/src/shared/llm-tracing/llm-call-record.ts` (`LlmCallRecord`·`TurnDebugEntry` 공통 타입)
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-errors.ts` (`sopErrorBlock`. SOP 에이전트의 `output.error` 를 만들고 `retryAfterSec` 은 `retryable` 일 때만 싣는다)

## Rationale

### 캔버스 요약의 `· {N} tools` 세그먼트 폐기

AI 에이전트 요약의 옛 `· {N} tools` 세그먼트는 도구 영역(Tool Area)을 제거하면서 폐기했다.

### 단일 턴 토큰 기준의 정본을 이 문서에 둔다

결정일: 2026-11-05

AI 에이전트 단일 턴 `meta` 토큰 기준을 [AI 에이전트 노드](CLE-NODE-AGENT.md) · [AI 에이전트 노드 출력과 디버그](CLE-NODE-AGENT-OUTPUT.md) · [AI 노드 공통](CLE-NODE-AI-COMMON.md) 이 따로 적고 있었다. 정본을 [토큰 회계](#토큰-회계) 한 곳으로 정하고 두 문서는 링크와 한 줄 요약만 둔다. 반대로 롤링 요약 · 요약 모델 설정 조회 실패의 처리는 AI 에이전트 노드 문서가 정하고 [LLM 호출 경로별 타임아웃](CLE-NODE-AI-COMMON.md#llm-호출-경로별-타임아웃) 표는 결과만 적는다.

### 단일 턴 토큰을 성공한 호출의 합으로 맞춘다

결정일: 2026-11-12

AI 에이전트 단일 턴의 정상 완료와 조건 분기는 마지막 LLM 호출 하나의 usage 만 `meta` 토큰에 실었다. LLM 호출 실패는 실패 전에 성공한 호출의 합을 실었다. 그래서 도구 루프로 LLM 을 여러 번 부르면 정상 완료 값이 실제 사용량보다 작았고 같은 노드의 출력끼리 기준이 달랐다. 세 출력 모두 성공한 호출의 합으로 맞췄다.

- 기각: 실패 출력도 마지막 호출 하나로 맞추는 안. 실패 전에 성공한 호출의 비용을 버리게 되어 [AI 에이전트 노드](CLE-NODE-AGENT.md) Rationale 의 «부분 결과를 `meta` 에 남긴다» 결정과 어긋난다.
- 기각: 정상 완료를 그대로 두고 차이를 문서로만 알리는 안. 사용자는 `meta` 토큰을 노드의 사용량으로 읽고 실행 결과의 LLM 사용량 탭도 이 값을 먼저 보여 준다. 과소 집계가 그대로 남는다.
- 사용량 통계와 비용 집계는 호출마다 남기는 LLM 사용 기록을 쓰므로 이 변경과 관계없다.
- 단일 턴의 `thinkingTokens` 는 보고가 없어도 `0` 으로 싣는다. 출력 경로마다 키가 있다 없다 하면 `meta` 를 읽는 표현식이 경로에 따라 `null` 을 받는다. 보고가 없는 것과 `0` 을 가르지 못하는 것은 받아들였다.

### 에러 출력의 `meta` 는 노드마다 다르게 둔다

결정일: 2027-01-02

에러 출력에도 모델과 토큰을 늘 실을지 정하지 않은 채로 두었다. 노드마다 지금 싣는 값을 규칙으로 적어 닫는다.

- 기각: 모든 에러 출력에 없는 값을 `0` 으로 채우는 안. 정보 추출기 단일 턴처럼 사용량을 모르는 출력에 `0` 을 실으면 쓰지 않은 것으로 읽힌다.
- 없는 키를 표현식으로 읽으면 에러 없이 `null` 이다([없는 멤버](../CLE-WF/CLE-WF-EXPR-SYNTAX.md#없는-멤버와-범위-밖-인덱스는-null-이다)). 에러 출력의 토큰으로 계산하는 표현식은 `null` 을 따로 다뤄야 한다. 이 불편은 받아들였다.

### SOP 에이전트의 `meta.model` 은 판단용 모델이다

결정일: 2026-12-03

SOP 에이전트는 판단용과 응답 작성용 두 모델을 쓴다. `meta.model` 에는 판단용 모델 하나를 싣고 토큰은 두 모델을 더한다.

- 판단용 모델이 노드 설정의 `model` 이고 캔버스 요약과 화면이 보여 주는 모델이다. 응답 작성용은 비면 판단용을 쓴다.
- 모델마다의 호출은 `meta.turnDebug` 의 호출 기록과 LLM 사용 기록에 따로 남는다.
- 기각: `meta.model` 을 배열로 바꾸는 안. 다른 AI 노드와 필드 타입이 달라져 출력을 읽는 쪽이 노드마다 갈라진다.
- 기각: 모델별 토큰을 `meta` 에 따로 싣는 안. 같은 정보가 호출 기록에 이미 있다.
