---
id: "CLE-NODE-SOP"
title: "SOP 에이전트 노드"
type: "feature"
version: 29
status: "approved"
requirements: ["REQ-SOPNODE-001", "REQ-SOPNODE-002", "REQ-SOPNODE-003", "REQ-SOPNODE-004", "REQ-SOPNODE-005", "REQ-SOPNODE-006", "REQ-SOPNODE-007", "REQ-SOPNODE-008", "REQ-SOPNODE-009", "REQ-SOPNODE-010", "REQ-SOPNODE-011", "REQ-SOPNODE-012", "REQ-SOPNODE-013", "REQ-SOPNODE-014", "REQ-SOPNODE-015", "REQ-SOPNODE-016", "REQ-SOPNODE-017", "REQ-SOPNODE-018", "REQ-SOPNODE-019", "REQ-SOPNODE-020", "REQ-SOPNODE-021", "REQ-SOPNODE-022", "REQ-SOPNODE-023", "REQ-SOPNODE-024", "REQ-SOPNODE-025", "REQ-SOPNODE-026", "REQ-SOPNODE-027", "REQ-SOPNODE-028", "REQ-SOPNODE-029", "REQ-SOPNODE-030", "REQ-SOPNODE-031", "REQ-SOPNODE-032", "REQ-SOPNODE-033", "REQ-SOPNODE-034", "REQ-SOPNODE-035", "REQ-SOPNODE-036", "REQ-SOPNODE-037", "REQ-SOPNODE-038", "REQ-SOPNODE-039", "REQ-SOPNODE-040", "REQ-SOPNODE-041", "REQ-SOPNODE-042", "REQ-SOPNODE-043", "REQ-SOPNODE-044", "REQ-SOPNODE-045", "REQ-SOPNODE-046", "REQ-SOPNODE-047", "REQ-SOPNODE-048", "REQ-SOPNODE-049", "REQ-SOPNODE-050", "REQ-SOPNODE-051", "REQ-SOPNODE-052", "REQ-SOPNODE-053", "REQ-SOPNODE-054"]
basis_superseded: false
parent: "CLE-NODE-AI"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI"]
area: "CLE-NODE-AI"
content_hash: "ef32d11758d0a5fb1369497bb08d95cc7ed9f3e03ecddcc4e3649e9554de7a37"
read_as: "approved_fallback"
task: "CLE-T-ZD6VKJ"
source_paths: []
mirror_sha256: "18683df643b036f1e1f43bf34f2fc8b241c90bb0109ce09bd69a81ac0411e018"
etag: "sha256-40a8f9a09843a4e6b5bce673a67abdc451557657e2ba6afa34d1db549a8a97f1"
---
> 구현 상태: 구현됨

## 개요

SOP 에이전트 노드(`sop_agent`)는 [절차집](../CLE-SOP/CLE-SOP-BOOK.md)의 최신 승인 버전대로 고객과 여러 턴 대화하며 업무를 처리하는 AI 카테고리 노드다. SOP(Standard Operating Procedure)는 운영자가 정해 둔 업무 절차를 말한다.

다른 문서가 정하는 것은 다음과 같다.

- 한 턴 안의 판단은 [SOP 턴 처리](../CLE-SOP/CLE-SOP-TURN.md)가 정한다. 단계 순서, 요청 건(`case`, 고객이 요청한 일 하나), 값 출처, 확인 카드를 띄우는 조건, 처리 넘김(`handoff`) 사유가 나오는 조건이 여기에 든다.
- 도구 호출은 [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL.md)가 맡는다. 실행기는 [통합 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)으로 외부 서비스를 부른다.
- 추적 이벤트의 이름 · 필드는 [SOP 추적과 평가](../CLE-SOP/CLE-SOP-EVAL.md)와 [추적 이벤트](../CLE-SOP/CLE-SOP-EVAL-TRACE.md)가 정한다.
- 고객 식별 값은 [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)이 만든다.
- 출력 묶음 · 에러 계약 · 토큰 회계는 [AI 노드 공통](CLE-NODE-AI-COMMON.md)을 따른다. 다른 점은 [출력과 절차 추적](CLE-NODE-SOP-OUTPUT.md)에 적는다.

범위는 0 · 1단계, 2단계의 범위 밖 문의 넘기기 · 고객 메시지 이어받기 · [지식 저장소](CLE-NODE-SOP-KB.md), 3단계의 [워크플로우](CLE-NODE-SOP-WF.md)와 [SOP 승인 요청](../CLE-SOP/CLE-SOP-APPROVAL.md)이다. 나머지 기능은 [영역 문서의 범위 밖](../CLE-SOP/CLE-SOP.md#범위-밖)에 있다.

## 흐름

```mermaid
flowchart TD
  IN[in 포트로 진입] --> CHK{절차집 · 연결 · 워크플로우 확인}
  CHK -->|실패| ERR[error 포트]
  CHK -->|통과| WAIT[입력 대기 ai_conversation]
  WAIT -->|메시지 · 선택지 버튼| TURN[SOP 턴 처리 한 번]
  CARD[확인 카드 대기 sop_confirmation] -->|확정 · 취소 · 수정 · 메시지| TURN
  WAIT -->|대화 종료 명령| UE[user_ended 포트]
  CARD -->|대화 종료 명령| UE
  WAIT & CARD -->|승인 요청의 결정 · 만료| TURN
  TURN -->|답변 · 질문 · 선택지 · 잠금 대기| WAIT
  TURN -->|확인 대기 · 승인 대기| CARD
  TURN -->|모두 끝남| CO[completed 포트]
  TURN -->|처리 넘김| HO[handoff 포트]
  TURN -->|고객이 끝냄| UE
  TURN -->|범위 밖 문의가 이어짐| OS[out_of_scope 포트]
  TURN -->|최대 턴| MT[max_turns 포트]
  TURN -->|LLM 장애| TF[failed 로 마감]
```

노드는 처음 들어올 때 절차집 · 연결 · 워크플로우를 확인하고 LLM 을 부르지 않은 채 고객의 첫 메시지를 기다린다. [고객 메시지 이어받기](CLE-NODE-SOP-CARRY.md)를 켰고 앞 노드가 넘긴 고객 메시지가 있으면 기다리지 않고 그 메시지로 첫 턴을 돌린다. 고객 입력이나 승인 요청의 결정 · 만료([SOP 승인 요청 「결정 턴」](../CLE-SOP/CLE-SOP-APPROVAL.md#결정-턴))가 올 때마다 턴 처리를 한 번 부르고 그 결과에 따라 다시 기다리거나 포트로 나간다. 노드는 판단하지 않는다.

## 노드 등록

| 항목 | 값 |
| --- | --- |
| 타입 | `sop_agent` |
| 카테고리 | `ai` |
| 표시 이름 | 「SOP 에이전트」, 영문 `SOP Agent` |
| 부제 | 「정해 둔 절차대로 응대하고 처리합니다」, 영문 `Handles requests by your approved procedures` |
| 핸들러 | `ResumableNodeHandler` 를 구현하는 멀티턴 노드. 재개 · 대기 · 채널 · 웹채팅 경로는 [AI 에이전트 노드](CLE-NODE-AGENT.md)와 같은 것을 쓴다 |
| 포트 | 입력 `in`, 출력 `completed` · `handoff` · `user_ended` · `max_turns` · `error`. 범위 밖 문의 넘기기를 켜면 `out_of_scope` 가 더해진다. 도구 포트는 없다 |
| dry-run | 노드는 dry-run 에서도 그대로 돈다. 쓰기 호출과 MCP · 워크플로우 바인딩 호출은 도구 실행기가 모의 응답으로 대신한다([실행 — dry-run](CLE-NODE-SOP-EXEC.md#dry-run)) |

- 부제와 영문 설명은 노드 설명 사전(`codebase/frontend/src/lib/i18n/backend-labels.ts`, `dict/{ko,en}`)에 함께 올린다.
- 팔레트의 노드 도움말과 사용자 가이드에 [영역 문서의 질문 네 개](../CLE-SOP/CLE-SOP.md#어느-노드로-시작할까)를 싣는다. 하나라도 「예」면 SOP 에이전트로, 모두 「아니요」면 AI 에이전트로 시작하라고 안내한다.
- 사용자 가이드의 AI 노드 문서에는 [영역 문서의 비교 표](../CLE-SOP/CLE-SOP.md#개요)도 싣는다.
- 질문과 비교 표의 정본은 영역 문서다. 영역 문서를 고치면 같은 변경에서 도움말과 가이드도 고친다.

## 설정 요약

필드 · 검증 · 화면 · 포트는 [설정과 포트](CLE-NODE-SOP-CONFIG.md)가 정한다. 노드 설정은 절차집 · 서비스 유형별 연결 · 이름표별 워크플로우 · 지식 저장소와 점수 하한 · 판단용과 응답 작성용 모델 설정 · 한도 셋 · 켜고 끄는 설정 둘(범위 밖 문의 넘기기 `outOfScopePort`, 고객 메시지 이어받기 `carryOverMessage`) · 승인 처리 설정 셋이다. 켜고 끄는 설정은 둘 다 기본값이 꺼짐이고 승인 처리의 기본값은 넘기기다. 절차집 버전과 고객 식별을 고르는 필드는 없다([고객 식별](#고객-식별)).

## 고객 식별

- 노드는 턴마다 엔진이 노드 핸들러 맥락의 `principal` 필드로 넘긴 값을 턴 처리에 넘긴다. 엔진은 이 실행의 실행 입력에서 최상위 `identity` 를 읽어 이 값을 만든다. 만드는 규칙은 [실행 — 턴 맥락](CLE-NODE-SOP-EXEC.md#턴-맥락)이, `identity` 의 모양은 [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)이 정한다.
- 노드 핸들러는 `$trigger` · triggerData 를 직접 읽지 않는다. 표현식이나 노드 입력으로도 받지 않는다.
- `verified` 가 `true` 인 고객만 principal(서버가 검증한 고객)이 된다. principal 에는 `userId` 와 회원 ID 출처 `source` 가 실린다. Cafe24 바인딩의 출처 대조는 도구 실행기가 한다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)).
- `identity` 가 없거나 `verified` 가 `false` 면 principal 없이 넘긴다. 이때 턴 처리는 공개 도구만 쓴다. 채팅 채널 · 수동 실행 · 인증 웹훅으로 시작한 실행에는 `identity` 가 없다. 재실행은 원본이 웹채팅 실행이어도 `identity` 를 옮기지 않는다([재실행 — 정책](../CLE-EXEC/CLE-EXEC-RERUN-POLICY.md#고객-식별을-이어받지-않는다)). 서브 워크플로우 안의 노드는 동기 호출이어도 바깥 실행의 `identity` 를 보지 않는다([워크플로우 호출 노드](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#고객-식별)).

## 턴 결과와 포트

턴 결과의 종류와 고르는 순위는 [SOP 턴 처리](../CLE-SOP/CLE-SOP-TURN.md#턴-결과)가 정한다. 노드는 턴 결과를 아래처럼 옮긴다. 출력 모양은 [출력과 절차 추적](CLE-NODE-SOP-OUTPUT.md)에 있다.

| 턴 결과 | 노드가 하는 일 | 대기 표면 · 포트 | `endReason` |
| --- | --- | --- | --- |
| 처리 넘김 | 응답을 대화에 남기고 처리 넘김 출력을 싣는다 | `handoff` 포트 | `handoff` |
| 확인 대기 | 응답과 확인 카드를 싣고 기다린다 | `sop_confirmation` 대기 | 없음 |
| 선택 대기 | 응답과 선택지 버튼을 싣고 기다린다 | `ai_conversation` 대기 | 없음 |
| 승인 대기 | 응답과 취소만 받는 확인 카드를 싣고 기다린다([SOP 승인 요청 「고객에게 보이는 것」](../CLE-SOP/CLE-SOP-APPROVAL.md#고객에게-보이는-것)) | `sop_confirmation` 대기 | 없음 |
| 추가 질문 · 잠금 대기 · 답변 | 응답을 싣고 기다린다 | `ai_conversation` 대기 | 없음 |
| 모두 끝남 | 응답을 대화에 남긴다 | `completed` 포트 | `completed` |
| `user_ended` | 응답을 대화에 남긴다 | `user_ended` 포트 | `user_ended` |
| `max_turns` | 응답을 대화에 남긴다 | `max_turns` 포트 | `max_turns` |
| `out_of_scope` | 응답이 없다. 고객 메시지만 대화에 남기고 넘기는 메시지를 출력에 싣는다 | `out_of_scope` 포트 | `out_of_scope` |
| `error` | 고정 안내를 대화에 남기고 에러 코드를 싣는다 | `error` 포트 | `error` |

- 대화 종료 명령(`execution.end_conversation`)은 턴 처리를 부르지 않고 `user_ended` 포트로 끝낸다. AI 에이전트 노드와 같다.
- `out_of_scope` 턴 결과는 `outOfScopePort` 를 켰고 그 포트에 연결선이 있을 때만 나온다. 하나라도 아니면 턴 처리가 계속 되묻는다([턴 맥락](CLE-NODE-SOP-EXEC.md#턴-맥락)). 나가는 조건은 [범위 밖 문의](../CLE-SOP/CLE-SOP-TURN-CASE.md#범위-밖-문의)에, 다음 노드를 잇는 방법은 [범위 밖 문의 넘기기](CLE-NODE-SOP-CARRY.md#범위-밖-문의-넘기기)에 있다.
- 노드가 끝나도 대화 스레드는 이어져서 다음 노드가 고객 발화와 응답을 같은 대화로 읽는다.
- 처음 들어올 때의 설정 확인 실패는 `error` 포트로 간다. LLM 장애 같은 재개 턴의 에러는 출력만 `error` 포트 모양이다. 그 포트로 잇지 않고 노드 실행을 `failed` 로 마감한다. 실행의 마감은 [출력 케이스](CLE-NODE-SOP-OUTPUT.md#출력-케이스)에 있다. 도구 호출이 실패하면 턴 처리가 다시 묻거나 처리를 넘긴다. 도구 실행기 코드(`SOP_TOOL_*`)는 처리 넘김 출력의 `detail` 과 추적 이벤트에 남는다([실행 — 에러 코드](CLE-NODE-SOP-EXEC.md#에러-코드)).

## 처리 넘김 출력

`output.result.handoff` 의 모양은 [출력과 절차 추적 — 처리 넘김 출력](CLE-NODE-SOP-OUTPUT.md#처리-넘김-출력)이 정한다. 필드의 뜻과 사유가 나오는 조건은 [확인 · 실행 · 처리 넘김](../CLE-SOP/CLE-SOP-TURN-HITL.md#처리-넘김)이 정한다. 이 문서는 사유 코드와 화면 표기를 정한다.

| 사유 코드 | 화면 표기(ko) | 화면 표기(en) |
| --- | --- | --- |
| `customer_request` | 고객 요청 | Customer request |
| `unavailable` | 처리 불가 | Not available |
| `approval_required` | 승인 필요 | Approval required |
| `validation_failed` | 값 확인 실패 | Validation failed |
| `tool_failed` | 서비스 호출 실패 | Service call failed |
| `limit` | 한도 도달 | Limit reached |

- 출력에는 코드를 그대로 싣는다. 워크플로우는 Switch 노드로 `output.result.handoff.reason` 을 나눠 받는다.
- 최대 턴과 세션 LLM 호출 한도에 닿은 것은 처리 넘김이 아니라 `max_turns` 포트다. 턴당 한도(`limit`)와 대화 전체 한도(`max_turns`)를 나눈다. 승인을 기다리는 요청 건이 있으면 `max_turns` 대신 `approval_required` 로 넘긴다([SOP 승인 요청 「턴 번호와 한도」](../CLE-SOP/CLE-SOP-APPROVAL.md#턴-번호와-한도)). 다만 처리 넘김 · 모두 끝남 · `user_ended` · `out_of_scope` 가 정해진 턴은 한도에 닿아도 정해진 포트로 나간다([응답 작성에서 LLM 호출 한도에 닿은 턴](../CLE-SOP/CLE-SOP-TURN-RESIL.md#응답-작성에서-llm-호출-한도에-닿은-턴)).

## 요구사항

### 등록

- REQ-SOPNODE-001 WHEN 노드 카탈로그를 만들면 THE SYSTEM SHALL `sop_agent` 를 AI 카테고리에 표시 이름 「SOP 에이전트」와 부제 「정해 둔 절차대로 응대하고 처리합니다」로 올린다
- REQ-SOPNODE-002 WHEN 노드 팔레트가 SOP 에이전트 도움말을 보여 주면 THE SYSTEM SHALL 영역 문서의 노드 선택 질문 네 개를 함께 보여 준다
- REQ-SOPNODE-003 WHEN 사용자 가이드의 AI 노드 문서를 만들면 THE SYSTEM SHALL AI 에이전트와 SOP 에이전트의 비교 표와 노드 선택 질문 네 개를 싣는다

### 설정과 포트

- REQ-SOPNODE-004 WHEN 노드 설정을 저장하면 THE SYSTEM SHALL 절차집 버전을 고르는 필드 없이 절차집 ID 만 받고 절차집 ID 가 비어 있으면 저장은 받되 노드 경고로 실행을 막는다
- REQ-SOPNODE-005 WHEN 노드 설정을 저장하면 THE SYSTEM SHALL `connections` 에 `http` · `cafe24` · `makeshop` · `email` · `webhook` · `mcp` 키마다 통합 ID 를 하나만 받고 새로 넣거나 바꾼 연결의 서비스 유형이 키와 다르거나 `http` 연결의 통합에 기준 URL 이 없으면 거부한다
- REQ-SOPNODE-006 WHEN 노드 설정을 저장하면 THE SYSTEM SHALL 판단용 모델 설정을 받되 비어 있으면 노드를 추가하거나 가져올 때 워크스페이스 기본 모델 설정으로 채우고 응답 작성용 모델 설정이 비어 있으면 응답 작성에도 판단용을 쓴다
- REQ-SOPNODE-007 WHEN 노드 설정을 저장하면 THE SYSTEM SHALL 턴당 이동 한도 1~50(기본 10), 최대 턴 0~200(기본 30, 0 은 제한 없음), 도구 호출 시한 5~120초(기본 30)의 정수만 받는다
- REQ-SOPNODE-008 WHEN 노드 설정에 표현식이 있으면 THE SYSTEM SHALL 모델 ID 두 필드에서만 평가하고 절차집 · 연결 · 워크플로우 · 지식 저장소 · 모델 설정 · 한도 필드는 리터럴로만 받는다
- REQ-SOPNODE-009 WHEN 절차집이 비어 있는 노드가 있으면 THE SYSTEM SHALL 캔버스에 미설정 경고를 띄우고 실행 전 검증에서 막는다
- REQ-SOPNODE-010 WHEN 워크플로우를 저장할 때 절차집이 지워졌거나 승인 버전이 없거나 최신 승인 버전이 쓰는 서비스 유형에 연결이 없거나 연결의 권한이 바인딩 operation 에 모자라면 THE SYSTEM SHALL 저장은 받고 노드별 경고를 응답에 싣는다
- REQ-SOPNODE-011 WHEN 노드 설정을 저장하거나 워크플로우를 복제 · 가져오기 · 복원하면 THE SYSTEM SHALL 절차집 ID 와 `connections` 의 통합 ID 를 통합 참조 규칙대로 검사하거나 비운다
- REQ-SOPNODE-012 WHEN 노드를 캔버스에 그리면 THE SYSTEM SHALL 출력 포트 `completed` · `handoff` · `user_ended` · `max_turns` · `error` 다섯 개를 늘 보이고 `outOfScopePort` 를 켠 노드에만 `out_of_scope` 포트를 더 보인다
- REQ-SOPNODE-043 WHEN 워크플로우를 저장할 때 SOP 에이전트 노드가 읽는 절차집 최신 승인 버전에 소유자 확인이나 `$principal.userId` 를 쓰는 Cafe24 바인딩이 있고 같은 워크플로우에서 고객 식별 모드가 `off` 가 아닌 웹채팅 트리거 가운데 하나라도 `memberSource` 가 없거나 그 `integrationId` 가 노드의 Cafe24 연결과 다르면 THE SYSTEM SHALL 저장은 받고 그 노드의 그래프 경고 하나를 응답에 실으며 실행도 막지 않는다
- REQ-SOPNODE-044 WHEN 노드 설정을 저장하면 THE SYSTEM SHALL `outOfScopePort` 와 `carryOverMessage` 를 참 · 거짓 값으로만 받고 값이 없으면 꺼진 것으로 본다
- REQ-SOPNODE-045 WHEN `outOfScopePort` 를 켠 노드의 `out_of_scope` 포트에 연결선이 없으면 THE SYSTEM SHALL 캔버스에 그 노드의 그래프 경고를 보이고 저장과 실행을 막지 않는다
- REQ-SOPNODE-050 WHEN 노드 설정을 저장하면 THE SYSTEM SHALL `knowledgeBaseId` 를 UUID 로, `ragThreshold` 를 0 이상 1 이하 숫자로만 받고 값이 없으면 저장소를 고르지 않은 것과 0.7 로 본다
- REQ-SOPNODE-051 WHEN 워크플로우를 저장할 때 절차집 최신 승인 버전에 지식 저장소에서 찾는 계약이 있는데 노드가 저장소를 고르지 않았거나 그 저장소가 워크스페이스에 없으면 THE SYSTEM SHALL 저장은 받고 그 노드의 그래프 경고 하나를 응답에 실으며 실행도 막지 않는다
- REQ-SOPNODE-052 WHEN 노드 설정을 저장하면 THE SYSTEM SHALL `workflows` 의 키를 이름표 형식으로, 값을 UUID 나 null 로만 받고 그 워크플로우가 있는지는 저장할 때 보지 않는다
- REQ-SOPNODE-053 WHEN 워크플로우를 저장할 때 절차집 최신 승인 버전에 나오는 이름표에 워크플로우를 고르지 않았거나 고른 워크플로우가 워크스페이스에 없거나 입력을 기다리는 노드를 포함하거나 파라미터가 바인딩과 맞지 않으면 THE SYSTEM SHALL 저장은 받고 이름표마다 그래프 경고를 응답에 싣는다

### 실행

- REQ-SOPNODE-013 WHEN 노드에 처음 들어오면 THE SYSTEM SHALL 절차집과 연결 · 워크플로우를 확인하고 대화 ID(`sessionId`)를 만든 뒤 이어받을 고객 메시지가 없으면 LLM 을 부르지 않고 고객의 첫 메시지를 기다리는 `ai_conversation` 입력 대기에 들어간다
- REQ-SOPNODE-014 IF 처음 들어올 때 절차집이 없거나 승인 버전이 없거나 최신 승인 버전이 쓰는 서비스 유형의 연결을 쓸 수 없으면 THE SYSTEM SHALL 대기에 들어가지 않고 `SOP_BOOK_NOT_FOUND` · `SOP_BOOK_NOT_APPROVED` · `SOP_CONNECTION_MISSING` 가운데 하나를 실어 `error` 포트로 보낸다
- REQ-SOPNODE-054 IF 처음 들어오거나 턴을 시작할 때 최신 승인 버전에 나오는 이름표에 고른 워크플로우가 없거나 그 워크플로우를 이 워크스페이스에서 찾을 수 없으면 THE SYSTEM SHALL 이름표와 까닭을 실은 `SOP_WORKFLOW_MISSING` 으로 끝내고 지워진 워크플로우와 다른 워크스페이스의 워크플로우를 가리지 않는다
- REQ-SOPNODE-015 WHEN 고객 입력이나 승인 요청의 결정 · 만료가 도착하면 THE SYSTEM SHALL 재개 체크포인트의 상태로 턴 처리를 한 번 부르고 턴 결과를 대기나 출력 포트로 옮긴다
- REQ-SOPNODE-016 WHEN 턴 처리를 부르면 THE SYSTEM SHALL 실행 입력의 `identity` 가 `verified=true` 일 때만 그 `userId` 와 `source` 를 실어 엔진이 만든 principal 을 노드 핸들러 맥락으로 받아 턴 맥락에 넣고 그 밖에는 principal 없이 넘긴다
- REQ-SOPNODE-017 WHEN 턴 처리를 부르면 THE SYSTEM SHALL 연결 맵 · 이름표별 워크플로우 · 재귀 깊이 · 지식 저장소와 점수 하한 · 한도 · 두 모델 설정 · dry-run 여부 · 노드 취소 신호(엔진이 넘길 때만)와 nodeId · nodeExecutionId · workflowId · executionId · workspaceId 를 턴 맥락으로 넘긴다
- REQ-SOPNODE-018 WHEN 턴을 마치면 THE SYSTEM SHALL 턴 처리 상태와 `sessionId` · 토큰 누적 · 최근 50턴의 LLM 호출 기록을 재개 체크포인트에 남기고 실행 식별 필드 · principal · 연결 맵 · 워크플로우 · 지식 저장소 · 모델 설정은 넣지 않는다
- REQ-SOPNODE-019 WHEN `execution.end_conversation` 명령이 오면 THE SYSTEM SHALL 턴 처리를 부르지 않고 `user_ended` 포트로 끝낸다
- REQ-SOPNODE-020 WHEN 턴 결과가 `error` 이면 THE SYSTEM SHALL 턴 처리가 만든 고정 안내를 대화에 남기고 LLM 에러 분류에 맞는 에러 코드와 `details.retryable` 을 실은 `error` 포트 모양의 출력으로 노드 실행을 `failed` 로 마감하고 이 노드의 `error` 포트로 잇지 않으며 실행은 [재개 턴 에러 마감](../CLE-EXEC/CLE-EXEC-STATE-TURNFAIL.md#적용-범위)에 따라 마감한다
- REQ-SOPNODE-021 WHEN 재개 턴이 재시도할 수 있는 에러로 끝나면 THE SYSTEM SHALL 마지막 고객 입력이나 승인 요청의 결정으로 그 턴을 다시 돌릴 수 있는 `_retryState` 를 남긴다
- REQ-SOPNODE-022 WHEN 도구 호출이 실패하면 THE SYSTEM SHALL `error` 포트로 보내지 않고 턴 처리가 정한 반응을 따른다
- REQ-SOPNODE-023 WHEN 턴 처리 중에 실행이 중지되거나 실행 시간 한도 · 안전 종료로 끝나면 THE SYSTEM SHALL 진행 중인 턴을 끊지 않고 LLM 호출 시한과 도구 호출 시한 안에서 끝까지 돌리되 워크플로우 바인딩이 기다리는 자식 실행은 끝내고 실행이 이미 종결됐으면 그 턴의 저장을 반영하지 않는다
- REQ-SOPNODE-024 WHEN 실행이 dry-run 이면 THE SYSTEM SHALL dry-run 여부를 턴 맥락에 넣어 쓰기 호출과 MCP · 워크플로우 바인딩 호출은 모의 응답으로 대신하고 그 밖의 읽기 호출은 실제로 부르게 한다
- REQ-SOPNODE-025 WHEN 턴 처리를 부르면 THE SYSTEM SHALL 노드의 도구 호출 시한을 한도로 넘겨 한 번의 도구 호출이 그 시한을 넘지 않게 한다
- REQ-SOPNODE-026 WHEN 턴에 고객 입력과 응답이 생기면 THE SYSTEM SHALL 고객 입력은 `ai_user`, 응답은 `ai_assistant` 항목으로 대화 스레드에 쌓는다
- REQ-SOPNODE-027 WHEN 턴에서 LLM 을 부르면 THE SYSTEM SHALL 사용량을 그 턴을 처리한 노드 실행의 ID 로 `llm_usage_log` 에 남긴다
- REQ-SOPNODE-046 WHEN 턴 처리를 부르면 THE SYSTEM SHALL `outOfScopePort` 가 켜져 있고 `out_of_scope` 포트에 연결선이 있을 때만 `out_of_scope` 턴 결과를 써도 된다고 턴 맥락에 싣는다
- REQ-SOPNODE-047 WHERE `carryOverMessage` 를 켠 경우 WHEN 노드에 처음 들어올 때 앞 노드가 처리하지 않고 넘긴 고객 메시지가 있으면 THE SYSTEM SHALL 입력 대기에 들어가지 않고 그 메시지로 첫 턴을 돌린다
- REQ-SOPNODE-048 WHEN 이어받은 메시지로 첫 턴을 돌리면 THE SYSTEM SHALL 추적 · 체크포인트 · 사용량 · 턴 수 · 에러 · 재시도를 재개 턴과 같게 처리하고 그 메시지를 대화 스레드와 `execution.user_message` 이벤트에 다시 남기지 않는다

### 확인 카드와 선택지

- REQ-SOPNODE-028 WHEN 턴 결과가 확인 대기나 승인 대기이면 THE SYSTEM SHALL 대기 표면 `sop_confirmation` 으로 입력 대기에 들어가고 카드를 보여 준 요청 건마다 카드 내용을 `conversationConfig.pendingConfirmations` 에 싣는다
- REQ-SOPNODE-029 WHILE 확인 카드를 기다리는 동안 THE SYSTEM SHALL 메시지 입력을 막지 않고 고객 메시지도 턴으로 처리한다
- REQ-SOPNODE-030 WHEN 확인 카드 응답이 오면 THE SYSTEM SHALL `execution.submit_form` 의 `formData` 에서 `decision`(`confirm` · `cancel` · `modify`) · 요청 건 ID(`caseId`) · 보류 action ID(`actionId`) · 승인 버전(`version`) · 고친 값(`changes`)을 받아 턴 처리에 넘기고 형식이 맞지 않으면 받지 않는다
- REQ-SOPNODE-031 IF 보류 중인 확인 카드가 없을 때 확인 카드 응답이 오면 THE SYSTEM SHALL 턴을 돌리지 않고 지금 대기를 그대로 둔다
- REQ-SOPNODE-032 WHEN 확인 카드 대기를 EIA 상태 조회 · SSE · 알림 웹훅으로 내보내면 THE SYSTEM SHALL 대기 표면을 `ai_conversation` 으로 합치고 카드를 `pendingConfirmations` 로 함께 싣는다
- REQ-SOPNODE-033 WHEN 버튼을 보낼 수 있는 채팅 채널이 확인 카드 대기를 받으면 THE SYSTEM SHALL 카드 내용과 확정 · 취소 가운데 카드가 받는 버튼을 보내고 누른 버튼을 확인 카드 응답으로 바꿔 보낸다
- REQ-SOPNODE-034 WHEN 고객이 확인 카드나 선택지 버튼으로 답하면 THE SYSTEM SHALL 고른 버튼의 문구를 `ai_user` 항목으로 대화 스레드에 남긴다
- REQ-SOPNODE-035 WHEN 턴 결과가 선택 대기이면 THE SYSTEM SHALL 선택지를 `conversationConfig.pendingChoices` 에 실어 버튼으로 보이고 고객 메시지가 보여 준 선택지 문구 하나와 같으면 그 메시지를 구조화된 고르기 응답으로 넘긴다

### 출력과 절차 추적

- REQ-SOPNODE-036 WHEN 노드가 출력 포트로 끝나면 THE SYSTEM SHALL `output.result` 에 `sessionId` · 요청 건 목록 · 처리 넘김 · principal · 승인 버전 번호 · 종료 사유 · 마지막 응답 · 턴 수를 싣는다
- REQ-SOPNODE-037 WHEN 노드가 `handoff` 포트로 끝나면 THE SYSTEM SHALL `output.result.handoff` 에 사유 코드 · 요청 건 ID · 수집한 값과 출처 · 보류한 action · 사유를 만든 사실을 싣고 다른 포트로 끝나면 `null` 을 싣는다
- REQ-SOPNODE-049 WHEN 턴 결과가 `out_of_scope` 이면 THE SYSTEM SHALL 응답 없이 `out_of_scope` 포트로 끝내고 `output.result.customerMessage` 에 넘기는 고객 메시지를 싣는다
- REQ-SOPNODE-038 WHEN 종료 사유를 정하면 THE SYSTEM SHALL `@workflow/ai-end-reason` 의 `SopAgentEndReason` 값 `completed` · `handoff` · `user_ended` · `max_turns` · `out_of_scope` · `error` 가운데 하나를 쓴다
- REQ-SOPNODE-039 WHEN 턴이 끝나 대기에 들어가거나 출력 포트로 나가거나 재개 턴 에러로 끝나면 THE SYSTEM SHALL 그 턴의 LLM 호출 기록을 부른 순서대로 `meta.turnDebug` 항목 하나로 묶어 입력 대기면 재개 체크포인트와, 출력 포트로 나가면 마지막 노드 출력과, 재개 턴 에러면 엔진이 노드 실행을 `failed` 로 마감하는 저장과 같은 트랜잭션으로 저장하고 턴 중간에는 저장하지 않는다
- REQ-SOPNODE-040 WHEN 사용자가 SOP 노드의 실행 결과를 열면 THE SYSTEM SHALL 「절차 추적」 탭에 요청 건 · 거친 절차 · 값과 출처 · 검증 결과 · 도구 호출을 턴 순서로 보여 준다
- REQ-SOPNODE-041 WHILE 노드가 대화 중인 동안 THE SYSTEM SHALL 열려 있는 「절차 추적」 탭에 `execution.sop_trace` 이벤트를 받는 대로 덧붙인다

### 실시간 이벤트

- REQ-SOPNODE-042 WHEN 응답이 있는 턴의 저장이 커밋되면 THE SYSTEM SHALL AI 에이전트 멀티턴과 같은 모양의 `execution.ai_message` 이벤트를 한 번 보내고 `execution.tool_call_started` · `execution.tool_call_completed` 는 보내지 않는다

## 하위 문서

| 문서 | 다루는 것 | 요구사항 |
| --- | --- | --- |
| 이 문서 | 범위, 흐름, 등록, 고객 식별, 턴 결과와 포트, 처리 넘김 표기 | REQ-SOPNODE-001 ~ 003 |
| [설정과 포트](CLE-NODE-SOP-CONFIG.md) | 설정 필드, 저장 · 그래프 경고 검증, 1단계 연결의 제약, 통합 참조, 설정 화면, 포트, 캔버스 요약 | REQ-SOPNODE-004 ~ 012, 043 ~ 045 |
| [실행](CLE-NODE-SOP-EXEC.md) | 첫 진입, 턴 맥락, 실시간 이벤트, 재개 체크포인트, 재시도, 시간 한도와 취소, dry-run, 에러 코드, 사용량 기록 | REQ-SOPNODE-013 ~ 027, 042, 046 |
| [고객 메시지 넘기기와 이어받기](CLE-NODE-SOP-CARRY.md) | 범위 밖 문의를 넘길 때 다음 노드 잇기, 이어받는 메시지를 고르는 규칙, 이어받은 첫 턴의 저장과 이벤트, 다시 들어온 노드가 이어서 쓰는 값, 크래시와 재시도, 순환 | REQ-SOPNODE-047, 048 |
| [지식 저장소](CLE-NODE-SOP-KB.md) | 지식 저장소와 점수 하한의 설정 필드 · 검증 · 그래프 경고 · 설정 화면 | REQ-SOPNODE-050, 051 |
| [워크플로우](CLE-NODE-SOP-WF.md) | 이름표마다 부를 워크플로우의 설정 · 검증 · 그래프 경고 · 화면, 실행할 때의 확인 | REQ-SOPNODE-052 ~ 054 |
| [확인 카드와 선택지](CLE-NODE-SOP-CARD.md) | 확인 카드의 대기 출력과 응답, 표면별 표시와 응답, 선택지 | REQ-SOPNODE-028 ~ 035 |
| [출력과 절차 추적](CLE-NODE-SOP-OUTPUT.md) | 출력 케이스, `output.result` 구조, 처리 넘김 출력, AI 노드 공통과 다른 점, 종료 사유 도메인, LLM 호출 기록, 「절차 추적」 탭 | REQ-SOPNODE-036 ~ 041, 049 |

## 미결 사항

- **서브 워크플로우 안의 노드**: 바깥 실행의 `identity` 를 이어받을지는 [워크플로우 호출 노드](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#미결-사항)에서 정한다.
- **편집기 시험 실행의 고객**: 수동 실행에는 `identity` 가 없어 소유자 확인이 필요한 도구를 시험할 수 없다. 방법은 [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md) · [SOP 추적과 평가](../CLE-SOP/CLE-SOP-EVAL.md)와 함께 정한다.
- **대화 도중 바뀐 승인 버전의 연결**: 새 승인 버전이 노드에 없는 연결이나 워크플로우를 쓰면 그 턴을 `SOP_CONNECTION_MISSING` · `SOP_WORKFLOW_MISSING` 으로 끝낸다. 절차집 승인 검증에서 이런 노드를 미리 알릴지 [절차집](../CLE-SOP/CLE-SOP-BOOK.md)과 정한다.
- **확인 카드와 선택지**: [확인 카드와 선택지 「미결 사항」](CLE-NODE-SOP-CARD.md#미결-사항)에 있다.
- **부제 문체**: 부제는 합쇼체로 정했다. 화면 문구 규칙([다국어와 화면 문구](../CLE-UI/CLE-UI-I18N.md))의 해요체와 맞출지 사람이 정한다.
- **한도 범위**: 1~50 · 0~200 · 5~120초는 제안값이다. 0단계 턴 지연 측정 뒤 다시 본다.

## 구현 위치

- `codebase/backend/src/nodes/ai/sop-agent/sop-agent.component.ts` · `codebase/backend/src/nodes/ai/sop-agent/index.ts` 노드 컴포넌트, `codebase/backend/src/nodes/ai/index.ts` `AI_COMPONENTS`
- `codebase/frontend/src/components/editor/palette/sop-agent-palette-help.tsx` · `codebase/frontend/src/components/editor/palette/palette-help-registry.ts` · `codebase/frontend/src/components/editor/palette/node-palette.tsx` 팔레트 도움말
- `codebase/frontend/src/content/docs/02-nodes/ai.mdx` · `codebase/frontend/src/content/docs/02-nodes/ai.en.mdx` 필드 · 포트 · 캔버스 요약, 노드 선택 질문, 비교 표, 설정 패널, Cafe24 첫 적용

나머지 코드는 [하위 문서](#하위-문서)의 「구현 위치」 절에 나눠 적는다.

## Rationale

### 노드는 판단하지 않고 턴 처리에 맡긴다

결정일: 2026-12-03

노드 핸들러는 상태 보관과 결과 옮기기만 한다. 다음 단계 · 다음 절차 · 도구 호출은 [SOP 턴 처리](../CLE-SOP/CLE-SOP-TURN.md)의 runner 가 정한다.

- runner 는 NestJS 와 DB 없이 돌아야 SOP 골든셋을 CI 에서 기록 재생으로 돌릴 수 있다. 핸들러에 판단이 섞이면 재생 하네스가 엔진까지 띄워야 한다.
- 대기 · 재개 · 채널 경로는 AI 에이전트 노드와 같다. 다른 것은 턴 하나를 처리하는 함수다. [고객 메시지를 이어받은 첫 턴](CLE-NODE-SOP-CARRY.md#첫-턴)도 두 노드가 같은 재개 턴 경로로 돌린다.
- 기각: 핸들러가 단계를 직접 도는 안. 노드 실행 맥락에 묶여 재생과 단위 테스트가 어렵다.

### 절차집 버전을 노드에 고정하지 않는다

결정일: 2026-12-03

노드는 절차집만 고르고 버전은 턴마다 최신 승인 버전을 읽는다. 대화 도중 버전이 바뀌면 이행 규칙은 턴 처리가 정한다.

- 절차를 고칠 때마다 워크플로우를 고쳐 다시 저장하게 하면 절차집 승인과 워크플로우 배포가 함께 묶인다. 절차집은 워크플로우 버전과 따로 움직이는 자원이다.
- 잘못된 절차를 고쳐 승인하면 진행 중인 대화에도 바로 적용돼야 한다.
- 기각: 노드에 승인 버전을 고정하는 안. 위 두 이유로 받지 않는다. 고정이 필요한 경우가 생기면 2단계에서 다시 본다.

### 고객 식별은 설정 필드 없이 실행 입력에서 읽는다

결정일: 2026-12-03

노드 설정에 고객 ID 필드를 두지 않는다. 엔진이 실행 입력의 `identity` 로 만든 principal 을 노드 핸들러 맥락으로 받는다([실행 — 턴 맥락](CLE-NODE-SOP-EXEC.md#턴-맥락)). principal 에는 회원 ID 가 어느 쇼핑몰의 것인지 알 수 있게 출처 `source` 도 싣는다(2026-12-04).

- 표현식 필드를 두면 작성자가 `profile.memberId` 같은 검증되지 않은 값을 이을 수 있다. 그러면 다른 회원 행세를 막지 못한다.
- `identity` 는 웹채팅 시작 검증만 채우고 요청 페이로드로 덮을 수 없다. 이 값만 쓰면 권한 판단의 근거가 하나로 정해진다.
- 기각: `$trigger.identity` 를 기본값으로 둔 표현식 필드. 고칠 수 있는 필드라 위 문제가 남는다.

### 1단계 대화는 고객의 첫 메시지로 시작한다

결정일: 2026-12-03

노드는 들어온 뒤 고객의 다음 메시지를 기다린다. 앞 노드가 받은 고객 메시지를 이어받으려면 어느 메시지를 넘길지, 앞 노드가 이미 답한 메시지를 다시 처리하지 않을지를 정해야 해서 1단계에서는 미뤘다.

- 그때는 1단계 운영에서 이 불편을 잰 뒤 이어받기를 열기로 했다. 규칙을 시험할 SOP 골든셋도 없었다.
- 2026-12-25: 두 규칙을 정하고 이어받기를 켜는 설정을 뒀다([근거](CLE-NODE-SOP-CARRY.md#앞-노드가-넘긴-메시지만-이어받는다)). 운영에서 잰 뒤 연다는 조건은 재지 않고 거뒀다. 기본값이 꺼짐이라 켜지 않은 노드는 전과 같고 켤지는 워크플로우를 만드는 사람이 정한다. 고르는 규칙은 SOP 골든셋 대신 단위 시험과 가짜 모델 e2e 로 확인한다.

### 노드 설정에는 한도 셋만 둔다

결정일: 2026-12-03

턴당 이동 수 · 최대 턴 · 도구 호출 시한만 노드에서 고친다. 턴당 LLM 호출 수 · 재진입 수 · 되묻기 수 같은 나머지는 서버 설정이다.

- 턴당 이동 수와 최대 턴은 절차집 모양과 대화 길이에 따라 달라진다. 도구 호출 시한은 연결한 쇼핑몰의 응답 속도에 따라 달라진다.
- LLM 호출 수는 비용과 지연의 상한이다. 워크플로우마다 늘리면 운영자가 상한을 보장할 수 없다([한도 · 체크포인트 · 모듈 경계](../CLE-SOP/CLE-SOP-TURN-RESIL.md)).
- 기각: 모든 한도를 노드 설정에 두는 안. 설정 화면이 길어지고 위 상한이 깨진다.
- 2026-12-25: 켜고 끄는 설정 둘을 더했다. 비용과 지연의 상한을 바꾸지 않으므로 이 결정과 부딪치지 않는다. 범위 밖 문의에 되묻는 횟수는 한도라서 설정으로 열지 않고 한 번으로 고정했다.
- 2026-12-26: 지식 저장소와 점수 하한을 더했다. 점수 하한은 비용과 지연이 아닌 답변에 쓸 문서를 고르는 값이라 한도에 들지 않는다.
- 2026-12-26: 승인 처리 설정 셋을 더했다. 담당자가 결정하는 체계가 워크플로우마다 다르다. 승인 시한은 담당자를 기다리는 시간이라 비용과 지연의 상한과 무관하다. 기본값이 넘기기라 켜지 않은 노드는 전과 같다([SOP 승인 요청 「기본은 넘기기로 둔다」](../CLE-SOP/CLE-SOP-APPROVAL.md#기본은-넘기기로-둔다)).

### 저장 경고의 절차집 조건은 지워진 절차집만 본다

결정일: 2026-12-10

워크플로우 저장 경고의 절차집 조건을 「절차집이 없거나」에서 「절차집이 지워졌거나」로 좁혔다. 절차집을 고르지 않은 노드는 노드 경고 `sop_agent:no-procedure-book` 으로 알리고 실행 전 검증에서 막는다. 조건은 [그래프 경고](CLE-NODE-SOP-CONFIG.md#그래프-경고) `sop_agent:book-not-approved` 와 같다.

### 저장은 빈 절차집 ID 와 판단용 모델 설정을 받는다

결정일: 2026-12-10

비어 있는 절차집은 실행 전에 막고 비어 있는 판단용 모델 설정은 노드를 추가하거나 가져올 때 채운다. 근거와 기각한 대안은 [설정과 포트](CLE-NODE-SOP-CONFIG.md#필수-필드는-저장이-아니라-실행-전에-본다)에 있다.

### 구현 위치를 하위 문서로 나눠 적는다

결정일: 2026-12-24

- 본문이 한도(20,000자)에 닿아서 파일마다 그 동작을 정하는 하위 문서에 적는다. 이 문서에는 노드 등록 · 팔레트 · 사용자 가이드만 둔다.
- 경로는 `codebase/` 부터 모두 적는다. 빌드 가드 `spec-impl-locations` 가 전체 경로만 확인한다.
- 기각: 새 하위 문서에 파일 목록만 모으는 안. 동작을 고칠 때 문서 둘을 함께 고쳐야 한다.
