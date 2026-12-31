---
id: "CLE-NODE-SOP-OUTPUT"
title: "SOP 에이전트 노드 — 출력과 절차 추적"
type: "design"
version: 17
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-SOP"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-SOP"]
area: "CLE-NODE-AI"
content_hash: "d07b9fbd59f02ca6fbdc572ef232017640f21706a742ad1ec4ea58ef08992590"
read_as: "approved_fallback"
task: "CLE-T-2Y7K56"
source_paths: []
mirror_sha256: "b9e307e3d45bb77f009b9bc744b03ba0bb5469b9412be19b986003f2854351db"
etag: "sha256-23ae01a104b66f047d2222fc6e105974bb8248f4a5f8425bf89d4edc24ad7ed7"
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
| 범위 밖 문의 | `ended`, `out_of_scope` 포트 | `result`(`customerMessage` 채움) | `out_of_scope` |
| 에러 | `ended`, `error` 포트 | `error` · `result` | `error`. 첫 진입 확인 실패면 없음 |
| 취소 | 출력 없음. 노드 실행이 `cancelled` | 없음 | 없음 |
| 재개 정리 | 노드 출력 없음. 엔진이 노드 실행을 `failed` 로 정리한다 | 없음 | 없음 |

- 승인 대기도 「확인 카드 대기」 행의 모양이다([SOP 승인 요청 「고객에게 보이는 것」](../CLE-SOP/CLE-SOP-APPROVAL.md#고객에게-보이는-것)).
- 「에러」 행은 출력의 모양이다. 첫 진입 확인 실패와 재개 턴 에러가 모두 이 모양으로 나간다. 노드 실행은 두 경우 모두 엔진이 `failed` 로 마감하고 그 출력을 `execution.node.failed` 에 싣는다. 그 뒤의 진행만 다르다.
- 첫 진입 확인 실패는 대화가 시작되기 전이라 `result` 에 빈 요청 건 목록과 `turnCount: 0` 을 싣는다. 이 실행에서 이 노드가 앞서 이어받은 고객 메시지가 있으면 `carriedMessage` 도 싣는다. 나머지 필드는 싣지 않는다. 대기에 들어가기 전이므로 일반 노드의 `error` 포트 규칙을 따른다. 연결선이 있으면 다음 노드로 가고 없으면 워크플로우를 멈춘다([노드 에러 처리 정책](../CLE-NODE/CLE-NODE-ERROR.md#2-에러-포트로-라우팅)).
- 재개 턴 에러는 AI 에이전트 멀티턴과 같이 실행을 바로 `failed` 로 끝낸다. `error` 포트에 연결선이 있어도 다음 노드는 돌지 않는다. 동기로 부른 서브 워크플로우 안의 예외는 [재개 턴 에러 마감](../CLE-EXEC/CLE-EXEC-STATE-TURNFAIL.md#적용-범위)에 있다. 마지막 턴 재시도는 이렇게 실패한 실행에서 시작한다([AI 에이전트 노드 출력 — 멀티턴](CLE-NODE-AGENT-OUTPUT-MULTI.md#멀티턴-에러-error)).
- 핸들러는 재개 턴의 에러 출력을 정상 턴 결과로 돌려주지 않고 엔진의 턴 에러 처리에 넘긴다. 정상 결과로 돌려주면 노드 실행이 `completed` 로 끝난다.
- 취소는 재개 턴을 시작하기 전에 실행이 이미 중지된 경우다. 엔진이 턴을 돌리지 않고 노드 실행을 `cancelled` 로 표시한다. 엔진이 노드 취소 신호를 넘기고 그 신호가 중단된 경우도 같다. 이 경우는 앞으로 엔진이 신호를 넘길 때의 계약이다. 실행 중지 · 실행 시간 한도 · 안전 종료는 진행 중인 턴을 끊지 않는다([실행 — 시간 한도와 취소](CLE-NODE-SOP-EXEC.md#시간-한도와-취소)).
- 재개 정리는 체크포인트를 읽을 수 없는 재개다. 노드는 에러 코드를 내지 않고 엔진이 실행을 `cancelled`, 노드 실행을 `failed` 로 정리한다([실행 — 턴 처리](CLE-NODE-SOP-EXEC.md#턴-처리)).

## 설정 에코

노드는 매 턴 `context.rawConfig` 에서 아래 키를 하나씩 나열해 `config` 에 싣는다([명시 나열](../CLE-NODE/CLE-NODE-OUTPUT-ECHO.md#명시-나열)). 행의 표기는 [설정 에코 표의 범례](../CLE-NODE/CLE-NODE-OUTPUT-ECHO.md#설정-에코-표의-범례)를 따른다.

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `config.procedureBookId?` | string | 절차집 ID. 설정하지 않으면 [노드 경고](CLE-NODE-SOP-CONFIG.md#노드-경고)로 실행이 막힌다 |
| `config.procedureBookName?` | string | 설정하지 않으면 캔버스 요약이 절차집 ID 를 보인다 |
| `config.connections?` | object | 서비스 유형마다 고른 통합 ID(`http` · `cafe24` · `makeshop` · `email` · `webhook` · `mcp`). 설정하지 않으면 연결이 없는 것과 같다 |
| `config.workflows?` | object | 이름표마다 고른 [워크플로우](CLE-NODE-SOP-WF.md) ID. 설정하지 않으면 하나도 고르지 않은 것과 같다 |
| `config.knowledgeBaseId?` | string | [지식 저장소](CLE-NODE-SOP-KB.md) ID. 설정하지 않으면 지식 저장소를 쓰지 않는 것과 같다 |
| `config.ragThreshold` | number | 핸들러가 기본값 0.7 을 채운다 |
| `config.llmConfigId?` | string | 판단용 모델 설정 ID. 설정하지 않으면 워크스페이스 기본 모델 설정과 같다 |
| `config.model?` | string | 설정하지 않으면 모델 설정의 기본 모델과 같다 |
| `config.replyLlmConfigId?` | string | 설정하지 않으면 판단용 설정과 같다 |
| `config.replyModel?` | string | 설정하지 않으면 응답 작성용 설정의 기본 모델과 같다. 응답 작성용 설정이 비면 쓰지 않는다 |
| `config.maxTransitionsPerTurn` | number | 핸들러가 기본값 10 을 채운다 |
| `config.maxTurns` | number | 핸들러가 기본값 30 을 채운다. 0 은 제한 없음 |
| `config.toolTimeoutSec` | number | 핸들러가 기본값 30 을 채운다 |
| `config.outOfScopePort?` | boolean | 설정하지 않으면 꺼진 것과 같다 |
| `config.carryOverMessage?` | boolean | 설정하지 않으면 꺼진 것과 같다 |
| `config.approvalAction?` | string | 설정하지 않으면 `handoff` 와 같다([SOP 승인 요청 「노드 설정」](../CLE-SOP/CLE-SOP-APPROVAL.md#노드-설정)) |
| `config.approvalTimeoutHours?` | number | 설정하지 않으면 24 와 같다 |
| `config.approverRole?` | string | 설정하지 않으면 `editor` 와 같다 |

- 통합 ID 와 워크플로우 ID 는 설정 에코에만 있고 `output` 에는 싣지 않는다([Principle 1.1](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-11-설정과-출력-값은-겹치지-않는다)). 자격 증명은 어디에도 싣지 않는다.
- `model` · `replyModel` 이 표현식이면 원문을 싣는다. 평가한 판단용 모델은 `meta.model` 에 있다.

## `output.result`

```ts
interface SopAgentResult {
  sessionId: string;                      // 첫 진입에서 만든 대화 ID
  endReason: SopAgentEndReason | null;    // 대기 중이면 null
  definitionVersion: number | null;       // 마지막 턴에 쓴 승인 버전
  turnCount: number;                      // 승인 요청의 결정을 반영한 턴도 센다
  message: string;                        // 마지막 응답. out_of_scope 로 끝나면 빈 문자열
  messages: unknown[];                    // AI 에이전트 멀티턴과 같은 형식
  cases: SopCaseOutput[];
  handoff: SopHandoffOutput | null;
  customerMessage?: string;               // out_of_scope 로 끝날 때만. 넘기는 고객 메시지
  carriedMessage?: { seq: number; text: string }; // 포트로 끝날 때. 마지막으로 이어받은 고객 메시지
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
  approval?: {                            // 승인 요청을 만든 요청 건에만
    approvalRequestId: string; status: string; decidedAt: string | null;
    result?: string;                      // 처리 결과. 아직 없으면 뺀다
  };
}
```

- `cases` 는 세션의 모든 요청 건이다. 응답과 노드 출력에서 빼기로 한 요청 건은 싣지 않는다([요청 건과 절차 진행](../CLE-SOP/CLE-SOP-TURN-CASE.md#한-메시지의-여러-요청-1단계)).
- 노드가 포트로 나갈 때 `idle` 요청 건은 `done` 으로 바꾼다. `handoff` 면 할 일이 남은 다른 요청 건은 `handed_off` 다. `user_ended` · `max_turns` · `error` 면 진행 중 상태를 그대로 싣는다. `user_ended` · `max_turns` 면 어디서 멈췄는지 다음 노드가 볼 수 있다. 재개 턴 에러는 다음 노드로 가지 않으므로 실패한 노드 실행의 출력에서 본다.
- `customerMessage` 는 되물은 메시지와 마지막 메시지를 받은 순서대로 줄바꿈으로 이은 글이다([범위 밖 문의](../CLE-SOP/CLE-SOP-TURN-CASE.md#범위-밖-문의)). 고객이 첫 메시지에 문의를 적고 두 번째에 「네, 그거요」라고만 답할 수 있어서 둘을 함께 넘긴다. 다음 노드는 이 글을 표현식으로 쓸 수 있다. 다른 포트로 끝나면 이 필드가 없다. 그래서 `outOfScopePort` 를 켜지 않은 노드의 출력에는 늘 없다.
- `out_of_scope` 로 끝나면 `message` 는 빈 문자열이다. 앞 턴의 응답을 실으면 다음 노드가 이미 보낸 되묻는 말을 다시 보일 수 있다.
- `carriedMessage` 는 이 실행에서 이 노드가 이어받은 메시지가 있을 때만 있다. 고객이 보낸 마지막 메시지 하나의 번호와 글이고 `customerMessage` 처럼 합친 글이 아니다. 다시 들어온 노드가 같은 메시지를 또 이어받지 않게 견주는 값이다.
- `approval` 은 승인 요청의 ID · 상태 · 결정한 시각 · 처리 결과다([SOP 승인 요청 「넘김과 노드 출력」](../CLE-SOP/CLE-SOP-APPROVAL.md#넘김과-노드-출력)). 담당자가 거절한 요청 건과 고객이 취소한 요청 건은 `status` 가 모두 `cancelled` 라서 `approval.status` 로 가른다. 외부로 나가는 값(채널과 SSE 의 이벤트, EIA 상태 조회와 알림 웹훅)에서는 `approval` 을 뺀다.
- `approval.result` 는 `executed` · `failed` · `unknown` · `not_run` · `not_applied` 가운데 하나다([SOP 승인 요청 — 데이터 모델과 API 「상태」](../CLE-SOP/CLE-SOP-APPROVAL-DATA.md#상태)). 승인한 action 이 실행된 뒤 다른 까닭으로 노드가 끝나도 이미 실행된 요청인지 이 값으로 가린다.
- 승인을 기다리는 중에 `user_ended` 나 `error` 로 끝나면 요청 건의 `status` 는 `awaiting_approval` 그대로다. 노드가 끝나면서 닫은 승인 요청은 닫은 뒤의 값을 `approval` 에 싣는다.
- `done` 은 실행했다는 뜻이 아니다. 실행 여부는 `actions` 의 `outcome` 으로 판단한다.
- `values` 의 키는 절차집이 정한 필요 값 이름이다. `source` 는 [값 출처와 검증](../CLE-SOP/CLE-SOP-TURN-VALID.md)의 출처 태그다. 이 `source` 는 문자열이다. `principal.source` 와 `identity.source` 는 회원 ID 출처를 담은 객체라서 이름만 같고 뜻이 다르다.
- `principal` 은 이번 실행에 쓴 검증된 고객이다. 고객이 없으면 `null` 이다. 대기 출력에도 같은 값을 싣는다.
- `principal.source` 는 회원 ID 출처다. 웹채팅 트리거가 검증한 `identity.source` 를 그대로 옮기고 출처가 없으면 `null` 이다([회원 ID 출처](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#회원-id-출처)).
- 자격 증명은 싣지 않는다. 통합 ID, 연결 맵, 워크플로우 ID 는 [설정 에코](#설정-에코)에만 있다.

## 출력 예시

케이스마다 [노드 출력 규약 Principle 11](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-11-출력-예시-작성-규칙)의 형식으로 쓴 예시 JSON 과 필드 표는 [출력 예시](CLE-NODE-SOP-OUTPUT-CASES.md)에 있다.

### Case: 재개 직후

확인 카드 응답이나 메시지, 승인 요청의 결정으로 재개한 턴에 엔진이 한 번 내는 출력이다. `output.interaction` 과 `meta.interactionType` 의 값은 [Case: 재개 직후](CLE-NODE-SOP-OUTPUT-CASES.md#case-재개-직후)에 있다.

### Case: 에러

`output.error` 와 `_retryState` 를 싣는 규칙, `details.retryAfterSec` 을 싣지 않는 값은 [Case: 에러](CLE-NODE-SOP-OUTPUT-CASES.md#case-에러)에 있다.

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
- `pendingAction` 은 `approval_required` 면 늘 있다. 다른 사유에서는 확인 카드가 남아 있었거나 담당자의 승인을 기다리고 있었을 때만 있다. 받는 쪽은 `args` 의 값과 출처로 사람이 이어서 처리할 내용을 만든다.
- 승인을 기다리다 `approval_required` 로 넘겼으면 `detail.approvalEndedBy` 에 까닭 `expired`(시한 만료)나 `max_turns`(한도에 닿음)를 싣는다([SOP 승인 요청 「턴 번호와 한도」](../CLE-SOP/CLE-SOP-APPROVAL.md#턴-번호와-한도)). 한도에 닿았을 때 기다리던 요청 건이 여럿이면 `caseId` 와 `pendingAction` 은 가장 먼저 확정한 요청 건의 것이다.
- `detail` 에는 `errorClass`, 닿은 한도 이름, 거절한 절차와 판정 값처럼 사유를 만든 사실이 들어간다. 제공자 원문 에러는 싣지 않는다.
- 되물을 값이 없어 `validation_failed` 로 넘겼으면 `detail` 에 그 값의 이름 `need` 와 이유 `reason` 을 싣는다. `reason` 은 `unanswerable`(조회에 고를 행이 없어 고객이 답할 수 없다)이나 `no_ask_step`(절차집에 물을 단계가 없다)이다. 되묻기 한도에 닿았으면 `need` 와 물은 수 `reasks` 를 싣는다([함께 묻기](../CLE-SOP/CLE-SOP-TURN-VALID.md#함께-묻기)). 다른 사유의 `reason` 은 값이 다르다([넘김 결과](../CLE-SOP/CLE-SOP-TURN-HITL.md#넘김-결과)).
- 도구 실패가 사유를 만들었으면 `detail` 에 `errorClass` 와 실행기 코드 `code`(`SOP_TOOL_*`)를 함께 싣는다. 값 획득 조회가 실패해 `unanswerable` 로 넘긴 때도 같다. 담당자는 이 코드로 재인증 · 권한 · 바인딩 가운데 무엇을 고칠지 안다([실행 — 도구 실행기 코드](CLE-NODE-SOP-EXEC.md#도구-실행기-코드)).
- 사유의 화면 표기는 부모 문서의 [처리 넘김 출력](CLE-NODE-SOP.md#처리-넘김-출력)에 있다.

## AI 노드 공통과의 관계

같은 점:

- 세 묶음과 에러 계약. `output.error.details.retryable` 을 늘 싣고 에러에도 `output.result` 를 함께 남긴다.
- 토큰 회계. `meta.model` · `meta.inputTokens` · `meta.outputTokens` · `meta.totalTokens` · `meta.thinkingTokens` · `meta.durationMs` 를 싣는다. 토큰은 노드 진입부터 지금까지 성공한 LLM 호출의 합이다. `meta.model` 은 판단용 모델이다.
- 포트로 끝난 출력에는 `meta.openedCaseCount` 도 싣는다. 이 실행에서 이 노드가 지금까지 연 요청 건 수이고 다시 들어올 때 요청 건 번호를 이어 세는 데 쓴다. `outOfScopePort` 와 `carryOverMessage` 를 모두 끈 노드에도 싣는다. 이 값이 생기기 전에 끝난 출력에는 없다([다시 들어온 노드](CLE-NODE-SOP-CARRY.md#다시-들어온-노드)).
- 재개 직후 한 번 내는 `output.interaction`.

다른 점:

- 작성자가 정하는 조건 포트가 없다. 설정으로 켜는 포트는 `out_of_scope` 하나다.
- `cases` · `handoff` · `customerMessage` · `principal` · `sessionId` 는 이 노드에만 있다. `carriedMessage` 는 [AI 에이전트](CLE-NODE-AGENT-CARRY.md#출력과-상태)도 싣는다.
- 종료 사유 도메인이 따로 있다.
- `meta.turnDebug` 항목에 `toolCalls` · RAG · MCP 진단을 싣지 않는다. 도구 호출은 추적 이벤트에 있다.
- [출력 구조 색인](CLE-NODE-AI-COMMON-OUTPUT.md#출력-구조-색인)과 [에러 계약](CLE-NODE-AI-COMMON-OUTPUT.md#에러-계약)의 노드별 코드 표에 이 노드의 줄을 더한다.

## 종료 사유 도메인

`@workflow/ai-end-reason` 에 SOP 노드의 종료 사유 집합을 더한다.

```ts
type SopAgentEndReason =
  | 'completed' | 'handoff' | 'user_ended' | 'max_turns' | 'out_of_scope' | 'error';
```

- `ConversationEndReason` 합집합과 `CONVERSATION_END_REASONS` 목록에 넣는다. 대화 종료 이벤트와 외부 표면이 이 값을 그대로 쓴다.
- `handoff` 와 `out_of_scope` 는 이 노드에만 있는 값이다. 나머지 넷은 다른 AI 노드에도 있다.
- 값 목록의 정본은 패키지다. [인터랙션 타입 레지스트리](../CLE-IX/CLE-IX-TYPES.md)의 AI 노드 종료 사유 절에도 이 집합을 올린다.

## LLM 호출 기록

- 턴 하나에 `meta.turnDebug` 항목 하나를 만든다. 모양은 공통 타입 `TurnDebugEntry` 의 `{ turnIndex, llmCalls, totalDurationMs }` 다.
- `turnIndex` 는 AI 에이전트 멀티턴과 같은 규칙으로 센다. `llmCalls` 에는 그 턴의 LLM 호출을 부른 순서대로 싣는다. 형식은 [AI 에이전트 노드 출력과 디버그](CLE-NODE-AGENT-OUTPUT-DEBUG.md)의 LLM 호출 기록이다.
- 연산 이름(분류 · 추출 · 판정 · 작성)과 프롬프트 버전은 항목에 넣지 않는다. 추적의 `llm` 이벤트가 `turnIndex` 와 `callIndex` 로 이 항목을 가리키며 연산 이름을 싣는다.
- 저장 시점은 턴 끝이다. 입력 대기 · 출력 포트 · 재개 턴 에러의 저장과 같은 트랜잭션에 그 턴의 추적 이벤트와 함께 넣는다. 턴 중간에는 저장하지 않는다([저장 시점](../CLE-SOP/CLE-SOP-EVAL-TRACE.md#저장-시점)).
- `out_of_scope` 로 끝나는 턴의 항목에는 응답 작성 호출이 없다.
- 대화 종료 명령으로 끝나면 LLM 을 부르지 않으므로 항목을 더하지 않는다. 추적에는 `node_end` 이벤트 하나만 남는다.
- 턴이 중간에 끊기면(크래시) 그 턴의 항목도 추적 이벤트도 남지 않는다. 그래서 탭에 그 턴의 묶음이 없다.
- 실행 중지 · 실행 시간 한도 · 안전 종료로 실행이 먼저 끝나 그 턴의 저장이 종결 가드에 막혀도 같다([실행 — 턴 처리](CLE-NODE-SOP-EXEC.md#턴-처리)).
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
| 값과 출처 | `acquire` · `knowledge`. 값마다 출처 칩을 붙이고 AI 가 만든 값을 표시한다. 지식 저장소에서 찾았으면 저장소 이름과 찾은 문서 이름을 보인다 |
| 검증 결과 | `validation` · `automation` · `confirm` · `approval`(승인 요청의 생성 · 결정 · 종료) |
| 도구 호출 | `tool_call`. 도구 계약 · operation · 결과나 에러 분류와 실행기 코드 · [근거 코드](../CLE-SOP/CLE-SOP-EVAL-TRACE-FIELDS.md#도구-실패의-근거-코드) · 소요 시간 · 소유권 판정. 모의 응답으로 대신한 호출을 표시한다 |

- `llm` 이벤트는 각 묶음 안에 연산 이름 · 모델 · 토큰 · 소요 시간으로 보이고 같은 턴의 LLM 호출 기록으로 이어 준다.
- `handoff` · `limit` · `error` · `unmatched` · `node_end` 는 턴 끝에 강조해 보인다.
- 이벤트가 없으면 「아직 기록이 없어요」를 보인다.

## 구현 위치

- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-output.ts` 출력 빌더(`output.result` · `meta` · 설정 에코). 요청 건 `actions[]`(`callId` 는 runner 의 `sopToolCallId`)와 처리 넘김 `pendingAction.api` 를 채운다
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-trace.ts` 턴 추적 저장 행을 핸들러 결과에 싣는 `attachTraceRows`, `node_end` 를 남기는 `recordNodeEnd`, runner 예외 · 대화 종료 에러의 `error` 이벤트를 남기는 `recordTurnError`, 턴 이벤트의 승인 버전 `turnBookVersion`
- `codebase/backend/src/modules/execution-engine/utils/sop-agent-engine.ts` 추적 저장 행의 쓰기 · 발행 묶음 `sopTraceRecordOf`, `codebase/backend/src/modules/execution-engine/engine-driver.interface.ts` 같은 트랜잭션 쓰기 계약 `LinkedTransactionWrite`
- `codebase/backend/src/modules/execution-engine/ai-turn-orchestrator.service.ts` 턴 기록을 재대기 · 노드 마감 저장과 같은 트랜잭션에 쓰고 커밋 뒤에 응답 이벤트와 추적을 차례로 보낸다(`emitReplyThenTrace`). 종료 턴의 답 본문은 `finalReplyText` 가 정한다. 재개 턴 에러는 `handleAiTurnError` 가 준비된 에러 출력을 쓰고 `finalizeAiNode` 가 추적을 실패 마감 트랜잭션에 쓴다. 커밋 뒤에 고정 안내 `execution.ai_message`, 추적 `execution.sop_trace`, `execution.node.failed` 를 차례로 보낸다
- `codebase/backend/src/modules/executions/sop-trace/sop-trace.controller.ts` 추적 조회 API
- `codebase/packages/ai-end-reason/` `SopAgentEndReason`
- `codebase/frontend/src/components/editor/run-results/sop-trace/` 「절차 추적」 탭, `codebase/frontend/src/lib/stores/sop-trace-store.ts` 추적 이벤트, `codebase/frontend/src/lib/api/sop-trace.ts` 조회

## 하위 문서

| 문서 | 다루는 것 | 다루는 요구 내용 |
| --- | --- | --- |
| [출력 예시](CLE-NODE-SOP-OUTPUT-CASES.md) | 입력 대기부터 에러까지 아홉 케이스의 예시 JSON 과 필드 표 | 포트로 나갈 때와 턴이 에러로 끝날 때 싣는 출력 |

요구사항 번호는 [SOP 에이전트 노드 「하위 문서」](CLE-NODE-SOP.md#하위-문서)에 있다.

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

### 출력 예시를 하위 문서로 나눈다

결정일: 2026-12-24

- 본문이 19,947자로 한도(20,000자)에 닿아 예시 JSON 여덟 개와 필드 표를 [출력 예시](CLE-NODE-SOP-OUTPUT-CASES.md)로 옮겼다(NERV Task `CLE-T-S56K6B`).
- 다른 문서나 코드 주석이 가리키는 제목은 요약과 링크로 남겼다.
- 기각: 중복 서술만 걷어내는 안. 걷어낼 중복이 적어 다음 개정에서 다시 한도에 닿는다.
