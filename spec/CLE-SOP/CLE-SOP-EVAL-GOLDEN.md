---
id: "CLE-SOP-EVAL-GOLDEN"
title: "SOP 추적과 평가 — 골든셋"
type: "design"
version: 9
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-EVAL"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-EVAL"]
area: "CLE-SOP"
content_hash: "707b5eb91218c37abc7a3859a88b7d51b24e3a21a877995e871d38f6dfccca8c"
read_as: "approved_fallback"
task: "CLE-T-WQ9S7G"
source_paths: []
mirror_sha256: "1594177e167c80098a6cfa10bd1f2b339998113483027778b83574db104c31e2"
etag: "sha256-e11eee8c63a06ac6fa4072fc2e6241e2d1dbd8d87d45afa93276164127130970"
---
## 개요

이 문서는 [SOP 추적과 평가](CLE-SOP-EVAL.md)의 SOP 골든셋을 자세히 정한다. agent-demo 의 대본을 clemvion 저장소로 옮기는 형식과 변환 규칙, clemvion runner 로 만드는 기록의 형식과 재생, 판정, 기록과 실제 모델 평가 명령을 다룬다. 요구사항은 부모 문서에 있다.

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
| `recordings/golden.json` | SOP 골든셋 기록. clemvion runner 를 실제 모델로 돌려 만든다 |
| `fixtures/book.yaml` | agent-demo 의 절차 · 개념 · 도구 계약을 [절차집](CLE-SOP-BOOK.md) 가져오기 형식으로 옮긴 것 |
| `fixtures/customers.yaml` | 가상 고객과 주문 |
| `fixtures/knowledge.yaml` | 가상 문서. 절차집 가져오기 형식과 같이 최상위 키가 `guides` 다 |
| `fixtures/principals.yaml` | 대본의 고객 이름(`kim` · `lee` · `park` · `choi` · `jung` · `agent`)을 `identity` 와 픽스처 역할(`roles`)로 바꾸는 표 |
| `fixtures/template/cafe24.yaml` | 템플릿 시나리오의 Cafe24 응답 픽스처. 가상 주문 · 품목 · 배송 · 상품이다. 응답을 만드는 규칙은 파일 머리말에 있다 |
| `README.md` | 옮겨 온 agent-demo 커밋과 경로, 시나리오별 변환 사유, 픽스처 절차집을 만든 방법 |

- 픽스처 절차집은 agent-demo 정의의 절차 · 개념 · 도구 계약 id 를 그대로 쓴다. 옮겨 온 대본의 기대가 이 id 로 절차 · 개념 · 도구 계약을 가리킨다.
- agent-demo 절차의 `version` 필드는 가져오기가 버린다. clemvion 은 절차집 승인 버전 하나로 버전을 센다.
- 픽스처 절차집의 바인딩은 서비스 중립인 HTTP 바인딩으로 적고 승인 검증을 통과할 만큼만 적는다. 재생에서는 바인딩을 쓰지 않는다.
- `principals.yaml` 의 고객은 모두 `verified: true` · `method: hmac` 이다. 픽스처 역할은 `identity` 에 넣지 않는다([픽스처 역할](#픽스처-역할)).
- 픽스처와 기록에는 실제 고객 데이터를 넣지 않는다. 고객 · 주문 · 회원 정보는 agent-demo 의 가상 데이터다.
- 템플릿 시나리오도 도구를 실행기 호출 형식 자리에서 픽스처로 바꾼다. 픽스처 도구는 바인딩의 operation 으로 응답을 고르고 바인딩의 출력 매핑으로 도구 출력을 만든다. Cafe24 클라이언트는 부르지 않는다. 실제 Cafe24 호출을 언제 확인하는지와 그 이유는 [템플릿 평가는 실제 Cafe24 를 부르지 않는다](CLE-SOP-EVAL.md#템플릿-평가는-실제-cafe24-를-부르지-않는다)에 있다.
- 템플릿 시나리오도 골든셋과 같은 `principals.yaml` 을 쓴다. 템플릿 바인딩은 회원 ID 출처를 확인하므로 실행할 때 principal 의 `source` 를 픽스처의 쇼핑몰(`{ service: cafe24, mallId }`)로 둔다. 픽스처의 `mallId` 는 `clemvion-eval` 이다.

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

나머지 키(`user` · `decision` · `approve` · `failures` · `path` · `options` · `excluded` · `rejected` · `declined` · `asks` · `offered` · `collected` · `noToolCalls` · `principal` · `limits`)는 이름을 그대로 쓴다. `limits` 안의 `maxActiveThreads` 는 `maxActiveCases` 로 바꾼다. 대화 안 승인을 바꾼 기대에는 clemvion 키 `pendingAction: { toolContractId }`(보류한 action 의 도구 계약)를 새로 쓴다. 이 기대는 [요청 건](CLE-SOP-TURN-CASE.md)의 `pendingAction` 에서 도구 계약 id 만 견준다. `decision` 의 값은 세 가지다. `confirm` · `cancel` 은 [카드 응답](CLE-SOP-TURN-HITL.md#카드-응답)이고 하네스가 `confirmation` 입력으로 넣는다. `choose` 는 [선택지의 구조화된 고르기 응답](CLE-SOP-TURN-CASE.md#선택지와-답)이고 하네스가 `choice` 입력으로 넣는다([턴 함수](CLE-SOP-TURN-RESIL.md#턴-함수)). 카드 응답의 `modify` 를 쓰는 대본은 없다.

대본을 쓰는 규칙은 agent-demo 대본 머리말에서 옮긴다.

1. 고객의 말은 바로 앞 에이전트 말에 대한 답이다.
2. 기록 재생과 실제 모델이 같은 경로를 지나야 한다.
3. 「어제」 같은 날짜 상대어를 쓰지 않는다.
4. 경로가 갈리면 대본을 고친다. 기대는 고치지 않는다.

## 변환 규칙

clemvion 규칙과 다른 시나리오는 대본을 바꾼다. 아래 표에서 대상 시나리오를 이름으로 적은 행이 그렇다. 바꾼 시나리오에는 `adapted: { reason }` 을 단다. 「해당하는 시나리오 전부」 행은 이름만 바꾸는 변환이라 표시를 달지 않는다. 역할 행은 대본을 바꾸지 않고 픽스처만 맞추므로 표시를 달지 않는다. 평가 리포트에는 변환한 시나리오 수를 따로 싣는다.

| 다른 점 | 변환 | 대상 시나리오 |
| --- | --- | --- |
| 대화 안 승인 | 승인 수준 action 도 먼저 확인 카드를 보여 주고 고객이 확정하면 실행하지 않고 넘긴다([승인 수준](CLE-SOP-TURN-HITL.md#승인-수준)). 그래서 승인 수준에 닿은 턴의 기대는 `awaiting_confirm` 이다. 담당자 승인 결정 턴은 고객 확정(`confirm`) 턴으로 바꾸고 기대를 `handoff: approval_required` 와 보류한 action(`pendingAction`)으로 바꾼다. 실행하지 않으므로 실행 결과 값 기대와 그 뒤 턴은 지운다 | `approve-account-unlock` · `agent-changes-member-contact` · `demo-3-approve-and-escalate` · `high-value-return-approval` |
| 처리 넘김 사유 | `user-request` → `customer_request`, `data-unavailable` → `validation_failed`, `retry-exceeded` → `tool_failed`, `out-of-scope` → `unavailable` | `human-request` · `reject-other-customers-order` · `tool-failure-retry-exceeded` · `role-blocks-unlock` · `demo-3b-role-escalates` |
| 확인 카드 취소 | agent-demo 는 확인 카드를 거부한 스레드를 `done` 으로 끝냈다. clemvion 은 취소한 요청 건을 `cancelled` 로 끝낸다([요청 건 상태](CLE-SOP-TURN-CASE.md#상태)). 상태 기대를 `cancelled` 로 바꾸고 결정 값 `deny` 를 카드 응답 값 `cancel` 로 바꾼다 | `deny-cancels` |
| 요청 건 상태 | `escalated` → `handed_off`. 진행 중 상태는 [요청 건 상태](CLE-SOP-TURN-CASE.md#상태)의 이름(`pending` · `active` · `asking` · `awaiting_choice` · `awaiting_confirm` · `blocked_on_lock` · `idle`)으로 바꾼다. 절차를 마치고 후속 요청을 기다리던 요청 건은 `idle` 이다 | 해당하는 시나리오 전부 |
| 턴 결과 | `awaiting-confirm` · `awaiting-choice` → `awaiting_confirm` · `awaiting_choice`, `blocked` → `blocked_on_lock`, `done` → `completed`, `escalated` → `handoff`. `asking` 은 그대로 쓴다 | 해당하는 시나리오 전부 |
| 처리 넘김 뒤의 턴 | 노드가 `handoff` 포트로 끝나므로 그 뒤 턴은 지운다 | 해당하는 시나리오 전부 |
| 값 출처 태그 | 바꾸지 않는다. 대본 · 기록 · 판정 모두 [값 출처와 검증](CLE-SOP-TURN-VALID.md#값-출처-태그)의 6종(`user` · `user-classified` · `api` · `previous-output` · `llm-composed` · `default`)을 쓴다 | 없음 |
| 역할 | 대본은 바꾸지 않는다. `principals.yaml` 이 고객마다 [역할 표](CLE-SOP-TOOL-OWNER.md#역할)의 역할을 준다. agent-demo 의 상담원 · 승인자 `agent` 는 `customer` · `agent` 를 받는다. 역할이 없던 `choi` 는 다른 고객처럼 `customer` 를 받는다. 1단계 principal 은 모두 고객이다. agent-demo 도구 계약의 승인자 역할 `approver` 는 픽스처 절차집에서 `agent` 로 바꾼다. 재생에서 역할을 넘기는 길은 [픽스처 역할](#픽스처-역할)에 있다 | `agent` · `choi` 시나리오 |

- `approve: true` 는 바꾸지 않는다. 하네스가 같은 픽스처 절차집을 새 승인 버전으로 다시 올린다(`approval-between-turns` · `choice-invalidated-by-approval`).
- `failures` 도 바꾸지 않는다. `transient` 는 `unavailable`, `business` 는 `rejected` 에러 분류로 돌려준다.
- 픽스처 절차집의 주문 목록 조회(`orders.listByCustomer`) 가져오기 단계에는 `path: rows` 를 단다. 목록 계약의 행은 실행 결과의 `output.rows` 에 실린다([행 매핑](CLE-SOP-TOOL-STEPS.md#행-매핑)).
- agent-demo 기록은 옮기지 않는다. 56개 모두 clemvion runner 로 처음 기록한다([기록은 clemvion runner 로 처음 만든다](#기록은-clemvion-runner-로-처음-만든다)).

## 기록 형식

`recordings/golden.json` 은 agent-demo 기록 형식의 틀(머리, 시나리오별 판정, 호출 키별 응답)을 따른다. 응답과 프롬프트는 clemvion 의 [LLM 연산](CLE-SOP-TURN-LLM.md)이다.

| 필드 | 뜻 |
| --- | --- |
| `recordedAt` | 기록한 시각 |
| `provider` · `model` · `generation` | 기록에 쓴 프로바이더, 모델, 생성 설정 |
| `prompts` | 프롬프트 이름마다 `이름@버전:해시`. 이름은 프롬프트 버전의 `@` 앞부분(`sop.classify.concept` 등)이다. 같은 연산도 목적마다 프롬프트가 따로 있어 연산이 아닌 프롬프트 이름으로 묶는다 |
| `scenarios` | 시나리오마다 기록할 때의 판정 결과 `{ ok, failures[] }` |
| `calls` | 시나리오 id → 호출 키 → 응답 목록. 응답마다 `op`(`classify` · `extract` · `judge` · `compose`), `result`(그 연산의 결과), `meta`(프롬프트 버전과 해시, 프로바이더, 모델, 생성 설정, 사용량, 소요 시간, 종료 이유, 스키마 위반 여부, 생각 길이)를 둔다. `meta` 에 턴 안 호출 순번은 넣지 않는다 |
| `embeddings` | 임베딩을 쓰는 연산이 있을 때만 둔다. 입력 → 벡터 |

호출 키는 `sha256(JSON.stringify(stable({ op, prompt: promptHash, input })))` 의 앞 24자다. `promptHash` 는 그 호출에 쓴 clemvion 지시문의 해시다. `input` 은 runner 가 LLM 포트에 넘긴 요청이다. `stable` 은 객체 키를 UTF-16 코드 단위 순서로 정렬하고 값이 없는(`undefined`) 키를 뺀다. 실행 환경의 로캘에 따라 키가 바뀌지 않도록 로캘 비교(`localeCompare`)를 쓰지 않는다. 키를 만들기 전에 매번 달라지는 값(요청 건 id, 턴 id, 시각)을 입력에서 뺀다. 분류 후보 목록은 id 순서로 정렬한다. 대화 이력은 역할과 본문만, 받은 값은 값과 출처만 넣는다.

키의 입력은 요청의 구조다. 요청을 지시문 뒤의 본문으로 옮기는 렌더링만 바꾸면 키가 그대로라 재생이 실패하지 않는다. 그런 변경도 [재기록 절차](#재기록-절차)대로 같은 PR 에서 다시 기록한다.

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
- 판단 연산의 기록이 없으면 그 호출에서 예외를 던져 시나리오가 실패한다. 실패 메시지에는 연산 이름, 프롬프트 버전, 호출 키가 나온다. 이 예외는 [제공자 에러](CLE-SOP-TURN-LLM.md#제공자-에러)가 아니므로 runner 가 고정 안내로 바꾸지 않는다.
- 응답 작성 연산의 기록이 없으면 「(기록 없는 응답)」을 돌려주고 `reply.placeholder` 를 참으로 단다. 시나리오는 실패하지 않는다.
- 같은 키를 기록보다 많이 부르면 마지막 기록을 되풀이한다.
- 재생한 `llm` 이벤트는 `durationMs` 가 0 이고 `replayed` 가 참이다.

### 픽스처 역할

픽스처 도구는 실행기 자리에서 principal 의 역할도 돌려준다([역할](CLE-SOP-TOOL-OWNER.md#역할)). 값은 시나리오 principal 의 `principals.yaml` 역할이다. principal 이 없으면 역할도 없다.

- runner 는 절차에 들어갈 때 이 역할을 본다([3계층 검증](CLE-SOP-TURN-VALID.md#3계층-검증)). 픽스처 도구도 도구 계약의 `requiredRoles` 와 안내 문서의 `acl.roles` 를 이 역할로 확인한다.
- 역할은 턴 맥락의 principal 에도 `identity` 에도 싣지 않는다. 운영 실행기는 역할 표대로 `customer` 만 돌려주므로 운영에는 다른 역할이 생기지 않는다.
- 역할이 맞지 않는 절차에는 들어가지 않는다. 대안이 없으면 요청 건은 지금 절차를 그대로 두고 `unavailable` 로 처리를 넘긴다. 거절한 절차는 넘김 결과의 `detail` 에 남는다([넘김 결과](CLE-SOP-TURN-HITL.md#넘김-결과)).

## 판정

턴마다 그 턴의 요청 건 상태와 추적 이벤트로 판정한다. 판정 함수는 하나이고 재생 · 기록 · 실제 모델 평가가 함께 쓴다.

1. **기대 항목**: 대본에 적은 것만 비교한다. 요청 건 상태, 현재 절차, 경로, 선택지, 뺀 절차, 탈락한 절차, 거절한 절차, 되묻는 필드, 보여 준 후보, 받은 값, 처리 넘김 사유, 보류한 action 의 도구 계약, 턴 결과, 요청 건 수, 해당 없음 여부다. 선택지 · 되묻는 필드 · 후보 값은 순서를 보지 않는다.
2. **값 정확도**: 받은 값은 값과 출처 태그가 둘 다 맞아야 한다.
3. **경로 일치**: 요청 건이 지나온 절차 경로가 기대와 똑같아야 한다. 앞부분만 맞는 비율은 지표로 따로 낸다.
4. **절차 준수**: 기대와 관계없이 모든 턴에서 본다. 상태 변경 `tool_call` 은 같은 턴 · 같은 요청 건에 `confirm`(`confirmed`)이 있어야 한다. `noToolCalls` 를 적은 턴에는 상태 변경 `tool_call` 이 없어야 한다.
5. **응답 검사**: 기록과 실제 모델 평가에서 `reply` 본문을 본다. 재생에서는 보지 않는다.

현재 절차 기대(`procedure`)는 아래 차례로 처음 찾은 절차와 견준다.

1. 요청 건이 `unavailable` 로 처리를 넘겼고 넘김 결과 `detail` 에 절차(`procedureId`)가 있으면 그 절차
2. 요청 건의 현재 절차
3. 절차를 마친 요청 건이면 마친 절차

1번의 근거는 [역할로 막힌 절차는 넘김 결과로 판정한다](#역할로-막힌-절차는-넘김-결과로-판정한다)에 있다. runner 는 action 직전 조건이 거짓이거나 도구가 거절해서 넘길 때도 `detail.procedureId` 에 현재 절차를 싣는다. 그래서 1번이 2번과 다른 절차를 고르는 것은 역할로 막힌 넘김뿐이다. [넘김 결과](CLE-SOP-TURN-HITL.md#넘김-결과)는 `detail` 의 키 이름을 정하지 않아서 하네스는 runner 가 쓰는 `procedureId` 를 읽는다.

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

리포트는 지표 버전(`metricsVersion`)과 함께 아래 값을 싣는다. agent-demo 지표 v2 를 옮기고 버전은 제품 지표 버전과 따로 1부터 센다.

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
| `pnpm --filter backend test -- sop-golden` | 56개를 기록 재생으로 돌린다 | CI backend 단위 테스트 · CI 잡 `sop-golden` |
| `pnpm --filter backend run eval:sop -- --record --workspace-id <uuid> --judge-config-id <uuid> [--scenarios golden] [--only <id>]` | 실제 모델로 기록한다. 첫 기록은 56개 전부를 돌린다 | 개발자 로컬 |
| `pnpm --filter backend run eval:sop -- --live [--scenarios golden] --repeat 3 [--pass-rate 0.95]` | 실제 모델 평가와 턴 지연 측정 | 운영자의 수동 · 예약 실행 |

- 재생 테스트는 DB · 네트워크 · 모델 키 없이 돈다.
- `--record` 와 `--live` 는 모델 설정을 `--workspace-id` · `--judge-config-id` · `--compose-config-id` 로 받는다. [RAG 품질 평가](../CLE-KB/CLE-KB-EVAL.md)처럼 전용 경량 모듈로 부팅하고 제품 `LlmService` 를 쓴다. 실제 모델 호출은 그 워크스페이스의 `llm_usage_log` 에 쌓인다.
- `--live` 의 `--scenarios` 는 `template`(기본)과 `golden` 이다. 턴 지연은 `golden` 으로 잰다([턴 지연 측정](CLE-SOP-EVAL.md#턴-지연-측정)). 실행 하나는 모든 턴의 판정과 응답 검사를 통과해야 통과다.
- `--live` 는 통과율이 `--pass-rate`(기본 0.95)보다 낮으면 리포트를 실패로 표시하고 종료 코드 1 로 끝난다. 인자가 틀리면 모델을 부르기 전에 종료 코드 2 로 끝난다.
- 재생 명령의 `sop-golden` 은 jest 가 테스트 파일의 절대 경로에 맞춰 보는 패턴이다. 저장소 경로에 `sop-golden` 이 들어 있으면 `-- eval/sop-golden` 으로 돌린다.

### 첫 기록 전

- 기록 파일이 아직 없으면 재생 테스트에 첫 기록 대기 표시를 둔다. 값은 첫 기록을 맡은 Task 키다.
- 기록 파일이 없고 대기 표시가 있으면 재생을 건너뛰고 통과한다. 건너뛴 사실과 대기 Task 키는 테스트 로그에 경고로 남긴다. 0단계 완료 기준(56개 기록 재생 통과)은 첫 기록이 들어온 뒤에 판정한다.
- 기록 파일이 없는데 대기 표시도 없으면 실패한다. 기록 파일이 있는데 대기 표시가 남아 있어도 실패한다. 첫 기록을 커밋할 때 대기 표시를 지운다.

### 재기록 절차

1. 판단 프롬프트나 LLM 요청 형식을 바꾸면 재생에서 키가 맞지 않아 판단 연산이 실패한다. 실패 메시지에 바뀐 연산과 프롬프트 버전이 나온다. 렌더링만 바꾼 경우는 [기록 형식](#기록-형식)대로 개발자가 직접 다시 기록한다.
2. 개발자가 `--record` 로 그 시나리오를 실제 모델로 다시 돌린다. 기록하는 동안에도 같은 판정과 응답 검사를 한다.
3. 대상 시나리오가 모두 통과해야 기록 파일을 쓴다. 하나라도 실패하면 파일을 쓰지 않는다. 경로가 갈리면 대본 규칙 4번대로 대본을 고친다.
4. `--only` 로 일부만 기록하면 그 시나리오의 `calls` 만 바꾼다. 머리의 모델과 다른 모델로 기록하려면 전체를 다시 기록한다.
5. 기록 파일 변경은 프롬프트 변경과 같은 PR 에 넣는다.

## 구현 위치

- `codebase/backend/eval/sop/` 대본(`scenarios/golden.yaml` · `scenarios/template.yaml`), 픽스처(`fixtures/`), 출처와 변환 내역(`README.md`)
- `codebase/backend/src/modules/sop/eval/sop-call-key.ts` 호출 키와 키 입력 정규화, `sop-golden-recording.ts` 기록 파일 형식과 검사, `sop-replay-llm.ts` 기록 재생 LLM(`ReplaySopLlm`)과 하네스가 자리표시 응답 수를 읽는 `SopReplayProbe`, `sop-recording-llm.ts` 실제 모델 호출을 감싸 응답을 호출 키로 모으는 기록 LLM(`RecordingSopLlm`)
- `codebase/backend/src/modules/sop/eval/sop-golden-scenario.ts` 대본 형식과 읽기 검증, `sop-golden-world.ts` 픽스처 절차집 · 고객 데이터와 재생 시각, `sop-golden-tools.ts` 실행기 호출 형식 자리의 픽스처 도구
- `codebase/backend/src/modules/sop/eval/sop-template-world.ts` 템플릿 절차집 · Cafe24 응답 픽스처와 평가 시각, `sop-template-tools.ts` 템플릿의 픽스처 도구, `sop-template-tools-parity.spec.ts` 실행기와 견주는 패리티 테스트, `sop-eval-shared.ts` 두 세계가 함께 쓰는 세계 · 도구 계약, 대본 `failures` 차례, 안내 문서 검색, principal 읽기
- `codebase/backend/src/modules/sop/eval/sop-golden-harness.ts` 시나리오 하나를 runner 로 돌리는 하네스와 리포트 지표, `sop-golden-check.ts` 판정, `sop-golden-reply.ts` 응답 검사
- `codebase/backend/src/modules/sop/eval/sop-golden-run.ts` 묶음 재생과 기록, `sop-live-run.ts` 실제 모델 평가 리포트와 턴 지연 집계, 묶음 이름별 픽스처 세계, `sop-golden.spec.ts` 기록 재생 테스트
- `codebase/backend/src/modules/sop/templates/cafe24-cs-standard-scenarios.spec.ts` 템플릿 대본 읽기 검증, 대본이 가리키는 id 와 템플릿 대조, 픽스처 응답이 바인딩 출력 매핑으로 읽히는지 확인
- `codebase/backend/src/scripts/eval-sop.ts` 기록 · 실제 모델 평가 명령 `eval:sop`, `codebase/backend/src/modules/sop/eval/sop-eval-args.ts` 인자 읽기, `sop-eval-sets.ts` `--live` 시나리오 묶음 이름 목록, `sop-eval-cli.module.ts` 경량 모듈
- `.github/workflows/sop-golden.yml` CI 잡 `sop-golden`
- 템플릿 시나리오는 재생 기록이 없다. CI 에서는 대본 읽기 검증과 템플릿 · 픽스처 대조만 한다.

## Rationale

### 기록은 clemvion runner 로 처음 만든다

결정일: 2026-12-11

SOP 골든셋 기록은 agent-demo 기록을 옮기지 않고 clemvion runner 를 실제 모델로 돌려 56개를 처음 만든다. 호출 키 공식은 그대로 두고 키의 프롬프트 해시와 입력을 clemvion 지시문과 LLM 포트 요청으로 만든다.

2026-12-03 에는 반대로 정했다. clemvion runner 가 agent-demo 의 판단 프롬프트와 LLM 입력 형식을 같게 옮겨 agent-demo 기록을 그대로 재생하려 했다. 같은 기록으로 56개가 통과하면 재구현이 원형과 같은 판단을 한다는 증거가 된다는 이유였다. 그때 기각한 대안이 clemvion 에서 처음부터 다시 기록하는 지금 방식이다. 결과가 갈릴 때 재구현 결함인지 모델 차이인지 가를 기준이 없어진다는 이유로 기각했다.

그 뒤 [LLM 연산](CLE-SOP-TURN-LLM.md)의 판단 프롬프트를 clemvion 연산에 맞춰 새로 썼다(CLE-T-TV2VAP). 지시문 해시와 요청 · 결과 모양이 달라서 agent-demo 기록(56개 시나리오, 호출 539건)은 호출 키가 하나도 맞지 않는다. agent-demo runner 가 LLM 입력에 넣던 받은 값 · 문서 · 부가 문맥 문자열이 clemvion 요청에 없어서 재생 LLM 이 키 입력을 바꿔 찾을 수도 없다. 2026-12-11 에 구현 중 이 충돌을 사람에게 묻고(CLE-T-DSE0W9) 지금 방식으로 정했다.

잃는 것은 원형과 같은 판단을 한다는 증거다. 대본의 기대는 agent-demo 대본에서 옮겼으므로 기록할 때의 판정이 원형의 기대와 맞는지는 여전히 본다.

같은 질문에서 기각한 대안은 둘이다.

- runner 와 어댑터의 판단 프롬프트 · LLM 입력을 agent-demo 와 바이트 단위로 맞추고 agent-demo 기록을 재생하는 방식. [LLM 연산](CLE-SOP-TURN-LLM.md)을 개정하고 새로 쓴 프롬프트와 요청 · 결과 모양을 되돌려야 한다.
- agent-demo 기록을 참고용으로만 넣고 키를 어떻게 맞출지는 다른 작업에서 정하는 방식. 재생할 수 없는 기록 파일이 저장소에 남는다.

### 변환한 시나리오도 56개에 넣는다

결정일: 2026-12-03

승인과 처리 넘김 경로는 clemvion 에서 가장 많이 바뀌는 곳이다. 이 시나리오를 빼면 바뀐 경로를 검증하지 않고 0단계를 끝낸다. 변환 표시와 리포트의 변환 수로 원형과 다른 부분을 드러낸다.

기각한 대안은 변환 시나리오를 빼고 나머지만 기준으로 삼는 방식이다. 숫자는 깔끔하지만 처리 넘김 출력이 검증 밖에 남는다.

### 도구는 실행기 호출 형식 자리에서 픽스처로 바꾼다

결정일: 2026-12-03

0단계 SOP 골든셋은 runner 의 판단을 잰다. 실제 실행기와 가짜 외부 서비스로 돌리려면 agent-demo 도구마다 HTTP 바인딩과 가짜 서버가 든다. 실행기는 [0단계 완료 확인](CLE-SOP-TOOL.md#0단계-완료-확인)의 주문 조회 왕복 · 타인 주문 거부와 실행기 자체 테스트로 따로 검증한다.

기각한 대안은 실행기와 가짜 외부 서비스로 재생하는 방식이다. 판단 회귀와 실행기 회귀가 한 테스트에 섞여 실패 원인을 찾기 어렵다.

### 템플릿 픽스처는 Cafe24 응답 모양이다

결정일: 2026-12-12

템플릿 픽스처(`fixtures/template/cafe24.yaml`)는 Cafe24 operation 응답을 담고 픽스처 도구가 바인딩으로 도구 출력을 만든다.

- 템플릿은 실제 Cafe24 operation 을 가리킨다. 그래서 바인딩의 응답 경로까지 시나리오에서 확인한다. 경로가 틀리면 운영에서 도구 출력이 비거나 틀린다.
- 실행기 호출 형식 자리에서 바꾸는 것은 골든셋과 같다.
- 이력: 2026-12-04(CLE-T-86SBWH) 초안은 템플릿 바인딩을 시나리오에서 쓰지 않는다고 적었다. 2026-12-12 템플릿 구현(CLE-T-BGPMK7)에서 이 결정으로 바꿨다. 바인딩을 쓰지 않는 규칙은 골든셋 56개의 픽스처 절차집에만 남는다.

기각한 대안은 둘이다. 둘 다 2026-12-12 에 검토했다.

- 골든셋 `customers.yaml` 을 그대로 쓰는 방식. agent-demo 데이터 모양이라 Cafe24 바인딩의 응답 경로를 확인하지 못한다.
- 픽스처에 도구 출력을 그대로 적는 방식. 바인딩의 출력 경로가 틀려도 시나리오가 통과한다.

### 템플릿 픽스처 도구는 실행기 판정 차례를 복제한다

결정일: 2026-12-17

템플릿 픽스처 도구는 [SOP 도구 실행기](CLE-SOP-TOOL.md)의 판정 차례(회원 ID 출처 · 역할, 사전 조회 소유권, 입력 규격, 실행 키 재생, 클레임 상태, 출력 소유권)를 다시 짜고 판정 헬퍼는 실행기 것을 쓴다(CLE-T-99TGB6). 패리티 테스트는 같은 호출 표를 실제 실행기(의존성만 가짜)와 픽스처 도구에 넣어 결과 · 소유권 · `calls` 의 어긋남을 잡는다.

기각한 대안은 평가에서 실행기를 그대로 부르는 방식이다. 실행기는 연결을 얻고 호출 기록을 DB 에 쓰고 [연동 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)으로 주 호출을 보낸다. 이 셋을 가짜로 바꾸면 [도구는 실행기 호출 형식 자리에서 픽스처로 바꾼다](#도구는-실행기-호출-형식-자리에서-픽스처로-바꾼다)에서 기각한 방식이 된다. 패리티 테스트는 runner 없이 도구 결과만 견주므로 실패 원인이 판정 차례로 좁혀진다.

### 대본 키 이름을 clemvion 용어로 바꾼다

결정일: 2026-12-03

대본은 clemvion 개발자가 계속 고칠 파일이라 clemvion 용어가 맞다. 호출 키는 LLM 입력으로만 정해지므로 대본 키 이름은 기록과 관계가 없다.

기각한 대안은 agent-demo 키 이름을 그대로 두는 방식이다. `threads` · `model` 같은 이름이 대화 스레드와 LLM 모델 설정으로 읽힌다.

### 응답 검사는 기록과 실제 모델 평가에서만 실패로 본다

결정일: 2026-12-03

재생은 기록한 본문을 그대로 돌려주므로 결과가 바뀌지 않는다. 기록할 때 검사를 통과해야 파일을 쓰므로 재생에서 다시 볼 이유가 없다. 자리표시 응답도 재생에서만 생긴다.

기각한 대안은 재생에서도 응답 검사를 하는 방식이다. 자리표시 응답을 따로 빼야 하고 새로 잡는 위반은 없다.

### 첫 기록 전에는 재생을 건너뛴다

결정일: 2026-12-12

재생 하네스로 돌려 보니 대본 6개가 모델과 상관없이 기대와 갈렸다(principal `agent` · `choi` 4개, 모자란 값을 하나씩만 묻는 runner 때문에 2개). 기록 파일은 대상 시나리오가 모두 통과해야 써지므로 runner 를 고치기 전에는 첫 기록을 만들 수 없다. 사용자가 대본 기대를 그대로 두고 runner 를 고친 뒤 첫 기록을 하기로 정했다(CLE-T-FFACXK. 역할 CLE-T-J21V12, 여러 값 묻기 CLE-T-PP01FT, 첫 기록 CLE-T-3K3KYV). 2026-12-12 에 `choi` 대본은 현재 절차 판정에서 갈린 것으로 밝혀졌다. 역할은 runner 가 실행기 포트에서 받게 해 풀었다([픽스처 역할](#픽스처-역할)).

그동안 재생 테스트와 CI 잡 `sop-golden` 이 main 을 실패로 만들지 않도록 대기 표시가 있을 때만 재생을 건너뛴다. 표시 값을 첫 기록 Task 키로 두어 무엇을 기다리는지 코드에서 바로 보인다. 첫 기록 뒤 기록 파일이 사라지거나 표시를 지우지 않은 채 기록이 들어오면 실패하므로 건너뛰기가 남아 있지 않는다.

기각한 대안은 셋이다.

- 기록 파일이 없으면 그대로 실패로 두는 방식. 첫 기록 전까지 main 의 backend 단위 테스트와 `sop-golden` 잡이 계속 실패한다.
- 기록 파일이 없으면 표시 없이 조용히 건너뛰는 방식. 첫 기록 뒤 기록 파일이 지워져도 테스트가 통과한다.
- 첫 기록 전까지 CI 잡을 끄거나 잡에서 실패를 무시하는 방식. 잡 설정을 첫 기록 때 다시 바꿔야 하고 그동안 잡이 대본 · 픽스처 읽기 검증도 하지 않는다.

### 역할은 픽스처 도구가 실행기 자리에서 준다

결정일: 2026-12-12

principal `agent` 대본 3개는 상담원 역할이 있어야 기대대로 흐른다. 1단계 운영 principal 에는 `customer` 하나만 붙어 기대와 갈렸다. 사용자는 대본 기대를 그대로 두기로 정했다(CLE-T-FFACXK). 그래서 대본을 바꾸지 않고 재생에서만 역할을 준다.

역할 값은 `principals.yaml` 한 곳에 둔다. runner 는 역할을 실행기에서 받는다([역할](CLE-SOP-TOOL-OWNER.md#역할)). 재생에서는 픽스처 도구가 실행기 자리에 있으므로 runner 와 도구가 같은 값을 본다.

기각한 대안은 넷이다.

- 턴 맥락의 principal 에 역할 필드를 더하는 방식. [턴 함수](CLE-SOP-TURN-RESIL.md#턴-함수)의 맥락을 바꿔야 하고 운영 노드가 그 필드를 채울 길이 생긴다.
- 고객 식별(`identity`)에 역할을 싣는 방식. 상점이 서명한 토큰으로 상담원 역할을 줄 수 있게 되어 이미 기각했다([1단계 범위의 역할은 customer 하나다](CLE-SOP-TOOL-OWNER.md#1단계-범위의-역할은-customer-하나다)).
- runner 에 역할 표를 따로 두고 하네스가 바꿔 넣는 방식. 역할 표가 runner 와 실행기 두 곳에 생겨 서로 갈릴 수 있다.
- 네 대본을 변환 대상으로 바꾸거나 빼는 방식. 대본 기대를 바꾸게 되어 사용자 결정과 어긋난다. 상담원 역할로 지나는 경로도 검증 밖에 남는다.

### 되묻는 필드는 순서를 보지 않는다

결정일: 2026-12-12

되묻는 필드(`asks`)는 선택지 · 후보 값처럼 순서를 보지 않고 견준다.

- runner 는 모자란 값을 한 턴에 함께 묻고 그 순서는 절차의 필요 값 순서다([함께 묻기](CLE-SOP-TURN-VALID.md#함께-묻기)). agent-demo 는 같은 값을 이름 순으로 정렬해 기록했다. 옮겨 온 대본의 `asks` 는 그 정렬 순서다.
- 대본이 보려는 것은 무엇을 물었는가다. 순서까지 보면 두 쪽의 정렬 규칙 차이만으로 대본이 갈린다.
- 기각: 대본의 `asks` 를 runner 순서로 고쳐 쓰는 안. 대본 기대는 바꾸지 않기로 했다(2026-12-11 사용자 결정, NERV Task `CLE-T-PP01FT`).

### 역할로 막힌 절차는 넘김 결과로 판정한다

결정일: 2026-12-12

`demo-3b-role-escalates` 는 역할로 막힌 계정 잠금 해제로 처리를 넘기는 턴에 현재 절차가 그 절차이기를 기대한다. agent-demo 는 절차에 들어간 뒤 역할을 봐서 막힌 절차가 스레드의 절차로 남았다. clemvion runner 는 절차에 들어갈 때 역할을 보므로 막힌 절차에 들어가지 않는다. 거절한 절차는 넘김 결과 `detail` 에 남는다.

runner 는 그대로 두고 판정이 넘김 결과에서 그 절차를 읽는다. 대본의 `procedure` 는 고객이 원한 절차를 가리키므로 뜻이 같다.

기각한 대안은 셋이다.

- 처리를 넘길 때 거절한 절차를 요청 건의 현재 절차로 두는 방식. 들어가지 않은 절차가 현재 절차가 되어 경로 · 이동 기록과 맞지 않는다. [요청 건과 절차 진행](CLE-SOP-TURN-CASE.md)을 고쳐야 한다.
- agent-demo 처럼 절차에 먼저 들어가고 action 직전에 역할을 보는 방식. 절차에 들어갈 때 역할을 보는 [3계층 검증](CLE-SOP-TURN-VALID.md#3계층-검증) 규칙과 어긋나고 쓸 수 없는 절차의 값을 고객에게 묻게 된다.
- 대본 기대를 바꾸는 방식. 사용자 결정과 어긋난다.
