# SOP 골든셋

SOP 에이전트 노드의 골든셋 대본과 픽스처다. 형식 · 변환 · 재생 규칙의 정본은 NERV `CLE-SOP-EVAL-GOLDEN` 이고 요구사항은 부모 문서 `CLE-SOP-EVAL` 에 있다. 대본 · 픽스처는 모두 가상 고객 데이터다.

## 출처

agent-demo 저장소 커밋 `2bf41b07a536f40554d8fe0d845137f23df888e1`(2026-10-29)에서 옮겼다. agent-demo 쪽이 바뀌어도 이 사본은 따라 바꾸지 않는다.

| 이 폴더 | agent-demo 경로 | 옮긴 방법 |
| --- | --- | --- |
| `scenarios/golden.yaml` | `data/scenarios/golden.yaml` | 키 이름 · 값을 clemvion 용어로 바꾸고 10개 시나리오를 변환했다(아래 「대본 변환」) |
| `fixtures/book.yaml` | `data/ontology/domain.yaml` · `data/models/cs.yaml` · `data/tools/catalog.yaml` | 절차집 가져오기로 읽고 HTTP 바인딩을 붙였다(아래 「픽스처 절차집」) |
| `fixtures/knowledge.yaml` | `data/knowledge/docs.yaml` | 최상위 키만 `knowledge` → `guides` 로 바꿨다 |
| `fixtures/customers.yaml` | `data/fixtures/customers.yaml` | 바이트 그대로 복사했다 |
| `fixtures/principals.yaml` | `packages/core/src/eval/principals.ts` 의 `SCENARIO_PRINCIPALS` | 트리거 identity 형식으로 바꿨다(아래 「principal」) |

`scenarios/template.yaml`(1단계 템플릿 시나리오)은 아직 없다. 1단계 Cafe24 템플릿과 함께 만든다.

## 기록 파일

`recordings/golden.json` 은 아직 없다. agent-demo 기록 `data/recordings/golden.json` 은 옮기지 않았다.

호출 키는 clemvion LLM 포트 요청과 clemvion 지시문 해시로 만든다. agent-demo 와 프롬프트 · 요청 모양이 달라 agent-demo 기록은 키가 하나도 맞지 않는다. 그래서 56개를 clemvion 프롬프트로 실제 모델에서 처음 기록한다(NERV 질문 `01a2639f` 의 답 B, 2026-12-11). 기록 명령 `eval:sop --record` 와 재생 하네스, CI 재생은 골든셋 재생 하네스 Task(`CLE-T-FFACXK`)가 만든다.

호출 키 · 기록 형식 · 재생 · 기록 코드는 `src/modules/sop/eval/` 에 있다.

| 파일 | 하는 일 |
| --- | --- |
| `sop-call-key.ts` | 호출 키. `sha256(JSON.stringify(stable({ op, prompt: promptHash, input })))` 앞 24자. 객체 키는 UTF-16 코드 단위 순서로 정렬해 실행 환경 로캘과 상관없이 같은 키가 나온다 |
| `sop-golden-recording.ts` | 기록 파일 형식과 읽기 검증. 응답은 clemvion 포트 결과 모양 그대로다 |
| `sop-replay-llm.ts` | 기록 재생 LLM(`ReplaySopLlm`). 판단 연산 기록이 없으면 던지고 응답 작성 기록이 없으면 「(기록 없는 응답)」을 돌려준다 |
| `sop-recording-llm.ts` | 기록용 LLM(`RecordingSopLlm`). 실제 포트를 감싸 같은 키로 응답을 쌓는다 |
| `sop-golden-fixtures.spec.ts` | 이 폴더의 픽스처가 형식 · 변환 규칙을 지키는지 본다 |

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

clemvion 규칙과 달라 기대를 바꾼 시나리오 10개다. 시나리오마다 `adapted.reason` 에 이유를 적었다.

| 시나리오 | 바꾼 것 | 근거 |
| --- | --- | --- |
| `approve-account-unlock` · `agent-changes-member-contact` · `demo-3-approve-and-escalate` · `high-value-return-approval` | 승인 수준에 닿은 턴을 `awaiting_confirm` 으로, 담당자 승인(`decision: approve`) 턴을 고객 확정(`decision: confirm`) 턴으로 바꿨다. 그 턴은 실행 없이 `handed_off` · `approval_required` 와 보류한 action(`pendingAction.toolContractId`)을 기대한다. 실행 결과 값 · 경로 기대는 지웠다 | `CLE-SOP-TURN-HITL` REQ-SOPTURN-037. 승인 수준 action 도 확인 카드를 먼저 보여 주고 고객이 확정하면 실행하지 않고 넘긴다 |
| `deny-cancels` | 결정 값 `deny` → `cancel`, 확인 카드를 취소한 뒤 상태 `done` → `cancelled` | `CLE-SOP-TURN-CASE`. 확인 카드 거절은 요청 건을 `cancelled` 로 끝낸다 |
| `reject-other-customers-order` | 처리 넘김 사유를 `validation_failed` 로 | 값 변환 표 |
| `role-blocks-unlock` · `demo-3b-role-escalates` | 처리 넘김 사유를 `unavailable` 로 | 값 변환 표 |
| `tool-failure-retry-exceeded` | 처리 넘김 사유 `tool_failed`, 턴 결과 `handoff` | 값 변환 표 |
| `human-request` | 처리 넘김 사유 `customer_request`, 턴 결과 `handoff` | 값 변환 표 |

## 픽스처 절차집

`book.yaml` · `knowledge.yaml` 을 함께 가져와야 절차집 하나가 된다. 개념 20개 · 절차 27개 · 도구 계약 22개 · 안내 문서 10개이고 id 는 agent-demo 와 같다. 바인딩을 빼면 agent-demo 정의를 가져온 것과 같다(`sop-golden-fixtures.spec.ts`).

`returns: data` 계약 21개에 서비스 중립 HTTP 바인딩을 붙였다. 승인 검증을 통과할 만큼만 적었고 재생에서는 쓰지 않는다.

- 메서드: `read` → `GET`, `create` → `POST`, `update` → `PATCH`, `delete` → `DELETE`
- 경로: `/golden/<계약 id 의 . 을 / 로>`
- 인자: 입력 필드마다 `$input.<필드>`. `GET` 은 `query`, 나머지는 `body`
- 출력: 출력 필드를 같은 이름으로, 목록은 `rows: { path: items }`
- 응답 예시: 문자열 `""`, 숫자 `0`, 참거짓 `false`, 열거형 첫 값
- 소유권: 소유자 조회는 응답의 `ownerId`(`owner.path`), 소유자 쓰기는 `orders.get` 사전 조회(`owner.check`, `주문번호: $input.orderId`)

승인 검증(`checkProcedureBook`, operation 메타데이터 없이) 결과는 오류 0건 · 경고 5건이다. 경고는 agent-demo 정의에서 온 것이라 고치지 않았다.

| 경고 | 대상 |
| --- | --- |
| `concept-to-non-entry` | `inq.refund-answered-by->model.refund.info` |
| `terminal-before-next` | `model.return.partial` |
| `unknown-role` | `accounts.unlock` · `accounts.updateInfo`(`approver`), 안내 문서 `kb.internal-escalation`(`approver` · `admin`) |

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

1단계 principal 에는 모두 `customer` 역할 하나만 붙는다(`CLE-SOP-TOOL-OWNER`). 그래서 agent-demo `agent`(역할 `customer` · `approver`)의 `approver` 역할은 옮기지 못했다. 픽스처 절차집의 `accounts.unlock` · `accounts.updateInfo` 는 `approver` 역할을 요구한다(승인 검증 경고 `unknown-role`). 그래서 1단계 규칙대로 돌리면 `agent` 대본이 기대하는 `approval_required` 처리 넘김까지 가지 못할 수 있다. `agent` · `choi` 대본을 어떻게 돌릴지는 `CLE-SOP-EVAL` 「미결 사항」이고 재생 하네스 Task 에서 정한다.
