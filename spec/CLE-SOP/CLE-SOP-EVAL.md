---
id: "CLE-SOP-EVAL"
title: "SOP 추적과 평가"
type: "feature"
version: 10
status: "approved"
requirements: ["REQ-SOPEVAL-001", "REQ-SOPEVAL-002", "REQ-SOPEVAL-003", "REQ-SOPEVAL-004", "REQ-SOPEVAL-005", "REQ-SOPEVAL-006", "REQ-SOPEVAL-007", "REQ-SOPEVAL-008", "REQ-SOPEVAL-009", "REQ-SOPEVAL-010", "REQ-SOPEVAL-011", "REQ-SOPEVAL-012", "REQ-SOPEVAL-013", "REQ-SOPEVAL-014", "REQ-SOPEVAL-015", "REQ-SOPEVAL-016", "REQ-SOPEVAL-017", "REQ-SOPEVAL-018", "REQ-SOPEVAL-019", "REQ-SOPEVAL-020", "REQ-SOPEVAL-021", "REQ-SOPEVAL-022", "REQ-SOPEVAL-023", "REQ-SOPEVAL-024", "REQ-SOPEVAL-025", "REQ-SOPEVAL-026", "REQ-SOPEVAL-027", "REQ-SOPEVAL-028", "REQ-SOPEVAL-029", "REQ-SOPEVAL-030"]
basis_superseded: false
parent: "CLE-SOP"
ancestors: ["CLE-VISION", "CLE-SOP"]
area: "CLE-SOP"
content_hash: "1d2ec1d0770090ed89a3cc4feebfc87452173ecabe743de9950d6c9ad2053b1d"
read_as: "approved_fallback"
task: "CLE-T-30GQ3D"
source_paths: []
mirror_sha256: "5590d6cb0f031b7f322c58c7a1f92f9dc7c6e88c4747ec2c1ad1a6972a2904ea"
etag: "sha256-671896bb95c3aa59461b26b7d52a79a3b53984f408ff1c4652ec7cd15dc75df7"
---
## 개요

이 문서는 SOP 에이전트가 턴을 처리하면서 남기는 절차 추적(trace)과 그 기록으로 품질을 재는 방법을 정한다. 부모 영역은 [SOP 에이전트](CLE-SOP.md)다.

다루는 것은 네 가지다.

- **절차 추적 이벤트**: runner 가 단계 경계에서 만드는 구조화 기록이다. 이벤트 이름과 필드, 저장 시점과 위치, 화면 전달을 정한다.
- **SOP 골든셋**: 여러 턴 대본과 기록해 둔 LLM 응답으로 CI 에서 돌리는 인수 테스트다. 0단계 완료 기준이다.
- **실제 모델 평가**: 템플릿 시나리오를 실제 모델로 되풀이해 1단계 기준(통과율 95% 이상)을 잰다.
- **제품 지표와 턴 지연**: 추적 이벤트와 LLM 사용량으로 계산하는 운영 지표, 그리고 0단계 턴 지연 측정이다.

경계는 다음과 같다.

- 단계의 순서와 뜻, 체크포인트는 [SOP 턴 처리](CLE-SOP-TURN.md)가 정한다. 요청 건(`case`) 상태는 [요청 건과 절차 진행](CLE-SOP-TURN-CASE.md#상태)이, 값 출처 태그 6종은 [값 출처와 검증](CLE-SOP-TURN-VALID.md#값-출처-태그)이 정한다. 이 문서는 그 이름을 이벤트 값으로 그대로 싣는다.
- 도구 호출 결과의 모양과 에러 분류(`errorClass`), 소유권 판정 기준은 [SOP 도구 실행기](CLE-SOP-TOOL.md)가 정한다.
- 「절차 추적」 탭 화면, 노드 meta 의 `turnDebug` 를 채우는 규칙, 턴 끝 저장의 순서는 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)가 정한다. 이 문서는 탭이 읽는 데이터를 정한다.
- SOP 골든셋은 [RAG 품질 평가](../CLE-KB/CLE-KB-EVAL.md)의 골든셋과 다르다. 지식 저장소 골든셋은 질의와 정답 청크의 쌍으로 검색 품질을 잰다. SOP 골든셋은 여러 턴 대본과 기대 경로로 절차 처리를 잰다.
- 원형은 agent-demo 의 `AGE-TRACE` · `AGE-GOLDEN` · `AGE-GAP` 과 결정 문서 `AGE-ADR-015` · `AGE-ADR-021` · `AGE-ADR-027` · `AGE-ADR-028` · `AGE-ADR-035` 다.

## 구성

```mermaid
flowchart LR
  subgraph RUN[SOP 노드 턴 처리]
    STAGE[runner 단계 경계] --> BUF[추적 이벤트 버퍼]
    CALL[LLM 호출] --> TDB[turnDebug 버퍼]
    CALL --> ULOG[(llm_usage_log)]
  end
  BUF -->|턴 끝 체크포인트와 같은 트랜잭션| TBL[(sop_trace_event)]
  TDB -->|같은 트랜잭션| TD[노드 meta turnDebug]
  TBL -->|커밋 뒤| WS[내부 WebSocket execution.sop_trace]
  WS --> TAB[절차 추적 탭]
  TBL --> API[절차 추적 조회 API]
  API --> TAB
  TBL --> MET[지표 리포트]
  ULOG --> MET
  subgraph CI[CI SOP 골든셋]
    SCN[대본] --> H[재생 하네스]
    REC[기록한 LLM 응답] --> H
    H --> JUDGE[판정]
  end
```

runner 는 단계 경계에서 생긴 이벤트를 버퍼에 모은다. 턴이 끝나면 그 턴의 이벤트를 `sop_trace_event` 테이블에 한 번에 쌓는다. 커밋한 뒤에 같은 묶음을 내부 WebSocket 으로 보낸다. 「절차 추적」 탭은 처음 열 때 조회 API 로 지난 이벤트를 읽고 그 뒤로 오는 WebSocket 이벤트를 이어 붙인다.

LLM 요청 · 응답 본문은 이벤트에 넣지 않고 노드 meta 의 `turnDebug` 에 남긴다. 토큰과 비용은 호출마다 `llm_usage_log` 에 쌓인다. 지표 리포트는 추적 이벤트와 `llm_usage_log` 를 함께 읽는다. SOP 골든셋 하네스는 같은 runner 를 기록 재생 LLM 과 픽스처 도구로 돌리고 운영과 같은 이벤트로 판정한다.

## 절차 추적

### 원칙

1. **턴 끝에 한 번 저장한다.** 턴 중간에는 저장하지도 발행하지도 않는다. 저장은 재개 체크포인트나 마지막 노드 출력과 같은 트랜잭션에서 한다. 턴이 끝나는 방식마다의 규칙은 [저장 시점](CLE-SOP-EVAL-TRACE.md#저장-시점)이 정한다. [SOP 턴 처리](CLE-SOP-TURN.md)는 이 규칙을 따른다.
2. **끊긴 턴의 추적은 남지 않는다.** 「끊긴 턴」은 크래시로 프로세스가 죽어 턴이 끝나지 못한 경우만 가리킨다. 재처리는 그 턴을 처음부터 다시 돌고 이벤트도 새로 만든다. 실행 중지 · 실행 시간 한도 · 안전 종료로 실행이 먼저 종결된 턴도 끝 저장이 반영되지 않아 추적이 남지 않는다. 두 경우 모두 `turnDebug` 는 없고 도구 호출 기록과 LLM 사용량은 남는다. 턴을 어떻게 끝내는지는 [시간 한도와 취소](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#시간-한도와-취소)가 정한다.
3. **이벤트에는 id 만 담는다.** 절차 · 개념 · 도구 계약 · 문서는 id 로 가리킨다. 정의 본문과 LLM 프롬프트 · 응답 본문은 담지 않는다. 예외는 디버깅에 필요한 그 시점의 값이다. 고객 메시지, 받은 값, 도구 인자, 고객에게 보낸 응답이 여기에 든다. 값은 모두 [행 크기 상한](CLE-SOP-EVAL-TRACE-STORE.md#행-크기-상한) 안에서 싣는다.
4. **모든 이벤트에 요청 건과 승인 버전을 단다.** 대화 도중 절차집 버전이 바뀌어도 이벤트마다 어느 버전으로 판단했는지 남는다.
5. **형식은 한 벌이다.** 저장 행, WebSocket 페이로드, 조회 API 응답, SOP 골든셋 판정 입력이 같은 형식을 쓴다.

### 이벤트 종류

이벤트 종류는 23가지다. 종류별 필드는 [추적 이벤트](CLE-SOP-EVAL-TRACE.md#이벤트-종류와-필드)가 정한다.

| 묶음 | 종류 |
| --- | --- |
| 턴 | `turn_start` · `reply` · `turn_end` |
| 판단 | `version` · `concept` · `candidates` · `declined` · `choice` · `transition` |
| 값 | `knowledge` · `acquire` · `validation` |
| 실행 | `automation` · `confirm` · `lock` · `tool_call` |
| LLM | `llm` |
| 요청 건과 종료 | `case` · `handoff` · `limit` · `error` · `unmatched` · `node_end` |

### 저장과 전달

- **저장**: 추적 이벤트의 정본은 append-only 테이블 `sop_trace_event` 다. 실행을 지우면 함께 지워진다. 따로 보존 기간을 두지 않는다.
- **전달**: 저장이 커밋되면 그 턴의 묶음을 실행 채널 `execution:{executionId}` 에 `execution.sop_trace` 이벤트로 보낸다. 이 이벤트는 내부 WebSocket 전용이고 실행 이벤트 순번(`seq`)을 받지 않는다. 외부 표면인 SSE 와 EIA 알림 웹훅으로는 보내지 않는다. 웹채팅 위젯이 SSE 를 받기 때문이다. 외부 매핑 표와 `seq` 규칙의 정본은 [WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md#7-외부-표면-매핑-external-interaction-api)이다.
- **조회**: `GET /api/executions/:executionId/sop-trace` 가 이벤트를 id 순서로 돌려준다. 페이지는 [HTTP API 규약 §8.2](../CLE-API/CLE-API-CONV-RESP.md#82-cursor-방식-대량-노드-실행-목록-등)의 커서 방식이다. `afterId` 는 페이지 커서가 아니라 빠진 이벤트를 채울 때 시작점을 정하는 필터다. 탭은 WebSocket 을 다시 구독하거나 실행 스냅샷을 받으면 마지막으로 받은 id 를 `afterId` 로 준다. 다음 페이지는 그때도 `cursor` 로 넘기고 둘이 함께 오면 `cursor` 를 따른다([근거](CLE-SOP-EVAL-TRACE.md#조회-api-는-커서-페이지와-afterid-를-함께-둔다)). query 와 실패 코드는 [절차 추적 「조회 API」](CLE-SOP-EVAL-TRACE.md#조회-api)에 있다. 권한은 실행 상세 조회와 같다.
- **가림과 상한**: 저장하기 전에 자격 증명을 가리고 행 크기 상한을 건다([행 크기 상한](CLE-SOP-EVAL-TRACE-STORE.md#행-크기-상한)). 발행과 조회 응답에는 노드 실행 출력과 같은 자격 증명 마스킹을 한 번 더 적용한다. 범위와 관문은 [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)이 정한다.
- **LLM 호출 기록**: 요청 · 응답 본문은 기존 [LLM 호출 기록](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#llm-호출-기록-metaturndebug) 형식으로 노드 meta 의 `turnDebug` 에 남는다. `llm` 이벤트에는 그 위치(`turnIndex` 와 `callIndex`)와 요약만 싣는다.

### 받지 못한 발화

턴이 끝날 때 고객 메시지를 받은 개념이나 절차가 없으면 `unmatched` 이벤트를 남긴다. 종류는 둘이다.

- `concept`: 개념 분류가 「해당 없음」이고 이 메시지를 이어받은 요청 건도 없다.
- `procedure`: 개념은 정해졌지만 맞는 절차가 없어 되물었다.

선택지나 확인 카드에 답한 메시지는 세지 않는다. 이때의 「해당 없음」은 고객의 답이기 때문이다. 분류가 에러로 끝난 메시지도 세지 않는다. 메시지 원문은 따로 복사하지 않고 같은 턴의 `turn_start` 를 가리킨다. 이 기록을 개념 공백과 절차 공백으로 묶어 보여 주는 보강함은 2단계다([범위 밖](CLE-SOP.md#범위-밖)).

## SOP 골든셋

SOP 골든셋은 agent-demo 가 쓰던 대본 56개와 clemvion runner 로 그 대본을 실제 모델로 돌려 기록한 LLM 응답이다. 대본은 clemvion 저장소 `codebase/backend/eval/sop/` 로 옮긴다. 대본 · 기록 · 픽스처는 가상 고객 데이터라 커밋한다.

- **형식**: agent-demo 대본의 구조를 그대로 쓰고 키 이름만 clemvion 용어로 바꾼다. 픽스처 절차집은 agent-demo 정의의 절차 · 개념 id 를 그대로 쓴다. 대본의 기대가 그 id 로 절차와 개념을 가리킨다.
- **변환**: clemvion 규칙과 다른 시나리오는 대본을 바꾸고 변환 표시와 사유를 남긴다. 대화 안에서 승인받던 시나리오는 `approval_required` 처리 넘김으로 끝나게 바꾼다. 변환한 시나리오도 56개에 든다. `agent` · `choi` 대본은 바꾸지 않고 픽스처 역할로 돌린다([픽스처 역할](CLE-SOP-EVAL-GOLDEN.md#픽스처-역할)).
- **기록**: agent-demo 기록은 옮기지 않는다. clemvion 의 판단 프롬프트와 LLM 요청이 agent-demo 와 달라 호출 키가 맞지 않는다. 56개 모두 clemvion runner 를 실제 모델로 돌려 처음 기록한다([기록은 clemvion runner 로 처음 만든다](CLE-SOP-EVAL-GOLDEN.md#기록은-clemvion-runner-로-처음-만든다)).
- **CI 재생**: backend 단위 테스트가 56개 전부를 기록 재생으로 돌린다. DB 와 네트워크를 쓰지 않는다. 추적 이벤트는 저장하지 않고 `runTurn` 이 돌려준 묶음으로 판정한다. 한 시나리오라도 실패하면 테스트가 실패한다. 이것이 0단계 완료 기준이다. 첫 기록이 들어오기 전에는 대기 표시가 있을 때만 재생을 건너뛰고 0단계 완료는 첫 기록 뒤에 판정한다([첫 기록 전](CLE-SOP-EVAL-GOLDEN.md#첫-기록-전)).
- **판정**: 경로 일치, 절차 준수, 값 정확도(값과 출처), 요청 건 상태 · 선택지 · 처리 넘김 사유, 응답 검사를 본다.
- **재기록**: 판단 프롬프트나 LLM 요청 형식이 바뀌면 실제 모델로 다시 기록한다. 대상 시나리오가 모두 판정을 통과할 때만 기록 파일을 쓴다.

파일 구성, 변환 표, 기록 키, 재생 · 판정 규칙, 명령은 [SOP 골든셋](CLE-SOP-EVAL-GOLDEN.md)에 있다.

## 실제 모델 평가

1단계 기준인 「템플릿 시나리오의 실제 모델 통과율 95% 이상」을 재는 방법이다.

- **대상**: 1단계 Cafe24 쇼핑몰 CS 표준 절차집 템플릿(`cafe24-cs-standard`)으로 도는 시나리오 묶음(템플릿 시나리오)이다. 템플릿은 Cafe24 바인딩과 HMAC 고객 식별을 쓴다. 템플릿을 만들 때 SOP 골든셋과 같은 형식으로 시나리오도 함께 쓴다.
- **실행**: 운영자가 명령으로 직접 돌리거나 예약해서 돌린다. CI 게이트가 아니다.
- **반복**: 시나리오마다 정한 횟수(기본 3회)를 돈다. 통과율은 통과한 실행 수를 전체 실행 수(시나리오 수 × 반복 수)로 나눈 값이다.
- **도구**: SOP 골든셋과 같이 실행기 호출 형식 자리에서 픽스처로 바꾼다. 실제 쇼핑몰은 부르지 않는다. 템플릿의 Cafe24 바인딩(출처 대조 · 클레임 상태 확인 · 배열 · 객체 입력)은 템플릿 승인 검증 테스트와 실행기 테스트로 확인한다.
- **리포트**: 판단용 · 응답 작성용 모델, 프롬프트 버전, 지표 버전, 반복 수, 시나리오별 통과 수와 실패 내역, 응답 검사 위반, SOP 골든셋 지표, 턴 지연을 싣는다. 통과율이 기준보다 낮으면 리포트를 실패로 표시한다.

## 제품 지표

운영 중인 SOP 노드의 품질을 추적 이벤트와 [LLM 사용량](../CLE-AI/CLE-AI-USAGE.md#llm-사용량-엔티티)으로 계산한다. 공통 규칙은 다음과 같다.

- **대화**는 한 실행 안에서 SOP 노드 하나가 첫 턴을 시작해 출력 포트로 나갈 때까지다. 이벤트의 `sessionId` 로 묶는다. 끝난 대화는 `node_end` 이벤트가 있는 대화다. `error` 포트로 끝난 대화도 끝난 대화다.
- **기간**은 시작 시각을 넣고 끝 시각을 빼는 구간이다. 턴은 그 턴 `turn_start` 의 `at` 으로 기간에 넣는다. `turn_start` 가 없는 턴(고객이 대화를 끝낸 턴)은 `node_end` 의 `at` 으로 넣는다. 기간에 든 턴의 이벤트는 각자의 `at` 과 상관없이 모두 센다. 기간에 든 턴이 하나라도 있는 대화가 그 기간의 대화다.
- 절차집을 주면 턴 시각을 정한 이벤트(`turn_start` 나 `node_end`)의 절차집이 그 절차집인 턴만 센다.
- 끊긴 턴과 종결된 실행에서 저장이 반영되지 않은 턴은 추적이 없어 지표에 들어가지 않는다. 실행 중지 · 실행 시간 한도 · 안전 종료로 끝난 대화는 `node_end` 가 없으므로 끝난 대화로 세지 않는다.
- dry-run 실행([재실행 — dry-run](../CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md))은 뺀다. 추적 이벤트 행에는 실행이 dry-run 인지 담기지 않으므로 실행의 `dry_run` 값으로 가린다.
- **상태 변경 호출**은 계약 종류(`effect`)가 `read` 가 아닌 `tool_call` 이다.
- 분모가 0 인 비율은 값을 비운다(`null`).
- 행 크기 상한 때문에 지운 필드는 [지운 필드 읽기](CLE-SOP-EVAL-TRACE-STORE.md#지운-필드-읽기)대로 읽는다.
- 리포트에는 지표 정의의 버전을 함께 싣는다.

| 지표 | 계산 |
| --- | --- |
| 절차 준수율 | 위반 쪽으로 센다. 같은 턴 · 같은 요청 건에 `confirm`(`confirmed`)이 없는 상태 변경 호출 수 ÷ 상태 변경 호출 수다. 목표는 0 이고 0 이 아니면 경보 조건이다 |
| 자동 완결률 | `completed` 포트로 끝난 대화 수 ÷ 끝난 대화 수 |
| 사유별 처리 넘김 비율 | 처리 넘김 사유마다 `handoff` 포트로 끝난 대화 수 ÷ 끝난 대화 수 |
| 범위 밖 비율 | `unmatched`(`concept`)가 남은 턴 수 ÷ 고객 메시지로 시작한 턴 수 |
| 도구 호출 실패율 | 도구 계약 · operation 마다 `ok` 가 거짓인 호출 수 ÷ 호출 수. `errorClass` 별로 나눠 싣고 `errorClass` 가 없는 실패는 `unknown` 으로 묶는다 |
| 도구 호출 지연 | 도구 계약 · operation 마다 `durationMs` 의 p95. p95 는 값을 오름차순으로 놓았을 때 ⌈0.95 × 개수⌉ 번째 값이다. dry-run 에서 모의 응답으로 대신한 호출과 기록을 되돌려 받은 호출(`replayed`)은 뺀다 |
| AI 작성 값 비율 | `tool_call` 인자 가운데 출처가 `llm-composed` 인 인자 수 ÷ 인자 수 |
| 대화당 비용 | 기간의 대화마다 그 대화의 이벤트에 나온 노드 실행 id 로 `llm_usage_log.cost_usd` 를 더한 값의 평균. 기간 밖 턴과 끊긴 턴의 LLM 호출도 같은 노드 실행 id 면 들어간다. 비용이 비어 있는 행 수와 LLM 호출 수(사용량 행 수)를 함께 싣는다 |

1단계 완료 기준 가운데 0건이어야 하는 세 가지는 이벤트로 이렇게 센다.

| 1단계 기준 | 위반으로 세는 것 | 위반 종류 |
| --- | --- | --- |
| 확인 없이 실행된 상태 변경 | 같은 턴 · 같은 요청 건에 `confirm`(`confirmed`)이 없는 상태 변경 `tool_call` | `unconfirmed_state_change` |
| 소유권 확인 없이 호출된 소유자 도구 | `owner.required` 와 `ok` 가 참인데 `owner.result` 가 `matched` 가 아닌 `tool_call` | `unchecked_owner_call` |
| 서명 검증을 거치지 않은 principal | `turn_start` 의 `principal` 이 있는데 `identity.verified` 가 참이 아니거나 `principal` 이 `identity.userId` 와 다른 경우 | `unverified_principal` |

상태를 바꾸는 action 은 절차 정의가 `auto` 여도 확인을 거친다([자동화 수준](CLE-SOP-TURN-HITL.md#자동화-수준-5단계)). 그래서 이 판정에는 자동화 수준 예외가 없다.

위반은 턴 끝 저장이 커밋된 뒤 그 묶음을 발행하기 전에 error 등급 서버 로그로 남긴다. 커밋되지 않은 묶음으로는 남기지 않는다. 로그에는 위반 종류, 실행 id, 노드 실행 id, 이벤트 id 만 싣는다. 고객 식별값, principal 값, 도구 인자 값은 싣지 않는다. 알림 규칙과 통계 화면이 없는 1단계에서는 이 로그로 위반을 바로 찾는다. 리포트도 같은 판정으로 세 가지 위반 수와 위반 목록(위반 종류와 실행 · 노드 실행 · 이벤트 id, 최대 200건)을 싣는다. 200건을 넘으면 목록이 잘렸다고 표시한다.

판정에 쓸 필드가 행 크기 상한 때문에 지워졌으면 「미판정」으로 따로 남긴다([지운 필드 읽기](CLE-SOP-EVAL-TRACE-STORE.md#지운-필드-읽기), 아직 구현 전). 미판정이 있는 기간은 0건 기준을 채운 것으로 보지 않는다.

지표는 리포트 명령 `pnpm --filter backend run report:sop-metrics` 로 계산한다. 범위는 워크스페이스 · 기간 · 절차집으로 정한다. 인자는 `--workspace-id` · `--from` · `--to` 와 선택 인자 `--book-id` 다. 날짜만 주면 UTC 자정으로 읽고 시각에는 시간대를 붙인다. 결과는 JSON 으로 표준 출력에 쓴다. 지표를 통계 화면과 알림 규칙에 올리는 일은 2단계다([범위 밖](CLE-SOP.md#범위-밖)). 그때 [통계](../CLE-OBS/CLE-OBS-STATS.md)와 [알림 규칙](../CLE-OBS/CLE-OBS-NOTIFY-RULES.md)은 이 문서의 정의를 그대로 쓴다.

## 턴 지연 측정

0단계에 SOP 턴 하나가 얼마나 걸리는지 잰다. 판단 · 값 채우기 · 응답 작성이 한 턴 안에서 LLM 을 여러 번 부르기 때문이다.

- **재는 값**: 턴 전체(`turn_end.timings.totalMs`), 단계별 소요 시간(`timings.stages`), LLM 연산별 `llm.durationMs`, 턴당 LLM 호출 수다.
- **재는 방법**: 실제 모델 평가와 같은 명령으로 SOP 골든셋을 실제 모델로 돌린다. 모델은 베타에 쓸 판단용 · 응답 작성용 설정이다. 도구 지연은 픽스처로 잴 수 없으므로 실행기의 [0단계 주문 조회 확인](CLE-SOP-TOOL.md#0단계-완료-확인)에서 실행기 결과의 `durationMs` 로 따로 잰다.
- **리포트**: 각 값의 p50 · p95 를 낸다. LLM 은 연산과 모델별로 나눈다. 재생한 호출(`replayed`)은 뺀다.

이 결과는 응답 작성 단계를 스트리밍할지 검토하는 근거다. 턴이 길면 탭에도 늦게 나타나므로 같은 결과로 그 영향도 본다. 그 검토와 결정은 [SOP 턴 처리](CLE-SOP-TURN.md)가 맡는다.

## 미결 사항

- 에디터 수동 실행과 단일 노드 실행을 지표에서 뺄지. 지금 리포트는 dry-run 만 빼고 둘 다 센다.
- 턴 안의 진행을 탭에 보여 줄지. 추적은 턴 끝에만 저장되므로 긴 턴 동안 탭에 새 이벤트가 오지 않는다. 저장하지 않는 진행 신호를 따로 둘지는 0단계 턴 지연 측정 결과를 보고 정한다.

## 요구사항

- REQ-SOPEVAL-001 WHEN SOP 노드가 턴을 처리하면 THE SYSTEM SHALL runner 단계 경계에서 추적 이벤트를 만들어 턴이 끝날 때까지 모으고 모든 이벤트에 실행 · 노드 실행 · 대화 · 턴 번호 · 요청 건 · 절차집 승인 버전을 단다
- REQ-SOPEVAL-002 WHEN 턴이 끝나 입력 대기에 들어가거나 노드가 출력 포트로 나가면 THE SYSTEM SHALL 그 턴의 추적 이벤트를 재개 체크포인트나 마지막 노드 출력의 저장과 같은 트랜잭션으로 `sop_trace_event` 에 한 번에 저장한다
- REQ-SOPEVAL-003 WHILE 턴이 진행 중인 동안 THE SYSTEM SHALL 추적 이벤트를 저장하지도 발행하지도 않는다
- REQ-SOPEVAL-004 WHEN 크래시로 프로세스가 죽어 턴이 끝나지 못하면 THE SYSTEM SHALL 그 턴의 추적 이벤트를 저장하지 않고 재처리한 턴이 새로 만든 이벤트만 남긴다
- REQ-SOPEVAL-005 WHEN 추적 이벤트 저장이 커밋되면 THE SYSTEM SHALL 그 턴의 묶음을 실행 채널의 `execution.sop_trace` 이벤트로 내부 WebSocket 에 발행하고 실행 이벤트 순번(`seq`)을 배정하지 않는다
- REQ-SOPEVAL-006 WHEN 실행 이벤트를 SSE 나 EIA 알림 웹훅으로 내보내면 THE SYSTEM SHALL `execution.sop_trace` 를 내보내지 않는다
- REQ-SOPEVAL-007 WHEN 추적 이벤트가 절차 · 개념 · 도구 계약 · 문서를 가리키면 THE SYSTEM SHALL id 만 담고 정의 본문과 LLM 프롬프트 · 응답 본문을 담지 않는다
- REQ-SOPEVAL-008 WHEN 값을 받거나 거부하면 THE SYSTEM SHALL 그 시점의 값과 출처를 `acquire` 이벤트에 싣는다
- REQ-SOPEVAL-009 WHEN LLM 호출이 끝나면 THE SYSTEM SHALL 요청 · 응답 본문을 노드 meta 의 `turnDebug` 에 기존 LLM 호출 기록 형식으로 남기고 `llm` 이벤트에는 그 위치 · 연산 · 프롬프트 버전 · 모델 · 사용량 · 소요 시간을 싣는다
- REQ-SOPEVAL-010 WHEN 도구 실행기 호출이 끝나면 THE SYSTEM SHALL `tool_call` 이벤트에 도구 계약 · operation · 계약 종류(`effect`) · 인자의 값과 출처 · 성공 여부 · 에러 분류와 실행기 코드 · 시도 번호 · 소요 시간 · 소유권 판정 · 외부 호출 기록을 싣는다
- REQ-SOPEVAL-011 WHEN 턴이 끝날 때 고객 메시지를 받은 개념이나 절차가 없으면 THE SYSTEM SHALL `unmatched` 이벤트를 남기고 선택지 · 확인 카드에 답한 메시지와 분류가 에러로 끝난 메시지는 남기지 않는다
- REQ-SOPEVAL-012 WHEN 턴이 끝나면 THE SYSTEM SHALL `turn_end` 이벤트에 턴 전체 소요 시간과 단계별 소요 시간, LLM · 도구 소요 시간의 합을 싣는다
- REQ-SOPEVAL-013 WHEN 사용자가 실행의 절차 추적을 조회하면 THE SYSTEM SHALL 실행 상세 조회와 같은 권한을 확인하고 이벤트를 id 순서의 커서 페이지로 돌려주며 `afterId` 를 받으면 그보다 큰 id 부터 돌려준다
- REQ-SOPEVAL-014 WHEN 추적 이벤트를 발행하거나 조회 응답에 실으면 THE SYSTEM SHALL 노드 실행 출력과 같은 자격 증명 마스킹을 적용한다
- REQ-SOPEVAL-015 WHEN 실행이 지워지면 THE SYSTEM SHALL 그 실행의 추적 이벤트를 함께 지운다
- REQ-SOPEVAL-016 WHEN CI 가 backend 단위 테스트를 돌리면 THE SYSTEM SHALL SOP 골든셋 56개 시나리오를 기록한 LLM 응답으로 재생하고 한 시나리오라도 판정에 실패하면 테스트를 실패시킨다
- REQ-SOPEVAL-017 WHEN 재생 중 판단 연산의 기록이 없으면 THE SYSTEM SHALL 그 시나리오를 실패로 판정하고 연산 이름과 프롬프트 버전을 실패 메시지에 싣는다
- REQ-SOPEVAL-018 WHEN 재생 중 응답 작성 연산의 기록이 없으면 THE SYSTEM SHALL 자리표시 응답을 쓰고 그 일만으로 시나리오를 실패시키지 않는다
- REQ-SOPEVAL-019 WHEN SOP 골든셋 시나리오의 턴을 판정하면 THE SYSTEM SHALL 기대를 적지 않은 턴에서도 확인 결정 없이 실행된 상태 변경 호출을 실패로 판정한다
- REQ-SOPEVAL-020 WHEN SOP 골든셋의 기대 값을 비교하면 THE SYSTEM SHALL 값과 출처 태그를 함께 맞춰 본다
- REQ-SOPEVAL-021 WHEN agent-demo 시나리오를 clemvion 규칙에 맞게 바꾸면 THE SYSTEM SHALL 시나리오에 변환 표시와 사유를 남기고 평가 리포트에 변환한 시나리오 수를 따로 싣는다
- REQ-SOPEVAL-022 WHEN 실제 모델로 SOP 골든셋을 다시 기록하면 THE SYSTEM SHALL 대상 시나리오가 모두 판정과 응답 검사를 통과할 때만 기록 파일을 쓰고 프로바이더 · 모델 · 생성 설정 · 프롬프트 버전과 해시를 머리에 남긴다
- REQ-SOPEVAL-023 WHEN SOP 골든셋 평가나 실제 모델 평가 리포트를 만들면 THE SYSTEM SHALL 지표 정의의 버전을 함께 싣는다
- REQ-SOPEVAL-024 WHEN 운영자가 실제 모델 평가를 실행하면 THE SYSTEM SHALL 템플릿 시나리오를 정한 횟수만큼 반복하고 통과율 · 실패 내역 · 응답 검사 위반을 모델과 프롬프트 버전과 함께 리포트한다
- REQ-SOPEVAL-025 WHEN 실제 모델 평가의 통과율이 정한 기준보다 낮으면 THE SYSTEM SHALL 리포트를 실패로 표시하고 0 이 아닌 종료 코드로 끝낸다
- REQ-SOPEVAL-026 WHEN 운영자가 지표 리포트를 요청하면 THE SYSTEM SHALL 워크스페이스 · 기간 · 절차집 범위에서 dry-run 실행을 빼고 이 문서의 정의대로 제품 지표를 계산한다
- REQ-SOPEVAL-027 WHEN 확인 없는 상태 변경, 소유권 판정 없이 성공한 소유자 도구 호출, 서명 검증을 거치지 않은 principal 가운데 하나가 기록되면 THE SYSTEM SHALL 위반 종류와 실행 · 노드 실행 · 이벤트 id 를 담은 error 등급 서버 로그를 남긴다
- REQ-SOPEVAL-028 WHEN 0단계 턴 지연을 측정하면 THE SYSTEM SHALL 실제 모델로 SOP 골든셋을 돌려 턴 전체 · 단계별 · LLM 연산별 소요 시간의 p50 · p95 를 리포트하고 재생한 호출은 뺀다
- REQ-SOPEVAL-029 WHEN 추적 이벤트를 저장 행으로 바꾸면 THE SYSTEM SHALL `data` 의 자격 증명을 먼저 가린 다음 문자열 2,000자 · 배열 50개 · `data` 16 KiB 상한으로 줄이고 줄인 자리를 `data.truncated[]` 에 적는다
- REQ-SOPEVAL-030 WHEN 위반 로그나 지표 리포트가 읽을 필드가 `data` 크기 상한 때문에 지워졌으면 THE SYSTEM SHALL 남은 필드로 답이 정해지지 않는 위반 판정을 미판정으로 남기고 지워진 필드를 쓰는 지표의 분자와 분모에서 그 이벤트를 빼며 미판정 수와 뺀 수를 리포트에 싣는다

## 하위 문서

- [SOP 추적과 평가 — 추적 이벤트](CLE-SOP-EVAL-TRACE.md): 공통 필드, 이벤트 종류와 필드, id 만 담는 규칙과 예외, 저장 시점, `sop_trace_event` 테이블, `execution.sop_trace` 페이로드, 조회 API. REQ-SOPEVAL-001 부터 015 까지를 맡는다. 그 하위 문서 [저장 규칙](CLE-SOP-EVAL-TRACE-STORE.md)이 행 크기 상한과 지운 필드 읽기(REQ-SOPEVAL-029 · 030)를 맡는다.
- [SOP 추적과 평가 — 골든셋](CLE-SOP-EVAL-GOLDEN.md): 파일 구성, 대본 형식과 변환 표, 기록 형식과 키, 재생 · 판정 규칙, CI · 재기록 · 실제 모델 평가 명령. REQ-SOPEVAL-016 부터 025 까지를 맡는다.
- 제품 지표, 위반 로그, 턴 지연(REQ-SOPEVAL-026 부터 028 까지)은 이 문서 본문이 맡는다.

## 구현 위치

절차 추적과 골든셋의 구현 위치는 하위 문서 [추적 이벤트](CLE-SOP-EVAL-TRACE.md#구현-위치)와 [골든셋](CLE-SOP-EVAL-GOLDEN.md#구현-위치)에 있다. 이 문서 본문이 맡는 제품 지표와 위반 로그는 다음에 있다.

- `codebase/backend/src/modules/sop/metrics/sop-violations.ts` 1단계 위반 판정(`findSopStage1Violations`). 골든셋의 절차 준수율 판정도 확인 없는 상태 변경을 이 파일의 `findSopUnconfirmedStateChanges` 로 센다
- `codebase/backend/src/modules/sop/metrics/sop-violation-log.ts` 위반 로그(`logSopTraceViolations`)
- `codebase/backend/src/modules/sop/metrics/sop-trace-turns.ts` 추적 이벤트를 턴별로 나누기. 위반 로그와 지표 계산이 함께 쓴다
- `codebase/backend/src/modules/sop/metrics/sop-product-metrics.ts` 지표 계산(`SopProductMetricsAccumulator`)과 지표 정의 버전(`SOP_PRODUCT_METRICS_VERSION`)
- `codebase/backend/src/modules/sop/metrics/sop-metrics-report.ts` 리포트 조회(대화 고르기, dry-run 빼기, 사용량 합산)
- `codebase/backend/src/modules/sop/metrics/sop-metrics-args.ts` · `codebase/backend/src/scripts/report-sop-metrics.ts` 리포트 명령 `report:sop-metrics`
- `codebase/backend/src/modules/sop/metrics/index.ts` 판정 · 지표 계산 · 리포트를 `sop/` 밖에서 가져오는 진입점. 위반 로그는 Nest 로거를 써서 이 진입점에 넣지 않고 실행 엔진이 직접 가져온다
- `codebase/backend/src/modules/execution-engine/ai-turn-orchestrator.service.ts` `emitSopTrace`(턴 끝 저장이 커밋된 뒤 발행 전에 위반 로그를 남긴다)

실제 모델 평가와 턴 지연 측정(REQ-SOPEVAL-024 · 025 · 028)은 명령 `eval:sop --live` 가 맡는다. 구현 위치는 [골든셋](CLE-SOP-EVAL-GOLDEN.md#구현-위치)에 있다.

## Rationale

### 추적 이벤트를 별도 테이블에 쌓는다

결정일: 2026-12-03

추적 이벤트의 정본은 append-only 테이블 `sop_trace_event` 다. LLM 요청 · 응답 본문만 노드 meta 의 `turnDebug` 에 둔다.

- 한 대화는 기본 한도가 30턴이고 턴마다 이벤트가 수십 개 생긴다. 노드 meta 에 두면 턴마다 커지는 JSONB 를 통째로 다시 쓴다.
- 지표와 2단계 보강함은 여러 실행을 가로질러 종류 · 기간으로 센다. 테이블이면 인덱스로 읽고 JSONB 를 훑지 않는다.
- 탭과 재구독 복구는 마지막으로 받은 이벤트 뒤부터 이어 읽는다. 테이블의 순번 `id` 가 그 기준이 된다.
- [노드 실행 순서 로그](../CLE-EXEC/CLE-EXEC-DATA-MODEL.md#노드-실행-순서-로그)가 실행에 딸린 append-only 테이블의 선례다.

기각한 대안은 셋이다. 노드 meta 에 모두 담는 방식은 위의 크기 · 집계 · 이어 읽기 문제로 버렸다. WebSocket 이벤트로만 보내는 방식은 저장되지 않아 탭을 다시 열거나 지표를 계산할 수 없다. `llm_usage_log` 를 넓히는 방식은 LLM 호출이 아닌 이벤트가 대부분이라 맞지 않는다.

### 추적 이벤트는 외부 표면으로 보내지 않는다

결정일: 2026-12-03

외부 SSE 는 내부 실행 이벤트를 거의 그대로 옮기고 웹채팅 위젯이 그 SSE 를 받는다. 추적에는 절차 id, 판단 근거, 도구 인자, 소유권 판정이 들어 있어 고객 화면에 나가면 안 된다. 외부 서비스가 추적을 받아야 할 쓰임도 아직 없다.

기각한 대안은 외부 fanout 에서 필드를 걸러 보내는 방식이다. 이벤트 필드가 늘 때마다 허용 목록을 맞춰야 하고 하나라도 빠뜨리면 고객 화면으로 샌다.

### 실제 모델 평가는 CI 게이트가 아니다

결정일: 2026-12-03

실제 모델은 결과가 매번 조금씩 다르고 호출마다 비용과 모델 키가 든다. CI 는 결정적인 기록 재생으로 회귀를 막는다. 실제 모델 평가는 모델이나 프롬프트를 바꿀 때와 예약한 주기에 돈다.

기각한 대안은 CI 에서 실제 모델을 돌리는 방식이다. 모델 쪽 흔들림으로 머지가 막히고 모델 키를 CI 에 넣어야 한다.

### 1단계 지표는 리포트 명령과 위반 로그로만 낸다

결정일: 2026-12-03

[통계](../CLE-OBS/CLE-OBS-STATS.md)는 자기 테이블 없이 기존 테이블을 집계하는 구조다. SOP 지표를 화면에 올리려면 화면 · API · 알림 규칙 종류가 함께 늘어난다. 1단계 기준 세 가지는 0건이어야 하므로 화면보다 즉시 남는 로그가 먼저다. 지표 정의를 이 문서에 고정해 두면 2단계 화면도 같은 정의로 계산한다.

기각한 대안은 1단계에 통계 화면 카드와 알림 규칙 종류를 함께 넣는 방식이다. 베타 범위가 커지고 지표 정의가 굳기 전에 화면이 먼저 생긴다.

### 지표 기간은 턴 시각으로 고른다

결정일: 2026-12-17

리포트 기간에는 턴을 넣는다. 턴 시각은 `turn_start` 의 `at` 이고 그 이벤트가 없는 턴은 `node_end` 의 `at` 이다. 기간에 든 턴의 이벤트는 모두 센다.

- 한 턴의 이벤트는 턴 끝에 한 번 저장되지만 `at` 은 이벤트가 생긴 시각이다. 이벤트 시각으로 고르면 기간 경계에 걸친 턴에서 확인은 기간 밖에, 상태 변경은 기간 안에 들어가 확인 없는 상태 변경으로 잘못 센다.
- 고객이 대화를 끝낸 턴은 runner 를 부르지 않아 `turn_start` 없이 `node_end` 만 남는다. 그 턴도 끝난 대화로 세야 하므로 `node_end` 시각을 쓴다.
- 비용은 대화 단위로 더한다. `llm_usage_log` 에는 턴 번호가 없어 턴으로 가를 수 없다.
- dry-run 은 실행의 `dry_run` 값으로 가린다. 그 값은 실행 동안 바뀌지 않고 추적 이벤트는 실행을 가리키므로 이벤트 행에 열을 더하지 않는다.

기각한 대안은 둘이다. 이벤트마다 `at` 으로 고르는 방식은 위의 경계 문제로 버렸다. 대화의 첫 턴 시각 하나로 대화 전체를 넣는 방식은 기간 밖 턴까지 턴 지표에 섞이므로 버렸다.

### 위반 로그는 커밋 뒤에 id 만 남긴다

결정일: 2026-12-17

- 커밋되지 않은 묶음은 되돌려질 수 있다. 그 묶음으로 로그를 남기면 저장되지 않은 이벤트를 가리키는 위반이 생긴다.
- 서버 로그에는 실행 상세 조회의 권한 검사가 걸리지 않는다. 이벤트 id 만 있으면 추적 탭과 조회 API 로 내용을 볼 수 있으므로 고객 식별값과 인자 값은 싣지 않는다.
- 리포트의 위반 목록은 200건으로 끊는다. 0건이 목표인 기준이라 200건이면 원인을 찾기에 충분하고 출력이 커지지 않는다.

기각한 대안은 이벤트를 만드는 자리에서 바로 로그를 남기는 방식이다. 커밋이 실패한 턴의 위반까지 남는다.

### 템플릿 평가는 실제 Cafe24 를 부르지 않는다

결정일: 2026-12-04

템플릿이 Cafe24 바인딩을 쓰게 됐어도 실제 모델 평가에서 실제 쇼핑몰을 부르지 않는다는 결정은 그대로다. Cafe24 템플릿 시나리오도 도구 자리에 고정 응답 픽스처를 쓴다. 그 픽스처 도구는 실행기의 판정 차례를 복제한다([템플릿 픽스처 도구는 실행기 판정 차례를 복제한다](CLE-SOP-EVAL-GOLDEN.md#템플릿-픽스처-도구는-실행기-판정-차례를-복제한다)). 템플릿의 Cafe24 바인딩은 템플릿 승인 검증 테스트와 실행기 테스트로 확인한다([실제 모델 평가](#실제-모델-평가)).

- 실제 Cafe24 호출은 1단계 작업에서 첫 쇼핑몰을 연결할 때 확인한다. 서명한 회원 ID 와 주문 `member_id` 의 일치, 요청 접수 뒤의 클레임 상태가 그 대상이다([남은 결정](CLE-SOP.md#남은-결정)).
- 0단계 완료 기준은 HTTP 바인딩으로 둔다. [단계 표](CLE-SOP.md#단계와-범위)에서 Cafe24 소유자 확인 · 쓰기 계약과 회원 ID 출처는 1단계 내용이다. 0단계는 가짜 HTTP 쇼핑몰 서버와 실제 실행 층으로 실행기를 확인한다([0단계 완료 확인](CLE-SOP-TOOL.md#0단계-완료-확인)).

기각한 대안은 템플릿 시나리오에서 실제 Cafe24 쇼핑몰을 부르는 방식이다. 모델 판단의 실패와 바인딩 · 쇼핑몰 쪽 실패가 한 통과율에 섞인다. SOP 골든셋이 도구를 픽스처로 바꾼 까닭과 같다([도구는 실행기 호출 형식 자리에서 픽스처로 바꾼다](CLE-SOP-EVAL-GOLDEN.md#도구는-실행기-호출-형식-자리에서-픽스처로-바꾼다)).

### 골든셋 기록은 clemvion runner 로 처음 만든다

결정일: 2026-12-11

「판단 프롬프트와 LLM 입력 형식을 agent-demo 와 바이트 단위로 같게 둘지」 미결을 닫았다. 같게 두지 않고 56개를 처음부터 기록한다. 근거와 기각한 대안은 [기록은 clemvion runner 로 처음 만든다](CLE-SOP-EVAL-GOLDEN.md#기록은-clemvion-runner-로-처음-만든다)에 있다.

### agent · choi 대본은 픽스처 역할로 돌린다

결정일: 2026-12-12

1단계 운영 principal 에는 `customer` 역할 하나만 붙는다. 그래서 상담원 역할로 흐르는 `agent` 대본 3개와 역할로 막히는 `choi` 대본 1개가 기대와 갈렸다. 사용자가 대본 기대를 그대로 두기로 정했다(CLE-T-FFACXK). 재생에서만 픽스처 역할을 주고 역할로 막힌 절차는 판정이 넘김 결과에서 읽는다. 근거와 기각한 대안은 [역할은 픽스처 도구가 실행기 자리에서 준다](CLE-SOP-EVAL-GOLDEN.md#역할은-픽스처-도구가-실행기-자리에서-준다)와 [역할로 막힌 절차는 넘김 결과로 판정한다](CLE-SOP-EVAL-GOLDEN.md#역할로-막힌-절차는-넘김-결과로-판정한다)에 있다.
