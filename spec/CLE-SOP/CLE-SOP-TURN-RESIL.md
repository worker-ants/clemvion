---
id: "CLE-SOP-TURN-RESIL"
title: "SOP 턴 처리 — 한도 · 체크포인트 · 모듈 경계"
type: "design"
version: 17
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TURN"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TURN"]
area: "CLE-SOP"
content_hash: "8281031d48d944d9a0510618e95dd9b02e8a171f45c6dfeeeef1859e86cee04f"
read_as: "approved_fallback"
task: "CLE-T-J6SZC1"
source_paths: []
mirror_sha256: "30e0b2c0973cb9b83f90f60eb5fec18f6599dbb46e72514d57fe04c6f37d0cd8"
etag: "sha256-d21e24e77201e612a6236c177af95d41cacc8769254fc0bf4aaa2f55590e2081"
---
## 개요

이 문서는 [SOP 턴 처리](CLE-SOP-TURN.md)의 하위 문서다. 턴과 세션의 한도, 체크포인트에 남기는 상태, 크래시 뒤 턴 재처리, runner 모듈의 경계를 정한다. 이 문서가 맡는 요구사항은 부모 문서의 「하위 문서」 절에 있다.

runner 는 NestJS 에 기대지 않는 모듈이다. 상태를 저장하지 않고 턴 함수의 반환값으로 돌려준다. 저장과 직렬화는 노드와 실행 엔진이 맡는다.

승인 대기(`awaiting_approval`)와 결정 턴은 노드에서 승인 대기를 켰을 때만 쓴다. 규칙은 [SOP 승인 요청](CLE-SOP-APPROVAL.md)이 정한다.

## 한도

| 한도 | 기본값 | 설정 위치 | 닿으면 |
| --- | --- | --- | --- |
| 턴당 이동 수 | 10 | 노드 설정 `maxTransitionsPerTurn` | `limit` 넘김 |
| 턴당 LLM 호출 수 | 30 | `SOP_MAX_LLM_CALLS_PER_TURN` | `limit` 넘김 |
| 요청 건 재진입 수 | 5 | `SOP_MAX_REENTRIES` | `limit` 넘김 |
| 같은 값 되묻기 수 | 2 | `SOP_MAX_REASKS` | `validation_failed` 넘김 |
| 동시에 진행하는 요청 건 수 | 3 | `SOP_MAX_ACTIVE_CASES` | 새 요청 건을 대기열에 둔다 |
| 최대 턴 수 | 30 | 노드 설정 `maxTurns` | `max_turns` 로 끝난다 |
| 세션 LLM 호출 수 | 없음 | `SOP_MAX_LLM_CALLS_PER_SESSION` | `max_turns` 로 끝난다. 응답은 아래 고정 안내다 |
| 도구 호출 시한 | 30초 | 노드 설정 `toolTimeoutSec` | 실행기가 분류한다 |
| LLM 호출 시한 | 60초 | `SOP_LLM_CALL_TIMEOUT_MS` | `timeout` 분류 |
| 개념 · 절차 후보 수 | 20 | `SOP_CANDIDATE_CLASSIFY_LIMIT` | 넘으면 임베딩 유사도로 추린다 |
| 개념 관계 깊이 | 2 | `SOP_RELATION_MAX_HOPS` | 더 깊은 관계는 따라가지 않는다 |
| LLM 에 넣는 대화 기록 수 | 20 | `SOP_HISTORY_MESSAGES` | 오래된 기록부터 뺀다 |
| 실행 활성 시간 | 30분 | `EXECUTION_MAX_ACTIVE_RUNNING_MS` | 실행이 실패로 끝난다 |

- 최대 턴 수나 세션 LLM 호출 수에 닿았을 때 승인을 기다리는 요청 건이 있으면 `max_turns` 대신 `approval_required` 로 처리를 넘기고 `limit` 넘김의 고정 안내를 싣는다. 그 턴에 작성한 응답이 있으면 그 뒤에 붙인다([SOP 승인 요청 「턴 번호와 한도」](CLE-SOP-APPROVAL.md#턴-번호와-한도)).
- `SOP_*` 는 서버 설정이다. 노드 설정 항목과 그 값 범위는 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)가 정한다.
- 이동은 [요청 건과 절차 진행](CLE-SOP-TURN-CASE.md)의 다음 절차 · 재실행 · 재진입이다. 재시도로 같은 action 을 다시 부르는 것도 재실행으로 센다.
- 후보를 추리는 규칙과 관계 깊이는 [후보 절차 검색](CLE-SOP-TURN-CASE-SELECT.md#후보-절차-검색-2단계)과 [절차 선택](CLE-SOP-TURN-CASE-SELECT.md#절차-선택-3단계)에 있다. 대화 기록 수는 [LLM 연산 「대화 기록」](CLE-SOP-TURN-LLM.md#대화-기록)이 쓴다.

### 서버 설정의 값

runner 한도를 정하는 `SOP_*` 여덟 개에 적용한다. LLM 호출 시한은 1 이상 정수만 받고 나머지 값이면 기본값을 쓴다([LLM 연산](CLE-SOP-TURN-LLM.md)).

- 정수만 받는다. `SOP_MAX_REENTRIES` 는 0 이상, 나머지 일곱 개는 1 이상이다. 상한은 없다.
- 변수가 없거나 비었거나 받지 않는 값이면 위 표의 기본값을 쓴다. 로그는 남기지 않는다.
- `SOP_MAX_REENTRIES` 가 0 이면 첫 재진입에서 넘긴다.
- `SOP_MAX_REASKS` 는 처음 묻기도 센다. 한 번만 묻고 다시 묻지 않게 하려면 1 로 둔다.
- `SOP_MAX_LLM_CALLS_PER_SESSION` 을 0 으로 두면 기본값인 제한 없음이 된다.
- 노드가 값을 읽어 턴 맥락의 `limits` 로 넘긴다. runner 는 환경 변수를 읽지 않는다.
- `SOP_RELATION_MAX_HOPS` 는 절차집 승인 검증도 읽는다([입력과 범위](CLE-SOP-BOOK-CHECK.md#입력과-범위)). 서버가 여러 대면 모두 같은 값으로 둔다.

### 세는 법

- 행동하기 전에 센다. 한도가 N 이면 N 번까지 하고 N+1 번째를 하기 전에 멈춘다.
- LLM 호출 수는 `LlmPort` 호출 하나를 한 번으로 센다. 어댑터 안의 재시도는 세지 않는다.
- 임베딩 호출과 [지식 저장소의 LLM 그레이딩](CLE-SOP-TOOL-SERVICE-KB.md#기록과-사용량) 호출은 세지 않는다.
- 한도에 실제로 닿아 멈췄을 때만 `limit` 으로 넘긴다. 마지막 허용 행동으로 일이 끝났으면 넘기지 않는다.
- 턴당 한도는 턴마다 0 에서 다시 센다. 재진입 수는 요청 건이 끝날 때까지 센다. 되묻기 수는 한 절차 안에서 세고 절차를 옮기면 지운다([되묻기 한도](CLE-SOP-TURN-VALID.md#되묻기-한도)). 세션 LLM 호출 수와 턴 수는 노드가 끝날 때까지 센다. 최대 턴 수에는 고객 턴만 센다. 결정 턴에도 턴 번호를 매기고 LLM 호출은 센다.
- 최대 턴 수 0 은 제한 없음이다.

### 세션 LLM 호출 한도에 닿은 턴

세션 LLM 호출 수가 한도에 닿으면 runner 는 다음 LLM 호출을 하기 전에 멈추고 추적에 `limit` 이벤트를 남긴다([추적 이벤트](CLE-SOP-EVAL-TRACE.md#이벤트-종류와-필드)). 턴당 한도와 달리 처리 넘김이 아니다. 예외는 위 [한도](#한도)에 있다.

- 그 턴이 `max_turns` 로 끝나면 LLM 을 더 부르지 않고 아래 고정 안내로 답한다. 확인 카드 · 선택지 · 함께 묻는 값 목록은 싣지 않는다.
- 멈추기 전까지 진행한 요청 건의 값과 실행 기록은 상태에 남는다.
- 최대 턴 수로 `max_turns` 가 된 턴은 LLM 이 쓴 응답을 그대로 쓴다.

| 고정 안내 |
| --- |
| 이 대화에서는 더 답변드릴 수 없습니다. |

- 고객에게 보내는 고정 문구라 합쇼체로 쓴다([문체 규칙 7](../CLE-UI/CLE-UI-I18N.md#규칙)). 1단계에서는 한국어만 둔다([응답 작성](CLE-SOP-TURN-LLM-REPLY.md#응답-작성)).

### 응답 작성에서 LLM 호출 한도에 닿은 턴

응답 작성은 처리(0~8단계)를 마친 뒤 부르는 턴의 마지막 LLM 호출이다([응답 작성](CLE-SOP-TURN-LLM-REPLY.md#응답-작성)). 이 호출을 하기 전에 턴당 LLM 호출 한도나 세션 LLM 호출 한도에 닿으면 처리가 정한 턴 결과에 따라 아래처럼 끝낸다. 어느 경우든 LLM 을 더 부르지 않고 고정 안내로 답한다. 추적에는 닿은 한도의 `limit` 이벤트가 남는다.

| 처리가 정한 턴 결과 | 닿은 한도 | 턴 결과 | 응답 |
| --- | --- | --- | --- |
| 처리 넘김 | 턴당 · 세션 | 처리 넘김. 사유와 넘김 결과를 바꾸지 않는다 | `limit` 넘김의 고정 안내 |
| 모두 끝남 · `user_ended` | 턴당 · 세션 | 처리가 정한 결과 그대로 | 세션 한도의 고정 안내 |
| 그 밖 | 턴당 | `limit` 으로 처리 넘김 | `limit` 넘김의 고정 안내 |
| 그 밖. 승인을 기다리는 요청 건이 있다 | 세션 | `approval_required` 로 처리 넘김 | `limit` 넘김의 고정 안내 |
| 그 밖. 승인을 기다리는 요청 건이 없다 | 세션 | `max_turns` | 세션 한도의 고정 안내 |

- `limit` 넘김의 고정 안내는 [넘김 결과](CLE-SOP-TURN-HITL.md#넘김-결과)에, 세션 한도의 고정 안내는 위 절에 있다.
- `limit` 으로 넘긴 턴, `out_of_scope` 로 끝나는 턴, 고정 안내만 싣는 턴은 응답 작성에서 LLM 을 부르지 않으므로 이 표에 오지 않는다.
- 「그 밖」은 확인 대기 · 선택 대기 · 추가 질문 · 승인 대기 · 잠금 대기 · 답변이다. 최대 턴 수로 `max_turns` 가 될 턴도 여기에 든다. 다음 입력을 기다리는 턴은 고객에게 무엇을 할지 알리는 응답이 있어야 이어 갈 수 있다.
- 처리 넘김 · 모두 끝남 · `user_ended` 턴에는 확인 카드 · 선택지 · 함께 묻는 값 목록을 싣지 않는다.

### 실행 활성 시간 한도와의 관계

- 고객 메시지나 카드 응답, 담당자의 결정을 기다리는 시간은 실행 활성 시간에 들지 않는다([실행 시간 한도](../CLE-EXEC/CLE-EXEC-WORKER-LIMIT.md)).
- 한도에 닿으면 실행 엔진이 실행을 실패로 끝낸다. 이것은 턴 결과가 아니고 노드 포트로도 나가지 않는다.

### 진행 중인 턴과 실행 종결

SOP 노드의 턴은 모두 엔진의 재개 턴 경로로 돈다. 엔진은 재개 턴에 취소 신호를 넘기지 않는다([노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md#신호를-만드는-쪽) 규칙 9). 그래서 실행 중지 · 실행 시간 한도 · 안전 종료 어느 것도 진행 중인 턴을 끊지 않는다. 턴이 워크플로우 바인딩으로 부른 자식 실행을 기다리고 있었으면 그 자식만 끝낸다([기다림과 중단](../CLE-EXEC/CLE-EXEC-AWAIT.md#기다림과-중단)). 그 도구 호출은 실패로 돌아오고 턴은 이어진다.

- 진행 중인 턴은 LLM 호출 시한(`SOP_LLM_CALL_TIMEOUT_MS`)과 도구 호출 시한(`toolTimeoutSec`) 안에서 끝까지 돈다. 그 사이 쓰기 도구 요청이 나갈 수 있다. 같은 쓰기가 두 번 나가는 것은 [실행 키](#실행-키)와 [대상 잠금](CLE-SOP-TOOL-CALL-DEDUP.md#대상-잠금)이 막는다.
- 턴이 끝나면 노드가 체크포인트 · 추적 이벤트 · `turnDebug` 를 한 트랜잭션으로 저장한다([턴 처리](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#턴-처리) 7단계). 이 저장은 park·재개 짝 전이의 종결 가드 아래 있다([DB 관측 취소 가드](../CLE-EXEC/CLE-EXEC-CANCEL-DBGUARD.md#db-관측-취소-가드) 규칙 13). 실행이 이미 종결됐으면 저장은 반영되지 않는다.
- 저장이 반영되지 않은 턴은 추적 이벤트와 `turnDebug` 도 체크포인트와 함께 남지 않는다. 호출 기록(`sop_tool_call`)과 `llm_usage_log` 는 호출할 때 따로 남으므로 남는다.
- 노드 실행과 실행의 상태는 엔진 규칙([DB 관측 취소 가드](../CLE-EXEC/CLE-EXEC-CANCEL-DBGUARD.md#db-관측-취소-가드) 규칙 10 · 12 · 13, [실행 시간 한도](../CLE-EXEC/CLE-EXEC-WORKER-LIMIT.md))을 따른다.
- 턴 맥락의 `signal` 은 엔진이 신호를 넘기는 경우를 위한 계약이다. 근거와 대가는 [재개 턴의 취소는 턴 경계에서 처리한다](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#재개-턴의-취소는-턴-경계에서-처리한다)에 있다.

## 체크포인트

### 저장하는 것

runner 상태는 노드의 재개 체크포인트(`_resumeCheckpoint`)에 들어간다. 별도 테이블을 두지 않는다. 노드가 두는 필드는 [SOP 에이전트 노드 — 실행](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md)이 정한다.

| 노드가 두는 필드 | 내용 |
| --- | --- |
| `sopStateVersion` | 상태 형식 버전. 읽을 수 없는 버전이면 엔진의 재개 정리를 따른다([rehydration 실패](../CLE-EXEC/CLE-EXEC-RECOVERY-REHYDRATE.md#rehydration-실패)) |
| `state` | runner 가 돌려준 상태. 아래 표 |
| 그 밖의 필드 | 세션 ID · 토큰 누계 · 턴 디버그 기록 등 |

runner 의 `state` 는 아래 필드로 이뤄진다.

| 필드 | 내용 |
| --- | --- |
| `lastVersion` | 마지막 턴에 쓴 승인 버전 |
| `cases` | 요청 건 목록. 값 · 출처 · 보류 action · 실행 기록 포함. 상태에 `awaiting_approval` 을 더해도 상태 형식 버전은 올리지 않고 배포 순서로 막는다([배포](CLE-SOP-APPROVAL.md#배포)) |
| `locks` | 세션이 가진 잠금 |
| `counters` | 턴 수 · 세션 LLM 호출 수 · 결정 턴 수(`approvalTurns`) |
| `history` | 대화 기록. 최근 `SOP_HISTORY_MESSAGES` 개 |
| `pendingInput` | 지금 기다리는 입력의 종류. 메시지 · 확인 카드 · 선택지. 턴 결과가 승인 대기면 확인 카드다 |
| `outOfScopeMessage?` | 되물은 [범위 밖 문의](CLE-SOP-TURN-CASE.md#범위-밖-문의)의 원문. 없는 체크포인트는 되물은 적이 없는 것으로 읽는다. 선택 필드라 상태 형식 버전을 올리지 않는다 |

### 저장하지 않는 것

- 실행 식별 필드. 재개할 때 실행 엔진이 다시 만든다([식별 필드 불변식](../CLE-EXEC/CLE-EXEC-STATE-RESUME.md#식별-필드-불변식)).
- principal. 엔진이 실행 입력의 검증된 고객 식별로 만들어 노드 핸들러 맥락의 `principal` 로 넘기고 노드가 턴마다 턴 맥락에 넣는다([principal](CLE-SOP-TURN-VALID-ACCESS.md#principal)).
- identity. principal 과 같은 길로 엔진이 실행 입력의 `identity` 를 넘기고 노드가 턴마다 턴 맥락에 넣는다([턴 맥락](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#턴-맥락)).
- `out_of_scope` 포트의 연결 여부(`outOfScopePortConnected`). 엔진이 턴마다 그래프에서 다시 읽어 넘긴다([턴 맥락](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#턴-맥락)).
- 연결 맵 · 지식 저장소 · 모델 설정. 노드 설정과 워크스페이스 설정에서 다시 읽는다.
- 절차집 본문과 개념 · 진입 절차 벡터. 승인 버전 번호만 남기고 본문과 벡터는 캐시에서 읽는다.

### 저장 시점

- 턴 전 상태는 실행 엔진이 재개할 때 남기는 `resumed` 스냅샷이다.
- 턴이 끝나면 새 상태를 대기 체크포인트로 남긴다. 턴 결과의 `approvals` 도 같은 트랜잭션으로 저장한다.
- 턴 중간에는 저장하지 않는다. 예외는 둘이다.
  - 실행기가 쓰기(생성 · 수정 · 삭제) 호출을 시작할 때 남기는 시작 기록이다. 실행기가 [호출 기록](CLE-SOP-TOOL-CALL.md#호출-기록-sop_tool_call)에 둔다.
  - 승인 요청을 [닫거나](CLE-SOP-APPROVAL.md#고객의-취소와-버전-변경) [실행 시작을 표시하는](CLE-SOP-APPROVAL-DATA.md#실행-시작-표시) UPDATE 다.
- 추적 이벤트도 턴 중간에 저장하지 않는다. runner 는 턴 동안 쌓아 `trace` 로 돌려준다. 노드가 언제 어느 저장과 함께 쓰는지는 [추적 이벤트 「저장 시점」](CLE-SOP-EVAL-TRACE.md#저장-시점)이 정한다.
- 그래서 턴 처리 중 워커가 죽으면 그 턴의 추적은 남지 않는다. 다시 돌린 턴의 추적이 남는다.
- 체크포인트 허용 목록에 SOP 노드를 올려야 재개할 수 있다. 올리지 않으면 재개는 엔진의 재개 정리(`RESUME_INCOMPATIBLE_STATE`)로 끝난다([rehydration 실패](../CLE-EXEC/CLE-EXEC-RECOVERY-REHYDRATE.md#rehydration-실패)). 체크포인트에 기한은 없다.

## 턴 재처리

### 크래시 재구동

턴 처리 중에 워커가 죽으면 재구동이 `resumed` 스냅샷에서 그 턴을 다시 돌린다([크래시 재구동](../CLE-EXEC/CLE-EXEC-STATE-RESUME.md#크래시-재구동에서-처리-중이던-턴을-다시-돌린다)).

- 다시 돌리는 턴은 같은 입력으로 처음부터 간다. LLM 호출과 읽기 도구 호출은 한 번 이상 일어날 수 있다.
- 입력은 스냅샷에 남은 재개 입력(`output.interaction`)에서 다시 만든다. 메시지와 선택 응답은 메시지 원문에서, 확인 카드 응답은 `formData` 에서, 담당자의 결정은 `approvalRequestId` 로 다시 읽은 승인 요청에서 [턴 처리](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#턴-처리) 2단계와 같은 규칙으로 runner 입력을 만든다. 그래서 카드 응답의 재개 입력에는 `version` · `changes` 까지 runner 입력에 쓰는 값이 모두 남아야 한다.
- 입력은 상태에 두 번 들어가지 않는다. runner 는 스냅샷 체크포인트의 턴 이전 상태에서 시작하고 그 턴 안에서 입력을 `history` 에 한 번 더한다. 담당자의 결정은 고객의 말이 아니라서 더하지 않는다.
- 쓰기 호출은 실행 키로 중복을 막는다. 실행기는 그 실행 키의 호출 기록 상태로 답한다.

| 같은 키의 호출 기록 상태 | 실행기의 답 | runner |
| --- | --- | --- |
| 성공 | 기록한 성공 결과를 다시 돌려준다(`replayed: true`) | 성공으로 이어 간다 |
| 시작함 · 결과 모름 | `unknown_outcome`(`SOP_TOOL_ALREADY_STARTED`) | [결과 검증](CLE-SOP-TURN-HITL.md#결과-검증-7단계)의 반응표대로 다룬다 |
| 실행되지 않음 | 같은 키로 다시 보낸다 | 보통 결과로 받는다 |

- 스냅샷이 없거나 재구동이 다시 돌릴 대상으로 고르지 않으면 노드가 처음부터 다시 시작한다. 이때 요청 건은 남지 않고 승인 요청은 그 전에 [닫는다](CLE-SOP-APPROVAL.md#남은-요청-닫기). 대상을 고르는 조건은 실행 영역이 정한다.

### 실행 키

쓰기(생성 · 수정 · 삭제) action 은 실행 키(`actionKey`)를 실행기에 넘긴다. 실행기는 실행 키 없는 쓰기 호출을 받지 않는다.

| 구성 | 내용 |
| --- | --- |
| executionId | 실행 |
| nodeId | SOP 노드 |
| caseId | 요청 건. 형식은 [ID 형식](CLE-SOP-TURN-CASE.md#id-형식)을 따른다 |
| pendingActionId | 보류 action. 쓰기 action 은 늘 확인 이상이라 보류 action 이 있다. 형식은 요청 건 ID 와 같다 |

- 노드 실행 행의 PK 는 넣지 않는다. 재구동에서 바뀌어 같은 action 이 다른 키를 얻는다.
- 같은 action 의 재시도는 같은 키를 쓴다. 재시도인지 새 action 인지를 키로 구분한다.
- 쓰기 action 은 대상 키(`targetKey`)도 넘긴다. action 의 `idempotencyKey` 에 적힌 값들을 적힌 순서대로 넣는다. 실행기는 이 키로 다른 action 이 같은 대상을 겹쳐 바꾸는 것을 막는다. 같은 대상에 시작했거나 결과를 모르는 다른 호출 기록이 잠금 시간 안에 있으면 보내지 않고 `unavailable`(`SOP_TOOL_TARGET_BUSY`)로 돌려준다([대상 잠금](CLE-SOP-TOOL-CALL-DEDUP.md#대상-잠금)). runner 는 다른 `unavailable` 과 같이 반응한다.

### 남는 위험

- 두 워커가 같은 턴을 동시에 처리하는 경합은 실행 엔진의 문제로 남는다([남은 zombie race](../CLE-EXEC/CLE-EXEC-RECOVERY-REDRIVE.md#남은-zombie-race)). 실행 키가 쓰기 호출의 중복을 막는다. 응답이 두 번 나갈 수는 있다.

## 모듈 경계

### 포트

| agent-demo | runner 포트 | clemvion 구현 |
| --- | --- | --- |
| `LlmPort` | `LlmPort` | SOP LLM 어댑터([LLM 연산](CLE-SOP-TURN-LLM.md)) |
| `ToolPort` | `ToolPort` | [SOP 도구 실행기](CLE-SOP-TOOL.md). 도구를 부르는 `call` 과 역할을 묻는 `principalRoles` 가 있다 |
| `GraphIndex` | `BookPort` | 승인 버전 캐시([절차집](CLE-SOP-BOOK.md)). 개념 · 진입 절차 벡터와 그 임베딩 설정 ID · 모델도 함께 준다([승인 버전 저장 구조](CLE-SOP-BOOK.md#procedure_book_version)) |
| `EmbeddingPort` | `EmbeddingPort` | 승인 버전에 기록한 임베딩 설정으로 메시지 벡터만 만든다([임베딩을 쓸 수 없을 때](CLE-SOP-TURN-LLM.md#임베딩을-쓸-수-없을-때)) |
| `EventBus` | `TracePort` | 턴 동안 추적을 쌓는다. 저장은 노드가 한다([SOP 추적과 평가](CLE-SOP-EVAL.md)) |
| `SessionRepository` | 없음 | 상태를 노드에 돌려준다 |
| `SessionLease` | 없음 | 실행 엔진의 세그먼트 직렬화 |
| `KnowledgeStore` | 없음 | 2단계 |
| 없음 | 승인 요청 포트 | 승인 요청을 조건부로 닫거나 실행 시작을 표시하고 같은 ID 의 행을 읽는다. 결정은 노드가 읽어 입력으로 넘긴다 |
| (시계) | `Clock` | 서버 시각. 재생에서는 기록한 시각 |

- runner 는 포트 밖의 것을 부르지 않는다. DB · 큐 · NestJS 서비스에 직접 닿지 않는다.
- 평가의 재생은 같은 runner 에 기록 포트를 꽂아 돌린다.
- `ToolPort.principalRoles(principal)` 는 principal 에 붙는 역할 이름 목록을 돌려준다. principal 이 없으면 빈 목록이다. runner 는 턴을 시작할 때 한 번 받아 그 턴의 역할 판정에 쓴다. 역할 표는 runner 에 두지 않는다. 표의 정본은 [역할](CLE-SOP-TOOL-OWNER.md#역할)이고 골든셋 재생에서는 픽스처 도구가 돌려준다([픽스처 역할](CLE-SOP-EVAL-GOLDEN.md#픽스처-역할)).

### 턴 함수

`runTurn(state, input, ctx, ports)` 가 `{ state, reply, outcome, trace, handoff, error, timings, approvals }` 를 돌려준다.

| 입력 종류 | 모양 |
| --- | --- |
| 메시지 | `{ kind: 'message', text }` |
| 확인 카드 응답 | `{ kind: 'confirmation', caseId, actionId, version, decision, changes? }` |
| 선택 응답 | `{ kind: 'choice', caseId, procedureId }` |
| 담당자의 결정 | `{ kind: 'approval', approvalRequestId, decision, customerMessage? }`. `decision` 은 `approved` · `rejected` · `expired` 다 |

- 채널의 대화 종료 명령은 노드가 받아 runner 를 부르지 않고 `user_ended` 로 끝낸다([SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)).
- `outcome` 은 턴 결과다. 종류와 우선순위는 부모 문서의 [턴 결과](CLE-SOP-TURN.md#턴-결과)에 있다.
- `state` 는 다음 체크포인트에 들어갈 상태다. `error` 턴이면 턴 전 상태를 그대로 돌려준다([LLM 연산 「제공자 에러」](CLE-SOP-TURN-LLM.md#제공자-에러)).
- `trace` 는 턴 동안 쌓인 추적 이벤트다. 이벤트 이름과 필드는 [SOP 추적과 평가](CLE-SOP-EVAL.md)가 정한다.

노드가 출력과 저장에 쓰는 필드는 아래와 같다.

| 필드 | 내용 |
| --- | --- |
| `handoff` | `handoff` 턴의 [넘김 결과](CLE-SOP-TURN-HITL.md#넘김-결과). 다른 턴이면 null. 노드가 `handoff` 포트 출력으로 바꾼다 |
| `error` | `error` 턴의 제공자 에러 `{ kind, retryAfterMs? }`. 다른 턴이면 null. `kind` 는 [에러 분류](CLE-SOP-TURN-LLM.md#제공자-에러)다. `retryAfterMs` 는 `rate_limit` 이고 제공자가 대기 시간을 알렸을 때만 있는 밀리초 값이고 runner 는 이 값을 해석하지 않는다. 노드가 에러 코드와 `retryAfterSec` 으로 바꾼다([에러 코드](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#에러-코드), [노드 출력 「에러」](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md#case-에러)) |
| `timings` | 턴 소요 시간. 모양은 [추적 이벤트 필드 「턴 소요 시간」](CLE-SOP-EVAL-TRACE-FIELDS.md#턴-소요-시간)이고 `turn_end` 이벤트에 실린 값과 같다. 노드는 `turnDebug` 항목의 턴 시간으로 쓴다 |
| `approvals` | 새 승인 요청 `requested[]` 와 반영한 결과 `settled[]`. `error` 턴이면 노드는 `settled[]` 만 저장한다 |

### 턴 맥락

| 필드 | 쓰는 곳 |
| --- | --- |
| nodeId · nodeExecutionId · workflowId · executionId | 실행기 입력, 실행 키, 사용량 귀속, 추적 |
| workspaceId | 절차집 · 연결 · 임베딩 설정 범위, 실행기 입력 |
| dryRun | 실행기에 그대로 넘긴다 |
| signal | 엔진이 넘긴 노드 취소 신호. 있으면 시한과 묶어 모든 포트 호출에 넘기고 중단되면 새 호출을 시작하지 않는다 |
| principal | 조회 입력의 `$principal.userId`, 공개 도구 판정, 실행기 입력 |
| identity | [`turn_start` 추적](CLE-SOP-EVAL-TRACE.md#이벤트-종류와-필드)에만 싣는다. 권한 판단에는 쓰지 않는다. 엔진이 넘긴 실행 입력의 `identity` 사본으로 검증 실패의 `reason` 까지 그대로다. 없거나 모양이 맞지 않으면 null 이다([턴 맥락](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#턴-맥락)) |
| connections | 실행기에 넘기는 연결 맵 |
| knowledgeBase | 실행기에 넘기는 지식 저장소와 점수 하한. 고르지 않았으면 null |
| 승인 처리 설정 | 승인 수준을 확정한 뒤 넘길지 기다릴지. 없으면 넘긴다([SOP 승인 요청 「노드 설정」](CLE-SOP-APPROVAL.md#노드-설정)) |
| limits | 위 한도표의 노드 설정 셋과 [서버 설정](#서버-설정의-값) 여덟 개 |

### 직렬화

- 한 세션의 턴은 한 번에 하나만 돈다. 재개는 `execution-continuation` 큐로 들어오고 실행 엔진이 실행마다 세그먼트를 하나씩 돌린다([세그먼트 직렬화 불변식](../CLE-EXEC/CLE-EXEC-WORKER.md#세그먼트-직렬화-불변식)).
- 턴 처리 중에 들어온 메시지는 다음 재개로 처리된다([재개 처리](../CLE-EXEC/CLE-EXEC-WORKER-RESUME.md)). 턴 처리 중에 온 결정 신호는 버려지고 정리 작업이 다시 넣는다([SOP 승인 요청 — 데이터 모델과 API 「정리 작업」](CLE-SOP-APPROVAL-DATA.md#정리-작업)).

## 구현 위치

- `codebase/backend/src/modules/sop/runner/sop-run-turn.ts` `runTurn` · `SopTurnResult`(턴 함수와 결과 필드, 세션 LLM 호출 한도로 끝난 턴의 마감, 응답 작성에서 LLM 호출 한도에 닿은 턴의 마감, 제공자 에러 턴의 턴 전 상태)
- `codebase/backend/src/modules/sop/runner/sop-runner-limits.ts` `SOP_RUNNER_DEFAULT_LIMITS` · `resolveSopRunnerLimits`(한도 기본값과 설정 값)
- `codebase/backend/src/modules/sop/sop-limits.config.ts` `sopServerLimits` · `sopRelationMaxHops`(서버 설정 여덟 개 읽기)
- `codebase/backend/src/modules/sop/runner/sop-turn-runtime.ts` `SopTurnRuntime`(이동 · 재진입 · LLM 호출 한도 세기, 취소 신호 확인), `SopHandoffSignal` · `SopSessionLimitSignal`
- `codebase/backend/src/modules/sop/runner/sop-reply.ts` `SOP_SESSION_LIMIT_TEXT`(세션 LLM 호출 한도의 고정 안내)
- `codebase/backend/src/modules/sop/runner/sop-runner-state.ts` `sopRunnerStateSchema` · `readSopRunnerState` · `serializeSopRunnerState`(runner `state` 형식)
- `codebase/backend/src/modules/sop/runner/sop-action.ts` `executeStage`(쓰기 action 의 실행 키 · 대상 키)
- `codebase/backend/src/modules/sop/runner/sop-runner.ports.ts` runner 포트
- `codebase/backend/src/modules/sop/runner/sop-runner.types.ts` `SopTurnInput` · `SopTurnContext`(턴 입력과 턴 맥락)
- `codebase/backend/src/modules/sop/runner/sop-trace.ts` `SopTraceRecorder` · `SopTurnTimings`(턴 동안 쌓는 추적, 턴 소요 시간)
- `codebase/backend/src/modules/sop/runner/index.ts` runner 모듈의 공개 면

## Rationale

### runner 상태는 체크포인트에 둔다

결정일: 2026-12-03

- 실행 엔진의 체크포인트는 재개 · 재구동 · 스냅샷을 이미 보장한다. 별도 테이블을 두면 두 저장소의 상태를 맞추는 규칙을 새로 만들어야 한다.
- 요청 건과 잠금은 한 세션 안에서만 의미가 있다. 세션을 넘어 조회할 일이 1단계에는 없다.
- 체크포인트는 평문으로 저장된다. 이 상태에는 대화 기록과 도구 응답에서 온 주문 · 회원 정보가 들어간다. 대화 메시지가 이미 평문으로 남는다는 기존 근거([입력 대기와 재개 「`_resumeCheckpoint` 를 남긴다」](../CLE-EXEC/CLE-EXEC-STATE-RESUME.md#rationale))를 따르고 이 범위까지 받아들인다. principal 과 식별 필드는 넣지 않는다.
- 기각: 요청 건 · 잠금 테이블을 두는 안. 세션을 넘는 조회와 운영 화면이 필요해지면 그때 다시 본다.
- 2026-12-26: 담당자가 볼 승인 요청만 테이블에 둔다. 요청 건 상태의 정본은 그대로 체크포인트다([SOP 승인 요청 — 데이터 모델과 API 「승인 요청만 따로 테이블에 둔다」](CLE-SOP-APPROVAL-DATA.md#승인-요청만-따로-테이블에-둔다)).

### 실행 키에 노드 실행 행 PK 를 넣지 않는다

결정일: 2026-12-03

- 크래시 재구동이 새 행을 만들어 PK 가 바뀐다. PK 를 넣으면 다시 돌린 턴의 쓰기 호출이 새 키를 얻어 중복 실행된다.
- 실행 · 노드 · 요청 건 · 보류 action 은 재구동해도 같다.
- 기각: 호출마다 무작위 키를 만들어 체크포인트에 남기는 안. 턴 중간에 저장하지 않으므로 다시 돌린 턴이 키를 잃는다.

### runner 는 상태를 저장하지 않고 돌려준다

결정일: 2026-12-03

- 저장 시점이 실행 엔진의 체크포인트와 하나로 맞는다. 턴 처리 중 일부만 저장된 상태가 생기지 않는다.
- 같은 runner 로 실행 · 평가 재생을 돌릴 수 있다. 재생은 상태를 저장하지 않는다.
- 기각: agent-demo 처럼 runner 가 `SessionRepository` 로 저장하는 안. 저장 경로가 둘이 된다.
- 2026-12-26: 승인 요청을 닫거나 실행 시작을 표시하는 UPDATE 만 턴 중간에 한다. 근거도 위 링크에 있다.

### 추적 이벤트는 턴 끝에 체크포인트와 함께 저장한다

결정일: 2026-12-03

이 결정의 정본과 근거는 [추적은 턴 끝에 체크포인트와 같은 트랜잭션으로 저장한다](CLE-SOP-EVAL-TRACE.md#추적은-턴-끝에-체크포인트와-같은-트랜잭션으로-저장한다)에 있다.

- 기각: 단계 경계마다 저장하는 안. 재처리한 턴이 두 번 기록되고 턴마다 DB 쓰기가 단계 수만큼 늘어난다.

### 턴당 LLM 호출 한도는 서버 설정이다

결정일: 2026-12-03

- 턴당 LLM 호출 수는 비용과 지연의 상한이다. 워크스페이스가 워크플로마다 늘리면 운영자가 상한을 보장할 수 없다.
- 턴당 이동 수는 절차집 모양에 따라 달라서 노드 설정으로 둔다.
- 기각: 둘 다 노드 설정으로 두는 안. 위 첫째 이유로 받지 않는다.

### 받지 않는 서버 설정 값은 기본값으로 되돌린다

결정일: 2026-12-25

- 여덟 값은 어느 것이 기본값으로 돌아가도 쓰기가 겹치거나 데이터가 어긋나지 않는다. LLM 호출 시한도 같은 방식으로 읽는다.
- 관계 깊이가 서버마다 다르면 승인 검증의 경고와 runner 가 찾는 후보가 서버에 따라 달라진다. 저장한 데이터는 바뀌지 않는다.
- 노드는 턴마다, 승인 검증은 초안을 저장할 때마다 값을 읽는다. 읽을 때 경고를 남기면 오타 하나로 같은 로그가 계속 쌓여서 남기지 않는다.
- 0 은 뜻이 있는 한도에서만 받는다. 재진입 수 0 은 「재진입하지 않는다」이고 나머지 처리는 그대로다. 다른 일곱 개를 0 으로 두면 LLM 을 부르지 못하거나, 요청 건을 진행하지 못하거나, 값을 한 번도 묻지 못하거나, 절차를 하나도 찾지 못하거나, 대화를 자르지 않고 남긴다.
- 기각: 받지 않는 값이면 서버 시작을 막는 안. [대상 잠금](CLE-SOP-TOOL-CALL-DEDUP.md#대상-잠금) 시간은 잘못 두면 쓰기가 겹칠 수 있어서 막는다. 이 한도에는 그런 위험이 없는데 오타 하나로 서버 전체가 멈춘다.
- 기각: 세션 LLM 호출 수 0 을 「한 번도 부르지 않는다」로 받는 안. 모든 대화가 첫 턴에 끝난다. 최대 턴 수의 0 과도 뜻이 갈린다.

### 크래시 재생 입력은 스냅샷의 재개 입력에서 다시 만든다

결정일: 2026-12-04

다시 돌리는 턴의 입력은 스냅샷의 재개 입력(`output.interaction`)에서 보통 턴과 같은 규칙으로 만든다. 메시지 · 확인 카드 응답 · 선택 응답 모두 같다.

- 멀티턴 AI 노드의 재생 결정([재개 턴 중 크래시한 멀티턴 AI 노드는 그 턴을 다시 돌린다](../CLE-EXEC/CLE-EXEC-RECOVERY-REDRIVE.md#재개-턴-중-크래시한-멀티턴-ai-노드는-그-턴을-다시-돌린다))은 그 턴의 사용자 메시지가 스냅샷 대화 끝에 이미 있다고 보고 메시지를 두 번 더하지 않게 한다. SOP 의 확인 카드 응답은 메시지가 아니라 `formData` 로 온다. 그래서 메시지 목록이 아니라 재개 입력에서 다시 만든다.
- runner 의 대화 기록은 체크포인트의 `history` 이고 스냅샷의 체크포인트는 턴 이전 상태다. 재생 턴도 입력을 한 번만 더하므로 「두 번 더하지 않는다」는 불변식이 세 입력 모두에 성립한다.
- 기각: 재생용 입력을 체크포인트에 따로 남기는 안. 턴을 시작할 때 저장이 하나 늘고 같은 입력이 재개 입력과 두 곳에 생긴다.

### 세션 LLM 호출 한도에 닿은 턴은 고정 안내로 답한다

결정일: 2026-12-18

- 이 한도는 LLM 호출 수의 상한이다. 응답을 쓰려고 LLM 을 한 번 더 부르면 한도를 넘는다. [세는 법](#세는-법)의 「N+1 번째를 하기 전에 멈춘다」와도 어긋난다.
- 최대 턴 수에 닿은 턴은 LLM 을 부를 수 있어 응답을 그대로 쓴다.
- 기각: 한도에 닿아도 응답 작성 호출 하나는 더 허용하는 안. 운영자가 정한 상한을 넘는다.

### 세션 한도 안내의 문구와 문체

결정일: 2026-12-18 (사람 결정)

문구를 "이 대화에서는 더 답변드릴 수 없습니다." 로 정하고 합쇼체로 둔다.

- 같은 대화에 나가는 확인 카드와 `limit` 넘김의 고정 안내가 합쇼체이고, 채팅 채널의 봇 안내 문구도 합쇼체다.
- "답변드릴" 로 써서 `limit` 넘김 안내의 "도와드리겠습니다" 와 높임 정도를 맞춘다.
- 다음 할 일을 넣지 않는다. `max_turns` 포트 뒤에 담당자 연결 같은 노드를 이을 수 있어서 "새 대화로 다시 문의해 주세요" 가 틀린 안내가 될 수 있다.
- 기각: 이 안내만 해요체로 쓰는 안. 한 대화 안에서 합쇼체 카드 · 넘김 안내와 말투가 갈린다.
- 기각: 문체 규칙의 예외 범위를 넓히는 일을 후속 작업으로 미루는 안. 그동안 이 문서와 문체 규칙이 서로 다른 문체를 말한다.
- 기각: 임시 문구 "이 대화에서 더 답할 수 없습니다. 새 대화로 다시 문의해 주세요." 를 그대로 두는 안. 높임 정도가 넘김 안내와 다르고, 다음 할 일을 넣어 위 셋째 이유와 맞지 않는다.

### 턴 결과에 노드용 필드를 둔다

결정일: 2026-12-18

- 노드는 `handoff` 포트 출력에 넘김 결과를, `error` 출력에 에러 분류를, `turnDebug` 에 턴 시간을 싣는다. 이 값을 턴 결과로 받으면 노드가 추적 이벤트 형식에 기대지 않는다.
- 추적의 `handoff` 이벤트에는 사유와 보류 action 만 있다. 넘김 결과의 `cases` · `values` · `detail` 은 없다([추적 이벤트 「이벤트 종류와 필드」](CLE-SOP-EVAL-TRACE.md#이벤트-종류와-필드)).
- 기각: 노드가 `trace` 에서 `handoff` · `turn_end` 이벤트를 찾아 읽는 안. 위 둘째 이유로 넘김 결과를 다시 만들 수 없다.

### 응답 작성에서 한도에 닿아도 정해진 턴 결과는 바꾸지 않는다

결정일: 2026-12-18

처리 넘김 · 모두 끝남 · `user_ended` 가 정해진 뒤 응답 작성에서 턴당 · 세션 LLM 호출 한도에 닿으면 그 턴 결과와 넘김 사유를 그대로 두고 고정 안내로 답한다.

- 응답 작성은 처리가 정한 결과를 고객에게 알리는 단계다. 세 결과는 노드를 끝내고 다음 입력을 받지 않아서 응답이 고정 안내여도 대화가 끊기지 않는다.
- 넘김 사유를 `limit` 으로 바꾸면 워크플로우가 사유로 나눠 받는 처리가 다른 갈래로 간다. `approval_required` 넘김이 승인 요청 갈래를 벗어나는 것이 그 예다. 넘김 결과의 `detail` 도 원래 사유의 사실을 잃는다. 한도에 닿은 사실은 추적의 `limit` 이벤트에 남는다.
- 모두 끝남 · `user_ended` 를 `limit` 넘김이나 `max_turns` 로 바꾸면 끝난 요청을 담당자에게 넘기거나 워크플로우가 완료를 한도 종료로 받는다.
- 다음 입력을 기다리는 턴은 응답 없이 이어 갈 수 없어서 지금 규칙을 그대로 둔다. 2026-12-26 에 승인을 기다리는 요청 건이 있을 때의 [예외](CLE-SOP-APPROVAL.md#한도에-닿으면-넘긴다)를 더했다.
- 고정 안내는 있는 것을 쓴다. 넘김 턴에는 담당자가 이어 돕는다는 `limit` 넘김 안내가 맞고, 노드를 끝내는 다른 두 결과에는 다음 할 일을 넣지 않은 세션 한도 안내가 맞다.
- 기각: 응답 작성에서 닿은 한도를 처리 중에 닿은 한도와 똑같이 다루는 안(턴당 한도는 늘 `limit` 넘김, 세션 한도는 늘 `max_turns`). 위 둘째 · 셋째 이유로 받지 않는다. 세션 한도에서는 넘김 결과가 있는데 `max_turns` 포트로 나가는 모순도 생긴다.
- 기각: 넘김 사유를 `limit` 으로 바꾸고 원래 사유를 `detail` 에 남기는 안. Switch 노드는 사유로 나눠 받으므로 갈래가 바뀌는 것은 같다.
- 기각: 모두 끝남 · `user_ended` 에 쓸 고정 안내를 새로 만드는 안. 세션 한도 안내는 다음 할 일을 넣지 않아 노드를 끝내는 턴에 그대로 맞는다. 새 문구는 문체 규칙의 예외 범위까지 고쳐야 한다.
