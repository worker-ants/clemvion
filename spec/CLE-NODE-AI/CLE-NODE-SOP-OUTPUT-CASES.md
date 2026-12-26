---
id: "CLE-NODE-SOP-OUTPUT-CASES"
title: "SOP 에이전트 노드 — 출력 예시"
type: "design"
version: 3
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-SOP-OUTPUT"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-SOP", "CLE-NODE-SOP-OUTPUT"]
area: "CLE-NODE-AI"
content_hash: "dd5170ea48d6abae946fd70d5b6358a8d58cfacb0214ca0722e15954f8cdb565"
read_as: "approved_fallback"
task: "CLE-T-9DF775"
source_paths: []
mirror_sha256: "e2c29dbe229dde903a6f95e84f13e367eada3f52214db1a42de0568b0b740953"
etag: "sha256-11f7f64771895fed8b9e4c65773abdb8758dc436ac4eb1d8710af5ec7c51aa68"
---
## 개요

이 문서는 [SOP 에이전트 노드 — 출력과 절차 추적](CLE-NODE-SOP-OUTPUT.md)의 하위 문서로 출력 케이스마다 예시 JSON 과 필드 표를 적는다. 어느 때 어느 케이스가 나오는지는 [출력 케이스](CLE-NODE-SOP-OUTPUT.md#출력-케이스)가, `output.result` 의 타입은 [`output.result`](CLE-NODE-SOP-OUTPUT.md#outputresult)가 정한다. 요구사항 번호는 [SOP 에이전트 노드 「하위 문서」](CLE-NODE-SOP.md#하위-문서)의 「출력과 절차 추적」 행에 있다.

케이스마다 [노드 출력 규약 Principle 11](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-11-출력-예시-작성-규칙)의 형식으로 쓴다. 첫 케이스 뒤로는 앞 케이스와 같은 부분과 `messages` · `turnDebug` 를 `"..."` 로 줄였다. 재개 체크포인트는 [실행 — 재개 체크포인트](CLE-NODE-SOP-EXEC.md#재개-체크포인트)가 정하고 예시에서 뺐다. 취소와 재개 정리는 노드 출력이 없어 예시도 없다.

## 출력 예시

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
| `config.*` | | [설정 에코](CLE-NODE-SOP-OUTPUT.md#설정-에코) |
| `output.result` | SopAgentResult | 첫 진입 대기는 `message` 가 `""`, `turnCount` 가 0, `cases` 가 빈 배열이다 |
| `meta.*` 토큰 · `durationMs` | number | 노드 진입부터 지금까지 성공한 LLM 호출의 합. `meta.model` 은 판단용 모델이다 |
| `meta.turnDebug` | TurnDebugEntry[] | 최근 50턴([LLM 호출 기록](CLE-NODE-SOP-OUTPUT.md#llm-호출-기록)) |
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
  "_resumeState": { "pendingConfirmations": [ { "...": "(확인 카드, CLE-NODE-SOP-CARD 「대기 출력」)" } ], "pendingChoices": [], "...": "(재개 상태의 나머지 필드)" }
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `meta.interactionType` | `"sop_confirmation"` | 확인 카드 대기 표면. 승인 대기(미구현)도 같다. 카드 목록은 [대기 출력](CLE-NODE-SOP-CARD.md#대기-출력)의 `conversationConfig.pendingConfirmations` 로 나간다. 외부 표면에서는 `ai_conversation` 으로 합친다 |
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
| `output.interaction.type` | `"message_received"` \| `"form_submitted"` \| `"approval_decided"` | 메시지와 선택지 버튼은 `message_received`, 확인 카드 응답은 `form_submitted`, 승인 요청의 결정이나 만료는 `approval_decided`(미구현) |
| `output.interaction.data` | object | 메시지는 `{ content, role: "user" }`. 카드 응답은 `formData` 의 `decision` · `caseId` · `actionId` · `version` · `changes?` 에 `via: "sop_confirmation"` 을 더한 것이다([응답](CLE-NODE-SOP-CARD.md#응답)). 승인 요청의 결정은 `{ approvalRequestId }` 만 싣는다([SOP 승인 요청 「저장과 반영」](../CLE-SOP/CLE-SOP-APPROVAL.md#저장과-반영), 미구현) |
| `meta.interactionType` | `"ai_conversation"` | 메시지 · 선택 · 카드 응답 · 승인 요청의 결정 어느 것으로 재개해도 같다. 직전 대기가 `sop_confirmation` 이어도 같다. 크래시 재구동과 대기 판정이 이 값으로 AI 대화 재개 스냅샷을 찾는다([입력 대기와 재개](../CLE-EXEC/CLE-EXEC-STATE-RESUME.md#대기-진입-직전의-읽기-창-정규화)) |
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
  "meta": { "durationMs": 3400, "model": "gpt-4o-mini", "inputTokens": 5200, "outputTokens": 410, "totalTokens": 5610, "thinkingTokens": 0, "interactionType": "ai_conversation", "openedCaseCount": 1, "turnDebug": ["..."] },
  "port": "completed",
  "status": "ended"
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `output.result.cases[].status` | string | 포트로 나갈 때 `idle` 은 `done` 으로 바꾼다 |
| `output.result.cases[].actions[].outcome` | string | `ok` · `mocked` 또는 실패 분류. 실행 여부는 이 값으로 판단한다 |
| `output.result.cases[].actions[].id?` | string | 만든 대상 ID. 만든 대상이 없으면 없다 |
| `output.result.cases[].approval?` | object | 승인 요청을 만든 요청 건에만 있다. `{ approvalRequestId, status, decidedAt, result? }` 다([`output.result`](CLE-NODE-SOP-OUTPUT.md#outputresult), 미구현) |
| `output.result.principal.source` | object \| null | 회원 ID 출처. 출처가 없으면 `null` 이다 |
| `meta.openedCaseCount` | number | 이 실행에서 이 노드가 지금까지 연 요청 건 수. 노드 설정과 상관없이 포트로 끝나는 출력에는 늘 있다. 같은 실행에서 다시 들어오면 앞 방문의 값에 이어서 센다 |
| `output.result.carriedMessage?` | object | 이 실행에서 이 노드가 마지막으로 이어받은 고객 메시지 `{ seq, text }`. 이어받은 적이 없으면 없다([다시 들어온 노드](CLE-NODE-SOP-CARRY.md#다시-들어온-노드)) |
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
| `output.result.handoff` | SopHandoffOutput | [처리 넘김 출력](CLE-NODE-SOP-OUTPUT.md#처리-넘김-출력) |
| `output.result.handoff.detail.approvalEndedBy?` | `"expired"` \| `"max_turns"` | 승인을 기다리다 `approval_required` 로 넘겼을 때만 있다([처리 넘김 출력](CLE-NODE-SOP-OUTPUT.md#처리-넘김-출력), 미구현) |
| `output.result.cases[].status` | string | 할 일이 남은 다른 요청 건은 `handed_off` 다. 승인을 기다리던 요청 건도 같다 |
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
| `output.result.cases[].status` | string | 진행 중 상태를 그대로 싣는다. 승인을 기다리던 요청 건은 `awaiting_approval` 이다(미구현) |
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
| `output.result.turnCount` | number | 최대 턴에 닿았으면 `config.maxTurns` 와 같다. 승인 요청의 결정을 반영한 턴이 있었으면 그 수만큼 더 크다(미구현). 세션 LLM 호출 한도로 이 케이스가 되면 더 작을 수 있다([이 케이스가 아닌 턴](../CLE-SOP/CLE-SOP-TURN-RESIL.md#응답-작성에서-llm-호출-한도에-닿은-턴)) |
| `port` | `"max_turns"` | 시스템 포트. `maxTurns` 가 0 이면 최대 턴으로는 끝나지 않는다 |

### Case: 범위 밖 문의

```json
{
  "config": { "...": "(입력 대기와 같은 구조)", "outOfScopePort": true },
  "output": {
    "result": {
      "...": "(모두 끝남과 같은 구조)",
      "endReason": "out_of_scope",
      "turnCount": 2,
      "message": "",
      "cases": [],
      "handoff": null,
      "customerMessage": "매장에서 직접 써 볼 수 있나요?\n강남 쪽 매장이요"
    }
  },
  "meta": { "...": "(모두 끝남과 같은 구조)" },
  "port": "out_of_scope",
  "status": "ended"
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `output.result.message` | string | 응답을 작성하지 않으므로 `""` 다 |
| `output.result.cases` | SopCaseOutput[] | 이 대화에서 이미 끝난 요청 건이 있으면 싣는다. 진행 중인 요청 건은 없다 |
| `output.result.customerMessage` | string | 넘기는 고객 메시지([`output.result`](CLE-NODE-SOP-OUTPUT.md#outputresult)). 다른 케이스에는 없는 필드다 |
| `port` | `"out_of_scope"` | 시스템 포트. `config.outOfScopePort` 를 켠 노드에만 있다 |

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
| `output.result` | SopAgentResult | 그때까지의 결과. 요청 건은 진행 중 상태 그대로다. 승인한 action 을 실행한 뒤 난 에러면 `cases[].approval.result` 로 실행 결과를 본다(미구현) |
| `_retryState` | object(최상위) | `retryable` 이 true 일 때만 싣는다. 승인 요청의 결정을 반영하던 턴이면 고객 메시지 대신 `approval: { approvalRequestId }` 를 둔다(미구현, [재시도](CLE-NODE-SOP-EXEC.md#재시도)) |

## 구현 위치

출력을 만드는 코드는 상위 문서의 [구현 위치](CLE-NODE-SOP-OUTPUT.md#구현-위치)에 있다.

## Rationale

### 예시는 케이스를 정하는 문서와 나눈다

결정일: 2026-12-24

예시 여덟 개가 상위 문서 본문의 절반이었다. 케이스가 언제 나오는지와 필드의 뜻은 상위 문서만 읽어도 알 수 있고 예시는 모양을 확인할 때 연다. [노드 출력 규약 Principle 11](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-11-출력-예시-작성-규칙)은 예시의 형식을 정하고 예시를 둘 문서는 정하지 않는다.

기각한 대안은 케이스마다 예시를 절반씩 나눠 두 문서에 두는 안이다. 뒤 케이스가 앞 케이스와 같은 부분을 줄여 적으므로 한 문서에서 이어 읽어야 한다.
