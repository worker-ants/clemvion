---
id: "CLE-NODE-AGENT-OUTPUT-MULTI-ERROR"
title: "AI 에이전트 노드 출력 — 멀티턴 에러"
type: "design"
version: 2
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-AGENT-OUTPUT-MULTI"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-AGENT-OUTPUT", "CLE-NODE-AGENT-OUTPUT-MULTI"]
area: "CLE-NODE-AI"
content_hash: "3ab0322d312d2f5baf1ba4fe87fa6627654c523207e53966151b22fa19e65502"
read_as: "approved_fallback"
task: "CLE-T-XZ601P"
source_paths: []
mirror_sha256: "a5ec28b4ef4d0a4f52075dee29c01e25223ef667e091930361d0d1c512404f0d"
etag: "sha256-8aa24ccfbe99ad7ca0bdb4bc2928060916d15784624bae35fbeaa72063f9fc52"
---
## 개요

이 문서는 [AI 에이전트 노드 출력 — 멀티턴](CLE-NODE-AGENT-OUTPUT-MULTI.md) 의 하위 문서로 멀티턴의 에러 출력과 마지막 턴 재시도를 다룬다.

## 멀티턴 에러 (`error`)

타임아웃, rate limit, LLM API 에러 등 모든 에러에 쓴다. 형태는 단일 턴 에러와 같고 부분 결과(`output.result`)가 `output.error` 와 함께 있다. 첫 진입에서 노드 LLM 설정(`llmConfigId`)을 조회하지 못한 에러는 대화가 시작되기 전이라 `output.result` 와 `_retryState` 가 없다. 에러인지는 `output.error` 가 있는지로 판단한다. 앞선 호출이 끝난 뒤 LLM 호출이 실패했으면 `meta` 의 누적치와 `messages` 에 실패한 턴까지 들어간다. `turnCount` 는 실패하기 전 값이다([실패한 턴의 기록](CLE-NODE-AGENT-OUTPUT-DEBUG.md#실패한-턴의-기록)).

```json
{
  "config": { "mode": "multi_turn", "model": "claude-sonnet-4", "maxTurns": 20 },
  "output": {
    "result": {
      "messages": [ "...(실패한 턴까지의 messages 배열)" ],
      "turnCount": 3
    },
    "error": {
      "code": "LLM_RATE_LIMIT",
      "message": "429 status code (no body)",
      "details": { "retryable": true, "retryAfterSec": 30 }
    }
  },
  "meta": {
    "durationMs": 850,
    "model": "claude-sonnet-4",
    "interactionType": "ai_conversation",
    "inputTokens": 6000,
    "outputTokens": 1500,
    "totalTokens": 7500,
    "toolCalls": 2,
    "ragSources": [],
    "turnDebug": [ "...(실패한 턴까지)" ]
  },
  "port": "error",
  "status": "ended",
  "_retryState": {
    "...": "(retryable === true 일 때만 싣는다. _resumeState 부분집합 + expiresAt)",
    "messages": [ "...(실패하기 전까지의 LLM 이력)" ],
    "turnCount": 3,
    "totalInputTokens": 4800,
    "totalOutputTokens": 1300,
    "expiresAt": "2026-05-23T08:42:31.123Z"
  }
}
```

**`details` 표준 필드** ([노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 의 LLM 계열 필수 필드)

| 필드 | 타입 | 뜻 |
| --- | --- | --- |
| `retryable` | boolean (필수) | 일시적이라 같은 호출을 다시 하면 성공할 수 있는지. 분류 규칙은 [AI 에이전트 노드](CLE-NODE-AGENT.md) 의 에러 코드 절 |
| `retryAfterSec` | number? | provider 가 `Retry-After` 헤더로 알린 대기 초. `retryable === true` 이고 0 보다 크며 `_retryState` 만료 시한보다 짧을 때만 싣는다([에러와 타임아웃 §대기 시간 상한은 다시 시도할 수 있는 경로에만 둔다](CLE-NODE-AGENT-ERROR.md#대기-시간-상한은-다시-시도할-수-있는-경로에만-둔다)) |

멀티턴 에러의 `details` 도 단일 턴 에러와 같은 분류 함수(`extractAiTurnErrorPayload`)로 만든다. 에러 객체가 실은 `details`(민감값 제거) 위에 `retryable` 과 `retryAfterSec` 를 얹은 것이라 provider·statusCode 같은 키는 에러 객체에 있을 때만 들어간다.

**`_retryState`**: `retryable === true` 일 때만 싣는다. 이 값이 없으면 재시도할 수 없다. 형태는 입력 대기의 `_resumeState` 부분집합에 `expiresAt`(ISO 8601, TTL 기본 60분) 같은 [재시도 필드](../CLE-NODE/CLE-NODE-OUTPUT-FLOW.md#421-보존-예외--_resumecheckpoint--_retrystate)를 더한 것이다. `_resumeState` 에서 온 값은 실패하기 전의 것이라 토큰이 `meta` 보다 작을 수 있다. 자격 증명은 허용 목록 방식으로 애초에 뺀다. 표현식 resolver·자동완성에 노출하지 않는다(Principle 4.2, 4.2.1).

**마지막 턴 재시도 진입**: 사용자가 대화 스레드의 `system_error` 항목 오른쪽 [다시 시도] 버튼을 누르면 WS 명령 `execution.retry_last_turn` 이 나간다([WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md)). 백엔드는 `_retryState` 를 찾아 `expiresAt` 을 확인하고 새 NodeExecution 행을 만든 뒤, 마지막 턴에 한 번 다시 들어가(`processAiResumeTurn`, 턴 단위 park 모델) 마지막 사용자 메시지부터 LLM 을 다시 부른다. 워크플로우 [재실행](../CLE-EXEC/CLE-EXEC-RERUN.md) 과 다르며, 같은 실행 안의 노드 단위 재시도다.

**재진입 때 설정 표현식 재평가**: 재진입은 노드 설정의 `{{ expression }}` 을 최선으로 다시 평가해 조작 필드(`llmConfigId`·`maxTurns` 등)를 정상 dispatch 와 같은 값으로 맞춘다. rehydration 한 컨텍스트 기준이라 `$node`·`$var`·`$thread`·`$execution`·`$now` 는 풀리지만, 원본 nodeInput 은 영속하지 않아 `$input.*` 는 풀리지 않는다(알려진 한계). `_retryState` 는 턴 직전 `_resumeState` 스냅샷에서 나오고 실패 턴의 nodeInput 을 담지 않기 때문이다([노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 보존 예외). 재평가에 실패하면 원본 설정으로 안전하게 되돌아가 정적 설정은 영향이 없다. 표현식 해석 단계는 [노드 핸들러 계약](../CLE-EXEC/CLE-EXEC-HANDLER.md) 이 정한다. `output.config` 에코는 재평가 결과가 아니라 원본 값을 유지한다.

**재진입 턴이 계속될 때**: 아래는 재진입 턴이 대화를 끝낼 때의 이야기다. 턴이 대화를 끝내지 않으면(멀티턴에서 가장 흔함) 다운스트림으로 가지 않고 `waiting_for_input` 으로 다시 park 하고 구간을 끝낸다. 다음 사용자 입력이 오면 일반 재개 경로로 합류한다. 상태 전이는 [실행 상태 머신과 대기·재개](../CLE-EXEC/CLE-EXEC-STATE.md) 의 `failed → waiting_for_input`(`allowRetryReentry` opt-in) 행을 따른다.

**재진입 종결 뒤 그래프 진행**: 재진입 턴이 성공으로 끝나면 새로 만든 NodeExecution 은 일반 노드 `COMPLETED` 와 같이 출력 포트의 다운스트림으로 그래프 진행을 잇는다. 종결 규칙과 순회는 [실행 상태 머신과 대기·재개](../CLE-EXEC/CLE-EXEC-STATE.md), [실행 엔진 개요와 그래프 순회](../CLE-EXEC/CLE-EXEC-ENGINE.md) 를 따른다. 재진입 턴이 다시 실패하면 일반 노드 `FAILED` 와 같이 처리한다. 실행은 [재개 턴 에러 마감](../CLE-EXEC/CLE-EXEC-STATE-TURNFAIL.md#적용-범위)을 따른다. 재시도 단위는 "마지막 LLM 호출 재진입" 까지이고, 그 결과의 다운스트림 처리와 종결 정책은 일반 노드와 같다. 워크플로우 재실행과의 차이는 "같은 실행 안 노드 단위 재진입" 이지 "다운스트림 차단" 이 아니다.

## 구현 위치

- `codebase/backend/src/nodes/ai/ai-agent/ai-turn-executor.ts` (`buildMultiTurnFinalOutput`)
- `codebase/backend/src/nodes/ai/shared/llm-error-payload.ts` (`extractAiTurnErrorPayload`)
- `codebase/backend/src/modules/execution-engine/retry-turn.service.ts` (마지막 턴 재시도)

## Rationale

### 마지막 턴 재시도 성공 뒤 다운스트림으로 진행하는 이유

**문제**: 처음 구현은 `retry_last_turn` 으로 재진입한 턴이 성공해도 실행을 바로 `COMPLETED` 로 마감해 그 AI 노드의 다운스트림 노드(예: HTTP Request, Send Email)가 실행되지 않았다.

**결정**: 재시도가 성공하면 새로 만든 NodeExecution 은 일반 노드 `COMPLETED` 와 같이 다운스트림으로 진행한다. "성공한 노드는 출력 포트 다운스트림으로 진행한다" 는 엔진 기본 불변식을 그대로 적용한 것이다.

**기각한 대안**

- 다운스트림도 막기(처음 구현 유지): 재시도로 대화를 살린 뒤 나머지 분기를 따로 재실행해야 한다. "한 노드만 살리고 나머지 흐름은 그대로" 라는 재시도의 목적과 맞지 않는다.
- 별도 `execution.retry_last_turn_and_resume` 명령으로 나누기: 사용자가 두 재시도를 골라야 하는 부담이 생긴다. 재시도의 본질은 늘 "그 노드를 살리고 워크플로우를 정상 진행" 이라 나눌 이유가 없다.

### 멀티턴 에러 예시도 구현에 맞춘다

결정일: 2026-11-05

멀티턴 에러 예시도 단일 턴 에러와 같은 기준으로 구현 값에 맞췄다. 멀티턴도 같은 분류 함수를 거치고 이 함수는 `provider` · `statusCode` 를 만들어 넣지 않는다. 2026-11-01 정리([단일 턴 §Rationale](CLE-NODE-AGENT-OUTPUT-SINGLE.md#rationale))가 단일 턴 절만 고쳐 멀티턴 예시에 두 키가 남아 있었다.
