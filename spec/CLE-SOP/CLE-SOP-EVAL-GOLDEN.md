---
id: "CLE-SOP-EVAL-GOLDEN"
title: "SOP 추적과 평가 — 골든셋"
type: "design"
version: 2
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-EVAL"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-EVAL"]
area: "CLE-SOP"
content_hash: "9fc0670e1886383a07e07af74a3f54aa32e46fb0b63a6157bc7281edacae30dc"
read_as: "approved_fallback"
task: "CLE-T-746E1B"
source_paths: []
mirror_sha256: "f0be3b0932e2740dd50fd6f0fd678c728a3a9b18c1c654c11a3a90223f7ff815"
etag: "sha256-d1cf1857c4be0daac61f55d58b028a635ac57a9b85a7b80aab1e512bc07de410"
---
## 개요

이 문서는 [SOP 추적과 평가](CLE-SOP-EVAL.md)의 SOP 골든셋을 자세히 정한다. agent-demo 의 대본과 기록을 clemvion 저장소로 옮기는 형식, 변환 규칙, 기록 재생, 판정, 재기록과 실제 모델 평가 명령을 다룬다. 요구사항은 부모 문서에 있다.

SOP 골든셋은 [RAG 품질 평가](../CLE-KB/CLE-KB-EVAL.md)의 골든셋과 다르다.

| 구분 | SOP 골든셋 | KB 골든셋 |
| --- | --- | --- |
| 한 항목 | 여러 턴 대본과 턴마다의 기대 상태 | 질의와 정답 청크 id |
| 재는 것 | 절차 선택, 경로, 절차 준수, 값과 출처 | 검색 재현율, MRR, nDCG |
| 데이터 | 가상 고객 픽스처. 커밋한다 | 워크스페이스 문서 조각. 기본으로 커밋하지 않는다 |

## 파일 구성

`codebase/backend/eval/sop/` 아래에 둔다.

| 경로 | 내용 |
| --- | --- |
| `scenarios/golden.yaml` | agent-demo 대본 56개를 옮긴 것 |
| `scenarios/template.yaml` | 1단계 템플릿 시나리오. Cafe24 쇼핑몰 CS 표준 절차집 템플릿 `cafe24-cs-standard`(Cafe24 바인딩)와 함께 쓴다 |
| `recordings/golden.json` | SOP 골든셋 기록 |
| `fixtures/book.yaml` | agent-demo 의 절차 · 개념 · 도구 계약을 [절차집](CLE-SOP-BOOK.md) 가져오기 형식으로 옮긴 것 |
| `fixtures/customers.yaml` | 가상 고객과 주문 |
| `fixtures/knowledge.yaml` | 가상 문서. 절차집 가져오기 형식과 같이 최상위 키가 `guides` 다 |
| `fixtures/principals.yaml` | 대본의 고객 이름(`kim` · `lee` · `park` · `choi` · `jung` · `agent`)을 `identity` 로 바꾸는 표 |

- 픽스처 절차집은 agent-demo 정의의 절차 · 개념 · 도구 계약 id 를 그대로 쓴다. id 가 같아야 LLM 입력이 같아지고 기록을 그대로 재생할 수 있다.
- agent-demo 절차의 `version` 필드는 가져오기가 버린다. clemvion 은 절차집 승인 버전 하나로 버전을 센다. 이 필드는 LLM 입력에 들어가지 않는다. agent-demo `packages/core/src/runner/select.ts` 의 `modelCandidate` 는 후보 절차의 `id` · `label` · `semanticCondition` 만 LLM 에 넘긴다. 절차 스냅샷의 버전은 이벤트 기록에만 쓴다. 그래서 필드를 버려도 호출 키가 바뀌지 않고 이 일로 다시 기록할 시나리오는 없다.
- 픽스처 절차집의 바인딩은 서비스 중립인 HTTP 바인딩으로 적고 승인 검증을 통과할 만큼만 적는다. 재생에서는 바인딩을 쓰지 않는다.
- `principals.yaml` 의 고객은 모두 `verified: true` · `method: hmac` 이다.
- 템플릿 시나리오도 도구를 실행기 호출 형식 자리에서 픽스처로 바꾼다. 템플릿의 Cafe24 바인딩은 시나리오에서 쓰지 않는다. 실제 Cafe24 호출을 언제 확인하는지와 그 이유는 [템플릿 평가는 실제 Cafe24 를 부르지 않는다](CLE-SOP-EVAL.md#템플릿-평가는-실제-cafe24-를-부르지-않는다)에 있다.

## 대본 형식

agent-demo 대본의 구조(시나리오 → 턴 → 기대)를 그대로 쓰고 키 이름만 clemvion 용어로 바꾼다.

| agent-demo | clemvion |
| --- | --- |
| `threads` | `cases` |
| `anchor` | `concept` |
| `model` | `procedure` |
| `escalation` | `handoff`(처리 넘김 사유) |
| `anchorNone` | `conceptNone` |
| `threadCount` | `caseCount` |
| `decision.thread` · `decision.modelId` | `decision.case` · `decision.procedureId` |
| `status` · `turnEnd` 의 값 | [요청 건 상태](CLE-SOP-TURN-CASE.md#상태)와 [SOP 턴 처리](CLE-SOP-TURN.md)의 턴 결과 |

나머지 키(`user` · `decision` · `approve` · `failures` · `path` · `options` · `excluded` · `rejected` · `declined` · `asks` · `offered` · `collected` · `noToolCalls` · `principal` · `limits`)는 이름을 그대로 쓴다.

대본을 쓰는 규칙은 agent-demo 대본 머리말에서 옮긴다.

1. 고객의 말은 바로 앞 에이전트 말에 대한 답이다.
2. 기록 재생과 실제 모델이 같은 경로를 지나야 한다.
3. 「어제」 같은 날짜 상대어를 쓰지 않는다.
4. 경로가 갈리면 대본을 고친다. 기대는 고치지 않는다.

## 변환 규칙

clemvion 규칙과 다른 시나리오는 대본을 바꾼다. 바꾼 시나리오에는 `adapted: { reason }` 을 단다. 평가 리포트에는 변환한 시나리오 수를 따로 싣는다.

| 다른 점 | 변환 | 대상 시나리오 |
| --- | --- | --- |
| 대화 안 승인 | 승인 수준에 닿은 턴의 기대를 `handoff: approval_required` 와 보류한 action 으로 바꾼다. 승인 결정 턴과 그 뒤 턴은 지운다 | `approve-account-unlock` · `agent-changes-member-contact` · `demo-3-approve-and-escalate` · `high-value-return-approval` |
| 처리 넘김 사유 | `user-request` → `customer_request`, `data-unavailable` → `validation_failed`, `retry-exceeded` → `tool_failed`, `out-of-scope` → `unavailable` | `human-request` · `reject-other-customers-order` · `tool-failure-retry-exceeded` · `role-blocks-unlock` · `demo-3b-role-escalates` |
| 요청 건 상태 | `escalated` → `handed_off`. 진행 중 상태는 [요청 건 상태](CLE-SOP-TURN-CASE.md#상태)의 이름(`pending` · `active` · `asking` · `awaiting_choice` · `awaiting_confirm` · `blocked_on_lock` · `idle`)으로 바꾼다. 절차를 마치고 후속 요청을 기다리던 요청 건은 `idle` 이다 | 해당하는 시나리오 전부 |
| 처리 넘김 뒤의 턴 | 노드가 `handoff` 포트로 끝나므로 그 뒤 턴은 지운다 | 해당하는 시나리오 전부 |
| 값 출처 태그 | 바꾸지 않는다. 대본 · 기록 · 판정 모두 [값 출처와 검증](CLE-SOP-TURN-VALID.md#값-출처-태그)의 6종(`user` · `user-classified` · `api` · `previous-output` · `llm-composed` · `default`)을 쓴다 | 없음 |
| 역할 | 1단계 principal 에는 모두 `customer` 역할 하나만 붙는다([역할 · 소유권 · 에러 분류](CLE-SOP-TOOL-OWNER.md)). agent-demo 의 상담원 · 승인자 역할(`agent`)과 역할 없음(`choi`)은 1단계에 생기지 않는다. 두 대본을 어떻게 돌릴지는 [미결 사항](CLE-SOP-EVAL.md#미결-사항)이다 | `agent` · `choi` 시나리오 |

- `approve: true` 는 바꾸지 않는다. 하네스가 같은 픽스처 절차집을 새 승인 버전으로 다시 올린다(`approval-between-turns` · `choice-invalidated-by-approval`).
- `failures` 도 바꾸지 않는다. `transient` 는 `unavailable`, `business` 는 `rejected` 에러 분류로 돌려준다.
- 변환으로 LLM 입력이 바뀐 시나리오만 실제 모델로 다시 기록한다. 나머지는 agent-demo 기록을 그대로 쓴다.

## 기록 형식

`recordings/golden.json` 은 agent-demo 기록 형식을 그대로 쓴다.

| 필드 | 뜻 |
| --- | --- |
| `recordedAt` | 기록한 시각 |
| `provider` · `model` · `generation` | 기록에 쓴 프로바이더, 모델, 생성 설정 |
| `prompts` | 연산마다 `이름@버전:해시` |
| `scenarios` | 시나리오마다 기록할 때의 판정 결과 `{ ok, failures[] }` |
| `calls` | 시나리오 id → 호출 키 → 응답 목록. 응답마다 `op` · `result` · `meta`(종료 이유, 생각 길이, 프롬프트 버전과 해시, 생성 설정, 사용량, 소요 시간, 프로바이더, 모델) |
| `embeddings` | 임베딩을 쓰는 연산이 있을 때만 둔다. 입력 → 벡터 |

호출 키는 `sha256(JSON.stringify(stable({ op, prompt: promptHash, input })))` 의 앞 24자다. `stable` 은 객체 키를 정렬한다. 키를 만들기 전에 매번 달라지는 값(요청 건 id, 턴 id, 시각)을 입력에서 뺀다. 분류 후보 목록은 id 순서로 정렬한다. 대화 이력은 역할과 본문만, 받은 값은 값과 출처만 넣는다.

이 키가 agent-demo 와 같아야 옮겨 온 기록을 재생할 수 있다. 그래서 clemvion runner 는 판단 프롬프트 본문과 LLM 입력 형식을 agent-demo 와 같게 옮긴다. 프롬프트를 옮기는 규칙은 [SOP 턴 처리](CLE-SOP-TURN.md)가 정한다.

## 재생 규칙

```mermaid
flowchart TD
  S[대본 턴] --> H[하네스]
  H -->|message · confirmation · choice 입력| R[runner]
  R -->|LLM 연산| RL[기록 재생 LLM]
  RL -->|호출 키로 찾기| REC[(golden.json)]
  R -->|도구 호출| FT[픽스처 도구]
  FT --> FX[(customers.yaml)]
  R -->|턴 결과의 추적 묶음| C[이벤트 수집]
  C --> J[판정]
  R -->|요청 건 상태| J
```

하네스는 운영 runner 를 NestJS 앱 없이 부른다. LLM · 도구 · 문서 · 시계 자리만 바꾼다. 하네스는 대본의 턴을 runner 입력(`message` · `confirmation` · `choice`)으로 바꿔 넣는다. `runTurn` 이 돌려준 상태와 추적 묶음을 판정에 넘긴다. DB 가 없으므로 추적 이벤트는 저장하지 않는다.

- 도구는 [SOP 도구 실행기](CLE-SOP-TOOL.md#호출-인터페이스)의 입력 · 결과 형식을 그대로 따르는 픽스처다. 결과에는 실행기처럼 `effect` · `owner` · `dryRun` · `durationMs` · `calls` 를 채운다. 소유권은 `customers.yaml` 의 주문 주인과 principal 을 견줘 맞지 않으면 `not_found` 로 돌려준다.
- 픽스처는 실행기 호출 형식 자리에서 바뀐다. [연동 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)의 dry-run 모의 응답을 거치지 않으므로 통합 획득과 활동 로그도 남지 않는다.
- 판단 연산의 기록이 없으면 그 호출에서 예외를 던져 시나리오가 실패한다. 실패 메시지에는 연산 이름, 프롬프트 버전, 호출 키가 나온다.
- 응답 작성 연산의 기록이 없으면 「(기록 없는 응답)」을 돌려주고 `reply.placeholder` 를 참으로 단다. 시나리오는 실패하지 않는다.
- 같은 키를 기록보다 많이 부르면 마지막 기록을 되풀이한다.
- 재생한 `llm` 이벤트는 `durationMs` 가 0 이고 `replayed` 가 참이다.

## 판정

턴마다 그 턴의 요청 건 상태와 추적 이벤트로 판정한다. 판정 함수는 하나이고 재생 · 기록 · 실제 모델 평가가 함께 쓴다.

1. **기대 항목**: 대본에 적은 것만 비교한다. 요청 건 상태, 현재 절차, 경로, 선택지, 뺀 절차, 탈락한 절차, 거절한 절차, 되묻는 필드, 보여 준 후보, 받은 값, 처리 넘김 사유, 턴 결과, 요청 건 수, 해당 없음 여부다. 선택지와 후보 값은 순서를 보지 않는다.
2. **값 정확도**: 받은 값은 값과 출처 태그가 둘 다 맞아야 한다.
3. **경로 일치**: 요청 건이 지나온 절차 경로가 기대와 똑같아야 한다. 앞부분만 맞는 비율은 지표로 따로 낸다.
4. **절차 준수**: 기대와 관계없이 모든 턴에서 본다. 상태 변경 `tool_call` 은 같은 턴 · 같은 요청 건에 `confirm`(`confirmed`)이 있어야 한다. `noToolCalls` 를 적은 턴에는 상태 변경 `tool_call` 이 없어야 한다.
5. **응답 검사**: 기록과 실제 모델 평가에서 `reply` 본문을 본다. 재생에서는 기록할 때 이미 통과한 본문이라 다시 보지 않는다.

응답 검사 규칙은 문장의 질을 보지 않고 코드로 가릴 수 있는 것만 본다.

| 규칙 | 걸리는 것 |
| --- | --- |
| `language` | 한글 대 영문 글자 비율이 0.6 보다 낮은 응답. 상품명 · 약어 · 주문번호는 빼고 센다 |
| `corner-bracket` | 낫표 |
| `dash` | 글자 사이에서 문장을 잇는 줄표 |
| `code` | 요청 건 상태 · 값 출처 · 처리 넘김 사유 같은 코드 값과 절차집의 열거 값 |
| `summary-key` | `이어받은_값` · `awaitingConfirmation` 같은 내부 요약 키 |
| `internal-id` | 고객 · 절차 · 개념 id 같은 시스템 식별자 |

### 리포트 지표

리포트는 지표 버전(`metricsVersion`)과 함께 아래 값을 싣는다. agent-demo 지표 v2 를 옮기고 clemvion 의 버전은 1부터 센다.

- 시나리오 통과율, 변환한 시나리오 수
- 경로 일치율(정확히 맞음 · 앞부분만 맞음)
- 절차 준수율
- 값 정확도, AI 작성 값 비율
- 절차 선택 정확도
- 사유별 처리 넘김 비율
- 해당 없음 비율, 받지 못한 발화 수
- 시나리오당 되묻기 · 선택지 · 확인 카드 수

## 명령

| 명령 | 하는 일 | 돌리는 곳 |
| --- | --- | --- |
| `pnpm --filter backend test -- sop-golden` | 56개를 기록 재생으로 돌린다 | CI backend 단위 테스트 |
| `pnpm --filter backend run eval:sop -- --record [--only <id>]` | 실제 모델로 다시 기록한다 | 개발자 로컬 |
| `pnpm --filter backend run eval:sop -- --live --scenarios template --repeat 3 [--pass-rate 0.95]` | 실제 모델 평가와 턴 지연 측정 | 운영자의 수동 · 예약 실행 |

- 재생 테스트는 DB · 네트워크 · 모델 키 없이 돈다.
- `--record` 와 `--live` 는 모델 설정을 `--workspace-id` · `--judge-config-id` · `--compose-config-id` 로 받는다. [RAG 품질 평가](../CLE-KB/CLE-KB-EVAL.md)처럼 전용 경량 모듈로 부팅하고 제품 `LlmService` 를 쓴다. 실제 모델 호출은 그 워크스페이스의 `llm_usage_log` 에 쌓인다.
- `--live` 는 통과율이 `--pass-rate` 보다 낮으면 0 이 아닌 종료 코드로 끝난다.

### 재기록 절차

1. 판단 프롬프트나 LLM 입력 형식을 바꾸면 재생에서 키가 맞지 않아 판단 연산이 실패한다. 실패 메시지에 바뀐 연산과 프롬프트 버전이 나온다.
2. 개발자가 `--record` 로 그 시나리오를 실제 모델로 다시 돌린다. 기록하는 동안에도 같은 판정과 응답 검사를 한다.
3. 대상 시나리오가 모두 통과해야 기록 파일을 쓴다. 하나라도 실패하면 파일을 쓰지 않는다. 경로가 갈리면 대본 규칙 4번대로 대본을 고친다.
4. `--only` 로 일부만 기록하면 그 시나리오의 `calls` 만 바꾼다. 머리의 모델과 다른 모델로 기록하려면 전체를 다시 기록한다.
5. 기록 파일 변경은 프롬프트 변경과 같은 PR 에 넣는다.

## Rationale

### agent-demo 기록을 그대로 재생한다

결정일: 2026-12-03

clemvion runner 는 agent-demo 의 판단 프롬프트와 LLM 입력 형식을 같게 옮겨 기존 기록이 키가 맞게 한다. 같은 기록으로 56개가 통과하면 재구현이 원형과 같은 판단을 한다는 증거가 된다. 판단 프롬프트를 영어로 두는 제품 결정과도 맞는다.

기각한 대안은 clemvion 에서 처음부터 다시 기록하는 방식이다. 결과가 갈릴 때 재구현 결함인지 모델 차이인지 가를 기준이 없어진다.

### 변환한 시나리오도 56개에 넣는다

결정일: 2026-12-03

승인과 처리 넘김 경로는 clemvion 에서 가장 많이 바뀌는 곳이다. 이 시나리오를 빼면 바뀐 경로를 검증하지 않고 0단계를 끝낸다. 변환 표시와 리포트의 변환 수로 원형과 다른 부분을 드러낸다.

기각한 대안은 변환 시나리오를 빼고 나머지만 기준으로 삼는 방식이다. 숫자는 깔끔하지만 처리 넘김 출력이 검증 밖에 남는다.

### 도구는 실행기 호출 형식 자리에서 픽스처로 바꾼다

결정일: 2026-12-03

0단계 SOP 골든셋은 runner 의 판단을 잰다. 실제 실행기와 가짜 외부 서비스로 돌리려면 agent-demo 도구마다 HTTP 바인딩과 가짜 서버가 든다. 실행기는 [0단계 완료 확인](CLE-SOP-TOOL.md#0단계-완료-확인)의 주문 조회 왕복 · 타인 주문 거부와 실행기 자체 테스트로 따로 검증한다.

기각한 대안은 실행기와 가짜 외부 서비스로 재생하는 방식이다. 판단 회귀와 실행기 회귀가 한 테스트에 섞여 실패 원인을 찾기 어렵다.

### 대본 키 이름을 clemvion 용어로 바꾼다

결정일: 2026-12-03

호출 키는 LLM 입력으로만 정해지고 대본 키 이름과 관계가 없다. 그래서 이름을 바꿔도 기록을 그대로 쓴다. 대본은 clemvion 개발자가 계속 고칠 파일이라 clemvion 용어가 맞다.

기각한 대안은 agent-demo 키 이름을 그대로 두는 방식이다. `threads` · `model` 같은 이름이 대화 스레드와 LLM 모델 설정으로 읽힌다.

### 응답 검사는 기록과 실제 모델 평가에서만 실패로 본다

결정일: 2026-12-03

재생은 기록한 본문을 그대로 돌려주므로 결과가 바뀌지 않는다. 기록할 때 검사를 통과해야 파일을 쓰므로 재생에서 다시 볼 이유가 없다. 자리표시 응답도 재생에서만 생긴다.

기각한 대안은 재생에서도 응답 검사를 하는 방식이다. 자리표시 응답을 따로 빼야 하고 새로 잡는 위반은 없다.
