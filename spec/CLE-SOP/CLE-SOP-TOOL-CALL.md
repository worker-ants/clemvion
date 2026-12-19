---
id: "CLE-SOP-TOOL-CALL"
title: "SOP 도구 실행기 — 외부 호출 · 중복 실행 방지"
type: "design"
version: 6
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TOOL"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TOOL"]
area: "CLE-SOP"
content_hash: "7dd8e463cb8285c3e854a4504b333e1b8f5f128e6586e067dc5a2b4845f123ba"
read_as: "approved_fallback"
task: "CLE-T-YGSP3Y"
source_paths: []
mirror_sha256: "eacde1a77ca4134bdd5020b319e0c2caa3c49e9b1db24188a91f1de423cd9b8b"
etag: "sha256-d76547048784e40de14a4606e3f8fc2b0c21f3cfc39bbdfc4f9bef8da2de0387"
---
## 개요

[SOP 도구 실행기](CLE-SOP-TOOL.md#실행-7단계)의 5단계를 정한다. 실행 층에 무엇을 넘기는지, 쓰기 호출이 두 번 나가지 않게 무엇을 기록하는지, 시한과 취소를 어떻게 다루는지, 활동 로그가 어디에 남는지다. 이 문서가 맡는 요구사항은 부모 문서의 [하위 문서](CLE-SOP-TOOL.md#하위-문서) 절에 있다.

1단계 소유자 도구는 Cafe24 의 주문 조회와 취소 · 반품 · 교환 요청 API 를 부른다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)). Cafe24 · MakeShop 의 취소 · 교환 · 반품 API 에는 멱등 키가 없다([회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md)). 운영자가 HTTP 바인딩으로 붙이는 API 에도 멱등 키 규격이 없다. 실행기가 `Idempotency-Key` 헤더를 실어도 상대가 그 헤더로 중복을 거른다고 기대할 수 없다. 같은 요청이 두 번 가면 반품이 두 번 접수된다. 그래서 중복 방지는 서비스 유형과 무관한 일반 규칙으로 실행기와 runner 가 맡는다.

## 5단계 실행 층 호출

### 실행 층에 넘기는 값

실행기의 외부 호출은 모두 [연동 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#인터페이스)의 `run(target, ctx, acquire)` 로 간다.

| 값 | 넣는 것 |
| --- | --- |
| 대상 | 서비스 유형, operation(HTTP 면 메서드 · 경로 · 질의 · 본문 · 헤더), 3단계에서 만든 입력 |
| 선언한 부수효과(`declaredEffect`) | 계약 `type` 이 `read` 가 아니면 `'write'` |
| `ctx.rateLimitRetry`(429 재전송 끄기 옵션) | Cafe24 바인딩 쓰기 계약의 주 호출이면 `'off'` 다. 그 밖에는 기본값 `'on'` 이다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#다시-보내기)). 아래 「Cafe24 쓰기의 429」 |
| `ctx.dryRun` | dry-run 실행이면 `'writes'`, 아니면 `'off'` |
| `ctx.signal` | 실행기 입력 신호 그대로 |
| `ctx.nodeExecutionId` · `workflowId` · `nodeId` | 실행기 입력 그대로. 활동 로그가 SOP 에이전트 노드 실행에 귀속된다 |
| `acquire` | [연결 얻기](CLE-SOP-TOOL-STEPS.md#연결-얻기). 던지지 않고 통합이나 실패를 돌려준다 |

- `ctx.timeoutMs` 는 넘기지 않는다. 요청 하나의 시한은 실행 층 기본값을 쓴다. 실행기 호출 전체의 시한은 입력 신호가 정한다.
- 실행 층 결과가 응답이면 6단계로, 모의로 대신했으면 [모의 응답](CLE-SOP-TOOL-STEPS.md#모의-응답)으로, 실패면 [에러 분류](CLE-SOP-TOOL-OWNER.md#에러-분류)로 간다. 연결 얻기 실패도 실패 결과로 온다([결과와 에러](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#결과와-에러)).
- 실패 결과의 `requestSent` 는 실행 층이 요청을 API 클라이언트나 `fetch` 에 넘겼는지다. `status` 는 상대 서버가 답한 상태다. 실행기는 이 둘로 쓰기 실패를 셋으로 나눈다. 나가지 않음(`requestSent: false`), 서버가 답함(`status` 있음), 결과 모름(`requestSent: true` 이고 `status` 없음)이다.
- 실행기는 실패한 호출을 다시 보내지 않는다. 재시도는 runner 가 절차의 `failure.retries` 로 정한다([실행](CLE-SOP-TURN-HITL.md#실행-6단계)). runner 재시도는 같은 실행 키를 쓰므로 호출 기록이 쓰기의 중복을 막는다.
- 실행 층의 `run` 도 쓰기 호출을 스스로 다시 보내지 않는다. 401 에 토큰을 갱신하고 한 번 다시 보내는 것처럼 상대가 처리하지 않은 것이 확실한 재전송만 예외다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#다시-보내기)). 호출 기록은 실행 층 안의 재전송을 막지 못하므로 이 규칙에 기댄다.

### Cafe24 쓰기의 429

Cafe24 · MakeShop 클라이언트는 기본 동작으로 429 를 받으면 메서드와 상관없이 기다렸다가 다시 보낸다. 이 재전송은 호출 기록 밖에서 일어난다. 그래서 Cafe24 쓰기는 `ctx.rateLimitRetry: 'off'` 로 재전송을 끄고 보낸다([Cafe24 쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)).

- 대상은 Cafe24 바인딩의 쓰기 계약이다. 계약 `type` 이 `read` 가 아니거나 operation `effect` 가 쓰기인 계약이다. 그 주 호출을 실행 층 `run` 의 429 재전송 끄기 옵션으로 보낸다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#다시-보내기)).
- 이때 429 는 다시 보내지 않고 실패 결과로 온다. 결과는 `unavailable` 이고 `Retry-After` 는 `retryAfterMs` 로 싣는다.
- 호출 기록은 `not_executed` 다. 상대가 요청을 처리하지 않았기 때문이다. runner 가 같은 실행 키로 다시 부르면 다시 보낸다.
- 사전 조회 · 상태 확인과 Cafe24 읽기 계약은 읽기라서 지금처럼 429 에 다시 보낸다.
- MakeShop 클라이언트의 429 재전송은 끄지 않는다. 그래서 1단계에서는 MakeShop 바인딩을 쓰기 계약에 쓰지 않는다([1단계 범위](CLE-SOP-TOOL-SERVICE.md#1단계-범위)).

### 호출 순서

실행기 호출 한 번에 실행 층 호출이 최대 셋이다. 결과의 `calls` 에는 호출마다 아래 목적 값을 남긴다.

| 목적 값 | 호출 | 하는 때 |
| --- | --- | --- |
| `owner_check` | 사전 조회 | 바인딩 `owner.check` 가 조회 계약을 가리킬 때. 시작 기록 전이다 |
| `state_check` | 클레임 상태 확인 | Cafe24 클레임 생성 operation 을 부르는 쓰기 계약일 때. 시작 기록 뒤, 주 호출 전이다([클레임 상태 확인](CLE-SOP-TOOL-SERVICE.md#클레임-상태-확인)) |
| `main` | 주 호출 | 바인딩의 operation 을 보낼 때 |

```mermaid
sequenceDiagram
  participant R as runner
  participant T as 실행기
  participant L as 호출 기록
  participant O as 실행 층
  R->>T: 쓰기 계약 호출(실행 키)
  T->>T: 1 ~ 4단계
  T->>O: 사전 조회(owner_check)
  O-->>T: 응답
  T->>L: 실행 키로 기록 조회 · 대상 잠금 확인 · 시작 기록
  L-->>T: 기록함
  opt Cafe24 클레임 생성 operation
    T->>O: 클레임 상태 확인(state_check)
    O-->>T: 품목 상태
  end
  T->>O: 주 호출(main)
  O-->>T: 응답
  T->>L: 성공 · 결과 모름 · 실행하지 않음
  T-->>R: 결과
```

- 읽기 계약은 사전 조회와 주 호출만 있고 호출 기록을 쓰지 않는다.
- 상태 확인에서 이미 접수된 품목이 나오거나 확인이 실패하면 주 호출을 보내지 않는다. 판정 기준과 결과는 [클레임 상태 확인](CLE-SOP-TOOL-SERVICE.md#클레임-상태-확인)이 정한다.
- 쓰기 계약은 실행 키가 없으면 계약을 찾은 바로 뒤에서 `auth`(`SOP_TOOL_CALL_INVALID`)로 끝난다. 실행 키는 runner 가 보류 action 마다 만든다.
- dry-run 의 쓰기 계약은 호출 기록과 상태 확인을 건너뛴다. 주 호출은 실행 층에 넘기고 실행 층이 모의로 대신한다.
- 평가의 템플릿 픽스처 도구는 이 차례를 복제한다. 호출 기록 테이블 · 대상 잠금 · 시한은 하지 않는다. 실행기와 결과가 같은지는 패리티 테스트가 견준다([템플릿 픽스처 도구는 실행기 판정 차례를 복제한다](CLE-SOP-EVAL-GOLDEN.md#템플릿-픽스처-도구는-실행기-판정-차례를-복제한다)).

## 중복 실행 방지

쓰기 호출의 중복은 세 가지로 막는다. 셋 다 서비스 유형과 무관하다.

| 장치 | 막는 것 | 맡는 곳 |
| --- | --- | --- |
| 호출 기록 | 같은 action 을 다시 처리하면서 다시 보내는 것 | 실행기. 아래 「호출 기록」 |
| 대상 잠금 | 다른 action 이 같은 대상을 겹쳐 바꾸는 것 | 실행기. 아래 「대상 잠금」 |
| 결과 확인 조회 | 결과를 모르는 쓰기를 성공으로도 실패로도 단정하는 것 | runner. action 의 `outcomeCheck` |

HTTP 바인딩은 쓰기 요청에 실행 키로 만든 `Idempotency-Key` 를 싣는다([HTTP 바인딩](CLE-SOP-TOOL-SERVICE.md#http-바인딩)). 상대 서버가 이 헤더를 지키면 한 겹이 더 생긴다. 실행기의 규칙은 이 헤더가 무시된다고 보고 정한다.

Cafe24 클레임 생성 operation 에는 서비스 규칙이 한 겹 더 있다. 주 호출 전에 품목 상태를 보고 이미 접수된 품목이면 보내지 않는다([클레임 상태 확인](CLE-SOP-TOOL-SERVICE.md#클레임-상태-확인)). 다른 경로로 먼저 접수된 클레임도 이 확인으로 거른다. 확인과 주 호출 사이에 다른 경로로 들어온 접수는 막지 못한다.

### 실행 키와 대상 키

| 키 | 막는 것 | 만드는 곳 |
| --- | --- | --- |
| 실행 키(`actionKey`) | 같은 action 을 다시 처리할 때 두 번 보내는 것. 크래시 뒤 턴 재처리와 runner 재시도가 여기에 든다 | runner. 구성은 [실행 키](CLE-SOP-TURN-RESIL.md#실행-키)가 정한다 |
| 대상 키(`targetKey`) | 다른 action 이 같은 대상을 동시에 바꾸는 것. 같은 주문의 반품을 두 요청 건이 함께 접수하는 경우다 | runner. action 의 `idempotencyKey` 가 가리키는 필요 값을 그 순서대로 넣는다([실행](CLE-SOP-BOOK-SCHEMA.md#실행-action)) |

- 실행 키 네 값(`executionId` · `nodeId` · `caseId` · `pendingActionId`)을 이은 문자열을 기록의 키로 쓴다.
- 잠금 키는 연결의 통합 ID, operation, 대상 키 값을 이어 만든다. 같은 값이어도 연결이나 operation 이 다르면 다른 대상이다. HTTP 의 operation 은 메서드와 경로 템플릿이다.

### 호출 기록 (`sop_tool_call`)

시작 기록은 실행기 저장소에 둔다. 턴 체크포인트는 턴 끝에만 저장되기 때문이다([저장 시점](CLE-SOP-TURN-RESIL.md#저장-시점)). 보낸 뒤 체크포인트 전에 프로세스가 죽어도 기록은 남는다.

| 열 | 뜻 |
| --- | --- |
| `id` | 기록 ID |
| `workspace_id` | 워크스페이스. FK 를 두지 않는다. 워크스페이스를 지우면 워크플로우와 실행을 거쳐 함께 지워진다 |
| `execution_id` | 워크플로우 실행. FK → Execution (CASCADE). 실행을 지우면 기록도 지운다 |
| `action_key` | 실행 키 문자열. `(workspace_id, action_key)` 가 유일하다 |
| `target_key` | 잠금 키. 대상 키가 없으면 null |
| `contract_id` · `service` · `operation` | 부른 계약과 operation |
| `integration_id` | 쓴 연결. FK 를 두지 않는다. 통합을 지워도 기록과 값이 남는다 |
| `state` | `started` · `succeeded` · `not_executed` · `unknown` |
| `output` | 성공한 계약 출력. 성공이 아니면 null |
| `error_code` | 실패 결과의 실행기 코드 |
| `started_at` · `finished_at` | 시작 기록 시각과 끝맺은 시각 |

인덱스는 아래 셋이다.

| 인덱스 | 쓰는 곳 |
| --- | --- |
| UNIQUE `(workspace_id, action_key)` | 「보내기 전」의 실행 키 조회. 같은 실행 키를 동시에 넣으면 먼저 넣은 쪽만 남는다 |
| `(execution_id)` | 실행을 지울 때 CASCADE 가 이 테이블 전체를 읽지 않게 한다 |
| `(workspace_id, target_key, started_at)` WHERE `target_key IS NOT NULL AND state IN ('started', 'unknown')` | 「대상 잠금」의 조회와 잠금 시간이 지난 `started` 기록을 `unknown` 으로 바꾸는 갱신 |

- 대상 잠금은 `started` · `unknown` 기록만 찾는다. 그래서 끝맺은 `succeeded` · `not_executed` 기록과 대상 키가 없는 기록은 마지막 인덱스에 넣지 않는다.

```mermaid
stateDiagram-v2
  [*] --> started: 보내기 전 기록
  started --> succeeded: 성공
  started --> unknown: 결과 모름 · 쓰기 출력 불일치
  started --> not_executed: 상태 확인에서 멈춤 · 그 밖의 실패
  started --> unknown: 잠금 시간이 지남
  not_executed --> started: 같은 실행 키로 다시 부름
```

### 보내기 전

같은 실행 키의 기록을 찾는다.

| 기록 | 처리 |
| --- | --- |
| 없다 | 대상 잠금을 확인하고 `started` 기록을 넣어 커밋한 뒤 보낸다 |
| `started` · `unknown` | 보내지 않고 `unknown_outcome`(`SOP_TOOL_ALREADY_STARTED`) |
| `succeeded` | 보내지 않고 기록한 `output` 을 `replayed: true` 로 돌려준다 |
| `not_executed` | 대상 잠금을 확인하고 `started` 로 바꿔 커밋한 뒤 보낸다 |

- 기록은 턴 체크포인트와 다른 트랜잭션으로 바로 커밋한다.
- 기록을 넣지 못하면 보내지 않고 `unavailable`(`SOP_TOOL_LEDGER_UNAVAILABLE`)이다. 넣는 순간 다른 호출이 같은 실행 키를 먼저 넣었으면 `unknown_outcome`(`SOP_TOOL_ALREADY_STARTED`)이다.
- 되돌려 줄 때도 1 ~ 4단계는 다시 거친다. 그래서 사전 조회가 다시 나가고 소유권이 다시 확인된다.
- 1 ~ 4단계와 실행 키 확인에서 끝난 호출은 기록을 만들지 않는다.

### 보낸 뒤

시작 기록을 넣은 뒤 끝난 호출은 결과에 따라 기록을 끝맺는다.

| 결과 | 기록 |
| --- | --- |
| 성공 | `succeeded`, 계약 출력 저장 |
| 주 호출이 성공 응답을 받은 뒤의 실패 | `unknown`. 분류와 상관없다. 응답 매핑의 바인딩 오류(`SOP_TOOL_BINDING_INVALID`)가 그 예다. 상대가 처리했으므로 같은 실행 키로 다시 보내지 않는다 |
| 상태 확인에서 끝남 | `not_executed`. 이미 접수됐거나(`rejected`, `SOP_TOOL_ALREADY_APPLIED`) 확인이 실패했다. 확인 실패의 분류와 상관없이 주 호출을 보내지 않았다 |
| `unknown_outcome` | `unknown` |
| `output_mismatch` | `unknown`. 상대 서버가 처리했을 수 있다 |
| 그 밖의 실패 | `not_executed` |
| 시한이 아닌 중단 | 주 호출을 실행 층에 넘겼으면 `started` 로 둔다. 넘기기 전이면 `not_executed` |

- 끝맺는 기록을 쓰지 못하면 서버 에러 로그를 남기고 결과는 그대로 돌려준다. 기록은 `started` 로 남고 같은 실행 키로 다시 부르면 `unknown_outcome` 이다.
- 실패 결과에는 기록을 끝맺은 상태를 싣지 않는다. runner 는 분류로만 반응한다.
- `not_executed` 는 상대가 주 호출을 처리하지 않았다고 판단한 기록이다. 세 경우가 여기에 든다. 주 호출을 보내지 않은 경우, 실행 층이 요청을 보내지 않았다고 알린 실패(`requestSent: false`), 상대가 4xx · 429 로 거절한 실패다. 판단 기준은 [에러 분류](CLE-SOP-TOOL-OWNER.md#분류-기준)에 있다.
- Cafe24 쓰기는 429 재전송을 끄고 보내므로 처음 받은 429 로 `not_executed` 가 된다(위 「Cafe24 쓰기의 429」).
- 요청을 보낸 뒤 상태 코드 없이 끝난 실패와 5xx 는 `unknown_outcome` 이라서 `unknown` 이다.

### 결과를 모르는 호출

- 실행기는 결과를 모르는 호출을 스스로 확인하지 않는다.
- runner 가 action 의 결과 확인 조회(`outcomeCheck`)로 읽기 계약을 부른다([결과 검증](CLE-SOP-TURN-HITL.md#결과-검증-7단계)). 실행기에게는 실행 키 없는 보통 읽기 호출이다.
- 결과 확인이 성공을 확인해도 호출 기록은 `unknown` 으로 둔다. runner 는 그 실행 키로 다시 부르지 않는다.
- 결과 확인 조회가 없거나 결과를 가리지 못하면 runner 가 요청 건을 사람에게 넘긴다. 실행기는 그 판단에 끼지 않는다.

### 대상 잠금

대상 잠금은 1단계 범위다. 대상 키가 있는 쓰기 계약에만 건다. 실행기 코어와 나눠 들였다([대상 잠금 전에는 쓰기 계약을 열지 않는다](#대상-잠금-전에는-쓰기-계약을-열지-않는다)).

- 시작 기록을 넣기 전에 같은 워크스페이스에서 잠금 키가 같고 실행 키가 다른 `started` · `unknown` 기록을 찾는다.
- 그 기록이 잠금 시간 안에 시작됐으면 보내지 않고 `unavailable`(`SOP_TOOL_TARGET_BUSY`)이다. 이때는 기록을 만들지 않는다.
- 결과 모름 기록도 잠금 시간 안에는 막는다. 상대가 처리했을 수 있는 대상에 다른 쓰기가 겹치지 않게 하기 위해서다. 그 사이 runner 가 결과 확인 조회로 대상 상태를 읽는다.
- 잠금 시간이 지난 기록은 막지 않는다. 잠금 시간이 지난 `started` 기록은 그때 `unknown` 으로 바꾼다.
- 찾기와 시작 기록 넣기는 같은 트랜잭션에서 잠금 키 단위로 직렬화한다. 두 호출이 동시에 찾고 둘 다 넣는 일이 없어야 한다.
- 직렬화를 기다리는 시간은 5초까지다. 서버 설정이 아닌 고정값이다. 그 안에 잠금을 얻지 못하면 같은 대상을 다른 호출이 확인하고 있는 것이다. [부모 문서 요구사항](CLE-SOP-TOOL.md#요구사항)이 정한 대상 잠금 확인을 끝내지 못했으므로 보내지 않고 같은 결과인 `unavailable`(`SOP_TOOL_TARGET_BUSY`)로 답한다. 이때도 기록을 만들지 않는다. 그사이 도구 호출 시한이 지났으면 [시한과 취소](#시한과-취소) 표대로 `SOP_TOOL_TIMEOUT` 이다. 도구 호출 시한의 최솟값도 5초라 두 조건이 함께 올 수 있다. 근거는 [잠금 대기에 상한을 둔다](#잠금-대기에-상한을-둔다) 에 있다.
- 잠금 시간은 서버 설정 `SOP_TOOL_TARGET_LOCK_MS` 이고 기본 120초다. 노드가 허용하는 도구 호출 시한 최댓값보다 짧으면 서버가 시작할 때 설정 에러로 멈춘다. 시한 안에 끝나지 않은 호출이 잠금을 놓으면 안 되기 때문이다.

## 시한과 취소

runner 는 도구 호출 시한(노드 설정, 기본 30초)으로 실행기 입력 신호를 만든다. 엔진이 턴에 신호를 넘기는 경우에는 그 신호도 함께 묶는다. 지금은 넘기는 쪽이 없다. SOP 노드의 턴은 모두 재개 턴이고 엔진은 재개 턴에 신호를 넘기지 않는다([노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md#신호를-만드는-쪽) 규칙 9). 실행기는 이 신호를 모든 실행 층 호출에 그대로 넘긴다.

신호의 중단 이유가 `TimeoutError` 면 시한이고 그 밖이면 엔진 신호의 중단이다. 실행 층도 같은 기준으로 가른다. 시한은 `timedOut: true` 인 실패 결과로 돌려주고 중단은 취소 예외로 다시 던진다([결과와 에러](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#결과와-에러)).

| 끊긴 곳 | 결과 | 쓰기의 호출 기록 |
| --- | --- | --- |
| 실행기 자기 단계(1 ~ 4단계, 실행 키 확인, 시작 기록, 대상 잠금) | `unavailable`(`SOP_TOOL_TIMEOUT`) | 시작 기록을 넣었으면 `not_executed`, 아니면 없음 |
| 사전 조회 | `unavailable`(`SOP_TOOL_TIMEOUT`) | 없음. 시작 기록 전이다 |
| 클레임 상태 확인 | `unavailable`(`SOP_TOOL_TIMEOUT`) | `not_executed`. 주 호출 전이다 |
| 주 호출, `requestSent: false` | `unavailable`(`SOP_TOOL_TIMEOUT`) | `not_executed` |
| 주 호출, `requestSent: true` | 읽기는 `unavailable`(`SOP_TOOL_TIMEOUT`), 쓰기는 `unknown_outcome`(`SOP_TOOL_UNKNOWN_OUTCOME`) | `unknown` |

- 실행기 자기 단계에서는 신호가 끊겼는지와 중단 이유를 실행기가 직접 본다. 실행 층 호출 중이면 실행 층 결과의 `timedOut` 을 본다.
- `timedOut` 이 있는 실패는 상태 코드 · 실행 층 코드보다 먼저 이 표로 나눈다. `sourceCode` 에는 실행 층 코드(`*_TRANSPORT_FAILED`)를 싣는다.
- 요청을 보낸 뒤 끊긴 쓰기는 상대가 처리했는지 모른다. 그래서 결과 모름이다.
- 요청을 보내기 전에 끊긴 쓰기는 처리되지 않은 것이 확실하다. 그래서 `not_executed` 로 끝맺고 대상 잠금도 바로 풀린다. runner 가 같은 실행 키로 다시 부르면 다시 보낸다.
- 중단 이유가 `TimeoutError` 가 아니면 실행기는 결과를 만들지 않고 받은 예외를 다시 던진다. 기록은 위 「보낸 뒤」 표의 마지막 줄대로 둔다. 노드 실행과 실행을 `cancelled` 와 `failed` 가운데 어느 쪽으로 끝낼지는 엔진이 중단 이유로 가른다([취소 에러 분류](../CLE-EXEC/CLE-EXEC-CANCEL.md#취소-에러-분류) 규칙 18 · 19 · 23).
- 실행 층의 요청 하나 한도(`timeoutMs` 기본값)로 끝난 실패는 시한이 아니다. `timedOut` 이 없고 [상태 코드가 없는 실패](CLE-SOP-TOOL-OWNER.md#상태-코드가-없는-실패) 표를 따른다.

실행 중지 · 실행 시간 한도 · 안전 종료는 진행 중인 SOP 턴의 도구 호출을 끊지 않는다. 호출은 도구 호출 시한 안에서 끝까지 돌고 실행이 끝난 뒤에도 쓰기 요청이 나갈 수 있다. 같은 쓰기가 두 번 나가는 것은 실행 키와 대상 잠금이 막는다. 턴 끝의 저장이 반영되는지는 [저장 시점](CLE-SOP-TURN-RESIL.md#저장-시점)이 정한다.

## 활동 로그

활동 로그(`integration_usage_log`)는 실행 층이 쓴다. 실행기는 직접 쓰지 않는다.

- 실행 층이 통합을 받은 호출마다 한 줄이다. 실행기 호출 한 번에 최대 세 줄이다.
- `ctx` 의 노드 실행 ID 로 SOP 에이전트 노드 실행에 귀속된다. 실행 화면의 노드 활동에 사전 조회와 상태 확인도 함께 보인다.
- 요청을 보낸 뒤 시한으로 끊긴 호출도 같은 실행 층 코드로 한 줄 남는다. 통합의 연속 전송 실패 횟수에는 세지 않는다([결과와 에러](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#결과와-에러)).
- 줄이 생기지 않는 경우는 아래와 같다.

| 경우 | 까닭 |
| --- | --- |
| 1 ~ 4단계에서 끝난 호출, 실행 키 확인 · 기록 · 잠금에서 끝난 호출 | 실행 층을 부르지 않았다 |
| 실행 층의 입력 검사(`*_MISSING_FIELDS` 등)에서 끝난 호출 | 실행 층이 통합을 받기 전이다 |
| 연결 얻기에서 실패한 호출. 권한 범위 부족도 여기에 든다 | 실행 층은 통합을 받은 뒤에만 쓴다 |
| 모의 응답으로 대신한 호출 | 보내지 않았다 |
| 요청을 보내기 전에 시한으로 끊긴 호출 | 실행 층은 보내기 전 시한을 남기지 않는다 |
| 엔진 신호의 중단으로 끊긴 호출 | 실행 층이 취소 예외를 기록 없이 다시 던진다 |
| 성공 기록을 되돌려 준 주 호출, 상태 확인에서 멈춘 주 호출 | 보내지 않았다 |
| 안내 문서 검색 | 외부 호출이 아니다 |

- API 식별 값은 실행 층 규칙을 따른다([호출 API 식별 채우기 규칙](../CLE-INT/CLE-INT-DATA-ENTITY.md#호출-api-식별-채우기-규칙)). HTTP 바인딩의 값은 [HTTP 바인딩](CLE-SOP-TOOL-SERVICE.md#http-바인딩)에 있다.
- 활동 로그는 통합 사용 기록이다. 도구 호출의 판단 기록은 runner 가 남기는 [추적 이벤트](CLE-SOP-EVAL-TRACE.md#도구-호출)다. 실행기는 그 이벤트에 들어갈 값을 결과에 싣는다.

## 구현 위치

- `codebase/backend/migrations/V160__sop_tool_call.sql` (호출 기록 테이블 `sop_tool_call` 과 인덱스)
- `codebase/backend/src/modules/sop/tool/sop-tool-call.entity.ts` (호출 기록 엔티티와 상태)
- `codebase/backend/src/modules/sop/tool/sop-tool-keys.ts` (실행 키 · 대상 키 문자열 `actionKeyString` · `targetKeyString`, 멱등 키 `idempotencyKeyOf`)
- `codebase/backend/src/modules/sop/tool/sop-tool-ledger.ts` (실행 키 확인 · 시작 기록 · 끝맺기, 대상 잠금과 잠금 대기 상한)
- `codebase/backend/src/modules/sop/tool/sop-tool.config.ts` (잠금 시간 `SOP_TOOL_TARGET_LOCK_MS` 와 도구 호출 시한 최댓값 검사)
- `codebase/backend/src/modules/sop/tool/sop-tool-executor.ts` (5단계 실행 층 호출, 호출 기록 결과를 결과 코드로 바꾸기)
- `codebase/backend/src/modules/sop/tool/sop-tool-run.ts` (호출 하나의 외부 호출 기록과 결과 재료 `ToolRun`, 시한과 중단을 가르는 `checkSignal`)
- `codebase/backend/src/modules/sop/tool/binding-adapter.ts` (실행 층에 넘길 값을 서비스마다 만드는 어댑터의 모양 `BindingAdapter` · `ResolvedBinding`)
- `codebase/backend/src/modules/sop/tool/binding-adapters.ts` (서비스마다 어댑터를 고르는 `createBindingResolver`)
- `codebase/backend/test/sop-tool-executor.e2e-spec.ts` (실행 키 · 대상 잠금 · 같은 대상에 동시에 닿은 두 호출)

## Rationale

### 시작 기록은 턴 체크포인트와 따로 둔다

결정일: 2026-12-03

- 턴 체크포인트는 턴 끝에만 저장된다. 보낸 뒤 체크포인트 전에 프로세스가 죽으면 재처리한 턴이 같은 action 을 다시 보낸다.
- 시작 기록을 보내기 전에 커밋하면 재처리한 턴이 그 기록을 보고 멈춘다.
- 기각: 시작 기록을 체크포인트에 넣는 안. 턴 중간에 체크포인트를 저장해야 하고 runner 가 DB 를 쓰게 된다.
- 기각: 상대 API 의 멱등 키에 맡기는 안. Cafe24 · MakeShop 클레임 API 에는 멱등 키가 없고 HTTP 바인딩으로 붙이는 API 에도 규격이 없다([회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md)).

### 호출 기록의 workspace_id · integration_id 에는 FK 를 두지 않는다

결정일: 2026-12-04

- 기록은 실행 FK(CASCADE)로 지워진다. 워크스페이스를 지우면 워크플로우와 실행을 거쳐 기록도 함께 지워진다. 같은 행을 다른 경로로 한 번 더 지우는 FK 는 두지 않는다. [FK 삭제 동작](../CLE-PLAT/CLE-PLAT-DATA-FK.md#fk-삭제-동작)의 Workspace 행에도 이 테이블이 없다.
- 통합을 지워도 기록은 남아야 한다. 연결 맵이 새 통합을 가리킨 뒤 같은 실행 키로 다시 부를 때 기록이 있어야 보내지 않고 `SOP_TOOL_ALREADY_STARTED` 나 `replayed` 로 답한다.
- 기각: `integration_id` 를 CASCADE 로 두는 안. 통합을 지우면 결과 모름 기록이 사라져 같은 쓰기를 다시 보낼 수 있다.
- 기각: `integration_id` 를 SET NULL 로 두는 안. 결과 모름 기록을 조사할 때 어느 연결로 보냈는지 잃는다. 잠금 키에는 통합 ID 가 이미 들어 있어서 잠금은 이 컬럼에 기대지 않는다.

### 실행 키와 대상 키를 나눈다

결정일: 2026-12-03

- 실행 키는 같은 action 의 재처리를 가린다. 같은 키면 같은 요청이다.
- 대상 키는 다른 action 이 같은 대상을 건드리는 것을 가린다. 두 요청 건이 같은 주문의 반품을 접수하는 경우는 실행 키가 다르다.
- 기각: 대상 키 하나로 중복을 가리는 안. 실패한 반품을 고객이 다시 요청하면 영영 막힌다. 실행 키는 `not_executed` 면 다시 보낸다.
- 기각: 실행 키 하나만 쓰는 안. 동시에 접수된 두 요청 건을 막지 못한다.

### 결과 모름 기록도 잠금 시간 동안 대상을 막는다

결정일: 2026-12-03

- 1단계 쓰기 계약은 Cafe24 클레임 요청 API 와 운영자가 HTTP 바인딩으로 붙인 API 를 부른다. 어느 쪽도 이미 접수된 반품을 다시 거른다는 보장이 없다.
- Cafe24 클레임은 보내기 전에 품목 상태를 본다. 다만 요청 접수 뒤 품목 상태가 바뀌는지는 아직 실측하지 않았다. 그래서 상태 확인만으로 결과 모름 뒤의 겹침을 막는다고 볼 수 없다.
- 결과 모름은 상대가 처리했을 수 있다는 뜻이다. 막지 않으면 다른 요청 건이 같은 주문에 반품을 한 번 더 접수할 수 있다.
- 기각: 결과 모름 기록이 대상을 끝까지 막는 안. 고객이 같은 주문을 나중에 다시 요청할 때 사람이 기록을 풀어야 한다.
- 기각: 결과 모름 기록은 막지 않는 안. 대상 쪽 거름이 있는 서비스에서만 안전하다. 1단계 쓰기 대상에는 그런 거름을 기대할 수 없다.
- 2026-12-04: 1단계 쓰기 대상이 자체 사이트 쇼핑몰 API 에서 Cafe24 클레임 요청 API 와 HTTP 바인딩 API 로 바뀌었다. 그래서 첫 줄과 마지막 기각 줄의 대상을 고쳤다. Cafe24 클레임 생성은 [클레임 상태 확인](CLE-SOP-TOOL-SERVICE.md#클레임-상태-확인)으로 보완한다는 둘째 줄을 더했다. 상태 확인은 결과 모름 뒤의 겹침까지 막지 못하므로 결정은 그대로다.

### 결과를 모르는 호출은 실행기가 확인하지 않는다

결정일: 2026-12-03

- 무엇을 읽어야 성공을 알 수 있는지는 절차마다 다르다. 절차집 작성자가 action 의 `outcomeCheck` 에 적는다.
- 기각: 실행기가 쓰기 뒤에 같은 대상을 자동으로 다시 읽는 안. 계약마다 읽을 operation 과 성공 조건을 실행기가 알 수 없다.

### 시한은 신호 하나로 받는다

결정일: 2026-12-03

- 시한은 사전 조회와 주 호출을 합친 실행기 호출 전체에 걸어야 한다. 요청 하나의 시한으로는 둘을 합친 시간을 막지 못한다.
- 엔진이 턴에 신호를 넘기는 경우 runner 는 시한을 그 신호와 묶는다. 지금은 넘기는 쪽이 없다([노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md#신호를-만드는-쪽) 규칙 9). 입력을 신호 하나로 두면 엔진이 신호를 넘기게 되어도 실행기와 실행 층은 끊기는 길을 하나만 다룬다.
- 기각: 시한을 `timeoutMs` 로 넘기는 안. 실행 층의 `timeoutMs` 는 요청 하나의 한도이고 호출이 둘이면 최대 두 배가 된다.

### 시한으로 끊긴 쓰기는 요청을 보냈는지로 나눈다

결정일: 2026-12-03

- 실행 층이 시한을 실패 결과로 돌려주고 `requestSent` 를 싣는다([결과와 에러](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#결과와-에러)). 보내기 전에 끊긴 쓰기는 처리되지 않은 것이 확실하다.
- 보내기 전 시한을 결과 모름으로 두면 대상 잠금이 잠금 시간 동안 남는다. runner 는 결과 확인 조회를 부르거나 처리를 넘긴다. 처리되지 않은 요청에 쓸 일이 아니다.
- 기각: 주 호출을 실행 층에 넘긴 뒤 끊긴 쓰기를 모두 결과 모름으로 두는 안. 실행 층이 시한을 예외로 던지고 보냈는지를 알리지 않던 때의 규칙이다. 위 이유로 바꿨다.
- 기각: 시한을 취소처럼 다시 던지는 안. 요청을 보냈는지라는 사실을 잃고 시한에 걸린 외부 호출이 활동 로그에 남지 않는다.

### 쓰기 요청은 자동으로 다시 보내지 않는다

결정일: 2026-12-03

- 상태 코드 없이 실패한 쓰기 POST 는 상대가 처리했는지 알 수 없다. 자동으로 다시 보내면 반품이 두 번 접수될 수 있다([회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md)).
- runner 가 `failure.retries` 로 재시도 횟수를 정한다. 실행기도 재시도하면 두 횟수가 곱해진다. runner 재시도는 같은 실행 키라서 호출 기록이 막는다.
- 실행 층의 재전송은 호출 기록 밖에서 일어난다. 그래서 실행 층의 `run` 도 쓰기를 다시 보내지 않는다는 원칙을 둔다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#다시-보내기)).
- 재전송 끄기 옵션을 켜지 않은 Cafe24 · MakeShop 클라이언트는 429 에 쓰기도 다시 보낸다. 1단계에서 실행 층 `run` 에 그 옵션을 더하고 실행기는 Cafe24 쓰기를 그 옵션으로 보낸다([Cafe24 쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)). 그래서 Cafe24 에는 429 재전송 예외가 남지 않는다. 401 에 토큰을 갱신하고 한 번 다시 보내는 것은 예외로 남는다. 상대가 인증 단계에서 거절해 요청을 처리하지 않았기 때문이다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#다시-보내기)).
- MakeShop 은 그 옵션의 대상이 아니다. 그래서 1단계에서는 MakeShop 쓰기 계약을 막는다([1단계 범위](CLE-SOP-TOOL-SERVICE.md#1단계-범위)).
- 처음 정할 때(2026-12-03)는 그 옵션이 2단계 작업이어서 두 서비스의 쓰기 계약을 모두 막았다. 1단계 첫 대상이 Cafe24 쇼핑몰로 바뀌면서(2026-12-04) 옵션을 1단계로 당겼다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)).
- 기각: 읽기 계약만 실행기가 한 번 다시 보내는 안. runner 재시도와 겹치고 시한 안의 남은 시간을 실행기가 따로 계산해야 한다.

### 주 호출 뒤 취소된 쓰기의 기록은 시작됨으로 둔다

결정일: 2026-12-03

- 엔진 신호의 중단으로 끊긴 주 호출은 상대가 처리했을 수 있다. 프로세스가 죽어 끊긴 호출도 시작됨으로 남는다. 두 경우를 같은 기록으로 두면 재처리가 한 가지 규칙으로 움직인다.
- 지금은 엔진이 SOP 턴에 신호를 넘기지 않아 이 경우가 생기지 않는다. 엔진이 신호를 넘기게 될 때를 위해 정해 둔다.
- 중단은 실행 층이 예외로 다시 던지므로 요청을 보냈는지 알 수 없다. 그래서 시한과 달리 나누지 않는다.
- 시작됨 기록은 잠금 시간 동안 같은 대상의 다른 쓰기를 막고 잠금 시간이 지나면 결과 모름으로 바뀐다.
- 주 호출을 실행 층에 넘기기 전에 끊겼으면 보내지 않은 것이 확실하다. 그래서 `not_executed` 로 끝맺고 잠금을 바로 푼다.
- 기각: 주 호출 뒤 중단을 결과 모름으로 바로 바꾸는 안. 중단 처리 안에서 기록을 한 번 더 써야 하고 그 쓰기가 실패하면 결국 시작됨으로 남는다. 크래시와 같은 경로 하나로 두는 편이 단순하다.

### 잠금 대기에 상한을 둔다

결정일: 2026-12-10

대상 잠금의 직렬화는 잠금 키를 얻을 때까지 기다린다. 잠금을 쥔 트랜잭션은 찾기 · 오래된 기록 바꾸기 · 시작 기록 넣기만 해서 짧게 끝난다. 그래도 DB 가 느려지면 기다리는 호출이 DB 연결을 하나씩 쥐고 다른 쿼리까지 막을 수 있다(NERV Task `CLE-T-VXAXDN` 코드 리뷰).

- 5초 안에 잠금을 얻지 못하면 같은 대상을 다른 호출이 확인하는 중이다. 보내지 않는 쪽이 안전하므로 `SOP_TOOL_TARGET_BUSY` 로 답한다.
- API 요청이 잠금 대기 상한을 넘기면 전역 예외 필터가 503 `SERVICE_UNAVAILABLE` 로 답한다([잠금 대기 초과는 503 `SERVICE_UNAVAILABLE` 로 낸다](../CLE-ACCT/CLE-ACCT-DATA.md#잠금-대기-초과는-503-service_unavailable-로-낸다)). 도구 호출은 HTTP 응답이 아니라 도구 결과로 답하므로 그 경로를 타지 않고 `SOP_TOOL_TARGET_BUSY` 로 분류한다. 상한 5초는 그 경로들(멤버 나가기 · 패스키 로그인 등)과 같은 값이다.
- 기각: 기다리지 않고 바로 잠금을 시도하는 안. 같은 대상의 확인이 겹치기만 해도 곧바로 막혀 잠깐 기다리면 보낼 수 있는 호출까지 막는다.
- 기각: 도구 호출 시한까지 기다리는 안. 실행기는 시한 신호를 DB 쿼리에 넘기지 못해 그동안 연결을 쥔다.

### 대상 잠금 전에는 쓰기 계약을 열지 않는다

결정일: 2026-12-04

1단계 Task 를 나눌 때 대상 잠금과 오래 남은 `started` 기록의 만료를 실행기 코어(NERV Task `CLE-T-M8YBBM`)와 따로 두었다(`CLE-T-VXAXDN`).

- 코어만 있으면 실행 키가 다른 두 쓰기가 같은 대상에 겹쳐도 막지 못한다. 그래서 잠금이 들어오기 전에는 HTTP 쓰기 계약을 운영에 열지 않는다는 조건을 두었다.
- 코어와 잠금은 2026-12-10 에 차례로 main 에 들어왔다. 실행기를 부르는 노드 턴 처리(`CLE-T-EGV30Q`)와 Cafe24 쓰기 계약(`CLE-T-99BJD3`)은 그 뒤에 들어왔으므로 조건은 지켜졌다.
