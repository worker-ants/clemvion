---
id: "CLE-SOP-TURN"
title: "SOP 턴 처리"
type: "feature"
version: 17
status: "approved"
requirements: ["REQ-SOPTURN-001", "REQ-SOPTURN-002", "REQ-SOPTURN-003", "REQ-SOPTURN-004", "REQ-SOPTURN-005", "REQ-SOPTURN-006", "REQ-SOPTURN-007", "REQ-SOPTURN-008", "REQ-SOPTURN-009", "REQ-SOPTURN-010", "REQ-SOPTURN-011", "REQ-SOPTURN-012", "REQ-SOPTURN-013", "REQ-SOPTURN-014", "REQ-SOPTURN-015", "REQ-SOPTURN-016", "REQ-SOPTURN-017", "REQ-SOPTURN-018", "REQ-SOPTURN-019", "REQ-SOPTURN-020", "REQ-SOPTURN-021", "REQ-SOPTURN-022", "REQ-SOPTURN-023", "REQ-SOPTURN-024", "REQ-SOPTURN-025", "REQ-SOPTURN-026", "REQ-SOPTURN-027", "REQ-SOPTURN-028", "REQ-SOPTURN-029", "REQ-SOPTURN-030", "REQ-SOPTURN-031", "REQ-SOPTURN-032", "REQ-SOPTURN-033", "REQ-SOPTURN-034", "REQ-SOPTURN-035", "REQ-SOPTURN-036", "REQ-SOPTURN-037", "REQ-SOPTURN-038", "REQ-SOPTURN-039", "REQ-SOPTURN-040", "REQ-SOPTURN-041", "REQ-SOPTURN-042", "REQ-SOPTURN-043", "REQ-SOPTURN-044", "REQ-SOPTURN-045", "REQ-SOPTURN-046", "REQ-SOPTURN-047", "REQ-SOPTURN-048", "REQ-SOPTURN-049", "REQ-SOPTURN-050", "REQ-SOPTURN-051", "REQ-SOPTURN-052", "REQ-SOPTURN-053", "REQ-SOPTURN-054", "REQ-SOPTURN-055", "REQ-SOPTURN-056", "REQ-SOPTURN-057", "REQ-SOPTURN-058", "REQ-SOPTURN-059", "REQ-SOPTURN-060", "REQ-SOPTURN-061", "REQ-SOPTURN-062", "REQ-SOPTURN-063", "REQ-SOPTURN-064", "REQ-SOPTURN-065"]
basis_superseded: false
parent: "CLE-SOP"
ancestors: ["CLE-VISION", "CLE-SOP"]
area: "CLE-SOP"
content_hash: "744c9f7d113824a7779749d5ba14efffb8e510bfe098aa87202dba96c65db03e"
read_as: "approved_fallback"
task: "CLE-T-9DF775"
source_paths: []
mirror_sha256: "22d5a4ad362929027788312663d12d9dfa08ed724beb1536bd1e7757cab82945"
etag: "sha256-b730b3fdc74103199a63abaed8288c0f92a33187b50b89d5e40c52f85715ee3d"
---
## 개요

SOP 턴 처리는 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)가 고객 입력을 하나 받을 때마다 도는 runner 루프를 정한다. 상위 영역은 [SOP 에이전트](CLE-SOP.md)다.

runner 는 [절차집](CLE-SOP-BOOK.md)의 승인 버전(`vN`)대로 대화를 진행한다. 승인 버전은 승인한 뒤 바뀌지 않는 절차집 묶음이다. 다음 단계 · 다음 절차 · 도구 호출은 코드가 정한다. LLM 에는 분류 · 추출 · 판정 · 작성 네 연산만 맡기고 그 결과는 코드가 검증한 뒤에 쓴다.

| 말 | 코드 | 뜻 |
| --- | --- | --- |
| 절차 | `procedure` | 고객 요청 하나를 처리하는 단위. 정의는 [절차집 「용어」](CLE-SOP-BOOK.md#용어)가 정본이다. 턴 처리는 절차의 필요 값(`needs`) · action · 다음 절차(`next`)를 읽는다. 절차끼리 이어져 그래프가 된다 |
| 개념 | `concept` | 고객 발화를 분류하는 후보. 늘 「해당 없음」이 들어간다 |
| 요청 건 | `case` | 고객이 요청한 일 하나. 한 메시지에 요청이 여럿이면 요청 건도 여럿이다. 「대화 스레드」(`ConversationThread`)와 다르다 |
| 이동 | transition | 요청 건이 다른 절차로 넘어가는 것. 진입 · 전진 · 재실행 · 재진입이 있다 |
| 확인 카드 | confirmation card | 상태를 바꾸는 action 을 실행하기 전에 고객에게 보여 주고 확정이나 취소를 받는 대기 화면 |
| 처리 넘김 | `handoff` | 절차로 끝낼 수 없는 일을 사유 코드와 함께 노드의 `handoff` 포트로 내보내는 것 |
| 고객 식별 | principal | 서버가 검증한 고객 ID. 권한은 이 값으로만 판단한다 |
| 절차 추적 | trace | 단계마다 남기는 기록. 처리한 이유를 이 기록으로 설명한다 |

범위는 0단계와 1단계다. 범위 밖 문의 넘기기는 2단계 기능이고 이 문서와 하위 문서가 정한다. 지식 저장소에서 안내 문서를 찾는 기능도 2단계에 더했고 [지식 저장소 검색](CLE-SOP-TOOL-SERVICE-KB.md)이 정한다. 담당자의 승인을 기다렸다가 같은 대화에서 이어 처리하는 3단계 기능은 [SOP 승인 요청](CLE-SOP-APPROVAL.md)이 정한다. 이 문서의 승인 대기(`awaiting_approval`)와 결정 턴이 그 기능이다. 노드에서 켰을 때만 쓰고 아직 구현하지 않았다. 그 뒤 단계의 기능은 [영역 문서의 범위 밖](CLE-SOP.md#범위-밖)에 있다.

원형은 agent-demo 의 `AGE-TURN` · `AGE-THREAD` · `AGE-HITL` · `AGE-VALIDATION` · `AGE-LLM-PORT` 문서다. 같은 약속을 clemvion 의 멀티턴 대기 · 재개 구조에 맞게 다시 정한다.

## 턴 처리 루프

턴은 고객 입력 하나를 처리하는 단위다. 입력은 텍스트 메시지이거나 확인 카드 · 선택지에 대한 구조화된 응답이다. 승인 대기를 켠 노드에서는 담당자의 결정이나 시한 만료로도 턴이 돈다([SOP 승인 요청 「결정 턴」](CLE-SOP-APPROVAL.md#결정-턴)). 노드는 재개 체크포인트에서 상태를 꺼내 턴 함수를 부른다. 턴 함수는 새 상태 · 응답 · 턴 결과를 돌려준다.

```mermaid
flowchart TD
  IN[고객 입력 · 승인 결정] --> S0[0 버전 확인]
  S0 --> S1[1 개념 분류 · 요청 건 열기]
  S1 --> PICK{진행할 요청 건}
  PICK -->|만든 순서| S2[2 후보 절차 검색]
  S2 --> S3[3 선택 · 검증]
  S3 --> S4[4 값 획득]
  S4 --> S5[5 자동화 수준]
  S5 -->|자동 또는 확정받음| S6[6 실행]
  S6 --> S7[7 결과 검증]
  S7 --> S8[8 종료 판단]
  S8 -->|같은 턴에 이어 감| S2
  S8 -->|요청 건 끝남 · 후속 대기| PICK
  S3 -->|선택지| BLOCK[요청 건 막힘]
  S4 -->|되묻기| BLOCK
  S5 -->|확인 카드 · 승인 대기| BLOCK
  BLOCK --> PICK
  S3 -->|대안 없는 거절| HO[처리 넘김]
  S4 -->|대안 없는 거절 · 되묻기 한도| HO
  S5 -->|승인 수준 넘김 · 대안 없는 거절| HO
  S7 -->|복구할 수 없는 에러| HO
  PICK -->|모두 막히거나 끝남| OUT[응답 작성 · 턴 결과]
  HO --> OUT
```

| 단계 | 코드 | 하는 일 | LLM 연산 | 상세 |
| --- | --- | --- | --- | --- |
| 0 버전 확인 | `version` | 세션이 마지막으로 쓴 승인 버전과 최신 승인 버전을 비교하고 다르면 요청 건마다 이행한다 | 없음 | [요청 건과 절차 진행](CLE-SOP-TURN-CASE.md) |
| 1 개념 분류 | `concept` | 발화를 개념 후보로 분류해 주 요청과 다른 요청을 받고 새 요청은 요청 건으로 연다 | 분류 | 같은 문서 |
| 2 후보 절차 검색 | `candidates` | 개념이 닿는 절차와 지금 절차의 다음 절차를 모아 구조 조건으로 거른다 | 없음 | [절차 후보와 선택](CLE-SOP-TURN-CASE-SELECT.md) |
| 3 선택 · 검증 | `select` | 후보 가운데 하나를 고르고 역할 · 조건을 검사한다. 방법이 여럿이면 고객에게 묻는다 | 분류 | 같은 문서 |
| 4 값 획득 | `acquire` | 필요 값을 획득 순서대로 채우고 출처 태그를 붙여 스키마 · 규칙 검증을 한다. 되묻기 직전에 절차의 조건을 판정한다 | 추출 · 분류 · 작성 | [값 출처와 검증](CLE-SOP-TURN-VALID.md) |
| 5 자동화 수준 | `automation` | 수준을 정하고 확인 이상이면 의미 검증 뒤 [확인 카드](CLE-SOP-TURN-HITL-CARD.md)를 만든다 | 판정 · 작성 | [확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md) |
| 6 실행 | `execute` | 확정받은 action 을 [SOP 도구 실행기](CLE-SOP-TOOL.md)로 부른다 | 없음 | 같은 문서 |
| 7 결과 검증 | `verify` | 에러 분류로 반응을 정하고 출력을 요청 건의 값으로 넣는다 | 없음 | 같은 문서 |
| 8 종료 판단 | `terminal` | 종료 조건과 다음 절차를 보고 요청 건을 끝내거나 이동한다 | 없음 | [요청 건과 절차 진행](CLE-SOP-TURN-CASE.md) |

- 0단계와 1단계는 턴마다 한 번 돈다. 확인 카드나 선택지 응답만 온 턴과 결정 턴은 1단계를 건너뛴다.
- 2~8단계는 요청 건마다 돈다. 할 일이 있는 요청 건을 만든 순서대로 하나씩 골라 막히거나 끝날 때까지 진행한다.
- 요청 건은 고객 입력이 필요할 때(선택지 · 되묻기 · 확인 카드), 담당자의 승인을 기다릴 때, 다른 요청 건의 잠금을 기다릴 때, 같은 턴에 다음 절차로 갈 수 없을 때 막힌다.
- 한 절차를 마친 요청 건이 같은 턴에 다음 절차로 가려면 세 조건을 모두 채워야 한다. 다음 후보가 하나뿐이다. 그 절차의 자동화 수준이 자동이다. 필요 값이 이미 채워져 있다.
- 모든 요청 건이 막히거나 끝나면 그 턴의 추적을 근거로 응답을 한 번 작성한다. 작성 규칙은 [응답 작성과 안내 문서 검색](CLE-SOP-TURN-LLM-REPLY.md)에 있다.
- 단계 경계마다 추적 이벤트를 쌓아 턴 결과의 `trace` 로 돌려준다. 이벤트 이름과 필드는 [SOP 추적과 평가](CLE-SOP-EVAL.md)가, 저장하는 때는 그 하위 문서의 [저장 시점](CLE-SOP-EVAL-TRACE.md#저장-시점)이 정한다. 단계 코드는 위 표를 쓴다.
- 한도 · 체크포인트 · 재처리 · 모듈 경계는 [한도 · 체크포인트 · 모듈 경계](CLE-SOP-TURN-RESIL.md)에 있다.

## 턴 결과

턴은 결과를 하나만 낸다. 요청 건마다 상태가 다르면 아래 순위가 높은 것을 고른다. 노드가 턴 결과를 포트와 대기로 바꾸는 규칙은 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)가 정한다.

| 순위 | 턴 결과 | 코드 | 조건 | 노드에서 |
| --- | --- | --- | --- | --- |
| 1 | 처리 넘김 | `handoff` | 어느 요청 건에서든 넘김 사유가 생겼다. 턴당 한도와 승인 대기를 켜지 않은 노드의 승인 수준도 여기로 온다 | `handoff` 포트로 끝난다 |
| 2 | 확인 대기 | `awaiting_confirm` | 확인 카드를 보여 준 요청 건이 있다 | 확인 카드 대기 |
| 3 | 선택 대기 | `awaiting_choice` | 선택지를 보여 준 요청 건이 있다 | 입력 대기 |
| 4 | 추가 질문 | `asking` | 값을 되물은 요청 건이 있다 | 입력 대기 |
| 5 | 승인 대기 | `awaiting_approval` | 담당자의 승인을 기다리는 요청 건이 있다 | 취소만 받는 확인 카드 대기 |
| 6 | 잠금 대기 | `blocked_on_lock` | 다른 요청 건의 잠금을 기다리는 요청 건이 있다 | 입력 대기 |
| 7 | 모두 끝남 | `completed` | 요청 건이 하나 이상 있고 모두 끝났다 | `completed` 포트로 끝난다 |
| 8 | 답변 | `answered` | 위 어느 것도 아니다. 인사 · 안내 · 후속 요청 대기가 여기다 | 입력 대기 |

순위 밖의 턴 결과가 넷 있다.

- `user_ended`: 진행 중인 요청 건이 없을 때 고객이 대화를 끝내겠다고 했다. 채널의 대화 종료 명령은 노드가 받는다.
- `out_of_scope`: 범위 밖 문의가 두 메시지 이어졌고 노드가 `out_of_scope` 포트를 쓴다. 조건은 [범위 밖 문의](CLE-SOP-TURN-CASE.md#범위-밖-문의)에 있다. 응답은 작성하지 않는다.
- `max_turns`: 노드의 최대 턴에 닿은 턴의 결과가 처리 넘김 · 모두 끝남 · `user_ended` · `out_of_scope` 가운데 어느 것도 아니다. 세션 LLM 호출 한도에 닿아도 같다. 다만 응답 작성에서 닿았고 처리 넘김 · 모두 끝남 · `user_ended` 가 이미 정해졌으면 그 결과로 끝난다(아래 문단). 세션 LLM 호출 한도로 끝난 턴은 LLM 없이 고정 안내로 답한다([한도 · 체크포인트 · 모듈 경계 「세션 LLM 호출 한도에 닿은 턴」](CLE-SOP-TURN-RESIL.md#세션-llm-호출-한도에-닿은-턴)). 최대 턴에는 고객 턴만 세고 결정 턴은 세지 않는다. 승인을 기다리는 요청 건이 있으면 두 한도 모두 `max_turns` 대신 `approval_required` 로 처리를 넘긴다([SOP 승인 요청 「턴 번호와 한도」](CLE-SOP-APPROVAL.md#턴-번호와-한도)).
- `error`: LLM 제공자 에러가 재시도 뒤에도 남았다. 분류별 고정 안내를 함께 돌려준다. 확인 카드 요약 호출의 에러만은 턴을 끝내지 않고 요약 없는 카드로 대신한다.

응답 작성에서 LLM 호출 한도에 닿아도 처리 넘김 · 모두 끝남 · `user_ended` 는 바꾸지 않는다. 넘김 사유도 그대로다. 그 밖의 턴은 턴당 한도면 `limit` 으로 넘기고 세션 한도면 위 `max_turns` 항목을 따른다. 응답은 LLM 없이 고정 안내로 쓴다([한도 · 체크포인트 · 모듈 경계 「응답 작성에서 LLM 호출 한도에 닿은 턴」](CLE-SOP-TURN-RESIL.md#응답-작성에서-llm-호출-한도에-닿은-턴)).

실행 시간 한도 · 실행 취소 · 안전 종료로 실행을 끝내는 것은 실행 엔진의 일이고 턴 결과가 아니다. 노드와 실행의 상태는 엔진 규칙을 따른다([실행 시간 한도](../CLE-EXEC/CLE-EXEC-WORKER-LIMIT.md), [실행 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md)). 엔진은 SOP 턴에 취소 신호를 넘기지 않아서 진행 중인 턴은 끝까지 돈다. 그 사이 실행이 끝났으면 턴 끝 저장은 적용되지 않는다([진행 중인 턴과 실행 종결](CLE-SOP-TURN-RESIL.md#진행-중인-턴과-실행-종결)).

## 요구사항

### 루프와 턴 결과

- REQ-SOPTURN-001 WHEN 고객 입력이 하나 도착하면 THE SYSTEM SHALL 버전 확인 · 개념 분류 · 후보 절차 검색 · 선택 · 검증 · 값 획득 · 자동화 수준 · 실행 · 결과 검증 · 종료 판단 순서의 runner 루프로 한 턴을 처리한다
- REQ-SOPTURN-002 WHEN 다음 단계 · 다음 절차 · 도구 호출을 정하면 THE SYSTEM SHALL 코드로 정하고 LLM 에는 분류 · 추출 · 판정 · 작성 네 연산만 맡긴다
- REQ-SOPTURN-003 WHEN 개념을 분류하면 THE SYSTEM SHALL 발화와 대화 이력만 넣고 값은 절차가 정해진 뒤 그 절차의 필요 값 규격으로만 추출한다
- REQ-SOPTURN-004 WHEN 진행할 요청 건이 여럿이면 THE SYSTEM SHALL 만든 순서대로 요청 건마다 막히거나 끝날 때까지 진행하고 모두 막히거나 끝난 뒤 응답을 한 번 작성하되 `out_of_scope` 로 끝나는 턴과 고정 안내만 싣는 턴에는 작성하지 않는다
- REQ-SOPTURN-005 WHEN 한 절차를 마친 요청 건이 다음 절차로 가면 THE SYSTEM SHALL 후보가 하나뿐이고 자동화 수준이 자동이며 필요 값이 채워진 때만 같은 턴에 이어 가고 그 밖에는 고객 입력을 기다린다
- REQ-SOPTURN-006 WHEN runner 루프의 한 단계가 끝나면 THE SYSTEM SHALL [SOP 추적과 평가](CLE-SOP-EVAL.md)가 정한 추적 이벤트를 쌓아 턴 결과의 `trace` 로 돌려주고 runner 에서 저장하지 않는다
- REQ-SOPTURN-007 WHEN 턴을 끝내면 THE SYSTEM SHALL 처리 넘김 · 확인 대기 · 선택 대기 · 추가 질문 · 승인 대기 · 잠금 대기 · 모두 끝남 · 답변 순서로 턴 결과를 하나만 정한다
- REQ-SOPTURN-008 WHEN 진행 중인 요청 건이 없을 때 고객이 대화를 끝내겠다고 하면 THE SYSTEM SHALL `user_ended` 턴 결과를 돌려준다
- REQ-SOPTURN-064 WHEN `out_of_scope` 포트를 쓰는 노드에서 어느 개념에도 들지 않고 받은 요청 건도 없는 고객 메시지가 둘 이어지고 두 턴 모두 진행 중인 요청 건이 없으면 THE SYSTEM SHALL 두 번째 턴에 응답을 작성하지 않고 두 메시지를 합친 글과 함께 `out_of_scope` 턴 결과를 돌려준다
- REQ-SOPTURN-065 WHEN 같은 실행에서 이미 돌았던 SOP 노드에 다시 들어가면 THE SYSTEM SHALL 요청 건 번호를 그 노드가 앞서 쓴 마지막 번호의 다음 번호부터 매긴다

### 요청 건과 절차 진행

- REQ-SOPTURN-009 WHEN 한 메시지에 요청이 여럿 있으면 THE SYSTEM SHALL 요청마다 요청 건을 열고 앞 요청에 기대는 요청 건은 앞 건이 끝나거나 후속 대기에 들어갈 때까지 대기열에 둔다
- REQ-SOPTURN-010 WHEN 할 일이 있는 요청 건이 활성 한도(기본 3)만큼 있을 때 새 요청 건이 생기면 THE SYSTEM SHALL 새 건을 대기열에 두고 자리가 나면 만든 순서대로 올린다
- REQ-SOPTURN-011 WHEN 대기열에서 요청 건을 올린 턴에 그 요청 건의 값을 추출하면 THE SYSTEM SHALL 그 턴의 메시지가 아니라 그 요청 건을 연 메시지에서 추출한다
- REQ-SOPTURN-012 WHEN 후보 절차를 조건으로 거르면 THE SYSTEM SHALL 값이 없어 판정할 수 없는 조건으로는 후보를 빼지 않는다
- REQ-SOPTURN-013 WHEN 같은 요청을 처리할 방법이 여럿 남았는데 고객이 방법을 말하지 않았으면 THE SYSTEM SHALL 자동으로 고르지 않고 실행할 수 있는 방법만 선택지로 묻는다
- REQ-SOPTURN-014 WHEN 고객이 조건이 맞지 않는 절차를 고르거나 절차에 들어간 뒤 되묻기나 action 직전에 판정한 조건이 맞지 않으면 THE SYSTEM SHALL 남은 값을 묻지 않고 절차집에 적힌 설명과 판정에 쓴 값으로 알리고 설명이 없으면 이유를 지어내지 않으며 대안이 없으면 `unavailable` 로 처리를 넘긴다. 들어간 절차가 고객이 직접 고른 것이 아니고 대안이 하나뿐이면 거절을 알리거나 묻지 않고 그 대안으로 이동한다
- REQ-SOPTURN-015 WHEN 한 요청 건의 재진입이 재진입 한도(기본 5)를 넘으면 THE SYSTEM SHALL `limit` 로 처리를 넘긴다
- REQ-SOPTURN-016 WHEN 요청 건이 끝나면 THE SYSTEM SHALL 상태를 `done` · `cancelled` · `handed_off` 가운데 하나로 두고 진행 중 상태로 되돌리지 않는다
- REQ-SOPTURN-017 WHEN 생성 · 수정 · 삭제 절차의 엄격한 참조값이 식별자로 정해지면 THE SYSTEM SHALL 그 식별자의 클래스와 값으로 세션 범위 잠금을 걸어 같은 대상을 바꾸려는 다른 요청 건을 잠금 대기로 두고 action 이나 요청 건이 끝나면 잠금을 푼다

### 버전 이행

- REQ-SOPTURN-018 WHEN 턴을 시작할 때 최신 승인 버전이 세션이 마지막으로 쓴 버전과 다르면 THE SYSTEM SHALL 그 턴부터 새 버전 하나만 쓰고 요청 건마다 이행 규칙을 적용하며 턴 도중에는 버전을 바꾸지 않는다
- REQ-SOPTURN-019 WHEN 이행하는 요청 건의 지금 절차가 새 버전에 없거나 진입할 수 없으면 THE SYSTEM SHALL 그 요청 건의 개념으로 후보를 다시 찾고 이 재검색은 재진입 횟수에 넣지 않는다
- REQ-SOPTURN-020 WHEN 이행하는 요청 건의 필요 값 규격이 바뀌면 THE SYSTEM SHALL 수집한 값을 새 규격으로 다시 검증하고 빠지거나 맞지 않는 값만 4단계에서 다시 얻으며 얻지 못한 값만 묻는다
- REQ-SOPTURN-021 WHEN 이행하는 요청 건에 확인 카드나 선택지가 남아 있거나 요청 건이 담당자의 승인을 기다리면 THE SYSTEM SHALL 옛 버전에서 받은 확인으로 실행하지 않고 새 버전으로 다시 계산해 다시 보여 준다

### 값 출처와 검증

- REQ-SOPTURN-022 WHEN 요청 건에 값을 넣으면 THE SYSTEM SHALL `user` · `user-classified` · `api` · `previous-output` · `llm-composed` · `default` 가운데 하나를 출처 태그로 붙인다
- REQ-SOPTURN-023 WHEN 발화에서 값을 추출하면 THE SYSTEM SHALL 근거 구간을 함께 받고 그 구간에서 끌어낼 수 없는 값은 출처를 `llm-composed` 로 낮춘다
- REQ-SOPTURN-024 WHEN 엄격한 참조값을 채우면 THE SYSTEM SHALL `user` · `api` · `previous-output` 출처의 값만 받는다
- REQ-SOPTURN-025 WHEN 값을 검증하면 THE SYSTEM SHALL 스키마 · 규칙 · 의미 순서로 검사하고 의미 검증은 확인 이상 수준에서 `user-classified` · `llm-composed` 값만 확인 카드를 만들기 직전에 값마다 한 번 한다
- REQ-SOPTURN-026 WHEN 분류 · 추출한 값이 의미 검증에서 떨어지면 THE SYSTEM SHALL 그 값을 버리고 획득 순서의 다음 단계로 넘어가며 작성한 글은 한 번 다시 쓴 뒤에도 떨어지면 확인 카드에 「확인 필요」로 표시한다
- REQ-SOPTURN-027 WHEN 값을 되물으면 THE SYSTEM SHALL 그 요청 건에서 못 채운 필수 값 가운데 획득 순서에 `ask` 가 있는 값을([답할 수 없는 값](CLE-SOP-TURN-VALID.md#답할-수-없는-값)은 뺀다) 한 턴에 함께 묻고 한 턴에 같은 값을 두 번 묻지 않으며 한 절차에서 같은 값을 되묻기 한도(기본 2)만큼 물어도 받지 못하면 `validation_failed` 로 처리를 넘기되 묻거나 넘기기 직전에 판정한 절차 조건이 거짓이면 REQ-SOPTURN-014 를 따른다
- REQ-SOPTURN-028 WHEN principal 을 정하면 THE SYSTEM SHALL [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)이 `verified=true` 로 준 `userId` 만 쓰고 발화나 LLM 출력에서 principal 을 받지 않는다
- REQ-SOPTURN-029 WHEN 세션에 principal 이 없으면 THE SYSTEM SHALL 공개 도구만 쓰고 공개가 아닌 도구를 쓰는 절차는 조건이 맞지 않는 절차로 다룬다
- REQ-SOPTURN-030 WHEN LLM 에 데이터를 넘기면 THE SYSTEM SHALL 요청 건마다 그 요청 건의 값과 그 턴의 도구 결과만 넘기고 시스템 식별자([LLM 에 넘기는 데이터](CLE-SOP-TURN-VALID-ACCESS.md#llm-에-넘기는-데이터)가 범위를 정한다) · 내부용 출력 필드 · 실행기 결과의 `owner` · `calls` 는 뺀다

### 확인 · 실행 · 처리 넘김

- REQ-SOPTURN-031 WHEN action 의 자동화 수준을 정하면 THE SYSTEM SHALL 절차의 수준에서 시작해 수집한 값이 올림 조건에 맞거나 그 조건을 판정할 수 없으면 올리고 내리지는 않는다
- REQ-SOPTURN-032 WHEN action 이 생성 · 수정 · 삭제이면 THE SYSTEM SHALL 절차 정의와 관계없이 고객 확인 이상으로 다룬다
- REQ-SOPTURN-033 WHEN action 이 확인 수준 이상이면 THE SYSTEM SHALL 확인 카드를 보여 주고 고객이 그 카드를 확정하기 전에는 실행하지 않는다
- REQ-SOPTURN-034 WHEN 확인 카드를 만들면 THE SYSTEM SHALL action 의 값과 수준을 올린 이유를 싣고 `llm-composed` · `user-classified` 값은 AI 가 만든 값으로 표시하며 내부용 출력 필드의 값은 싣지 않고 목록에서 고른 내부용 값이면 그 자리에 고객이 고른 행을 싣는다
- REQ-SOPTURN-035 WHEN 확인 카드 응답의 요청 건 · 보류 action · 승인 버전이 지금 보류 중인 것과 다르면 THE SYSTEM SHALL 그 응답으로 실행하지 않고 지금 카드를 다시 보여 준다
- REQ-SOPTURN-036 WHEN 고객이 확인 카드를 취소했고 그보다 먼저 저장된 담당자의 결정이 없으면 THE SYSTEM SHALL 요청 건을 `cancelled` 로 끝내고 응답에서 완료로 표현하지 않는다
- REQ-SOPTURN-037 WHEN 승인 대기를 켜지 않은 노드에서 고객이 승인 수준 action 의 확인 카드를 확정하면 THE SYSTEM SHALL 실행하지 않고 보류한 action 을 실어 `approval_required` 로 처리를 넘긴다
- REQ-SOPTURN-038 WHEN 고객이 사람 상담이나 절차 밖 처리를 요청하면 THE SYSTEM SHALL `customer_request` 로 처리를 넘긴다
- REQ-SOPTURN-039 WHEN 처리를 넘기면 THE SYSTEM SHALL 사유를 `customer_request` · `unavailable` · `approval_required` · `validation_failed` · `tool_failed` · `limit` 가운데 하나로 정하고 사유 · 요청 건 · 수집한 값 · 보류한 action 을 턴 결과에 싣는다
- REQ-SOPTURN-040 WHEN 한 요청 건이 처리를 넘기면 THE SYSTEM SHALL 그 턴의 진행을 멈추고 할 일이 남았거나 담당자의 승인을 기다리는 다른 요청 건은 `handed_off` 로 끝내고 후속 대기(`idle`) 요청 건은 `done` 으로 끝내며 이미 끝난 요청 건은 그대로 둔다
- REQ-SOPTURN-041 WHEN 도구 실행기가 `not_found` 나 `invalid_input` 을 돌려주면 THE SYSTEM SHALL 그 값을 버리고 남은 획득 단계로 먼저 채워 보고 그래도 못 채운 필수 값은 되묻거나 `validation_failed` 로 처리를 넘기며 필수가 아닌 값은 비워 두되 `not_found` 는 대상이 없는 경우와 남의 것인 경우를 가리지 않고 찾을 수 없다고만 답한다
- REQ-SOPTURN-042 WHEN 도구 실행기가 `rejected` 를 돌려주면 THE SYSTEM SHALL 절차에 정한 대체 절차로 이동하고 대체 절차가 없으면 `unavailable` 로 처리를 넘긴다
- REQ-SOPTURN-043 WHEN 도구 실행기가 `unavailable` 을 돌려주면 THE SYSTEM SHALL 절차에 정한 횟수만큼 다시 부르고 그래도 실패하면 `tool_failed` 로 처리를 넘긴다
- REQ-SOPTURN-044 WHEN 도구 실행기가 `auth` 나 `output_mismatch` 를 돌려주면 THE SYSTEM SHALL 다시 부르지 않고 `tool_failed` 로 처리를 넘긴다
- REQ-SOPTURN-045 WHEN 도구 실행기가 `unknown_outcome` 을 돌려주면 THE SYSTEM SHALL 같은 실행 키로 다시 부르지 않고 결과 확인 조회(`outcomeCheck`)가 있으면 실행 키 없는 읽기 호출로 확인하며 확인하지 못하면 `tool_failed` 로 처리를 넘긴다

### LLM 연산

- REQ-SOPTURN-046 WHEN 분류 · 추출 · 판정을 부르면 THE SYSTEM SHALL `LlmService` 의 구조화 출력(`responseFormat: json` 과 `jsonSchema`)으로 받고 스키마를 어긴 응답은 한 번 다시 물은 뒤 「해당 없음」으로 다룬다
- REQ-SOPTURN-047 WHEN 모델 설정을 고르면 THE SYSTEM SHALL 분류 · 추출 · 판정에는 노드의 판단용 모델 설정을 쓰고 작성에는 응답 작성용 모델 설정을 쓴다
- REQ-SOPTURN-048 WHEN 판단 프롬프트를 만들면 THE SYSTEM SHALL 지시문을 영어로 쓰고 예시 발화 · 라벨 · 도메인 데이터는 원문 그대로 둔다
- REQ-SOPTURN-049 WHEN 응답을 작성하면 THE SYSTEM SHALL 고객이 쓴 언어로 쓰고 그 턴의 추적에서 코드가 만든 재료에 없는 사실은 쓰지 않는다
- REQ-SOPTURN-050 WHEN LLM 제공자가 에러를 내면 THE SYSTEM SHALL `quota` · `rate_limit` · `auth` · `unavailable` · `timeout` · `invalid_request` · `empty_reply` 로 나눠 재시도 여부를 정하고 재시도는 SOP LLM 어댑터 한 곳에서만 한다
- REQ-SOPTURN-051 WHEN 재시도 뒤에도 제공자 에러가 남으면 THE SYSTEM SHALL LLM 없이 분류별 고정 안내를 만들어 `error` 턴 결과로 끝내고 처리 넘김으로 다루지 않으며 확인 카드 요약 호출의 에러만은 턴을 끝내지 않고 요약 없는 카드를 만든다
- REQ-SOPTURN-052 WHEN LLM 을 부르면 THE SYSTEM SHALL 사용량을 `llm_usage_log` 에 지금 턴의 노드 실행으로 귀속해 남기고 호출 기록을 `turnDebug` 형식으로 남긴다
- REQ-SOPTURN-053 WHEN 프롬프트를 바꾸면 THE SYSTEM SHALL 코드 배포로만 바꾸고 추적에 프롬프트 버전과 해시를 남긴다

### 한도와 재처리

- REQ-SOPTURN-054 WHEN 한 턴의 이동 수나 LLM 호출 수가 턴당 한도에 닿으면 THE SYSTEM SHALL 다음 이동이나 호출을 하기 전에 멈추고 `limit` 로 처리를 넘기되 응답 작성에서 닿았고 처리 넘김 · 모두 끝남 · `user_ended` 가 이미 정해졌으면 그 턴 결과를 그대로 두며 임베딩 호출은 세지 않는다
- REQ-SOPTURN-055 WHEN 결정 턴을 뺀 턴 수가 노드의 최대 턴에 닿은 턴의 결과가 처리 넘김 · 모두 끝남 · `user_ended` · `out_of_scope` 가 아니면 THE SYSTEM SHALL 입력을 다시 기다리지 않고 `max_turns` 턴 결과를 돌려주되 담당자의 승인을 기다리는 요청 건이 있으면 `approval_required` 로 처리를 넘긴다
- REQ-SOPTURN-056 WHEN 턴을 마치면 THE SYSTEM SHALL 요청 건 · 잠금 · 카운터 · 마지막 승인 버전을 노드의 재개 체크포인트에 넣고 식별 필드와 principal 은 넣지 않는다
- REQ-SOPTURN-057 WHEN 재개 체크포인트로 턴을 다시 만들면 THE SYSTEM SHALL 상태 형식 버전을 검사하고 nodeExecutionId · workflowId · nodeId · workspaceId · dryRun 은 호출하는 쪽 맥락에서 다시 넣는다
- REQ-SOPTURN-058 WHEN 워커가 턴 처리 중 죽어 그 턴을 다시 처리하면 THE SYSTEM SHALL 턴 시작 전 상태와 같은 입력으로 그 턴을 처음부터 다시 돌린다
- REQ-SOPTURN-059 WHEN 생성 · 수정 · 삭제 action 을 부르면 THE SYSTEM SHALL 재처리해도 바뀌지 않는 실행 키를 실행기에 넘겨 이미 시작한 호출을 다시 부르지 않게 한다
- REQ-SOPTURN-060 WHEN 턴 맥락에 취소 신호가 있고 그 신호가 중단되면 THE SYSTEM SHALL 새 LLM 호출과 도구 호출을 시작하지 않는다

### 모듈 경계

- REQ-SOPTURN-061 WHEN runner 를 구현하면 THE SYSTEM SHALL NestJS 와 DB 에 기대지 않는 모듈로 두고 LLM · 도구 · 승인 버전 · 임베딩 · 추적 · 승인 요청은 포트로만 받는다
- REQ-SOPTURN-062 WHEN 노드가 턴 함수를 부르면 THE SYSTEM SHALL 상태 · 고객 입력과 함께 nodeId · nodeExecutionId · workflowId · executionId · workspaceId · dryRun · principal 을 턴 맥락으로 넘기고 엔진이 노드 취소 신호를 넘긴 경우에만 그 신호도 넘긴다
- REQ-SOPTURN-063 WHEN 한 실행에 고객 입력이 연달아 도착하면 THE SYSTEM SHALL 재개 큐가 그 실행의 턴을 한 번에 하나씩 처리하게 두고 runner 에 따로 세션 임대를 두지 않는다

## 하위 문서

| 문서 | 다루는 것 | 요구사항 |
| --- | --- | --- |
| 이 문서 | 루프 단계와 단계 코드 · 같은 턴 이어 가기 · 턴 결과와 결과 코드 | REQ-SOPTURN-001 ~ 008 |
| [요청 건과 절차 진행](CLE-SOP-TURN-CASE.md) | 요청 건 모양과 상태, 한 메시지의 여러 요청, 범위 밖 문의, 대기열, 후보 검색과 선택, 조건식 변수, 이동과 재진입, 잠금, 승인 버전 이행 | REQ-SOPTURN-009 ~ 021, 064, 065 |
| [값 출처와 검증](CLE-SOP-TURN-VALID.md) | 값 획득, 출처 태그 정본, 근거 확인, 3계층 검증, 되묻기 한도, principal 과 권한 경계 | REQ-SOPTURN-022 ~ 030 |
| [확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md) | 자동화 수준, 확인 카드와 응답, 승인 수준, 실행기 입력, 결과 검증과 결과 확인 조회, 도구 에러 분류별 반응, 처리 넘김 사유와 넘김 결과, `limit` 넘김의 고정 안내 | REQ-SOPTURN-031 ~ 045 |
| [LLM 연산](CLE-SOP-TURN-LLM.md) | 네 연산의 입력 · 출력, 구조화 출력, 모델 설정, 프롬프트 언어와 관리, 응답 작성과 안내 문서, 제공자 에러와 고정 안내, 사용량 | REQ-SOPTURN-046 ~ 053 |
| [한도 · 체크포인트 · 모듈 경계](CLE-SOP-TURN-RESIL.md) | 한도 표와 세는 법, 세션 LLM 호출 한도의 고정 안내, 응답 작성에서 LLM 호출 한도에 닿은 턴, 실행 시간 한도와의 관계, 진행 중인 턴과 실행 종결, 재개 체크포인트와 저장 시점, 턴 재처리와 실행 키, runner 포트 · 턴 함수와 결과 필드 · 턴 맥락, 직렬화 | REQ-SOPTURN-054 ~ 063 |

이 가운데 네 문서에는 하위 문서가 더 있다. [절차 후보와 선택](CLE-SOP-TURN-CASE-SELECT.md), [3계층 검증과 되묻기 한도](CLE-SOP-TURN-VALID-CHECK.md), [권한 경계와 LLM 에 넘기는 데이터](CLE-SOP-TURN-VALID-ACCESS.md), [확인 카드](CLE-SOP-TURN-HITL-CARD.md), [응답 작성과 안내 문서 검색](CLE-SOP-TURN-LLM-REPLY.md)이다. 요구사항을 나눠 맡는 표는 그 상위 문서의 「하위 문서」 절에 있다.

## 구현 위치

- `codebase/backend/src/modules/sop/runner/sop-run-turn.ts` `runTurn`(턴 처리 루프, 같은 턴 이어 가기, 턴 결과 정하기)
- `codebase/backend/src/modules/sop/runner/sop-runner.types.ts` `SopTurnOutcome` · `SOP_OUTCOME_PRIORITY`(턴 결과와 순위)
- `codebase/backend/src/modules/sop/runner/sop-trace.ts` `SopTurnStage`(단계 코드)
- `codebase/backend/src/modules/sop/runner/index.ts` runner 모듈의 공개 면

단계별 구현 위치는 하위 문서의 「구현 위치」 절에 있다. 노드가 턴 함수를 부르고 턴 결과를 포트로 바꾸는 구현 위치는 [SOP 에이전트 노드 — 실행](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#구현-위치)에 있다.

## Rationale

### 값 추출은 절차가 정해진 뒤에 한다

결정일: 2026-12-03

1단계 개념 분류에는 발화와 대화 이력만 넣는다. 값은 4단계에서 고른 절차의 필요 값 규격으로 요청 건마다 뽑는다.

- 절차를 모르면 어느 필드를 뽑을지 모른다. 규격 없이 뽑은 값은 검증할 기준도 없다.
- 한 번 뽑아 요청 건끼리 나눠 쓰면 먼저 뽑은 요청 건의 값이 다른 요청 건의 값이 된다. agent-demo(`AGE-THREAD`)에서 「A1001 은 반품하고 A1101 은 배송 조회」의 배송 조회가 반품 주문을 조회했다.
- 기각: 1단계에서 발화 전체의 값을 한 번에 뽑는 안. LLM 호출은 줄지만 위 두 문제가 생긴다.

### 턴당 한도에 닿으면 처리를 넘긴다

결정일: 2026-12-03

턴당 이동 수나 LLM 호출 수가 한도에 닿으면 `limit` 로 처리를 넘긴다. agent-demo(`AGE-TURN`)는 턴당 이동 한도에 닿으면 턴만 끝내고 응답했다.

- 한 턴에 자동 이동이 10번 넘게 이어지면 절차 정의의 순환이나 결함이다. 고객이 다음 메시지로 풀 수 있는 일이 아니다.
- 턴만 끝내면 다음 턴에서 같은 자리를 다시 돌며 LLM 비용을 쓴다. clemvion 에는 운영자가 이런 대화를 따로 볼 큐가 없어서 포트로 드러내야 워크플로우가 받을 수 있다.
- 기각: agent-demo 처럼 턴만 끝내는 안. 위 두 이유로 받지 않는다.
- 기각: `error` 포트로 끝내는 안. 고객은 이어서 응대받아야 하므로 처리 넘김으로 보낸다.
- 2026-12-18: 응답 작성에서 턴당 한도에 닿았을 때 이미 정해진 처리 넘김 · 모두 끝남 · `user_ended` 는 그대로 둔다는 단서를 REQ-SOPTURN-054 에 더했다(NERV Task `CLE-T-VYFGJ1`). 근거는 [한도 · 체크포인트 · 모듈 경계 「응답 작성에서 한도에 닿아도 정해진 턴 결과는 바꾸지 않는다」](CLE-SOP-TURN-RESIL.md#응답-작성에서-한도에-닿아도-정해진-턴-결과는-바꾸지-않는다)에 있다.

### 처리 넘김은 노드를 끝내고 남은 요청 건도 함께 넘긴다

결정일: 2026-12-03

한 요청 건이 처리를 넘기면 그 턴의 진행을 멈추고 진행 중인 다른 요청 건도 `handed_off` 로 함께 내보낸다. 조건이 맞지 않는 절차를 골랐거나 절차에 들어간 뒤 판정한 조건이 맞지 않는데 대안이 없을 때도 `unavailable` 로 넘긴다. 들어간 뒤 판정하는 때는 [절차 후보와 선택 「되묻기 직전에 조건을 판정한다」](CLE-SOP-TURN-CASE-SELECT.md#되묻기-직전에-조건을-판정한다)에 있다.

- 노드가 `handoff` 포트로 끝나야 같은 고객을 SOP 노드와 다음 노드가 함께 응대하지 않는다. agent-demo(`AGE-HITL`)도 이관하면 세션을 닫았다.
- agent-demo 는 대안 없는 거절에서 스레드만 끝냈다. clemvion 의 끝난 상태에는 「거절됨」이 없다. 워크플로우가 사유별로 다음 처리(유상 수리 안내 등)를 그릴 수 있게 `unavailable` 로 넘긴다.
- 2026-12-19: 절차에 들어간 뒤 거짓으로 풀린 조건도 대안이 없으면 `unavailable` 로 넘긴다(NERV Task `CLE-T-1CJNP4`).
- 2026-12-20: 절차에 들어간 뒤의 거절을 REQ-SOPTURN-014 의 조건절과 REQ-SOPTURN-027 의 단서에 적었다(NERV Task `CLE-T-ANC2TF`). 거절한 뒤의 처리가 절차를 고를 때와 같은 규칙이라 요구사항을 새로 두지 않았다. 대안이 하나면 묻지 않고 이동하는 규칙은 [절차 후보와 선택 「절차 선택」](CLE-SOP-TURN-CASE-SELECT.md#절차-선택-3단계)에 이미 있던 것이다.
- 기각: 넘긴 요청 건만 끝내고 나머지를 계속 진행하는 안. 노드가 끝나지 않은 채로 넘김 결과를 다음 노드에 보낼 방법이 없다.

### 하위 문서의 규칙에 대한 근거는 그 문서에 둔다

결정일: 2026-12-24

이 문서에 있던 근거 네 개를 규칙이 있는 문서로 옮겼다(NERV Task `CLE-T-S56K6B`). 본문이 19,310자로 한도(20,000자)에 가까웠다. 결정일과 내용은 그대로다.

- [LLM 제공자 에러는 처리 넘김이 아니다](CLE-SOP-TURN-LLM.md#llm-제공자-에러는-처리-넘김이-아니다)
- [거절된 값은 묻기 전에 남은 단계로 채워 본다](CLE-SOP-TURN-VALID.md#거절된-값은-묻기-전에-남은-단계로-채워-본다)
- [추적을 저장하는 규칙은 SOP 추적과 평가가 정한다](CLE-SOP-EVAL-TRACE.md#추적을-저장하는-규칙은-sop-추적과-평가가-정한다)
- [확인 카드 요구사항에 내부용 값 조건을 적는다](CLE-SOP-TURN-HITL-CARD.md#확인-카드-요구사항에-내부용-값-조건을-적는다)
