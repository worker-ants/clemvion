---
id: "CLE-NODE-SOP-OUTPUT"
title: "SOP 에이전트 노드 — 출력과 절차 추적"
type: "design"
version: 5
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-SOP"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-SOP"]
area: "CLE-NODE-AI"
content_hash: "c8a489eb3d4cabc39d5b7a88a0e8def56753cdf6862e493a89ebe33c62712fe3"
read_as: "approved"
task: null
source_paths: []
mirror_sha256: "512ae920cb00cdd00fc4a9ceb224cdab703e8c890c5c5fd6026580e333025fd7"
etag: "sha256-dd999d3c5f2ffb13b9b1ecb7187b1074dd75e92e37c874be95c31d729aa2253b"
---
## 개요

이 문서는 [SOP 에이전트 노드](CLE-NODE-SOP.md)의 하위 문서로 노드 출력의 모양, 처리 넘김 출력, 종료 사유 도메인, LLM 호출 기록, 실행 결과의 「절차 추적」 탭을 정한다. 이 문서가 맡는 요구사항은 부모 문서의 「하위 문서」 절에 있다.

출력은 [AI 노드 공통 — 출력 · 에러 · 토큰 회계](CLE-NODE-AI-COMMON-OUTPUT.md)의 세 묶음(`output.result` · `output.error` · `output.interaction`)을 따른다. 추적 이벤트의 이름 · 필드 · 저장 시점은 [SOP 추적과 평가 — 추적 이벤트](../CLE-SOP/CLE-SOP-EVAL-TRACE.md)가, 평가는 [SOP 추적과 평가](../CLE-SOP/CLE-SOP-EVAL.md)가 정한다. 이 문서는 탭이 그 이벤트를 어떻게 보여 주는지만 정한다.

## 출력 케이스

| 케이스 | 상태 · 포트 | `output` | `endReason` |
| --- | --- | --- | --- |
| 입력 대기 | `waiting_for_input`, `meta.interactionType` 은 `ai_conversation` | `result` | `null` |
| 확인 카드 대기 | `waiting_for_input`, `meta.interactionType` 은 `sop_confirmation` | `result` | `null` |
| 재개 직후 | `resumed`(일시), `meta.interactionType` 은 `ai_conversation` | `result` · `interaction` | `null` |
| 모두 끝남 | `ended`, `completed` 포트 | `result` | `completed` |
| 처리 넘김 | `ended`, `handoff` 포트 | `result`(`handoff` 채움) | `handoff` |
| 고객 종료 | `ended`, `user_ended` 포트 | `result` | `user_ended` |
| 최대 턴 | `ended`, `max_turns` 포트 | `result` | `max_turns` |
| 에러 | `ended`, `error` 포트 | `error` · `result` | `error` |
| 취소 | 출력 없음. 노드 실행이 `cancelled` | 없음 | 없음 |
| 재개 정리 | 노드 출력 없음. 엔진이 노드 실행을 `failed` 로 정리한다 | 없음 | 없음 |

- 「에러」 행은 출력의 모양이다. 첫 진입 확인 실패와 재개 턴 에러가 모두 이 모양으로 나간다. 노드 실행은 두 경우 모두 엔진이 `failed` 로 마감하고 그 출력을 `execution.node.failed` 에 싣는다. 그 뒤의 진행만 다르다.
- 첫 진입 확인 실패는 대화가 시작되기 전이라 `result` 에 빈 요청 건 목록과 `turnCount: 0` 만 싣는다. 대기에 들어가기 전이므로 일반 노드의 `error` 포트 규칙을 따른다. 연결선이 있으면 다음 노드로 가고 없으면 워크플로우를 멈춘다([노드 에러 처리 정책](../CLE-NODE/CLE-NODE-ERROR.md#2-에러-포트로-라우팅)).
- 재개 턴 에러는 AI 에이전트 멀티턴과 같이 실행을 바로 `failed` 로 끝낸다. `error` 포트에 연결선이 있어도 다음 노드는 돌지 않는다. 마지막 턴 재시도는 이렇게 실패한 실행에서 시작한다([AI 에이전트 노드 출력 — 멀티턴](CLE-NODE-AGENT-OUTPUT-MULTI.md#멀티턴-에러-error)).
- 핸들러는 재개 턴의 에러 출력을 정상 턴 결과로 돌려주지 않고 엔진의 턴 에러 처리에 넘긴다. 정상 결과로 돌려주면 노드 실행이 `completed` 로 끝난다.
- 취소는 재개 턴을 시작하기 전에 실행이 이미 중지된 경우다. 엔진이 턴을 돌리지 않고 노드 실행을 `cancelled` 로 표시한다. 엔진이 노드 취소 신호를 넘기고 그 신호가 중단된 경우도 같다. 이 경우는 앞으로 엔진이 신호를 넘길 때의 계약이다. 실행 중지 · 실행 시간 한도 · 안전 종료는 진행 중인 턴을 끊지 않는다([실행과 확인 카드 — 시간 한도와 취소](CLE-NODE-SOP-EXEC.md#시간-한도와-취소)).
- 재개 정리는 체크포인트를 읽을 수 없는 재개다. 노드는 에러 코드를 내지 않고 엔진이 실행을 `cancelled`, 노드 실행을 `failed` 로 정리한다([실행과 확인 카드 — 턴 처리](CLE-NODE-SOP-EXEC.md#턴-처리)).

## 설정 에코

노드는 매 턴 `context.rawConfig` 에서 아래 키를 하나씩 나열해 `config` 에 싣는다([명시 나열](../CLE-NODE/CLE-NODE-OUTPUT-ECHO.md#명시-나열)). 행의 표기는 [설정 에코 표의 범례](../CLE-NODE/CLE-NODE-OUTPUT-ECHO.md#설정-에코-표의-범례)를 따른다.

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `config.procedureBookId` | string | 절차집 ID |
| `config.procedureBookName?` | string | 설정하지 않으면 캔버스 요약이 절차집 ID 를 보인다 |
| `config.connections?` | object | 서비스 유형마다 고른 통합 ID(`http` · `cafe24` · `makeshop`). 설정하지 않으면 연결이 없는 것과 같다 |
| `config.llmConfigId` | string | 판단용 모델 설정 |
| `config.model?` | string | 설정하지 않으면 모델 설정의 기본 모델과 같다 |
| `config.replyLlmConfigId?` | string | 설정하지 않으면 판단용 설정과 같다 |
| `config.replyModel?` | string | 설정하지 않으면 응답 작성용 설정의 기본 모델과 같다. 응답 작성용 설정이 비면 쓰지 않는다 |
| `config.maxTransitionsPerTurn` | number | 핸들러가 기본값 10 을 채운다 |
| `config.maxTurns` | number | 핸들러가 기본값 30 을 채운다. 0 은 제한 없음 |
| `config.toolTimeoutSec` | number | 핸들러가 기본값 30 을 채운다 |

- 통합 ID 는 설정 에코에만 있고 `output` 에는 싣지 않는다([Principle 1.1](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-11-설정과-출력-값은-겹치지-않는다)). 자격 증명은 어디에도 싣지 않는다.
- `model` · `replyModel` 이 표현식이면 원문을 싣는다. 평가한 판단용 모델은 `meta.model` 에 있다.

## `output.result`

```ts
interface SopAgentResult {
  sessionId: string;                      // 첫 진입에서 만든 대화 ID
  endReason: SopAgentEndReason | null;    // 대기 중이면 null
  definitionVersion: number | null;       // 마지막 턴에 쓴 승인 버전
  turnCount: number;
  message: string;                        // 마지막 응답
  messages: unknown[];                    // AI 에이전트 멀티턴과 같은 형식
  cases: SopCaseOutput[];
  handoff: SopHandoffOutput | null;
  principal: {
    userId: string;
    method: 'hmac';
    source: { service: 'cafe24'; mallId: string } | null;  // 회원 ID 출처
  } | null;
}

interface SopCaseOutput {
  caseId: string;
  concept: string;
  procedure: string | null;               // 지금 절차, 끝났으면 마지막 절차
  status: string;                         // 요청 건 상태
  actions: Array<{
    tool: string; api: string; callId: string;
    outcome: 'ok' | 'mocked' | string;    // 실패면 errorClass
    id?: string;                          // 만든 대상 ID
  }>;
  values: Record<string, { value: unknown; source: string }>;
}
```

- `cases` 는 세션의 모든 요청 건이다. 응답과 노드 출력에서 빼기로 한 요청 건은 싣지 않는다([요청 건과 절차 진행](../CLE-SOP/CLE-SOP-TURN-CASE.md#한-메시지의-여러-요청-1단계)).
- 노드가 포트로 나갈 때 `idle` 요청 건은 `done` 으로 바꾼다. `handoff` 면 할 일이 남은 다른 요청 건은 `handed_off` 다. `user_ended` · `max_turns` · `error` 면 진행 중 상태를 그대로 싣는다. `user_ended` · `max_turns` 면 어디서 멈췄는지 다음 노드가 볼 수 있다. 재개 턴 에러는 다음 노드로 가지 않으므로 실패한 노드 실행의 출력에서 본다.
- `done` 은 실행했다는 뜻이 아니다. 실행 여부는 `actions` 의 `outcome` 으로 판단한다.
- `values` 의 키는 절차집이 정한 필요 값 이름이다. `source` 는 [값 출처와 검증](../CLE-SOP/CLE-SOP-TURN-VALID.md)의 출처 태그다. 이 `source` 는 문자열이다. `principal.source` 와 `identity.source` 는 회원 ID 출처를 담은 객체라서 이름만 같고 뜻이 다르다.
- `principal` 은 이번 실행에 쓴 검증된 고객이다. 고객이 없으면 `null` 이다. 대기 출력에도 같은 값을 싣는다.
- `principal.source` 는 회원 ID 출처다. 웹채팅 트리거가 검증한 `identity.source` 를 그대로 옮기고 출처가 없으면 `null` 이다([회원 ID 출처](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#회원-id-출처)).
- 자격 증명은 싣지 않는다. 통합 ID 와 연결 맵은 [설정 에코](#설정-에코)에만 있다.

## 출력 예시

케이스마다 [노드 출력 규약 Principle 11](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-11-출력-예시-작성-규칙)의 형식으로 쓴다. 첫 케이스 뒤로는 앞 케이스와 같은 부분과 `messages` · `turnDebug` 를 `"..."` 로 줄였다. 재개 체크포인트는 [실행과 확인 카드 — 재개 체크포인트](CLE-NODE-SOP-EXEC.md#재개-체크포인트)가 정하고 예시에서 뺐다.

### Case: 입력 대기

```json
{
  "config": {
    "procedureBookId": "01a23b00-0000-7000-8000-0000000000b1",
    "procedureBookName": "Cafe24 CS 표준",
    "connections": { "cafe24": "01a23b00-0000-7000-8000-0000000000c1" },
    "llmConfigId": "01a23b00-0000-7000-8000-0000000000d1",
    "model": "gpt-4o-mini",
    "maxTransitionsPerTurn": 10,
    "maxTurns": 30,
    "toolTimeoutSec": 30
  },
  "output": {
    "result": {
      "sessionId": "01a23c00-0000-7000-8000-000000000001",
      "endReason": null,
      "definitionVersion": 12,
      "turnCount": 1,
      "message": "반품하실 주문번호를 알려 주세요.",
      "messages": ["..."],
      "cases": [
        { "caseId": "c-1", "concept": "return", "procedure": "proc.return.create", "status": "active", "actions": [], "values": {} }
      ],
      "handoff": null,
      "principal": { "userId": "member1029", "method": "hmac", "source": { "service": "cafe24", "mallId": "myshop" } }
    }
  },
  "meta": {
    "durationMs": 2100,
    "model": "gpt-4o-mini",
    "inputTokens": 900,
    "outputTokens": 60,
    "totalTokens": 960,
    "thinkingTokens": 0,
    "interactionType": "ai_conversation",
    "turnDebug": [{ "turnIndex": 1, "llmCalls": ["..."], "totalDurationMs": 2100 }]
  },
  "status": "waiting_for_input"
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `config.*` | | [설정 에코](#설정-에코) |
| `output.result` | SopAgentResult | 첫 진입 대기는 `message` 가 `""`, `turnCount` 가 0, `cases` 가 빈 배열이다 |
| `meta.*` 토큰 · `durationMs` | number | 노드 진입부터 지금까지 성공한 LLM 호출의 합. `meta.model` 은 판단용 모델이다 |
| `meta.turnDebug` | TurnDebugEntry[] | 최근 50턴([LLM 호출 기록](#llm-호출-기록)) |
| `conversationConfig.pendingChoices?` | SopPendingChoice[] | 핸들러 출력에는 없다. 핸들러는 선택지를 `_resumeState.pendingChoices` 에 싣는다. 이 키는 엔진이 대기 저장 출력과 대기 이벤트 `nodeOutput` 에 얹는 wire 전용 키다([노드 출력 규약 4.3](../CLE-NODE/CLE-NODE-OUTPUT-FLOW.md#43-입력-대기-상태의-출력-값-노드별)). 선택지가 있을 때만 있다([선택지](CLE-NODE-SOP-CARD.md#선택지)) |
| `status` | `"waiting_for_input"` | 엔진이 실행을 멈춘다 |

### Case: 확인 카드 대기

```json
{
  "config": { "procedureBookId": "01a23b00-0000-7000-8000-0000000000b1", "...": "(입력 대기와 같은 구조)" },
  "output": {
    "result": { "...": "(입력 대기와 같은 구조)", "turnCount": 3, "message": "아래 내용으로 반품을 접수할까요?" }
  },
  "meta": { "...": "(입력 대기와 같은 구조)", "interactionType": "sop_confirmation" },
  "status": "waiting_for_input",
  "_resumeState": { "pendingConfirmations": [ { "...": "(확인 카드, CLE-NODE-SOP-EXEC 「대기 출력」)" } ], "pendingChoices": [], "...": "(재개 상태의 나머지 필드)" }
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `meta.interactionType` | `"sop_confirmation"` | 확인 카드 대기 표면. 카드 목록은 [대기 출력](CLE-NODE-SOP-CARD.md#대기-출력)의 `conversationConfig.pendingConfirmations` 로 나간다. 외부 표면에서는 `ai_conversation` 으로 합친다 |
| `_resumeState` | object(최상위) | 재개 상태. 핸들러는 카드를 `pendingConfirmations`, 선택지를 `pendingChoices` 에 싣는다. 엔진은 노드 실행 행에 저장할 때 이 필드를 지운다 |
| `conversationConfig` | object | 핸들러 출력에는 없다. 엔진이 대기 저장 출력과 대기 이벤트 `nodeOutput` 에 얹는 wire 전용 키다([노드 출력 규약 4.3](../CLE-NODE/CLE-NODE-OUTPUT-FLOW.md#43-입력-대기-상태의-출력-값-노드별)). 카드 · 선택지가 있을 때만 있다. `pendingConfirmations` 는 카드, `pendingChoices` 는 선택지다. 선택지는 카드와 함께 있을 때도 싣는다. 엔진이 재개 때 직전 대기 저장 출력의 `conversationConfig` 에서 카드 · 선택지를 재개 상태로 되돌려 넣는다. EIA 상태 조회는 `context.nodeOutput.conversationConfig` 로 내보낸다. 재개 체크포인트(`_resumeCheckpoint`)에는 넣지 않는다 |

### Case: 재개 직후

확인 카드 응답으로 재개한 턴이다. 엔진이 직전 대기 스냅샷을 이어 만들고 턴 처리 전에 한 번 낸다([AI 에이전트 노드 출력 — 멀티턴](CLE-NODE-AGENT-OUTPUT-MULTI.md)).

```json
{
  "config": { "...": "(입력 대기와 같은 구조)" },
  "output": {
    "result": { "...": "(직전 대기와 같은 구조)" },
    "interaction": {
      "type": "form_submitted",
      "data": { "decision": "confirm", "caseId": "c-1", "actionId": "a-3", "version": 12, "via": "sop_confirmation" },
      "receivedAt": "2026-12-04T06:42:01.123Z"
    }
  },
  "meta": { "...": "(직전 대기와 같은 구조)", "interactionType": "ai_conversation", "durationMs": 0 },
  "status": "resumed"
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `output.interaction.type` | `"message_received"` \| `"form_submitted"` | 메시지와 선택지 버튼은 `message_received`, 확인 카드 응답은 `form_submitted` |
| `output.interaction.data` | object | 메시지는 `{ content, role: "user" }`. 카드 응답은 `formData` 의 `decision` · `caseId` · `actionId` · `version` · `changes?` 에 `via: "sop_confirmation"` 을 더한 것이다([응답](CLE-NODE-SOP-CARD.md#응답)) |
| `meta.interactionType` | `"ai_conversation"` | 메시지 · 선택 · 카드 응답 어느 것으로 재개해도 같다. 직전 대기가 `sop_confirmation` 이어도 같다. 크래시 재구동과 대기 판정이 이 값으로 AI 대화 재개 스냅샷을 찾는다([입력 대기와 재개](../CLE-EXEC/CLE-EXEC-STATE-RESUME.md#대기-진입-직전의-읽기-창-정규화)) |
| `meta.*` 나머지 | | 직전 대기의 값을 잇고 `durationMs` 는 0 이다 |
| `status` | `"resumed"` | 일시 표지. 턴이 끝나면 대기나 끝난 출력이 덮는다 |

### Case: 모두 끝남

Cafe24 반품 요청(`returnrequests_create`)을 부른 대화다. 반품 요청 응답에는 만든 대상 ID 가 없어서 action 에 `id` 가 없다.

```json
{
  "config": { "...": "(입력 대기와 같은 구조)" },
  "output": {
    "result": {
      "sessionId": "01a23c00-0000-7000-8000-000000000001",
      "endReason": "completed",
      "definitionVersion": 12,
      "turnCount": 4,
      "message": "반품 요청을 접수했습니다. 쇼핑몰에서 확인한 뒤 처리됩니다.",
      "messages": ["..."],
      "cases": [
        {
          "caseId": "c-1",
          "concept": "return",
          "procedure": "proc.return.create",
          "status": "done",
          "actions": [
            { "tool": "orders.createReturn", "api": "cafe24 returnrequests_create", "callId": "c-7", "outcome": "ok" }
          ],
          "values": {
            "주문번호": { "value": "20261201-0000011", "source": "api" },
            "사유구분": { "value": "K", "source": "user-classified" }
          }
        }
      ],
      "handoff": null,
      "principal": { "userId": "member1029", "method": "hmac", "source": { "service": "cafe24", "mallId": "myshop" } }
    }
  },
  "meta": { "durationMs": 3400, "model": "gpt-4o-mini", "inputTokens": 5200, "outputTokens": 410, "totalTokens": 5610, "thinkingTokens": 0, "interactionType": "ai_conversation", "turnDebug": ["..."] },
  "port": "completed",
  "status": "ended"
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `output.result.cases[].status` | string | 포트로 나갈 때 `idle` 은 `done` 으로 바꾼다 |
| `output.result.cases[].actions[].outcome` | string | `ok` · `mocked` 또는 실패 분류. 실행 여부는 이 값으로 판단한다 |
| `output.result.cases[].actions[].id?` | string | 만든 대상 ID. 만든 대상이 없으면 없다 |
| `output.result.principal.source` | object \| null | 회원 ID 출처. 출처가 없으면 `null` 이다 |
| `port` | `"completed"` | 시스템 포트 |
| `status` | `"ended"` | |

### Case: 처리 넘김

```json
{
  "config": { "...": "(입력 대기와 같은 구조)" },
  "output": {
    "result": {
      "...": "(모두 끝남과 같은 구조)",
      "endReason": "handoff",
      "cases": [
        { "caseId": "c-1", "concept": "return", "procedure": "proc.return.create", "status": "handed_off", "actions": [], "values": { "주문번호": { "value": "20261201-0000011", "source": "api" } } }
      ],
      "handoff": {
        "reason": "approval_required",
        "caseId": "c-1",
        "values": { "주문번호": { "value": "20261201-0000011", "source": "api" } },
        "pendingAction": {
          "tool": "orders.createReturn",
          "api": "cafe24 returnrequests_create",
          "args": { "orderNo": { "value": "20261201-0000011", "source": "api" } },
          "level": "approve"
        },
        "detail": {}
      }
    }
  },
  "meta": { "...": "(모두 끝남과 같은 구조)" },
  "port": "handoff",
  "status": "ended"
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `output.result.handoff` | SopHandoffOutput | 아래 [처리 넘김 출력](#처리-넘김-출력) |
| `output.result.cases[].status` | string | 할 일이 남은 다른 요청 건은 `handed_off` 다 |
| `port` | `"handoff"` | 시스템 포트 |

### Case: 고객 종료

```json
{
  "config": { "...": "(입력 대기와 같은 구조)" },
  "output": { "result": { "...": "(모두 끝남과 같은 구조)", "endReason": "user_ended", "handoff": null } },
  "meta": { "...": "(모두 끝남과 같은 구조)" },
  "port": "user_ended",
  "status": "ended"
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `output.result.cases[].status` | string | 진행 중 상태를 그대로 싣는다 |
| `meta.turnDebug` | TurnDebugEntry[] | 대화 종료 명령으로 끝나면 LLM 을 부르지 않아 항목이 늘지 않는다 |
| `port` | `"user_ended"` | 시스템 포트 |

### Case: 최대 턴

```json
{
  "config": { "...": "(입력 대기와 같은 구조)", "maxTurns": 30 },
  "output": { "result": { "...": "(모두 끝남과 같은 구조)", "endReason": "max_turns", "turnCount": 30, "handoff": null } },
  "meta": { "...": "(모두 끝남과 같은 구조)" },
  "port": "max_turns",
  "status": "ended"
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `output.result.turnCount` | number | 최대 턴에 닿았으면 `config.maxTurns` 와 같다. 세션 LLM 호출 한도로 이 케이스가 되면 더 작을 수 있다([이 케이스가 아닌 턴](../CLE-SOP/CLE-SOP-TURN-RESIL.md#응답-작성에서-llm-호출-한도에-닿은-턴)) |
| `port` | `"max_turns"` | 시스템 포트. `maxTurns` 가 0 이면 최대 턴으로는 끝나지 않는다 |

### Case: 에러

```json
{
  "config": { "...": "(입력 대기와 같은 구조)" },
  "output": {
    "result": { "...": "(모두 끝남과 같은 구조)", "endReason": "error", "message": "(턴 처리가 만든 고정 안내)", "handoff": null },
    "error": {
      "code": "LLM_RATE_LIMIT",
      "message": "...",
      "details": { "retryable": true, "retryAfterSec": 30, "llmErrorClass": "rate_limit" }
    }
  },
  "meta": { "...": "(모두 끝남과 같은 구조)" },
  "port": "error",
  "status": "ended",
  "_retryState": { "...": "(턴 전 상태와 그 턴의 입력, expiresAt)" }
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `output.error.code` | string | [에러 코드](CLE-NODE-SOP-EXEC.md#에러-코드)의 코드 |
| `output.error.details.retryable` | boolean | 늘 싣는다 |
| `output.error.details.retryAfterSec?` | number | `rate_limit` 이고 제공자가 대기 시간을 알렸을 때의 초 단위 값(올림). 0 이하거나 `_retryState` 만료 시한(기본 60분) 이상이면 싣지 않는다 |
| `output.error.details.llmErrorClass?` | string | LLM 에러일 때 분류 원문 |
| `output.result` | SopAgentResult | 그때까지의 결과. 요청 건은 진행 중 상태 그대로다 |
| `_retryState` | object(최상위) | `retryable` 이 true 일 때만 싣는다([재시도](CLE-NODE-SOP-EXEC.md#재시도)) |

## 처리 넘김 출력

```ts
interface SopHandoffOutput {
  reason: 'customer_request' | 'unavailable' | 'approval_required'
    | 'validation_failed' | 'tool_failed' | 'limit';
  caseId: string;
  values: Record<string, { value: unknown; source: string }>;
  pendingAction: {
    tool: string; api: string;
    args: Record<string, { value: unknown; source: string }>;
    level: 'confirm' | 'approve'; raisedBy?: string;
  } | null;
  detail: Record<string, unknown>;
}
```

- 턴 처리의 넘김 결과에서 옮긴다([확인 · 실행 · 처리 넘김](../CLE-SOP/CLE-SOP-TURN-HITL.md#넘김-결과)). 넘김 결과의 `cases` 는 `output.result.cases` 로 옮긴다.
- `pendingAction` 은 `approval_required` 면 늘 있다. 다른 사유에서는 확인 카드가 남아 있었을 때만 있다. 받는 쪽은 `args` 의 값과 출처로 사람이 이어서 처리할 내용을 만든다.
- `detail` 에는 `errorClass`, 닿은 한도 이름, 거절한 절차와 판정 값처럼 사유를 만든 사실이 들어간다. 제공자 원문 에러는 싣지 않는다.
- 도구 실패가 사유를 만들었으면 `detail` 에 `errorClass` 와 실행기 코드 `code`(`SOP_TOOL_*`)를 함께 싣는다. 담당자는 이 코드로 재인증 · 권한 · 바인딩 가운데 무엇을 고칠지 안다([실행과 확인 카드 — 도구 실행기 코드](CLE-NODE-SOP-EXEC.md#도구-실행기-코드)).
- 사유의 화면 표기는 부모 문서의 [처리 넘김 출력](CLE-NODE-SOP.md#처리-넘김-출력)에 있다.

## AI 노드 공통과의 관계

같은 점:

- 세 묶음과 에러 계약. `output.error.details.retryable` 을 늘 싣고 에러에도 `output.result` 를 함께 남긴다.
- 토큰 회계. `meta.model` · `meta.inputTokens` · `meta.outputTokens` · `meta.totalTokens` · `meta.thinkingTokens` · `meta.durationMs` 를 싣는다. 토큰은 노드 진입부터 지금까지 성공한 LLM 호출의 합이다. `meta.model` 은 판단용 모델이다.
- 재개 직후 한 번 내는 `output.interaction`.

다른 점:

- 조건 포트가 없다. 출력 포트는 다섯 개로 고정이다.
- `cases` · `handoff` · `principal` · `sessionId` 는 이 노드에만 있다.
- 종료 사유 도메인이 따로 있다.
- `meta.turnDebug` 항목에 `toolCalls` · RAG · MCP 진단을 싣지 않는다. 도구 호출은 추적 이벤트에 있다.
- [출력 구조 색인](CLE-NODE-AI-COMMON-OUTPUT.md#출력-구조-색인)과 [에러 계약](CLE-NODE-AI-COMMON-OUTPUT.md#에러-계약)의 노드별 코드 표에 이 노드의 줄을 더한다.

## 종료 사유 도메인

`@workflow/ai-end-reason` 에 SOP 노드의 종료 사유 집합을 더한다.

```ts
type SopAgentEndReason = 'completed' | 'handoff' | 'user_ended' | 'max_turns' | 'error';
```

- `ConversationEndReason` 합집합과 `CONVERSATION_END_REASONS` 목록에 넣는다. 대화 종료 이벤트와 외부 표면이 이 값을 그대로 쓴다.
- `handoff` 는 새 값이다. 나머지 넷은 다른 AI 노드에도 있는 값이다.
- 값 목록의 정본은 패키지다. [인터랙션 타입 레지스트리](../CLE-IX/CLE-IX-TYPES.md)의 AI 노드 종료 사유 절에도 이 집합을 올린다.

## LLM 호출 기록

- 턴 하나에 `meta.turnDebug` 항목 하나를 만든다. 모양은 공통 타입 `TurnDebugEntry` 의 `{ turnIndex, llmCalls, totalDurationMs }` 다.
- `turnIndex` 는 AI 에이전트 멀티턴과 같은 규칙으로 센다. `llmCalls` 에는 그 턴의 LLM 호출을 부른 순서대로 싣는다. 형식은 [AI 에이전트 노드 출력과 디버그](CLE-NODE-AGENT-OUTPUT-DEBUG.md)의 LLM 호출 기록이다.
- 연산 이름(분류 · 추출 · 판정 · 작성)과 프롬프트 버전은 항목에 넣지 않는다. 추적의 `llm` 이벤트가 `turnIndex` 와 `callIndex` 로 이 항목을 가리키며 연산 이름을 싣는다.
- 저장 시점은 턴 끝이다. 입력 대기 · 출력 포트 · 재개 턴 에러의 저장과 같은 트랜잭션에 그 턴의 추적 이벤트와 함께 넣는다. 턴 중간에는 저장하지 않는다([저장 시점](../CLE-SOP/CLE-SOP-EVAL-TRACE.md#저장-시점)).
- 대화 종료 명령으로 끝나면 LLM 을 부르지 않으므로 항목을 더하지 않는다. 추적에는 `node_end` 이벤트 하나만 남는다.
- 턴이 중간에 끊기면(크래시) 그 턴의 항목도 추적 이벤트도 남지 않는다. 그래서 탭에 그 턴의 묶음이 없다.
- 실행 중지 · 실행 시간 한도 · 안전 종료로 실행이 먼저 끝나 그 턴의 저장이 종결 가드에 막혀도 같다([실행과 확인 카드 — 턴 처리](CLE-NODE-SOP-EXEC.md#턴-처리)).
- 최근 50턴만 남긴다. 오래된 항목부터 지운다.

## 절차 추적 탭

실행 결과의 노드 상세에서 `sop_agent` 노드 실행에만 「절차 추적」 탭을 보인다. 탭 목록에 이 탭을 더한다([실행 결과 드로어](../CLE-EXEC/CLE-EXEC-RUN-DRAWER.md#결과-상세-탭)).

### 데이터

- 탭을 처음 열면 `GET /api/executions/:executionId/sop-trace` 로 그 실행의 이벤트를 읽는다. 그 노드 실행의 `sessionId` 이벤트만 보인다.
- 그 뒤로는 실행 채널의 `execution.sop_trace` 이벤트를 받는 대로 덧붙인다. 이벤트 ID 가 이미 있으면 버린다. 조회 응답과 WebSocket 이벤트가 겹쳐도 한 번만 보인다.
- 이벤트의 필드와 가림 규칙은 [SOP 추적과 평가 — 추적 이벤트](../CLE-SOP/CLE-SOP-EVAL-TRACE.md)를 따른다. 탭은 받은 값을 다시 가리지 않는다.
- 권한은 실행 상세 조회와 같다. 웹채팅 위젯과 외부 표면에는 이 탭과 이벤트가 없다.

### 화면

화면 문구는 해요체다.

| 영역 | 내용 |
| --- | --- |
| 머리 | 승인 버전, 턴 수, 종료 사유, 처리 넘김 사유 표기, 검증된 고객 여부 |
| 요청 건 필터 | 요청 건마다 개념 · 상태 칩. 누르면 그 요청 건의 이벤트만 보인다 |
| 턴 목록 | 턴마다 고객 입력과 응답, 그 아래 단계별 묶음 |

턴 하나를 펼치면 다섯 묶음을 보인다.

| 묶음 | 그리는 이벤트 |
| --- | --- |
| 요청 건 | `case` · `concept` · `version` |
| 거친 절차 | `candidates` · `choice` · `declined` · `transition` · `lock` |
| 값과 출처 | `acquire` · `knowledge`. 값마다 출처 칩을 붙이고 AI 가 만든 값을 표시한다 |
| 검증 결과 | `validation` · `automation` · `confirm` |
| 도구 호출 | `tool_call`. 도구 계약 · operation · 결과나 에러 분류와 실행기 코드 · [근거 코드](../CLE-SOP/CLE-SOP-EVAL-TRACE-FIELDS.md#도구-실패의-근거-코드) · 소요 시간 · 소유권 판정. 모의 응답으로 대신한 호출을 표시한다 |

- `llm` 이벤트는 각 묶음 안에 연산 이름 · 모델 · 토큰 · 소요 시간으로 보이고 같은 턴의 LLM 호출 기록으로 이어 준다.
- `handoff` · `limit` · `error` · `unmatched` · `node_end` 는 턴 끝에 강조해 보인다.
- 이벤트가 없으면 「아직 기록이 없어요」를 보인다.

## Rationale

### 요청 건 목록은 `cases` 다

결정일: 2026-12-03

제안서 출력의 `threads` 를 `cases` 로 바꿨다. 노드 출력 옆에 함께 다니는 대화 스레드(`ConversationThread`)와 이름이 같으면 다음 노드 작성자가 표현식에서 둘을 헷갈린다. `threads` 를 그대로 쓰면 agent-demo 와 이름은 같아지지만 이 혼동이 남아 기각했다.

### 넘김 결과의 요청 건을 `handoff` 안에 다시 싣지 않는다

결정일: 2026-12-03

모든 포트가 `output.result.cases` 를 함께 쓰므로 `handoff` 에는 넘김을 일으킨 요청 건 ID 만 둔다. `handoff.cases` 도 두는 안은 기각했다. 출력이 커지고 두 목록이 어긋날 수 있으며 다음 노드가 어느 쪽을 읽어야 하는지 모호하다.

### LLM 호출 기록에 도구 호출을 싣지 않는다

결정일: 2026-12-03

도구 호출은 추적 이벤트 `tool_call` 에 남긴다. 인자의 출처와 소유권 판정까지 있어 `turnDebug` 보다 자세하다. AI 에이전트처럼 `turnDebug` 에도 남기면 크기만 늘고 어긋날 수 있어 기각했다.

### 재시도할 수 없게 되는 대기 시간은 싣지 않는다

결정일: 2026-12-18

서버는 `retryAfterSec` 이 지나기 전의 마지막 턴 재시도를 거절한다. 대기 시간이 `_retryState` 만료 시한 이상이면 다 기다린 뒤에는 재시도 상태가 없어 [다시 시도]를 한 번도 쓸 수 없다. 값을 빼면 바로 재시도할 수 있고 제한이 풀리지 않았으면 같은 에러로 다시 끝난다. 0 이하는 기다릴 시간이 없다는 뜻이라 싣지 않는다.

- 기각: 만료 시한으로 줄여 싣는 안. 그 시각에는 재시도 상태도 만료된다.
