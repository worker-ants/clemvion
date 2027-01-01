---
id: "CLE-NODE-AGENT-OUTPUT-DEBUG"
title: "AI 에이전트 노드 출력 — 표시물과 LLM 호출 기록"
type: "design"
version: 7
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-AGENT-OUTPUT"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-AGENT-OUTPUT"]
area: "CLE-NODE-AI"
content_hash: "51981f54e98399bc51419aeecdf9fd5aaf8448ffa294d2c646584cf252f17b75"
read_as: "approved_fallback"
task: "CLE-T-53W6KV"
source_paths: []
mirror_sha256: "bd9ec2ff453ee596c134419ac7aa13cfbee2c20baf2622b509fa5963e6504db8"
etag: "sha256-d9e150191fb81395e7ff3150e396d976de65d8259cf50cf1415a0c6b35e89de6"
---
## 개요

이 문서는 [AI 에이전트 노드 출력과 디버그](CLE-NODE-AGENT-OUTPUT.md) 의 하위 문서로 표시 도구 페이로드 운반과 턴별 LLM 호출 기록(`meta.turnDebug`)을 정한다.

## 표시물 페이로드 운반

`presentationTools` 가 설정되고 LLM 이 표시 도구를 부른 턴에서 나오는 페이로드 구조다. 표시 도구 호출이 성공한 턴에서는 해당 `ai_assistant` 대화 기록 항목의 최상위 `presentations[]` 에 페이로드가 쌓이고, WebSocket `execution.ai_message` 누적 스냅샷에도 같은 구조가 나온다. 어떤 종결 케이스에서도(단일 턴·멀티턴 무관) 같게 나오며, 대화 기록 항목의 최상위 `presentations[]` 한 경로로 운반한다. `data?` 필드 안이 아니다. `data?` 는 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 의 `interaction.data` 스냅샷 단일 기준이라 뜻이 다른 데이터를 넣지 않는다.

**PresentationPayload 타입 (단일 기준)**

```ts
type PresentationPayload = {
  type: 'table' | 'chart' | 'carousel' | 'template' | 'form';
  toolCallId: string;               // LLM 의 tool_use block id — meta.presentationCalls[] 와 join key
  renderedAt: string;               // ISO 8601 UTC — server side timestamp
  payload: object;                  // 해당 presentation 노드 input schema 와 동일 shape (defaults overlay 후 최종값)
  truncation?: {                    // Carousel/Table 의 tail truncate 적용 시에만 set
    itemsTruncated?: boolean;
    rowsTruncated?: boolean;
    itemsTotalCount?: number;
    rowsTotalCount?: number;
  };
};
```

이 타입의 단일 기준 정의는 이 절이다. [대화 스레드](../CLE-IX/CLE-IX-THREAD.md) 는 교차 참조만 둔다.

```json
{
  "config": { "...": "(다른 케이스와 같음)" },
  "output": {
    "result": {
      "response": "비교 결과 표로 정리했어요. 영업이익률이 가장 높은 분기는 Q3 입니다.",
      "endReason": "out",
      "turnCount": 1,
      "presentations": [
        { "type": "table", "toolCallId": "call_t1", "renderedAt": "2026-05-22T03:00:00.000Z", "payload": { "...": "(table input schema 동일 shape)" } },
        { "type": "chart", "toolCallId": "call_c1", "renderedAt": "2026-05-22T03:00:00.500Z", "payload": { "...": "(chart input schema 동일 shape)" } }
      ]
    }
  },
  "meta": {
    "...": "(다른 케이스의 일반 메타)",
    "presentationCalls": [
      { "toolName": "render_table", "toolCallId": "call_t1", "status": "rendered", "bytes": 4823 },
      { "toolName": "render_chart", "toolCallId": "call_c1", "status": "rendered", "bytes": 12039 }
    ]
  },
  "port": "out",
  "status": "ended"
}
```

| 필드 | 타입 | 위치 | 설명 |
|---|---|---|---|
| `output.result.response` | string | 핸들러 반환 | LLM 텍스트 응답. 표시 도구 호출이 있어도 비어 있을 수 있다(예: 차트만 냄). 비면 `response: ""` |
| `output.result.presentations[]` | `PresentationPayload[]?` | 핸들러 반환 | 실행 내역 화면 복원용 에코. 종결 출력에 표시물이 있을 때만 싣고, 없으면 키 자체를 뺀다. 멀티턴은 대화 전체의 표시물을 만든 순서대로 싣는다([멀티턴 표시물 모으기](#멀티턴-표시물-모으기)). 단일 턴 정상 완료(위 예시), 멀티턴 종결(`buildMultiTurnFinalOutput`), 조건 출력(`buildConditionOutput`)이 모두 싣는다. |
| `meta.presentationCalls[]` | Array | 핸들러 누적 | 표시 도구 호출 기록. `[{ toolName, toolCallId, status: 'rendered' \| 'schema_violation' \| 'dropped' \| 'form_pending' \| 'form_submitted', bytes? }]` (Principle 2 메트릭) |
| `meta.presentationSchemaViolations[]` | Array? | 핸들러 누적 | 스키마 위반으로 조용히 버린 경우만 싣는다. `[{ toolName, toolCallId, issues, attempts }]` |
| 대화 기록 항목 `presentations[]` | `PresentationPayload[]` | 스레드 누적(1차 단일 기준) | 최상위 독립 필드이며 `data?` 가 아니다. 실제 페이로드 |

**복원용 에코**: 페이로드 본문의 1차 단일 기준은 대화 기록 항목의 최상위 `presentations[]` 다. 그래도 `output.result.presentations[]` 에 같은 데이터를 에코한다. 라이브 스레드 스냅샷을 싣지 않는 REST 경로(`/executions/:id` → NodeExecution.outputData)에서 실행 내역 화면이 페이로드를 복원하려면 NodeExecution 행 안에 데이터가 있어야 하기 때문이다. 스레드는 영속 때 NodeExecution 에 나눠 저장돼 복원할 수는 있지만 노드 간 조회가 N+1 이라 비용이 크다([대화 스레드](../CLE-IX/CLE-IX-THREAD.md)). 두 위치는 의도한 에코이며 Principle 1.1 직교성의 예외다. 백엔드는 도구 결과 하나를 그 턴의 대화 기록 항목과 이 에코에 함께 넣어 어긋남을 막는다. [대화 기록에서 제외한 노드](../CLE-IX/CLE-IX-THREAD-STORE.md#제외-설정)의 표시물은 이 에코에만 남는다. `meta.presentationCalls[]` 는 기록·메트릭만이며 이 에코와 무관하다.

**다운스트림 접근**

- `$thread.turns` 에서 `source === 'ai_assistant'` 인 턴의 `presentations` 로 접근한다.
- 보통은 `output.result.response` 텍스트만 보면 된다. 후속 노드(예: Send Email)가 페이로드를 직접 다루려면 스레드 접근이 1차다.

**`render_form` 의 멀티턴 운반**: `render_form` 이 불린 턴은 입력 대기 형식을 따르되 `output.interaction` 이 폼 미리보기를 싣고 `_resumeState.pendingFormToolCall.toolCallId` 가 설정된다. 사용자가 제출하면 재개 스냅샷이 `output.interaction.{type:'form_submitted', data, receivedAt}` 로 나오고, 다음 턴의 대화 기록 항목에 `source: 'presentation_user'` 누적이 일어난다(`ai_user` 가 아님).

## LLM 호출 기록 (`meta.turnDebug`)

실행 결과의 `meta.turnDebug` 배열에 들어가는 턴별 LLM 호출 기록이다. 프런트엔드 대화 인스펙터와 실행 상세의 Response·Request·LLM Usage 탭이 각 LLM 호출의 요청·응답·토큰 사용량을 보여 줄 때 쓴다. 탭 구성은 [실행 내역](../CLE-EXEC/CLE-EXEC-HISTORY.md) 이 정한다.

```json
"meta": {
  "turnDebug": [
    {
      "turnIndex": 1,
      "llmCalls": [
        {
          "requestPayload": { "model": "gpt-4o", "messages": [], "tools": [] },
          "responsePayload": { "model": "gpt-4o", "usage": { "inputTokens": 500, "outputTokens": 120 }, "toolCalls": [] },
          "durationMs": 1250
        },
        {
          "requestPayload": { "...tool result 포함...": "..." },
          "responsePayload": { "...최종 응답...": "..." },
          "durationMs": 800
        }
      ],
      "totalDurationMs": 2050,
      "toolCalls": [
        {
          "toolCallId": "call_abc123",
          "name": "kb_workspace_main",
          "providerKey": "kb",
          "status": "success",
          "durationMs": 1240
        }
      ],
      "ragSources": [
        { "documentId": "uuid", "chunkId": "uuid", "documentName": "Refund Policy", "content": "14-day refund window…", "score": 0.92 }
      ],
      "ragDiagnostics": {
        "attempted": true,
        "searchedKbCount": 1,
        "queriesUsed": ["refund window"],
        "resultCount": 1
      }
    }
  ]
}
```

- 한 턴에서 function calling 이 일어나면 `llmCalls` 에 항목이 여러 개 생긴다. 항목 하나가 LLM API 호출 하나다.
- 프런트엔드는 각 assistant 메시지를 그 턴의 N번째 LLM 호출과 짝지어 디버그 정보를 보여 준다.
- 실행 결과에 늘 들어간다. 실행 상세는 같은 워크스페이스 멤버면 Viewer 도 조회할 수 있고 이 값에 따로 접근 제어를 두지 않는다.
- `requestPayload` 에 시스템 프롬프트와 전체 대화 이력이 들어갈 수 있다. 자격 증명은 나가는 응답(REST·WS)에서 자동으로 마스킹한다([응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)). DB 와 표현식에는 원문이 남는다.
- 각 턴 항목의 `ragSources` 는 그 턴에 부른 지식 저장소 도구의 청크 delta, `ragDiagnostics` 는 그 턴 한정 진단이다. 노드 전체 누적은 `meta.ragSources`·`meta.ragDiagnostics` 이다. [보관 범위](#멀티턴-기록의-보관-범위) 를 넘어 지운 턴이 없으면 턴 delta 의 합이 전체 누적과 같다.
- 턴 항목에는 `mcpDiagnostics` 가 없다. MCP 진단은 노드의 `meta.mcpDiagnostics` 에만 싣는다. 멀티턴에서는 턴마다 새로 모으고 조건이나 최대 턴으로 끝난 출력에 마지막 턴의 값만 싣는다. 입력 대기 · 사용자 종료 · 에러 출력에는 없다.
- `toolCalls`(선택)는 그 턴에 실행한 provider 도구(지식 저장소·MCP)별 기록 `{ toolCallId, name, providerKey, status: 'success' | 'error', durationMs, startedAt?, finishedAt?, error? }` 다. `startedAt?`·`finishedAt?` 는 도구 실행 시작·종료 절대 시각(ISO8601, 둘 다 선택)이다([WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md) 과 맞춤). 타입 단일 기준은 `ai-agent/ai-turn-executor.ts` 의 `interface ToolCallTrace` 다. 조건 도구와 일반 도구 stub 은 바로 결과를 만들어 넣지 않는다. provider 가 예외를 던져도 핸들러가 받아 `'error'` 로 표시하고, LLM 에는 정리한 에러 내용을 그대로 넘기며 턴은 계속한다. 대화 인스펙터 도구 항목의 성공·에러 배지의 권위 출처이며, WS `execution.tool_call_started`·`execution.tool_call_completed` 가 유실돼도 클라이언트는 이 데이터로 복구한다.
- 멀티턴의 기록은 턴이 바뀌어도 이어진다. 보관 범위는 [멀티턴 기록의 보관 범위](#멀티턴-기록의-보관-범위) 가 정한다. LLM 호출 실패로 끝난 턴은 [실패한 턴의 기록](#실패한-턴의-기록)을 따른다.
- 공통 타입: 각 `llmCalls[]` 항목은 공통 `LlmCallRecord`(`codebase/backend/src/shared/llm-tracing/llm-call-record.ts`, AI 에이전트와 정보 추출기 공유)다. `requestPayload`·`responsePayload`·`durationMs` 외에 `startedAt?`·`finishedAt?`(ISO 8601 wall-clock)도 가질 수 있고 모든 필드가 선택이다. 턴 항목은 기본 `TurnDebugEntry`(`{ turnIndex, llmCalls?, totalDurationMs? }`)에 진단 delta(`toolCalls?`·`ragSources?`·`ragDiagnostics?`)를 더한 상위 집합이다([AI 노드 공통](CLE-NODE-AI-COMMON.md)).

### 멀티턴 기록의 보관 범위

입력 대기 출력의 `meta.turnDebug` 에 지금까지의 기록을 저장하고 다음 턴이 그 배열을 읽어 잇는다. 서버가 다시 시작한 뒤의 재개와 마지막 턴 재시도에서도 같다. 읽어 오는 위치는 [입력 대기와 재개 상태](../CLE-EXEC/CLE-EXEC-STATE-RESUME.md#보존-예외-_resumecheckpoint) 가 정한다. AI 에이전트와 정보 추출기에 같은 규칙을 쓴다.

1. 최근 50턴만 남긴다.
2. 방금 끝난 턴을 뺀 나머지 기록을 JSON 으로 바꾼 길이가 256,000자를 넘으면 오래된 호출부터 `requestPayload` 를 뺀다. 응답 · 토큰 · 소요 시간 · 도구 · 참조 기록은 남는다. 화면의 Request 탭에는 「요청 페이로드 없음」이 표시된다.
3. 요청을 모두 빼도 넘으면 오래된 턴부터 지운다.
4. 방금 끝난 턴은 크기와 상관없이 그대로 둔다. `execution.ai_message` 이벤트가 이 턴의 기록을 쓴다.

노드 전체의 토큰 합계와 참조 누적은 따로 저장하므로 턴을 지워도 줄지 않는다. SOP 에이전트는 이 규칙을 쓰지 않는다. 보관 턴 수는 [출력과 절차 추적 — LLM 호출 기록](CLE-NODE-SOP-OUTPUT.md#llm-호출-기록) 이 정한다.

### 실패한 턴의 기록

멀티턴의 한 턴이 LLM 호출 실패로 끝나면 그 턴에서 이미 끝난 호출의 기록과 토큰을 에러 출력에 싣는다. AI 에이전트와 정보 추출기에 같은 규칙을 쓴다. 다른 문서는 이 절을 링크한다.

| 값 | 에러 출력에 싣는 내용 |
| --- | --- |
| `meta.turnDebug` | 실패한 턴에서 끝난 LLM 호출과 provider 도구 호출의 기록을 마지막 항목으로 더한다. `turnIndex` 는 실패하기 전 `turnCount` 에 1을 더한 값이다. 실패한 호출은 응답이 없어 넣지 않는다 |
| `meta` 의 토큰 합계 | 실패한 턴에서 성공한 LLM 호출까지 더한다 |
| `meta.toolCalls`·`ragSources`·`ragDiagnostics`(AI 에이전트) | 실패한 턴까지의 누계 |
| `output.result.messages` | 실패한 턴의 메시지까지 싣는다. 고객 입력, 도구를 부른 AI 메시지, 도구 결과다 |
| `output.result.turnCount`·`response`·`presentations`(AI 에이전트), `turnCount`·`extracted`(정보 추출기) | 실패하기 전 턴의 값 그대로다. 실패한 턴에서 만든 표시물은 싣지 않는다 |
| `_retryState`(AI 에이전트) | 실패하기 전의 값만 싣는다. 다시 보낼 고객 입력은 `lastUserMessage` 에 따로 둔다 |

- **메시지를 함께 싣는 이유**: 실행 내역 화면은 저장된 메시지에서 턴을 세어 기록을 붙인다([표시물과 턴 기록을 붙일 메시지](../CLE-EXEC/CLE-EXEC-HYDRATION.md#표시물과-턴-기록을-붙일-메시지)). 실패한 턴의 메시지가 없으면 그 턴의 기록을 붙일 자리가 없다.
- **재시도**: 재시도하는 턴은 실패한 행의 `meta.turnDebug` 에서 `turnIndex` 가 `turnCount` 이하인 기록만 이어받는다. 토큰도 `_retryState` 의 값에서 이어 센다. 그래서 실패한 턴의 기록과 토큰을 두 번 세지 않는다. 실패한 행의 출력은 바꾸지 않는다.
- **끝난 호출이 없을 때**: 턴의 첫 LLM 호출이나 그 앞의 롤링 요약 호출이 실패하면 더할 기록과 토큰이 없다. AI 에이전트의 에러 출력은 앞 턴까지의 값 그대로다. 그래서 `output.result.messages` 에 그 턴의 고객 입력이 없다. 정보 추출기는 이때도 재개 턴의 고객 입력을 `output.result.messages` 에 싣는다.
- **막힌 빈 답**: AI 에이전트의 [막힌 빈 답](CLE-NODE-AGENT-ERROR.md#막힌-빈-답)은 응답이 온 호출이라 턴의 첫 호출이어도 끝난 호출로 센다. 그래서 기록과 토큰, 고객 입력을 에러 출력에 싣는다. 빈 AI 메시지는 `output.result.messages` 에 넣지 않는다.
- **정보 추출기의 첫 턴**: 기록과 토큰만 싣는다. 이 출력에는 `output.result` 가 없다([정보 추출기 노드 출력 「에러」](CLE-NODE-EXTRACTOR-OUTPUT.md#에러-error)).
- **대상이 아닌 경우**: 노드가 취소로 끝나면 에러 출력을 만들지 않는다. AI 에이전트의 턴이 LLM 호출이 아닌 예외로 끝나면 앞 턴까지의 값만 싣는다.

SOP 에이전트도 실패한 턴의 기록을 싣는다. 이 노드의 규칙은 [출력과 절차 추적 — LLM 호출 기록](CLE-NODE-SOP-OUTPUT.md#llm-호출-기록) 이 정한다.

### 멀티턴 표시물 모으기

재개 상태의 `allPresentations` 에 앞 턴까지의 표시물을 본문째 싣는다. 입력 대기의 `_resumeCheckpoint` 와 마지막 턴 재시도의 `_retryState` 에도 같은 배열을 저장한다. 대화가 끝나면 여기에 마지막 턴의 표시물을 더해 `output.result.presentations[]` 를 만든다.

- 앞 턴의 표시물을 JSON 으로 바꾼 길이의 합이 1,000,000자를 넘으면 오래된 것부터 뺀다. 방금 끝난 턴의 표시물은 크기와 상관없이 남긴다.
- 입력 대기 출력의 `output.result.presentations[]` 에는 그 턴의 표시물만 싣는다.
- 실행 내역 화면은 표시물마다 `toolCallId` 로 턴을 찾아 그 턴의 AI 메시지에 붙인다([표시물과 턴 기록을 붙일 메시지](../CLE-EXEC/CLE-EXEC-HYDRATION.md#표시물과-턴-기록을-붙일-메시지)).

## Rationale

### LLM 호출 기록은 저장 출력의 `meta.turnDebug` 한 곳에만 둔다

결정일: 2026-12-31

멀티턴 노드는 턴마다 상태를 저장하고 메모리를 비운다. 다음 턴은 `_resumeCheckpoint` 로 상태를 다시 만드는데 여기에 턴별 기록과 표시물이 없었다. 그래서 대화가 끝나면 마지막 턴의 LLM 호출 기록과 표시물만 남았다.

- 기록은 입력 대기 출력의 `meta.turnDebug` 에 이미 싣기로 한 값이다. 체크포인트에도 실으면 같은 행에 같은 배열이 두 번 저장된다. 그래서 다음 턴이 출력의 배열을 읽는다.
- SOP 에이전트는 체크포인트에 기록을 싣는다. 이 노드의 체크포인트는 따로 정한 형식이고 저장 방식을 바꿀 이유가 없어 그대로 둔다.

### 실패한 턴의 호출도 기록과 합계에 넣는다

결정일: 2026-12-31

멀티턴에서 LLM 호출 실패로 끝난 턴의 앞선 호출을 턴별 기록과 토큰 합계에 모두 넣는다(NERV Task `CLE-T-A4AF6S`).

같은 날 먼저 내린 결정은 둘 다 빼는 것이었다. 에러 출력을 그 턴이 시작되기 전의 상태로 만들어서 실패한 턴의 값이 없었고 한쪽에만 넣으면 두 값이 어긋나기 때문이었다. 다음 이유로 바꿨다.

- 호출마다의 토큰은 [LLM 사용량 기록](../CLE-AI/CLE-AI-USAGE.md)에 남아 사용량 통계에서 빠지지 않는다. 하지만 요청과 응답 원문은 노드 출력에만 남는다. 기록을 빼면 실행 내역에서 실패하기 직전의 호출을 볼 수 없다.
- 단일 턴은 실패 전에 성공한 호출의 토큰과 기록을 버리지 않기로 했다([AI 에이전트 노드 — 에러와 타임아웃](CLE-NODE-AGENT-ERROR.md#단일-턴-llm-호출-실패를-error-포트로-보낸-이유)). SOP 에이전트도 실패한 턴의 기록을 싣는다. 같은 원칙을 멀티턴에도 쓴다.
- 기록과 합계에 모두 넣으면 두 값이 어긋나지 않는다.
- 끝난 호출이 없는 턴에서는 AI 에이전트의 에러 출력을 바꾸지 않는다. 붙일 기록이 없어 고객 입력을 더할 이유가 없다. 재시도할 수 있는 에러면 고객 입력은 `_retryState.lastUserMessage` 에 있다. 정보 추출기는 이 결정 전부터 고객 입력을 실어서 그대로 둔다.
- 앞 결정에는 실패한 턴의 기록을 엔진까지 넘길 길이 없다고 적었다. AI 에이전트도 SOP 에이전트처럼 완성한 에러 출력을 턴 에러에 실으면 된다([재개 턴 에러 마감](../CLE-EXEC/CLE-EXEC-STATE-TURNFAIL.md#마감-순서)). 정보 추출기는 에러 출력을 턴 결과로 돌려주므로 넘길 필요가 없다.

기각한 대안은 다음과 같다.

- 둘 다 빼는 앞 결정을 유지하는 방법. 위의 이유로 쓰지 않았다.
- 핸들러가 기록과 토큰만 넘기고 엔진이 출력에 합치는 방법. 엔진이 노드마다 다른 상태 필드를 알아야 한다. 턴 전 상태에 합치면 `_retryState` 에도 섞여 재시도할 때 두 번 더해진다.
- 기록만 더하고 메시지는 그대로 두는 방법. 화면은 마지막 기록의 번호가 메시지에서 센 턴 수보다 크면 앞 메시지가 지워진 대화로 보고 뒤에서부터 맞춘다. 그러면 모든 기록이 한 턴씩 앞 메시지에 붙는다.

### 표시물은 본문째 재개 상태에 싣는다

결정일: 2026-12-31

- 입력 대기 출력에는 그 턴의 표시물만 싣는다. 그래서 다음 턴이 출력에서 앞 턴의 표시물을 읽을 수 없다.
- 같은 표시물을 두 번 저장하는 행이 있다. 입력 대기 행에는 방금 끝난 턴의 표시물이, 재시도할 수 있는 에러로 끝난 행에는 대화 전체의 표시물이 출력과 재개 상태에 함께 들어간다. 표시물 하나는 1MB 까지 커질 수 있고 턴마다 행을 다시 쓰므로 앞 턴의 합계를 1,000,000자로 제한했다.
- 재개 상태에 대화 기록의 순번만 싣고 끝날 때 대화 기록에서 본문을 모으는 방법은 쓰지 않았다. 대화 기록에서 제외한 노드는 항목을 쌓지 않아 표시물을 찾을 곳이 없다.
- 노드 ID 로 대화 기록을 걸러 모으는 방법도 쓰지 않았다. 반복 안에서 같은 노드가 여러 번 돌면 앞 실행의 표시물이 섞인다.

### 오래된 요청부터 빼서 크기를 제한한다

결정일: 2026-12-31

요청에는 그때까지의 대화 전체와 도구 정의가 들어간다. 턴이 늘수록 앞 대화를 되풀이해 담으므로 50턴 제한만으로는 행 하나가 수백만 자까지 커진다. 시스템 프롬프트 2,000자, 도구 다섯, 턴마다 호출 두 번인 대화를 흉내 내 재면 50턴에 약 520만 자였다. 위 규칙을 적용하면 50턴을 모두 남기면서 약 44만 자가 된다.

- 턴을 통째로 지우는 대신 요청부터 뺀다. 오래된 요청의 내용은 최근 턴의 요청에 대부분 다시 들어 있고 응답 · 토큰 · 참조 기록은 다른 곳에 없다.
- 턴을 통째로 지운 대화에서는 남은 턴의 합이 노드 전체의 누적값보다 작다. 합계는 `meta` 의 누적값으로 본다.
- 요청을 아예 저장하지 않는 방법은 쓰지 않았다. Request 탭은 최근 턴의 문제를 볼 때 필요하다.
- 한도를 128,000자로 두면 검색 결과가 많은 대화에서 50턴 가운데 23턴만 남아 두 배로 정했다.
