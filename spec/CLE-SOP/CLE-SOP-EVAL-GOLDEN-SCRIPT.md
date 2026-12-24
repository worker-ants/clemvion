---
id: "CLE-SOP-EVAL-GOLDEN-SCRIPT"
title: "SOP 추적과 평가 — SOP 골든셋 대본과 기록 형식"
type: "design"
version: 1
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-EVAL-GOLDEN"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-EVAL", "CLE-SOP-EVAL-GOLDEN"]
area: "CLE-SOP"
content_hash: "ed1b0b0285bccbe230543c43532d7ad4b42497628366da7db0bc5f29f3035ba9"
read_as: "approved_fallback"
task: "CLE-T-S56K6B"
source_paths: []
mirror_sha256: "44d15ad7d48eba3ee24004bfe6a7327af096fa21bc6d897d82db948ab1288f15"
etag: "sha256-37633af6ebcdcd63dd7d8da7e5417da4f8811b6ca9198cf3e953e98e9c719734"
---
## 개요

[SOP 골든셋](CLE-SOP-EVAL-GOLDEN.md)의 대본과 기록 파일 형식을 정한다. agent-demo 대본을 clemvion 저장소로 옮길 때의 키 이름과 변환 규칙, clemvion runner 로 만드는 기록의 필드와 호출 키를 다룬다. 요구사항은 [SOP 추적과 평가](CLE-SOP-EVAL.md#요구사항)에 있다.

파일이 놓이는 자리는 [파일 구성](CLE-SOP-EVAL-GOLDEN.md#파일-구성)이, 기록을 되돌려 주는 규칙과 판정은 [재생 규칙](CLE-SOP-EVAL-GOLDEN.md#재생-규칙)과 [판정](CLE-SOP-EVAL-GOLDEN.md#판정)이 정한다.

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

나머지 키(`user` · `decision` · `approve` · `failures` · `path` · `options` · `excluded` · `rejected` · `declined` · `asks` · `offered` · `collected` · `noToolCalls` · `principal` · `limits`)는 이름을 그대로 쓴다. `limits` 안의 `maxActiveThreads` 는 `maxActiveCases` 로 바꾼다. 대화 안 승인을 바꾼 기대에는 clemvion 키 `pendingAction: { toolContractId }`(보류한 action 의 도구 계약)를 새로 쓴다. 이 기대는 [요청 건](CLE-SOP-TURN-CASE.md)의 `pendingAction` 에서 도구 계약 id 만 견준다. `decision` 의 값은 세 가지다. `confirm` · `cancel` 은 [카드 응답](CLE-SOP-TURN-HITL-CARD.md#카드-응답)이고 하네스가 `confirmation` 입력으로 넣는다. `choose` 는 [선택지의 구조화된 고르기 응답](CLE-SOP-TURN-CASE-SELECT.md#선택지와-답)이고 하네스가 `choice` 입력으로 넣는다([턴 함수](CLE-SOP-TURN-RESIL.md#턴-함수)). 카드 응답의 `modify` 를 쓰는 대본은 없다.

대본을 쓰는 규칙은 agent-demo 대본 머리말에서 옮긴다.

1. 고객의 말은 바로 앞 에이전트 말에 대한 답이다.
2. 기록 재생과 실제 모델이 같은 경로를 지나야 한다.
3. 「어제」 같은 날짜 상대어를 쓰지 않는다.
4. 경로가 갈리면 대본을 고친다. 기대는 고치지 않는다.

## 변환 규칙

clemvion 규칙과 다른 시나리오는 대본을 바꾼다. 아래 표에서 대상 시나리오를 이름으로 적은 행이 그렇다. 바꾼 시나리오에는 `adapted: { reason }` 을 단다. 이름만 바꾸는 「해당하는 시나리오 전부」 행과 픽스처만 맞추는 역할 행에는 표시를 달지 않는다. 평가 리포트에는 변환한 시나리오 수를 따로 싣는다.

| 다른 점 | 변환 | 대상 시나리오 |
| --- | --- | --- |
| 대화 안 승인 | 승인 수준 action 도 먼저 확인 카드를 보여 주고 고객이 확정하면 실행하지 않고 넘긴다([승인 수준](CLE-SOP-TURN-HITL.md#승인-수준)). 그래서 승인 수준에 닿은 턴의 기대는 `awaiting_confirm` 이다. 담당자 승인 결정 턴은 고객 확정(`confirm`) 턴으로 바꾸고 기대를 `handoff: approval_required` 와 보류한 action(`pendingAction`)으로 바꾼다. 실행하지 않으므로 실행 결과 값 기대와 그 뒤 턴은 지운다 | `approve-account-unlock` · `agent-changes-member-contact` · `demo-3-approve-and-escalate` · `high-value-return-approval` |
| 처리 넘김 사유 | `user-request` → `customer_request`, `data-unavailable` → `validation_failed`, `retry-exceeded` → `tool_failed`, `out-of-scope` → `unavailable` | `human-request` · `reject-other-customers-order` · `tool-failure-retry-exceeded` · `role-blocks-unlock` · `demo-3b-role-escalates` |
| 확인 카드 취소 | agent-demo 는 확인 카드를 거부한 스레드를 `done` 으로 끝냈다. clemvion 은 취소한 요청 건을 `cancelled` 로 끝낸다([요청 건 상태](CLE-SOP-TURN-CASE.md#상태)). 상태 기대를 `cancelled` 로 바꾸고 결정 값 `deny` 를 카드 응답 값 `cancel` 로 바꾼다 | `deny-cancels` |
| 요청 건 상태 | `escalated` → `handed_off`. 진행 중 상태는 [요청 건 상태](CLE-SOP-TURN-CASE.md#상태)의 이름(`pending` · `active` · `asking` · `awaiting_choice` · `awaiting_confirm` · `blocked_on_lock` · `idle`)으로 바꾼다. 절차를 마치고 후속 요청을 기다리던 요청 건은 `idle` 이다 | 해당하는 시나리오 전부 |
| 턴 결과 | `awaiting-confirm` · `awaiting-choice` → `awaiting_confirm` · `awaiting_choice`, `blocked` → `blocked_on_lock`, `done` → `completed`, `escalated` → `handoff`. `asking` 은 그대로 쓴다 | 해당하는 시나리오 전부 |
| 처리 넘김 뒤의 턴 | 노드가 `handoff` 포트로 끝나므로 그 뒤 턴은 지운다 | 해당하는 시나리오 전부 |
| 값 출처 태그 | 바꾸지 않는다. 대본 · 기록 · 판정 모두 [값 출처와 검증](CLE-SOP-TURN-VALID.md#값-출처-태그)의 6종(`user` · `user-classified` · `api` · `previous-output` · `llm-composed` · `default`)을 쓴다 | 없음 |
| 역할 | 대본은 바꾸지 않는다. `principals.yaml` 이 고객마다 [역할 표](CLE-SOP-TOOL-OWNER.md#역할)의 역할을 준다. agent-demo 의 상담원 · 승인자 `agent` 는 `customer` · `agent` 를 받는다. 역할이 없던 `choi` 는 다른 고객처럼 `customer` 를 받는다. 1단계 principal 은 모두 고객이다. agent-demo 도구 계약의 승인자 역할 `approver` 는 픽스처 절차집에서 `agent` 로 바꾼다. 재생에서 역할을 넘기는 길은 [픽스처 역할](CLE-SOP-EVAL-GOLDEN.md#픽스처-역할)에 있다 | `agent` · `choi` 시나리오 |

- `approve: true` 는 바꾸지 않는다. 하네스가 같은 픽스처 절차집을 새 승인 버전으로 다시 올린다(`approval-between-turns` · `choice-invalidated-by-approval`).
- `failures` 도 바꾸지 않는다. `transient` 는 `unavailable`, `business` 는 `rejected` 에러 분류로 돌려준다.
- 픽스처 절차집의 주문 목록 조회(`orders.listByCustomer`) 가져오기 단계에는 `path: rows` 를 단다. 목록 계약의 행은 실행 결과의 `output.rows` 에 실린다([행 매핑](CLE-SOP-TOOL-STEPS.md#행-매핑)).
- agent-demo 기록은 옮기지 않는다. 56개 모두 clemvion runner 로 처음 기록한다([기록은 clemvion runner 로 처음 만든다](CLE-SOP-EVAL-GOLDEN.md#기록은-clemvion-runner-로-처음-만든다)).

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

키의 입력은 요청의 구조다. 요청을 지시문 뒤의 본문으로 옮기는 렌더링만 바꾸면 키가 그대로라 재생이 실패하지 않는다. 그런 변경도 [재기록 절차](CLE-SOP-EVAL-GOLDEN.md#재기록-절차)대로 같은 PR 에서 다시 기록한다.

## 구현 위치

- `codebase/backend/eval/sop/scenarios/` 대본. 기록 파일은 첫 기록 뒤에 생긴다([첫 기록 전](CLE-SOP-EVAL-GOLDEN.md#첫-기록-전))
- `codebase/backend/src/modules/sop/eval/sop-golden-scenario.ts` 대본 형식과 읽기 검증
- `codebase/backend/src/modules/sop/eval/sop-call-key.ts` 호출 키와 키 입력 정규화
- `codebase/backend/src/modules/sop/eval/sop-golden-recording.ts` 기록 파일 형식과 검사
- `codebase/backend/src/modules/sop/eval/sop-golden-fixtures.spec.ts` 변환 규칙 테스트

## Rationale

### 변환한 시나리오도 56개에 넣는다

결정일: 2026-12-03

승인과 처리 넘김 경로는 clemvion 에서 가장 많이 바뀌는 곳이다. 이 시나리오를 빼면 바뀐 경로를 검증하지 않고 0단계를 끝낸다. 변환 표시와 리포트의 변환 수로 원형과 다른 부분을 드러낸다.

기각한 대안은 변환 시나리오를 빼고 나머지만 기준으로 삼는 방식이다. 숫자는 깔끔하지만 처리 넘김 출력이 검증 밖에 남는다.

### 대본 키 이름을 clemvion 용어로 바꾼다

결정일: 2026-12-03

대본은 clemvion 개발자가 계속 고칠 파일이라 clemvion 용어가 맞다. 호출 키는 LLM 입력으로만 정해지므로 대본 키 이름은 기록과 관계가 없다.

기각한 대안은 agent-demo 키 이름을 그대로 두는 방식이다. `threads` · `model` 같은 이름이 대화 스레드와 LLM 모델 설정으로 읽힌다.
