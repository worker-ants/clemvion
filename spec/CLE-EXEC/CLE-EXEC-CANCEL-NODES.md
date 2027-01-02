---
id: "CLE-EXEC-CANCEL-NODES"
title: "노드 취소 — 노드별 적용과 구현 현황"
type: "convention"
version: 18
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC-CANCEL"
ancestors: ["CLE-VISION", "CLE-EXEC", "CLE-EXEC-CANCEL"]
area: "CLE-EXEC"
content_hash: "d3db55728ea81c20ff39160f9dc0b5bebbf04ff0361294cc57d91a6f9431bdff"
read_as: "approved_fallback"
task: "CLE-T-BHBXYK"
source_paths: []
mirror_sha256: "c1c7c447de3e35b816de6bb2b093f1abbcb3a6153dab183bf81dc78eeed1a6cd"
etag: "sha256-b394d2778b963a15883ebc26989e8910d5a6f3f3ace1e169c7fa43d8630a88de"
---
## 개요

이 문서는 [노드 취소](CLE-EXEC-CANCEL.md) 의 하위 문서로 fetch 노드의 연쇄 패턴, 노드별 신호 전파 · 취소 에러 분류의 구현 현황, HTTP Request · AI 노드와 AI 에이전트 도구 호출의 취소 판정 결정을 정한다. 본문의 규칙 번호는 부모 문서의 번호다.

## fetch 자체 타임아웃과의 연쇄

HTTP Request·Cafe24·MakeShop 노드는 요청마다 자체 타임아웃용 `AbortController` 를 쓴다. `context.abortSignal` 과는 공용 헬퍼(`_base/abort-cascade.util.ts` 의 `linkUpstreamAbort`·`isUpstreamAbort`)로 다음처럼 잇는다.

```ts
const controller = new AbortController();
const timeoutId = setTimeout(() => controller.abort(), timeout);
fetchOptions.signal = controller.signal;

const upstream = context.abortSignal;
const unlinkUpstream = linkUpstreamAbort(controller, upstream);

try {
  const res = await fetch(url, fetchOptions);
  // 본문 읽기도 같은 신호로 끊긴다. 타이머와 리스너는 아직 살아 있다
  const body = await res.text();
  return toSuccessOutput(res, body);
} catch (err) {
  // 노드 취소: 다시 던져 엔진이 노드 실행을 cancelled 로 기록하게 한다
  if (isUpstreamAbort(err, upstream)) throw err;
  // 요청 자신의 타임아웃이나 네트워크 에러: 노드의 전송 실패로 돌려준다
  return toTransportFailure(err);
} finally {
  // 응답 본문까지 읽은 뒤에 타이머와 리스너를 함께 정리한다
  clearTimeout(timeoutId);
  unlinkUpstream();
}
```

`linkUpstreamAbort(controller, upstream)` 는 `upstream` 이 이미 취소됐으면 `controller.abort()` 를 바로 부르고 리스너를 달지 않는다. 그렇지 않으면 `upstream` 에 `abort` 리스너를 달고 그 리스너를 떼는 함수를 돌려준다. 위쪽이나 자체 타임아웃 어느 쪽이 취소해도 fetch 는 바로 예외를 던진다.

리스너는 `finally` 에서 뗀다. 성공한 요청은 자기 controller 의 `abort()` 를 부르지 않는다. 그래서 정리를 controller 의 `abort` 이벤트에 걸면 요청이 성공할 때마다 노드 취소 신호에 리스너가 하나씩 남는다. 자체 타이머와 리스너는 응답 본문까지 읽은 뒤에 정리한다. 본문 읽기도 취소와 자체 타임아웃의 대상이기 때문이다. 헤더를 받은 직후에 정리하면 본문을 읽는 동안에는 노드가 취소돼도 요청이 끊기지 않고 본문이 멈추면 노드가 끝없이 기다린다. HTTP Request · Cafe24 · MakeShop 노드가 모두 이 형태를 따른다.

catch 는 `isUpstreamAbort(err, upstream)` 로 두 `AbortError` 를 가른다. 에러의 `name` 이 `AbortError` 이고 `upstream.aborted` 가 참이면 노드 취소다. 노드는 이 에러를 다시 던지고 엔진이 노드 실행을 `cancelled` 로 기록한다(규칙 19). `upstream` 이 열려 있는데 `AbortError` 가 났으면 요청 자신의 타임아웃이다. 노드는 이 에러를 자기 전송 실패로 돌려준다. HTTP Request 노드는 `HTTP_TRANSPORT_FAILED` 로 에러 포트에 보낸다. 에러 판정은 `instanceof Error` 대신 `name` 으로 한다. realm 이 다른 에러도 같은 이름으로 잡기 위해서다. 이름 판정은 `nodes/core/abort-error.util.ts` 의 `isAbortErrorLike` 하나로 하고 `isUpstreamAbort` 도 이 판정을 쓴다. 자체 타임아웃을 별도 에러 코드로 매핑하는 노드는 노드 취소 신호가 취소된 경우에만 `AbortError` 를 다시 던진다(`isUpstreamAbort`). 엔진의 `isAbortError` 는 에러 이름만 보므로 노드가 두 `AbortError` 를 가를 때 쓰지 않는다.

Cafe24 · MakeShop 클라이언트는 본문 읽기 실패도 같은 기준으로 가른다.

- 노드 취소면 `AbortError` 를 다시 던진다.
- 자체 타임아웃이면 `CAFE24_TRANSPORT_FAILED` · `MAKESHOP_TRANSPORT_FAILED` 로 끝난다.
- 그 밖의 본문 읽기 실패는 본문을 `null` 로 둔다. 401 · 403 에러 본문을 읽을 때도 같다.

두 클라이언트는 노드 취소 신호로 생긴 `AbortError` 를 통합의 연속 전송 실패 카운터(`consecutive_network_failures`)에 넣지 않는다. 자체 타임아웃은 실제 전송 실패라서 센다. 429 재시도 대기와 401 토큰 갱신 전에는 이전 시도의 타이머와 리스너를 먼저 정리한다. 재시도 호출이 자기 controller 를 새로 걸기 때문이다. 정리하지 않으면 이전 타이머가 이미 끝난 요청을 취소하고 재시도마다 리스너가 쌓인다.

두 클라이언트의 429 재시도 대기와 BullMQ 토큰 갱신 작업 대기(선제 갱신 · 401 반응 갱신)는 노드 취소 신호가 오면 바로 끝난다. 공용 헬퍼 `waitUnlessAborted` 가 기다림을 그만두고 fetch 와 같은 `AbortError` 를 던진다. 429 대기 중에 취소되면 재시도하지 않는다. 기다리던 갱신 작업은 큐에서 지우지 않는다. 큐가 묶이지 않은 in-process 갱신은 노드가 취소돼도 끝까지 기다린다. 두 결정의 이유는 아래 Rationale 에 있다.

[통합 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)에서 호출자가 건 시한(`AbortSignal.timeout`)으로 끊긴 호출은 노드 취소가 아니다. 실행 층은 그 `TimeoutError` 를 `OpFailure`(`timedOut: true`)로 바꾼다. `isUpstreamAbort` 는 노드 신호(`context.abortSignal`)가 중단됐는지만 보므로 시한 초과를 상류 중단으로 세지 않는다. 시한 초과는 연속 전송 실패 카운터에도 넣지 않는다([실행 층 — 결과와 에러](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-RESULT.md#결과와-에러), [통합 상태와 만료 알림](../CLE-INT/CLE-INT-STATUS.md)).

## 구현 현황

「대조일」 은 그 행을 코드와 마지막으로 맞춰 본 날이다. 상태 기호는 ✅ 구현됨, 🚧 부분 구현, ⬜ 구현 전이다.

| 항목 | 상태 | 대조일 | 비고 |
| --- | --- | --- | --- |
| `ExecutionContext.abortSignal?: AbortSignal` 필드 | ✅ | 2026-07-28 | `node-handler.interface.ts`. 분류는 [실행 컨텍스트](CLE-EXEC-CONTEXT.md), 동작 계약은 [노드 취소](CLE-EXEC-CANCEL.md) |
| 규약 신설 | ✅ | 2026-07-28 | [노드 취소](CLE-EXEC-CANCEL.md) |
| HTTP 노드 신호 전파(fetch 연쇄) | ✅ | 2026-12-05 | 노드가 실행 층에 넘긴 취소 신호를 HTTP 전송 경로(`_ops/http-operation.ts`)가 공용 헬퍼 `linkUpstreamAbort` 로 잇는다. 리다이렉트 홉(`followRedirectsSafely`)과 응답 본문 읽기도 같은 controller 신호를 쓴다. 자체 타임아웃 타이머와 리스너는 응답 본문까지 읽은 뒤 `finally` 에서 함께 정리한다. 본문을 읽다가 자체 타임아웃이 지나면 `HTTP_TRANSPORT_FAILED` 로 에러 포트에 간다. 단위 테스트 `http-operation.spec.ts` · `http-request.handler.spec.ts` |
| HTTP 노드 취소 에러 분류(handler 가 `AbortError` 를 엔진까지 전달) | ✅ | 2026-10-10 | catch 가 `isUpstreamAbort` 이면 `AbortError` 를 다시 던진다. 활동 로그는 남기지 않는다(규칙 3). JSON 본문을 읽는 중에 노드 취소 신호로 끊긴 것도 `null` 로 삼키지 않고 다시 던진다. 노드 자체 타임아웃은 `HTTP_TRANSPORT_FAILED` 로 에러 포트에 간다. 2026-10-10 결정(아래 Rationale) |
| AI 노드 신호 전파 | ✅ | 2026-11-14 | AI 에이전트(`ai-turn-executor.ts`)·텍스트 분류기(`text-classifier.handler.ts`)·정보 추출기(`information-extractor.handler.ts`)가 `llmService.chat` 에 `context.abortSignal` 을 넘긴다. AI 에이전트 단일 턴의 롤링 요약 호출도 노드 취소 신호를 받는다. 단일 턴은 `context.abortSignal` 을 `injectMemoryContext`(`ai-memory-manager.ts`)에 넘기고 이 신호는 요약 `chat` 의 `signal` 옵션으로 간다(`agent-memory-injection.ts`). 단서: 멀티턴 재개는 같은 자리에 `ResumableMessageOptions.signal` 을 넘기지만 이 값은 지금 늘 `undefined` 다. 엔진이 재개한 턴에 신호를 넘기지 않아 재개 턴의 요약 호출도 그 턴의 다른 `chat` 호출처럼 앱 타임아웃과 턴 경계의 취소 관측으로 끝난다. 단위 테스트가 세 노드에서 `context.abortSignal` 이 `llmService.chat` 으로 가는지 확인한다. 정보 추출기는 단일 턴과 멀티턴 첫 경로를 모두 확인한다. 롤링 요약 호출은 `ai-agent.memory.spec.ts` 가 확인한다. 단일 턴은 `context.abortSignal` 이 요약 `chat` 까지 가는지 보고, 멀티턴 재개는 `options.signal` 이 있을 때 요약 `chat` 까지 가는지만 본다 |
| AI 노드 취소 에러 분류(handler 가 `AbortError` 를 엔진까지 전달) | ✅ | 2026-10-31 | 세 노드가 LLM 호출의 catch 첫 줄에서 공용 헬퍼 `rethrowIfNodeCancelled`(`shared/llm-cancellation.ts`)를 부른다. 헬퍼는 노드 취소 신호가 켜져 있으면 규칙 3 대로 `AbortError` 를 던지고 신호가 열려 있으면 아무것도 하지 않는다. 부르는 곳은 텍스트 분류기의 chat 호출, 정보 추출기의 단일 턴 호출과 멀티턴 첫 경로(`runTurnWithCollectionRetries`), AI 에이전트 `executeSingleTurn` 의 첫 chat 과 도구 루프 chat 이다. 정보 추출기는 부분 결과를 돌려주기 전에 던지므로 취소된 멀티턴은 스레드 누적과 메모리 추출을 만들지 않는다. 멀티턴 재개 경로에는 신호가 없어 헬퍼가 아무것도 하지 않는다. 앱 수준 타임아웃은 노드 취소 신호를 켜지 않으므로 노드 자신의 실패로 남는다. 대응 요구사항은 [텍스트 분류기 노드](../CLE-NODE-AI/CLE-NODE-CLASSIFIER.md) 와 [정보 추출기 노드](../CLE-NODE-AI/CLE-NODE-EXTRACTOR.md) 에 있다. 단위 테스트 `llm-cancellation.spec.ts`·`text-classifier.handler.spec.ts`·`information-extractor.handler.spec.ts`·`ai-turn-executor.spec.ts` |
| AI 에이전트 통합 도구 호출 신호 전파·취소 에러 분류 | ✅ | 2026-12-05 | Cafe24 · MakeShop 브리지가 도구 호출을 실행 층으로 보낼 때 `ProviderExecCtx.signal` 을 `OpContext.signal` 로 넘긴다(`integration-operation-tool-call.ts`). 신호는 단일 턴이면 `context.abortSignal` 이고 멀티턴 재개 턴이면 `ResumableMessageOptions.signal` 이다. 재개 턴의 신호는 지금 늘 `undefined` 라서 재개 턴의 도구 호출은 이 판정에 닿지 않는다. 브리지는 실행 층이 다시 던진 `AbortError` 를 잡지 않는다. `runProviderTool`(`ai-turn-executor.ts`)은 노드 취소 신호가 켜져 있고 에러가 `isAbortErrorLike` 이면 도구 결과로 바꾸지 않고 다시 던진다. 신호가 열려 있을 때의 `AbortError`(provider 자신의 시간 한도 등)는 도구 실패로 LLM 에 넘긴다. 신호를 쓰는 provider 는 지금 두 브리지뿐이다. 2026-12-05 결정(아래 Rationale). 단위 테스트 `ai-turn-executor.spec.ts` · `integration-tool-bridge.pin.spec.ts` |
| Parallel `cancel-others-on-fail` 통합 | ✅ | 2026-07-28 | `parallel-executor.ts` |
| DB 노드 신호 전파·취소 에러 분류 | ✅ | 2026-11-19 | 사전 확인과 진행 중 쿼리 취소(`database-query.handler.ts`). 취소로 생긴 `AbortError` 는 catch 첫 줄에서 `isAbortErrorLike` 로 판정해 활동 로그 없이 다시 던진다(규칙 3). 취소가 아닌 실패는 `failed` 활동 로그 1건을 남기고 에러 포트로 간다. 단위 테스트 `database-query.handler.spec.ts` |
| Email 노드 신호 전파 | 🚧 | 2026-07-28 | 사전 확인만(`send-email.handler.ts`). 진행 중 SMTP 중단은 일부러 택하지 않았다 |
| MakeShop 노드 신호 전파·취소 에러 분류 | ✅ | 2026-12-03 | `makeshop-api.client.ts` 가 공용 헬퍼로 연쇄하고(이미 취소된 경우 포함) 노드 취소 신호로 생긴 `AbortError` 를 다시 던진다. 타이머와 리스너는 응답 본문까지 유지하고 본문을 읽다 취소된 것도 다시 던진다. 노드 취소는 연속 전송 실패 카운터에 넣지 않는다. `makeshop.handler.ts` 도 그 `AbortError` 를 활동 로그 없이 다시 던진다. 둘 다 있어야 엔진이 `cancelled` 로 분류한다. 429 재시도 대기와 큐 토큰 갱신 대기도 노드 취소로 바로 끝난다(`waitUnlessAborted`) |
| Cafe24 노드 신호 전파·취소 에러 분류 | ✅ | 2026-12-03 | MakeShop 과 같은 구조(`cafe24-api.client.ts`·`cafe24.handler.ts`). 429 재시도 대기와 큐 토큰 갱신 대기도 노드 취소로 바로 끝난다(`waitUnlessAborted`) |
| 통합 operation 실행 층의 중단 분류 | ✅ | 2026-12-05 | `integration-ops.ts` 가 노드 취소(`isAbortErrorLike`)는 결과로 바꾸지 않고 다시 던진다. 활동 로그는 남기지 않는다. 호출자가 건 시한(`TimeoutError`)은 `OpFailure`(`timedOut: true`)로 돌려준다. Cafe24 · MakeShop 노드(2단계)와 AI 에이전트 브리지(3단계)가 이 층을 쓴다. SOP 도구 실행기(6단계)도 이 층을 쓴다. 기준은 [통합 operation 실행 층 — 결과와 에러](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-RESULT.md#결과와-에러). 단위 테스트 `integration-ops.spec.ts` |
| SOP 에이전트 노드 신호 전파·취소 에러 분류 | ✅ | 2026-12-24 | 핸들러(`sop-agent.handler.ts`)는 받은 `options.signal` 을 runner 에 넘기고 `rethrowIfNodeCancelled` 로 `AbortError` 를 다시 던진다. 턴이 모두 재개 턴 경로로 돌고 엔진이 이 경로에서 신호를 넘기지 않아 이 값은 지금 늘 `undefined` 다(규칙 9). [이어받은 첫 턴](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#첫-턴)은 노드를 처음 실행하는 구간에서 돌아 `context.abortSignal` 이 있지만 이 신호도 넘기지 않는다. 진행 중인 턴은 `SOP_LLM_CALL_TIMEOUT_MS` · `toolTimeoutSec` 안에서 끝까지 돌고 종결은 턴 경계에서 엔진이 본다(규칙 12 · 13). 신호가 오면 runner 는 그 신호를 시한과 묶는다. 기준은 [SOP 에이전트 노드 — 실행 「시간 한도와 취소」](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#시간-한도와-취소) |
| 노드 실행 `cancelled` 상태, `AbortError` 분류, dispatch 사전 확인, `execution.node.cancelled` 이벤트 | ✅ | 2026-07-28 | `NodeExecutionStatus.CANCELLED` enum 과 V069 마이그레이션. `markNodeCancelled` 가 `NodeExecution.error` 에 `{ code: 'AbortError', message }` 를 남기고 같은 값을 이벤트 `error` 로 보낸다. 신호 경로 한정이고 실행 중지는 [DB 관측 취소 가드 구현 현황](CLE-EXEC-CANCEL-DBGUARD.md#구현-현황) 이 맡는다 |

dry-run 에서 모의 응답으로 대신한 호출은 외부 I/O 가 없어 진행 중에 끊을 대상이 없다. 이미 취소된 신호는 엔진의 dispatch 직전 확인(규칙 19)이 걸러 낸다.

chat-channel 은 노드가 아니다. `webhook` 트리거의 `config.chatChannel` 변형이고 구현체는 실행 이벤트를 구독하는 나가는 어댑터다. 그래서 신호 연쇄 대상이 아니다. 취소 때 이 어댑터가 할 일은 `execution.cancelled` 를 채널로 보내는 것이다([채팅 채널](../CLE-CHAT/CLE-CHAT-CORE.md)).

남은 과제는 NERV Task 가 추적한다. 시간 한도·안전 종료의 신호 연결(`CLE-T-6WSCPE`)은 2026-11-29 에 구현됐다([노드 취소](CLE-EXEC-CANCEL.md#신호를-만드는-쪽) 규칙 6 · 8). 가드 쪽 과제는 [DB 관측 취소 가드 구현 현황](CLE-EXEC-CANCEL-DBGUARD.md#구현-현황) 에 있다.

## 구현 위치

- `codebase/backend/src/nodes/core/abort-error.util.ts` (`isAbortErrorLike`, 이름으로 `AbortError` 를 가리는 노드 공용 판정. 통합 노드와 AI 노드가 함께 쓴다. 엔진 `isAbortError` 와 같은 판정인지는 `modules/execution-engine/abort-error-parity.spec.ts` 가 고정한다)
- `codebase/backend/src/nodes/integration/_base/abort-cascade.util.ts` (`linkUpstreamAbort`·`isUpstreamAbort`, HTTP Request·Cafe24·MakeShop 공용. `waitUnlessAborted` 는 Cafe24·MakeShop 의 429 대기와 큐 토큰 갱신 대기가 쓴다)
- `codebase/backend/src/nodes/integration/http-request/http-request.handler.ts`
- `codebase/backend/src/nodes/integration/_ops/http-operation.ts` (HTTP 전송 경로. 노드 취소 신호 연쇄와 호출자 시한 판정)
- `codebase/backend/src/nodes/integration/_ops/integration-ops.ts` (Cafe24 · MakeShop 호출의 중단 분류. 노드 취소는 다시 던지고 호출자 시한은 결과로 돌려준다)
- `codebase/backend/src/nodes/integration/_ops/mcp-operation.ts`, `codebase/backend/src/modules/mcp/mcp-interrupt.ts` (SOP 도구 실행기가 부른 외부 MCP 서버 호출의 중단 분류와 신호 연결)
- `codebase/backend/src/nodes/integration/cafe24/cafe24-api.client.ts`, `cafe24.handler.ts`
- `codebase/backend/src/nodes/integration/makeshop/makeshop-api.client.ts`, `makeshop.handler.ts`
- `codebase/backend/src/nodes/integration/database-query/database-query.handler.ts` (취소 판정에 `isAbortErrorLike` 를 쓴다)
- `codebase/backend/src/nodes/ai/shared/llm-cancellation.ts` (`rethrowIfNodeCancelled`, 세 AI 노드 공용. 이름 판정에 `isAbortErrorLike` 를 쓴다)
- `codebase/backend/src/nodes/ai/text-classifier/text-classifier.handler.ts`
- `codebase/backend/src/nodes/ai/information-extractor/information-extractor.handler.ts`
- `codebase/backend/src/nodes/ai/ai-agent/ai-turn-executor.ts` (LLM 호출의 취소 판정과 `runProviderTool` 의 도구 호출 취소 판정)
- `codebase/backend/src/nodes/ai/ai-agent/tool-providers/integration-operation-tool-call.ts` (Cafe24 · MakeShop 브리지가 노드 취소 신호를 실행 층에 넘긴다)
- `codebase/backend/src/nodes/ai/ai-agent/ai-memory-manager.ts`, `codebase/backend/src/nodes/ai/shared/agent-memory-injection.ts` (롤링 요약 `chat` 에 노드 취소 신호를 넘긴다)
- `codebase/backend/src/modules/llm/llm.service.ts` (`chat` 이 타임아웃 신호와 호출자 신호를 `AbortSignal.any` 로 합친다)

## Rationale

### HTTP Request 노드도 노드 취소를 `cancelled` 로 끝낸다

결정일: 2026-10-10

이 규약은 외부 I/O 노드가 취소 때 `AbortError` 를 그대로 던진다고 정했다. 그런데 HTTP Request 노드는 노드 취소 신호로 생긴 `AbortError` 를 전송 실패와 묶어 `HTTP_TRANSPORT_FAILED` 와 에러 포트로 돌려줬다. 그래서 cancel-others-on-fail 로 멈춘 HTTP 분기가 `cancelled` 대신 에러 포트 라우팅(정상 종료)으로 기록됐다. 사용자가 2026-10-10 에 선택지 1 을 승인했다.

- 선택지 1(채택): HTTP Request 노드도 Cafe24·MakeShop 핸들러처럼 노드 취소 신호로 생긴 `AbortError` 를 다시 던진다. 엔진이 노드 실행을 `cancelled` 로 기록한다.
- 선택지 2(기각): 지금 동작을 이 규약의 예외로 적는다. 이렇게 하면 취소된 분기가 에러 포트를 따라 다음 노드를 실행한다. 취소된 분기의 일이 계속되므로 기각했다.

[HTTP Request 노드](../CLE-NODE-INT/CLE-NODE-HTTP.md) 에는 실행 안의 실패를 모두 에러 포트로 보낸다는 원칙이 있다. 이 원칙은 실패 경로를 하나로 모으는 규칙이다. 노드 취소는 규칙 19 의 중단이라 이 원칙의 범위 밖이다. Cafe24·MakeShop 핸들러도 이미 같은 방식으로 취소를 다시 던진다.

노드 자체 타임아웃은 이 결정의 범위 밖이다. 요청 자신의 타임아웃은 노드 취소가 아니므로 그대로 `HTTP_TRANSPORT_FAILED` 로 에러 포트에 보낸다. 두 `AbortError` 는 `upstream.aborted` 로 가른다.

같은 작업에서 세 노드에 따로 있던 연쇄 코드를 공용 헬퍼(`_base/abort-cascade.util.ts`)로 합쳤다. 정리를 controller 의 `abort` 이벤트에 거는 방식은 성공한 요청이 `controller.abort()` 를 부르지 않아 요청마다 노드 취소 신호에 리스너를 남긴다. 그래서 `finally` 에서 리스너를 떼는 형태로 정했다.

### AI 노드는 노드 신호로 취소를 판정한다

결정일: 2026-10-31

규칙 3 은 노드 취소를 `AbortError` 로 엔진에 넘기라고 정한다. 엔진의 `isAbortError` 와 규칙 18 은 `error.name === 'AbortError'` 로 취소를 분류한다. 그런데 설치된 Anthropic SDK 와 OpenAI SDK 는 `signal` 이 취소되면 `APIUserAbortError`(메시지 `Request was aborted.`)를 던지고 이 에러의 `name` 은 `'Error'` 다. 런타임에서 확인한 값이다. fetch 기반 클라이언트는 이름이 `AbortError` 인 DOMException 을 던진다. 그래서 2026-10-31 이전에는 AI 에이전트도 Anthropic·OpenAI 호출이 취소되면 노드 실행이 `failed` 로 기록되고 노드의 에러 처리 정책이 적용됐다. 텍스트 분류기와 정보 추출기는 취소를 `LLM_CALL_FAILED` 실패 출력으로 바꿨다.

- 채택: AI 핸들러가 LLM 호출의 catch 첫 줄에서 `context.abortSignal.aborted` 로 판정하고 규칙 3 대로 감싸 던진다(원래 에러는 `cause`, 메시지는 고정 문구 `LLM call was aborted`). 메시지를 고정하는 것은 취소와 경합한 401·5xx 같은 실패의 프로바이더 문구가 노드 실행의 `error` 와 `execution.node.cancelled` 이벤트로 나가지 않게 하려는 것이다. 세 노드가 공용 헬퍼 `rethrowIfNodeCancelled` 를 쓰고 헬퍼는 이름 판정에 `isAbortErrorLike` 를 쓴다. 엔진의 분류 규칙(규칙 18)은 바꾸지 않는다.
- 기각 A: `LlmService.chat` 이 `opts.signal?.aborted` 일 때 에러를 바꿔 던진다. 이렇게 하면 [LLM 클라이언트](../CLE-AI/CLE-AI-LLM.md) 의 공용 계약이 바뀌어 노드가 아닌 호출자도 영향을 받는다. 또 핸들러는 어차피 에러를 실패 출력으로 바꾸기 전에 취소를 걸러야 하므로 판정이 두 곳으로 나뉜다.
- 기각 B: 에러 이름을 조건으로 거는 판정을 그대로 쓴다(엔진 `isAbortError`, fetch 노드의 `isUpstreamAbort`). 두 판정 모두 이름이 `AbortError` 여야 참이라 Anthropic·OpenAI 의 `APIUserAbortError` 를 놓친다. 이전에 AI 에이전트가 실제로 `failed` 로 기록된 것도 이 때문이다.

판정의 경계는 이렇다. 앱 수준 LLM 타임아웃(`withTimeout`)은 자기 `AbortController` 를 쓰고 노드 취소 신호를 켜지 않는다. 그래서 타임아웃은 계속 노드 자신의 실패다. 사용자 실행 중지는 신호를 만들지 않으므로(규칙 9) 이 판정에 닿지 않고 노드 경계와 턴 경계 확인이 맡는다. 노드 취소 신호가 켜진 뒤 catch 에 닿은 실패는 다른 원인으로 났어도 취소로 기록된다. 그 실패를 에러 포트로 보내면 취소된 분기의 일이 이어진다. 2026-10-10 HTTP Request 결정에서 선택지 2 를 기각한 것과 같은 이유다.

[텍스트 분류기 노드](../CLE-NODE-AI/CLE-NODE-CLASSIFIER.md) 와 [정보 추출기 노드](../CLE-NODE-AI/CLE-NODE-EXTRACTOR.md) 는 같은 작업에서 기존 실패 요구사항의 범위를 좁히고 노드 취소 요구사항을 더했다.

### AI 에이전트 도구 호출은 신호와 에러 이름을 함께 본다

결정일: 2026-12-05

Cafe24 · MakeShop 브리지가 실행 층을 거치면서 노드 취소 신호가 도구 호출까지 간다([통합 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)). 그 전에는 브리지가 신호를 받지 않아 진행 중인 도구 호출이 끊기지 않았고, 취소는 이어지는 LLM 호출의 판정이나 턴 경계가 맡았다. 규칙 3 은 노드 취소를 `AbortError` 로 엔진에 넘기라고 정한다. 그래서 도구 호출이 취소로 끊기면 도구 결과로 바꾸지 않아야 한다.

- 채택: `runProviderTool` 이 노드 취소 신호가 켜져 있고 에러 이름 판정(`isAbortErrorLike`)이 참일 때만 다시 던진다. 실행 층과 Cafe24 · MakeShop API 클라이언트는 노드 취소를 이름이 `AbortError` 인 에러로 던지므로 이름 판정으로 충분하다. 신호가 열려 있을 때의 `AbortError` 는 provider 자신의 시간 한도일 수 있어 도구 실패로 둔다.
- 기각: LLM 호출처럼 신호가 켜진 뒤 catch 에 닿은 예외를 모두 `AbortError` 로 감싼다(`rethrowIfNodeCancelled`). LLM 호출은 SDK 가 취소를 이름이 `'Error'` 인 에러로 던져서 감싸야 했다(위 「AI 노드는 노드 신호로 취소를 판정한다」). 브리지 쪽은 취소가 이미 `AbortError` 로 온다. 브리지의 호출 실패는 예외가 아니라 도구 결과로 돌아와 catch 에 닿지 않으므로 넓혀도 취소로 잡히는 실패가 늘지 않는다.

판정의 경계는 이렇다. 신호가 켜진 뒤 다른 원인으로 끝난 도구 호출은 도구 결과로 LLM 에 간다. 도구 루프가 이어지면 다음 LLM 호출의 판정이 노드를 취소로 끝낸다. 멀티턴 재개 턴은 엔진이 신호를 넘기지 않아 이 판정에 닿지 않는다.

### 응답 본문을 다 읽을 때까지 연쇄를 유지한다

결정일: 2026-11-19

이 규약은 리스너를 응답 본문까지 읽은 뒤에 뗀다고 정했다. 그런데 Cafe24 · MakeShop 클라이언트는 헤더를 받자마자 타이머와 리스너를 떼고 본문은 에러를 삼키는 읽기로 읽었다. 그래서 본문을 읽는 동안에는 노드 취소도 자체 타임아웃도 걸리지 않았고 본문이 멈추면 노드가 끝없이 기다릴 수 있었다. NERV Task `CLE-T-WMH3EK` 에서 정했다.

- 채택: 코드를 고친다. 두 클라이언트도 타이머와 리스너를 본문까지 유지하고 본문 읽기 실패를 노드 취소 · 자체 타임아웃 · 그 밖으로 가른다.
- 기각: 규약을 HTTP Request 한정으로 좁힌다. 문서는 코드와 맞게 되지만 본문 읽기에 상한이 없는 결함이 그대로 남아 기각했다.

HTTP Request 노드는 리스너만 본문까지 유지하고 자체 타임아웃 타이머는 본문을 읽기 전에 지우고 있었다. 같은 날 NERV Task `CLE-T-EFE3BW` 에서 타이머도 본문까지 유지하게 고쳐 세 노드가 같은 형태가 됐다([HTTP Request 노드 — 실행 로직](../CLE-NODE-INT/CLE-NODE-HTTP-EXEC.md#노드-자체-타임아웃이-응답-본문-읽기까지-덮는다)).

노드 취소를 연속 전송 실패 카운터에 넣지 않는 것도 같은 작업에서 정했다. 취소된 형제 분기 셋이 건강한 통합을 `error(network)` 로 떨어뜨리면 안 되기 때문이다.

### 취소된 노드는 429 대기와 큐 토큰 갱신을 기다리지 않는다

결정일: 2026-11-28

Cafe24 · MakeShop 클라이언트는 429 재시도 대기와 BullMQ 토큰 갱신 작업 대기에서 노드 취소 신호를 보지 않았다. 그래서 노드가 취소돼도 `Retry-After` 만큼 자거나 갱신 작업이 끝날 때까지 기다렸다. 2026-11-28 25차 조율 세션에서 권장안대로 진행하기로 했고 NERV Task `CLE-T-PBBFHJ` 에서 고쳤다. 두 대기는 이제 `waitUnlessAborted` 로 노드 취소 신호와 함께 기다린다.

큐 갱신 작업은 취소하지 않는다.

- 채택: 노드는 기다림만 그만두고 갱신 작업은 큐에 남긴다. 만료가 가까워 미리 돌리는 갱신(`proactive` · `background`)의 jobId 는 통합 id 라서 같은 통합의 다른 호출도 같은 작업을 기다린다. 401 을 받고 돌리는 갱신(`reactive_401`)은 호출마다 jobId 가 달라 작업을 나눠 쓰지 않고 통합 행 잠금으로 차례를 지킨다([토큰 자동 갱신 「`reactive_401` 은 고유 jobId 로 중복 제거를 완전히 건너뛴다」](../CLE-INT/CLE-INT-OAUTH-REFRESH.md#reactive_401-은-고유-jobid-로-중복-제거를-완전히-건너뛴다)). 취소는 갱신 실패가 아니므로 대기가 실패했을 때 하던 DB 재조회 판정도 하지 않고 `AbortError` 를 그대로 던진다.
- 기각(작업 제거): 취소된 노드가 갱신 작업을 큐에서 지운다. 같은 작업을 기다리던 다른 호출의 갱신까지 끊기므로 기각했다.

in-process 갱신은 노드 취소 신호와 함께 기다리지 않는다.

- 채택: 큐가 묶이지 않은 경로(테스트 · 설정 누락)의 갱신은 끝까지 기다린다. 이 갱신은 호출부가 잡은 `withIntegrationLock` 안에서 돈다.
- 기각(in-process 갱신도 겨루기): 노드가 중간에 손을 떼면 잠금은 풀리는데 갱신은 계속 돈다. 그 사이 다음 호출이 같은 리프레시 토큰으로 겹쳐 갱신할 수 있어 기각했다.

### 이웃 문서의 정합은 따로 맡긴다

결정일: 2026-10-10

2026-10-10 개정과 2026-10-31 AI 노드 취소 판정에 맞춰 이웃 문서를 고치는 일은 NERV Task `CLE-T-GZRYQ3` 가 맡았다. 2026-11-19 차수에 [통합 노드 공통](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md) · [노드 출력 규약 — 포트 · 흐름 상태 · 에러](../CLE-NODE/CLE-NODE-OUTPUT-FLOW.md) · [에러 코드 카탈로그 — 워크플로우 실행](../CLE-API/CLE-API-ERRCODES-EXEC.md) · [AI 노드 공통](../CLE-NODE-AI/CLE-NODE-AI-COMMON.md) · [Cafe24 노드](../CLE-NODE-INT/CLE-NODE-CAFE24.md) · [MakeShop 노드](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md) · [Database Query 노드](../CLE-NODE-INT/CLE-NODE-DBQUERY.md) · [통합 상태와 만료 알림](../CLE-INT/CLE-INT-STATUS.md) · [통합 관리](../CLE-INT/CLE-INT-MANAGE.md) 를 이 규약에 맞췄다.

