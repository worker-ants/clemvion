# SOP 골든셋

SOP 에이전트 노드의 골든셋 대본과 픽스처다. 형식 · 변환 · 재생 규칙의 정본은 NERV `CLE-SOP-EVAL-GOLDEN` 이고 요구사항은 부모 문서 `CLE-SOP-EVAL` 에 있다. 대본 · 픽스처는 모두 가상 고객 데이터다.

## 출처

agent-demo 저장소 커밋 `2bf41b07a536f40554d8fe0d845137f23df888e1`(2026-10-29)에서 옮겼다. agent-demo 쪽이 바뀌어도 이 사본은 따라 바꾸지 않는다.

| 이 폴더 | agent-demo 경로 | 옮긴 방법 |
| --- | --- | --- |
| `scenarios/golden.yaml` | `data/scenarios/golden.yaml` | 키 이름 · 값을 clemvion 용어로 바꾸고 14개 시나리오를 변환했다(아래 「대본 변환」) |
| `fixtures/book.yaml` | `data/ontology/domain.yaml` · `data/models/cs.yaml` · `data/tools/catalog.yaml` | 절차집 가져오기로 읽고 HTTP 바인딩을 붙였다(아래 「픽스처 절차집」) |
| `fixtures/knowledge.yaml` | `data/knowledge/docs.yaml` | 최상위 키만 `knowledge` → `guides` 로 바꿨다 |
| `fixtures/customers.yaml` | `data/fixtures/customers.yaml` | 바이트 그대로 복사했다 |
| `fixtures/principals.yaml` | `packages/core/src/eval/principals.ts` 의 `SCENARIO_PRINCIPALS` | 트리거 identity 형식과 픽스처 역할로 바꿨다(아래 「principal」) |

## 템플릿 시나리오

`scenarios/template.yaml` 은 1단계 Cafe24 쇼핑몰 CS 표준 절차집 템플릿 `cafe24-cs-standard`(`src/modules/sop/templates/`)로 도는 시나리오다. agent-demo 에서 옮기지 않고 템플릿과 함께 새로 썼다(NERV Task `CLE-T-BGPMK7`).

- 절차 · 개념 · 도구 계약 id 는 템플릿 정의의 id 다. 고객 이름은 골든셋과 같은 `fixtures/principals.yaml` 을 쓴다.
- 도구 픽스처는 `fixtures/template/cafe24.yaml` 의 Cafe24 응답이다. 값은 Cafe24 API 카탈로그의 응답 필드 이름과 형식을 따르고, 응답을 만드는 규칙은 그 파일 머리말에 있다.
- 실제 모델 평가는 `eval:sop --live --scenarios template` 로 운영자가 직접 돌리거나 예약해서 돌린다(아래 「실제 모델 평가」). 템플릿 시나리오의 재생 기록은 없다.
- CI 에서는 `src/modules/sop/templates/cafe24-cs-standard-scenarios.spec.ts` 가 대본 읽기 검증과 템플릿 · 픽스처 대조를 한다. `cafe24-cs-standard-scenarios-run.spec.ts` 는 고객의 말을 바르게 읽는 가짜 모델로 대본을 모두 돌려 기대가 지금 runner 에서 나오는지 본다. 여기서 실패하는 대본은 어떤 모델로도 통과할 수 없다. 대본에 고객의 말을 더하거나 고치면 그 파일의 표(`READINGS`)도 고친다.

## 재생과 기록

`recordings/golden.json` 은 아직 없다. agent-demo 기록 `data/recordings/golden.json` 은 옮기지 않았다.

호출 키는 clemvion LLM 포트 요청과 clemvion 지시문 해시로 만든다. agent-demo 와 프롬프트 · 요청 모양이 달라 agent-demo 기록은 키가 하나도 맞지 않는다. 그래서 56개를 clemvion 프롬프트로 실제 모델에서 처음 기록한다(NERV 질문 `01a2639f` 의 답 B, 2026-12-11).

### 재생

```bash
pnpm --filter backend test -- sop-golden
```

`sop-golden.spec.ts` 가 `recordings/golden.json` 으로 56개를 재생한다. 기록할 때 통과하지 못한 시나리오가 있거나, 기록에 없는 판단 호출이 나오거나, 판정이 하나라도 틀리면 실패한다(REQ-SOPEVAL-016). 실제 모델은 부르지 않는다. backend 단위 테스트와 CI 잡 `sop-golden`(`.github/workflows/sop-golden.yml`)이 같은 명령을 돈다.

jest 는 이 인자를 테스트 파일의 절대 경로에 맞춰 본다. 저장소 경로에 `sop-golden` 이 들어 있으면(작업 트리 이름 등) 모든 테스트가 걸리므로 그때는 `pnpm --filter backend test -- eval/sop-golden` 으로 돌린다.

첫 기록 전에는 `sop-golden.spec.ts` 의 `AWAITING_FIRST_RECORDING` 에 첫 기록 Task 키(`CLE-T-3K3KYV`)를 둔다. 기록 파일이 없고 이 표시가 있으면 재생을 건너뛰고(`it.todo`) 통과한다. 그래서 기록이 없는 동안에도 backend 단위 테스트와 `sop-golden` 잡이 main 을 실패로 만들지 않는다. 첫 기록을 커밋할 때 이 값을 `null` 로 바꾼다. 기록 파일이 있는데 표시가 남았거나 표시 없이 기록 파일이 없으면 실패한다.

### 기록

개발자 로컬에서만 돈다. 그 워크스페이스의 모델 설정으로 제품 `LlmService` 를 부르고 사용량은 그 워크스페이스 `llm_usage_log` 에 쌓인다. 평가 실행은 워크플로 실행이 아니라서 사용량 기록에 워크플로 · 실행 id 를 넣지 않는다.

```bash
pnpm --filter backend run eval:sop -- --record --workspace-id <uuid> --judge-config-id <uuid> \
  [--compose-config-id <uuid>] [--scenarios golden] [--only <id>[,<id>...]]
```

- DB 접속과 모델 자격 증명은 `codebase/backend/.env` 를 읽는다. 워크트리에는 `.env` 가 없으니 main 체크아웃에서 돌리거나 `.env` 를 둔다.
- `--compose-config-id` 를 빼면 응답 작성도 판단용 설정으로 한다.
- 대상 시나리오가 모두 통과해야 기록 파일을 쓴다. 하나라도 실패하면 실패 목록을 찍고 파일은 그대로 둔다. 기록할 때는 재생과 같은 판정에 더해 응답 검사(언어 · 꺾쇠 괄호 · 내부 id · 절차집 열거형 코드)도 한다.
- `--only` 는 그 시나리오의 호출만 바꾼다. 첫 기록에는 쓸 수 없다. 머리의 모델과 다른 모델로는 `--only` 를 쓸 수 없고 56개를 다시 기록한다.

### 실제 모델 평가

묶음을 실제 모델로 정한 횟수만큼 돌려 통과율을 잰다. CI 게이트가 아니고 운영자가 명령으로 직접 돌리거나 예약해서 돌린다. 모델 설정 인자와 `.env` 는 기록과 같다.

```bash
pnpm --filter backend run eval:sop -- --live --workspace-id <uuid> --judge-config-id <uuid> \
  [--compose-config-id <uuid>] [--scenarios template|golden] [--repeat 3] [--pass-rate 0.95]
```

- `--scenarios` 기본은 `template` 이다. 템플릿 묶음은 `fixtures/template/cafe24.yaml` 로, 골든셋 묶음은 `fixtures/customers.yaml` 로 도구를 흉내 낸다. 실제 쇼핑몰은 부르지 않는다.
- 판정은 기록과 같다. 응답 검사도 켠다. 시나리오 실행 하나가 모든 턴 기대와 응답 검사를 통과하면 통과다.
- 리포트는 통과율(통과한 실행 / 시나리오 수 × `--repeat`), 시나리오별 실패 내역 · 응답 검사 위반(몇 번째 실행인지 함께), 판단 · 응답 작성 모델, 프롬프트 버전, 지표 버전, 리포트 지표, 턴 지연(턴 전체 · 단계별 · LLM 연산별 p50 · p95, 턴당 LLM 호출 수)이다.
- 통과율이 `--pass-rate`(기본 0.95)보다 낮으면 리포트를 실패로 표시하고 1 로 끝난다. 인자 오류는 모델을 부르기 전에 2 로 끝난다. 파일은 쓰지 않는다.

### 코드

호출 키 · 기록 형식 · 재생 · 기록 · 하네스 코드는 `src/modules/sop/eval/` 에 있고 명령 진입점은 `src/scripts/eval-sop.ts` 다. 자세한 동작은 파일마다 머리 주석에 있다.

| 파일 | 하는 일 |
| --- | --- |
| `sop-call-key.ts` | 호출 키 계산 |
| `sop-golden-recording.ts` | 기록 파일 형식과 읽기 검증 |
| `sop-replay-llm.ts` | 기록을 재생하는 LLM(`ReplaySopLlm`) |
| `sop-recording-llm.ts` | 실제 모델 응답을 기록하는 LLM(`RecordingSopLlm`) |
| `sop-golden-scenario.ts` | 대본 형식과 읽기 검증 |
| `sop-eval-shared.ts` | 골든셋 · 템플릿 두 세계가 함께 쓰는 타입과 도우미 |
| `sop-golden-world.ts` | 골든셋 픽스처(절차집 · 고객 데이터 · principal) 읽기 |
| `sop-golden-tools.ts` | 골든셋용 가짜 도구 실행기 |
| `sop-golden-tool-handlers.ts` | 가짜 도구 실행기의 연산 처리기 |
| `sop-golden-harness.ts` | 시나리오 한 개 실행(`runSopGoldenScenario`) |
| `sop-golden-check.ts` | 턴 기대와 runner 상태 · 추적 비교 |
| `sop-golden-metrics.ts` | 시나리오 결과 타입과 리포트 지표(`summarizeSopGolden`) |
| `sop-golden-reply.ts` | 기록할 때만 쓰는 응답 검사 |
| `sop-golden-run.ts` | 묶음 재생(`replaySopGoldenSet`)과 기록(`recordSopGoldenSet`) |
| `sop-template-world.ts` | 템플릿 픽스처(절차집 · Cafe24 응답 · principal) 읽기 |
| `sop-template-tools.ts` | 템플릿용 가짜 도구 실행기. 실제 실행기와 결과가 같은지는 `sop-template-tools-parity.spec.ts` 가 견준다 |
| `sop-eval-sets.ts` | `--live` 시나리오 묶음 이름 목록. 묶음을 더할 때 고칠 곳은 이 파일 머리 주석에 있다 |
| `sop-live-run.ts` | 실제 모델 평가(`runSopLiveEval`)와 리포트 출력 줄 |
| `sop-eval-args.ts` | `eval:sop` 인자 읽기 |
| `sop-eval-cli.module.ts` | `eval:sop` 이 부팅하는 경량 모듈. 설정과 `LlmService` 는 `src/modules/llm/eval/llm-eval-cli.module.ts` 에서 가져온다 |
| `__tests__/sop-model-like.ts` | 단위 테스트가 실제 모델 자리에 두는 가짜 LLM |
| `sop-golden-fixtures.spec.ts` | 이 폴더의 픽스처가 형식 · 변환 규칙을 지키는지 보는 테스트 |
| `sop-golden-aligned-run.spec.ts` | 기대를 스펙에 맞춘 네 시나리오를 고객의 말을 바르게 읽는 가짜 모델로 돌려 기대가 지금 runner 에서 나오는지 보는 테스트. 네 대본의 고객의 말을 고치면 이 파일의 표(`READINGS`)도 고친다 |
| `sop-golden.spec.ts` | 기록 재생 테스트 |

### 첫 기록 전에 고친 갈림

첫 기록은 `CLE-T-3K3KYV` 가 맡는다. 모델과 상관없이 기대와 갈리는 시나리오가 있으면 첫 기록이 통과하지 못해 기록 파일을 쓰지 못한다. 2026-12-11 에 대본 기대는 그대로 두고 runner 를 고쳐 갈림을 없애기로 했다. 2026-12-25 에는 승인된 스펙과 기대가 다른 네 시나리오만 기대를 스펙에 맞추기로 했다(표의 `CLE-T-289VK1`). 나머지 52개에는 2026-12-11 결정이 그대로 적용된다. 지금까지 알려진 갈림은 아래 표가 전부이고 모두 고쳤다. 고친 뒤 가짜 LLM 으로 표의 시나리오를 돌려 확인했다.

| 고친 Task | 시나리오 | 고친 것 |
| --- | --- | --- |
| `CLE-T-J21V12` | `approve-account-unlock` · `agent-changes-member-contact` · `demo-3-approve-and-escalate` · `demo-3b-role-escalates` | `agent` · `choi` 대본이 역할 때문에 갈렸다. 픽스처 역할로 풀었다(아래 「principal」). `sop-golden-harness.spec.ts` 에서 `role-blocks-unlock` 과 함께 이 대본들을 가짜 LLM 으로 돌린다 |
| `CLE-T-PP01FT` | `demo-2-two-intents` · `capacity-wait-across-turns` · `choice-all-three-when-returnable` | 한 턴에 두 값(`asks: [주문번호, 환불수단]`)을 함께 묻기를 기대한다. runner 가 모자란 값을 한 턴에 함께 묻는다(`CLE-SOP-TURN-VALID` 「함께 묻기」). 조건을 풀 때 조회 입력(`params`)이 기다리는 값까지 모은다(`CLE-SOP-TURN-CASE` 「묻기 전에 조건을 푼다」). 전에는 `노트북이 안 켜져요` 로 시작하는 `sym.power` 대본이 구매일 · 보증만료일을 채우지 못해 `validation_failed` 로 넘겨졌다. 되묻는 필드는 선택지 · 후보 값처럼 순서를 보지 않고 견준다. `sop-golden-harness.spec.ts` 의 「SOP 골든셋 함께 묻기」 가 이 대본들을 가짜 LLM 으로 돌린다 |
| `CLE-T-RZ058M` | `reject-other-customers-order` | 남의 주문번호를 두 번 받으면 대본 턴 2 에서 `validation_failed` 로 넘기기를 기대한다. 전에는 runner 가 처음 묻기를 세지 않아 턴 2 는 아직 `asking` 이고 넘김은 턴 3 이었다. 지금은 처음 묻기도 세어 같은 값을 2번 물어도 받지 못하면 다음에 또 물어야 할 때 넘긴다(`CLE-SOP-TURN-VALID-CHECK` 「되묻기 한도」). agent-demo runner 와 같은 때에 넘긴다. `sop-golden-harness.spec.ts` 의 「SOP 골든셋 되묻기 수」 가 이 대본을 가짜 LLM 으로 돌려 `failures` 가 비고 넘김이 일어나는지 단언한다 |
| `CLE-T-289VK1` | `decline-unlock-when-not-locked` · `cancel-rejected-while-shipping` · `anchor-none` · `rag-product-question` | runner 는 스펙대로 돌고 대본의 기대가 agent-demo 규칙에 머물러 있었다. 기대를 스펙에 맞췄다(아래 「변환한 시나리오」). `sop-golden-aligned-run.spec.ts` 가 네 대본을 가짜 LLM 으로 돌린다 |

## 대본 변환

키 이름: `threads` → `cases`, `anchor` → `concept`, `model` → `procedure`, `escalation` → `handoff`, `anchorNone` → `conceptNone`, `threadCount` → `caseCount`, `decision.thread` · `decision.modelId` → `decision.case` · `decision.procedureId`, `limits.maxActiveThreads` → `limits.maxActiveCases`.

값:

| 키 | agent-demo → clemvion |
| --- | --- |
| `status` | `awaiting-confirm` · `awaiting-choice` · `blocked-on-lock` → `awaiting_confirm` · `awaiting_choice` · `blocked_on_lock`, `escalated` → `handed_off`. `asking` · `done` · `pending` 은 그대로 |
| `turnEnd` | `awaiting-confirm` · `awaiting-choice` → `awaiting_confirm` · `awaiting_choice`, `blocked` → `blocked_on_lock`, `done` → `completed`, `escalated` → `handoff`. `asking` 은 그대로 |
| `decision` | `deny` → `cancel`(확인 카드 응답 값). `confirm` · `choose` 는 그대로 |
| `handoff` | `user-request` → `customer_request`, `data-unavailable` → `validation_failed`, `retry-exceeded` → `tool_failed`, `out-of-scope` → `unavailable` |

시나리오 사이의 주석은 agent-demo 원문이다. 주석의 앵커 · 모델 · 스레드 · 이관은 개념 · 절차 · 요청 건 · 처리 넘김이고, ADR · 불변식 번호와 「fake」 · 「화면 재생」은 agent-demo 의 문서와 실행 방식을 가리킨다.

### 변환한 시나리오

clemvion 규칙과 달라 기대를 바꾼 시나리오 14개다. 시나리오마다 `adapted.reason` 에 이유를 적었다.

| 시나리오 | 바꾼 것 | 근거 |
| --- | --- | --- |
| `approve-account-unlock` · `agent-changes-member-contact` · `demo-3-approve-and-escalate` · `high-value-return-approval` | 승인 수준에 닿은 턴을 `awaiting_confirm` 으로, 담당자 승인(`decision: approve`) 턴을 고객 확정(`decision: confirm`) 턴으로 바꿨다. 그 턴은 실행 없이 `handed_off` · `approval_required` 와 보류한 action(`pendingAction.toolContractId`)을 기대한다. 실행 결과 값 · 경로 기대는 지웠다 | `CLE-SOP-TURN-HITL` REQ-SOPTURN-037. 승인 수준 action 도 확인 카드를 먼저 보여 주고 고객이 확정하면 실행하지 않고 넘긴다 |
| `deny-cancels` | 결정 값 `deny` → `cancel`, 확인 카드를 취소한 뒤 상태 `done` → `cancelled` | `CLE-SOP-TURN-CASE`. 확인 카드 거절은 요청 건을 `cancelled` 로 끝낸다 |
| `reject-other-customers-order` | 처리 넘김 사유를 `validation_failed` 로 | 값 변환 표 |
| `role-blocks-unlock` · `demo-3b-role-escalates` | 처리 넘김 사유를 `unavailable` 로 | 값 변환 표 |
| `tool-failure-retry-exceeded` | 처리 넘김 사유 `tool_failed`, 턴 결과 `handoff` | 값 변환 표 |
| `human-request` | 처리 넘김 사유 `customer_request`, 턴 결과 `handoff` | 값 변환 표 |
| `decline-unlock-when-not-locked` | 둘째 턴의 상태 `done` → `handed_off`, 처리 넘김 사유 `unavailable` | `CLE-SOP-TURN` REQ-SOPTURN-014. 거절했는데 대안이 없으면 처리를 넘긴다. `kim` 에게는 `agent` 역할이 없어서 계정상태 조건보다 역할로 먼저 거절된다. 역할이 있어 조건으로 거절해도 결과는 같다 |
| `cancel-rejected-while-shipping` | 상태 `done` → `handed_off`, 처리 넘김 사유 `unavailable`. 배송을 묻던 둘째 턴은 뺐다 | `CLE-SOP-TURN` REQ-SOPTURN-014 와 「처리 넘김은 노드를 끝내고 남은 요청 건도 함께 넘긴다」. 첫 턴에서 노드가 끝나 둘째 턴이 이어지지 않는다 |
| `anchor-none` | 턴 결과 `asking` → `answered` | `CLE-SOP-TURN-CASE` 「한 메시지의 여러 요청」, `CLE-SOP-TURN` 「턴 결과」. 「해당 없음」이면 요청 건을 열지 않으므로 기다리는 요청 건이 없다 |
| `rag-product-question` | 받은 값 기대에서 `검색결과` 를 뺐다 | `CLE-SOP-TURN-LLM-REPLY` 「안내 문서 검색」. 검색은 응답 작성 직전에 부르고 결과는 요청 건의 값으로 남지 않는다 |

마지막 네 시나리오는 2026-12-25 사용자 결정으로 바꿨다(NERV Task `CLE-T-289VK1`). `cancel-rejected-while-shipping` 에서 뺀 둘째 턴은 뒤 턴의 새 요청 건이 앞에서 말한 주문번호를 다시 묻지 않고 쓰는지를 봤다. 이것을 보는 다른 골든 시나리오는 없다. runner 가 LLM 을 부를 때마다 앞 대화를 넘기는지는 `src/modules/sop/runner/sop-llm-history.spec.ts` 가 본다.

## 픽스처 절차집

`book.yaml` · `knowledge.yaml` 을 함께 가져와야 절차집 하나가 된다. 개념 20개 · 절차 27개 · 도구 계약 22개 · 안내 문서 10개이고 id 는 agent-demo 와 같다. 바인딩과 아래에 적은 손으로 고친 세 곳을 빼면 agent-demo 정의를 가져온 것과 같다(`sop-golden-fixtures.spec.ts`).

`returns: data` 계약 21개에 서비스 중립 HTTP 바인딩을 붙였다. 승인 검증을 통과할 만큼만 적었고 재생에서는 쓰지 않는다.

- 메서드: `read` → `GET`, `create` → `POST`, `update` → `PATCH`, `delete` → `DELETE`
- 경로: `/golden/<계약 id 의 . 을 / 로>`
- 인자: 입력 필드마다 `$input.<필드>`. `GET` 은 `query`, 나머지는 `body`
- 출력: 출력 필드를 같은 이름으로, 목록은 `rows: { path: items }`
- 응답 예시: 문자열 `""`, 숫자 `0`, 참거짓 `false`, 열거형 첫 값
- 소유권: 소유자 조회는 응답의 `ownerId`(`owner.path`), 소유자 쓰기는 `orders.get` 사전 조회(`owner.check`, `주문번호: $input.orderId`)

가져온 정의에서 세 군데를 손으로 고쳤다.

- 기본 절차가 `orders.listByCustomer` 목록에서 주문번호를 고르는 단계에 `path: rows` 를 넣었다. 목록 계약의 행은 실행 결과의 `output.rows` 에 실린다(`CLE-SOP-TOOL-STEPS` 「행 매핑」). agent-demo 목록 도구는 배열을 바로 돌려줘서 원본에는 경로가 없다. 가져오기는 이 경로를 넣지 않는다.
- `accounts.unlock` · `accounts.updateInfo` 의 `requiredRoles` 를 `approver` 에서 `agent` 로 바꿨다(`CLE-SOP-EVAL-GOLDEN-SCRIPT` 「변환 규칙」 역할 행). 안내 문서의 `acl.roles` 는 도구 계약이 아니라서 그대로 두었다.
- `model.product.ask` 의 `outputs` 에서 `검색결과` 를 빼고 이 값을 읽는 `terminal` 을 뺐다. agent-demo 는 `knowledge.search` 를 action 으로 불러 이 값을 채웠다. 가져오기는 그 action 을 `guides.search` 로 옮기고 검색 결과는 값으로 남지 않는다(`CLE-SOP-TURN-LLM-REPLY` 「안내 문서 검색」). 템플릿 `cafe24-cs-standard` 의 같은 절차와 모양이 같다. 이 절차의 `검색질의` 는 남겼다. 안내 문서는 고객의 말 그대로 검색하므로 이 값은 검색에 쓰이지 않는다. 절차가 작성하는 값이고 `rag-product-question` 의 기대가 이 값의 출처를 보므로 빼지 않았다.

비교 테스트(`sop-golden-fixtures.spec.ts`)는 가져온 정의와 픽스처를 견줄 때 손으로 고친 이 세 곳(목록 선택 단계의 행 경로, 담당자 역할 이름, `model.product.ask` 의 `검색결과` 와 `terminal`)을 빼고 견준다.

승인 검증(`checkProcedureBook`, operation 메타데이터 없이) 결과는 오류 0건 · 경고 3건이다. 경고는 agent-demo 정의에서 온 것이라 고치지 않았다.

| 경고 | 대상 |
| --- | --- |
| `concept-to-non-entry` | `inq.refund-answered-by->model.refund.info` |
| `terminal-before-next` | `model.return.partial` |
| `unknown-role` | 안내 문서 `kb.internal-escalation`(`approver` · `admin`) |

다시 만들 때는 `codebase/backend` 에서 아래 스크립트를 `<스크립트> <agent-demo data 경로> eval/sop/fixtures` 로 돌린다. 실행은 `TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","moduleResolution":"node10","ignoreDeprecations":"6.0"}' ./node_modules/.bin/ts-node -T -r tsconfig-paths/register` 로 했다. 머리 주석은 만든 뒤 손으로 다듬었다.

```ts
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { stringify } from 'yaml';
import { checkProcedureBook } from './src/modules/sop/book/procedure-book-check';
import { normalizeProcedureBookDefinition } from './src/modules/sop/book/procedure-book-definition';
import { importProcedureBookYaml } from './src/modules/sop/book/procedure-book-yaml';

const [src, out] = process.argv.slice(2);
const names = ['ontology/domain.yaml', 'models/cs.yaml', 'tools/catalog.yaml', 'knowledge/docs.yaml'];
const imported = importProcedureBookYaml(names.map((name) => ({ name, content: readFileSync(join(src, name), 'utf8') })));
if (!imported.ok) throw new Error(JSON.stringify(imported.errors));
const definition = structuredClone(imported.definition) as any;

const METHOD: Record<string, string> = { read: 'GET', create: 'POST', update: 'PATCH', delete: 'DELETE' };
const sample = (field: { kind: string; values?: string[] }): unknown =>
  field.kind === 'number' ? 0 : field.kind === 'boolean' ? false : field.kind === 'enum' ? (field.values?.[0] ?? '') : '';

for (const tool of definition.tools) {
  if (tool.returns !== 'data') continue;
  const method = METHOD[tool.type];
  const inputs = Object.keys(tool.input ?? {});
  const binding: any = { service: 'http', method, path: `/golden/${tool.id.replace(/\./g, '/')}` };
  if (inputs.length > 0) {
    const values = Object.fromEntries(inputs.map((f) => [f, `$input.${f}`]));
    binding.params = method === 'GET' ? { query: values } : { body: values };
  }
  const ownerByPath = tool.access === 'owner' && tool.type === 'read';
  const outputFields = Object.entries(tool.output ?? {}) as [string, any][];
  const example: Record<string, unknown> = Object.fromEntries(outputFields.map(([f, d]) => [f, sample(d)]));
  if (outputFields.length > 0) binding.output = Object.fromEntries(outputFields.map(([f]) => [f, f]));
  if (tool.rows) {
    const rowFields = Object.entries(tool.rows) as [string, any][];
    binding.rows = { path: 'items', fields: Object.fromEntries(rowFields.map(([f]) => [f, f])) };
    const item: Record<string, unknown> = Object.fromEntries(rowFields.map(([f, d]) => [f, sample(d)]));
    if (ownerByPath) item.ownerId = '';
    example.items = [item];
  } else if (ownerByPath) {
    example.ownerId = '';
  }
  if (ownerByPath) binding.owner = { path: 'ownerId' };
  if (tool.access === 'owner' && tool.type !== 'read') {
    binding.owner = { check: 'orders.get', params: { 주문번호: '$input.orderId' } };
  }
  binding.responseExample = example;
  tool.binding = binding;
}

const normalized = normalizeProcedureBookDefinition(definition);
if (!normalized.ok) throw new Error(JSON.stringify(normalized.errors));
const full = normalized.definition as any;
const check = checkProcedureBook(full, { operations: { describe: () => null } });
if (check.issues.some((issue: any) => issue.severity === 'error')) throw new Error(JSON.stringify(check.issues));

const { guides, ...book } = full;
const opts = { version: '1.2' as const, aliasDuplicateObjects: false, lineWidth: 0 };
const bookText = stringify(book, opts);
const knowledgeText = stringify({ guides }, opts);
const again = importProcedureBookYaml([
  { name: 'book.yaml', content: bookText },
  { name: 'knowledge.yaml', content: knowledgeText },
]);
if (!again.ok || again.format !== 'clemvion' || !isDeepStrictEqual(again.definition, full)) throw new Error('round trip');
writeFileSync(join(out, 'book.yaml'), bookText);
writeFileSync(join(out, 'knowledge.yaml'), knowledgeText);
```

## principal

대본의 고객 이름 6개를 트리거 identity(`userId` · `verified` · `method` · `source`)로 바꿨다. `userId` 는 agent-demo principal 의 `attrs.customerId` 이고 `customers.yaml` 의 고객 id 와 짝이 맞는다. 모두 `verified: true` · `method: hmac` · `source: null` 이다.

고객마다 픽스처 역할(`roles`)을 함께 적었다(`CLE-SOP-EVAL-GOLDEN` 「픽스처 역할」). agent-demo `agent`(역할 `customer` · `approver`)는 `customer` · `agent` 를 받고 나머지 고객은 `customer` 하나를 받는다. `approver` 는 픽스처 절차집처럼 `agent` 로 바꿨다.

- 하네스는 `roles` 를 identity 에서 떼어 픽스처 도구에 준다. 턴 맥락의 principal 과 `identity` 에는 역할이 없다.
- runner 는 절차에 들어갈 때 도구 실행기 포트의 `principalRoles(principal)` 로 역할을 받는다. 운영 실행기는 역할 표대로 늘 `customer` 만 돌려준다(`CLE-SOP-TOOL-OWNER` 「역할」).
- 역할이 맞지 않는 절차(`choi` 의 `model.account.unlock`)에는 들어가지 않고 `unavailable` 로 넘긴다. 거절한 절차는 넘김 결과의 `detail.procedureId` 에 남고, 판정은 현재 절차 기대를 이 값부터 견준다(`CLE-SOP-EVAL-GOLDEN` 「판정」).
