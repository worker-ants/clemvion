---
id: "CLE-API-WS-EVENTS-EXTERNAL"
title: "WebSocket 이벤트 — 외부 표면 매핑"
type: "design"
version: 1
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-API-WS-EVENTS"
ancestors: ["CLE-VISION", "CLE-API", "CLE-API-WS-EVENTS"]
area: "CLE-API"
content_hash: "2044294e73b94e64b83cff54de6447ad54965d8433a0fdb9448b1f1ff2c6c9d4"
read_as: "approved_fallback"
task: "CLE-T-VY0N5B"
source_paths: []
mirror_sha256: "85a55be769b8d7ba8210d49ecc93ef2d410d2117f6852cea870027d648e33c29"
etag: "sha256-89782bcd1695be4bead1cb87355e9835cfb0972e9234cef146c3bddd1267209f"
---
> 구현 상태: 구현됨 (`execution.paused` 이벤트는 미구현) · 상위: [WebSocket 이벤트와 명령](CLE-API-WS-EVENTS.md)

## 개요

이 문서는 [WebSocket 이벤트와 명령](CLE-API-WS-EVENTS.md) 의 하위 문서다. 내부 WebSocket 의 명령 · 이벤트가 외부 External Interaction API 표면에서 어떻게 보이는지의 매핑 표와 규약을 정한다.

## 7. 외부 표면 매핑 (External Interaction API)

[External Interaction API](../CLE-IX/CLE-EIA.md) 는 외부 호출자가 WebSocket 대신 REST·SSE·EIA 알림 웹훅으로 같은 명령과 이벤트를 주고받게 한다. 두 표면의 뜻이 갈리지 않도록 **이 절의 매핑 표가 권위**이고 EIA 쪽 매핑 표는 이 표와 맞아야 한다.

**Client → Server 명령 매핑**

| 내부 WebSocket 명령 | 외부 REST 명령 (`POST /api/external/executions/:id/interact` 의 `body.command`) | 비고 |
|---|---|---|
| `execution.submit_form` | `submit_form` | 본문의 `formData` 가 외부에서는 `data`. SOP 에이전트 노드의 확인 카드 응답도 이 명령의 `{ executionId, formData }` 를 그대로 쓰고 `formData` 에 `{ decision, caseId, actionId, version, changes? }` 를 싣는다. 클라이언트 `toolCallId` 는 다시 들이지 않는다([응답](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#응답)) |
| `execution.click_button` | `click_button` | 같은 페이로드 |
| `execution.submit_message` | `submit_message` | 같은 페이로드 |
| `execution.end_conversation` | `end_conversation` | 같은 페이로드 |
| `execution.retry_last_turn` | 외부 미노출 (앞으로 노출 예정) | 내부 화면 한정. 외부에 노출하려면 토큰 권한, EIA 알림 웹훅 정합, 재시도 횟수 제한을 따로 정해야 한다([마지막 턴 재시도](CLE-API-WS-EVENTS-COMMANDS.md#24-마지막-턴-재시도-executionretry_last_turn)) |
| `execution.stop` _(WebSocket 명령 비채택)_ | `cancel` (또는 별칭 `POST /api/external/executions/:id/cancel`) | WebSocket 명령은 채택하지 않았고 개념(실행 중단)만 매핑한다. 내부·외부 모두 REST 다. `force` 옵션은 외부에서 지원하지 않는다 |
| `execution.start` _(WebSocket 명령 비채택)_ | 외부 미지원 | 내부는 REST `POST /api/workflows/:id/execute`, 외부는 웹훅 트리거로 실행을 시작한다 |
| `execution.continue` / `execution.step` | 외부 미지원 | 디버깅 전용이고 화면·내부 한정(브레이크포인트 로드맵, 미구현) |
| `auth.refresh` _(in-band 갱신 비채택)_ | 해당 없음 | 외부는 실행 단위 토큰 `iext_*` 전용 갱신 엔드포인트(`/refresh-token`)를 쓴다 |
| `subscribe` / `unsubscribe` | 해당 없음 | 외부는 실행 토큰 자체가 암묵적 구독이다 |

**Server → Client 이벤트 매핑**

| 내부 WebSocket 이벤트 | SSE 이벤트 이름 (`/api/external/executions/:id/stream`) | EIA 알림 웹훅 `type` |
|---|---|---|
| `execution.started` | `execution.started` | 없음 (외부 구독 불가, 잡음) |
| `execution.node.started` | `execution.node.started` | 없음 |
| `execution.node.completed` | `execution.node.completed` | 없음 |
| `execution.node.failed` | `execution.node.failed` | 없음 |
| `execution.node.skipped` | `execution.node.skipped` | 없음 |
| `execution.node.cancelled` | `execution.node.cancelled` | 없음 |
| `execution.paused` _(계획, 미구현)_ | `execution.paused` | 없음 (디버깅 전용) |
| `execution.waiting_for_input` | `execution.waiting_for_input` | `execution.waiting_for_input` |
| `execution.resumed` (일시 신호) | `execution.resumed` | 없음 (일시 신호라 보내지 않는다) |
| `execution.user_message` | `execution.user_message` | 없음 (라이브 조기 노출 신호, `tool_call_*` 와 같은 부류라 보내지 않는다) |
| `execution.ai_message` | `execution.ai_message` | `execution.ai_message` (선택 구독) |
| `execution.message` | `execution.message` | 없음 (허용 목록 밖. 보내지 않는다) |
| `execution.tool_call_started` | `execution.tool_call_started` | 없음 |
| `execution.tool_call_completed` | `execution.tool_call_completed` | 없음 |
| `execution.sop_trace` | 없음 (내부 전용) | 없음 (내부 전용) |
| `execution.completed` | `execution.completed` | `execution.completed` |
| `execution.failed` | `execution.failed` | `execution.failed` |
| `execution.cancelled` | `execution.cancelled` | `execution.cancelled` |
| `replay.unavailable` _(native WebSocket 에는 없다. 버퍼 없이 `execution.snapshot` 으로 대신한다)_ | `execution.replay_unavailable` **(구현됨, SSE 연결 시작 때와 스트림 도중)**. 보내는 경우는 [EIA 수신 API — SSE 이벤트 스트림 「스트림 규칙」](../CLE-IX/CLE-EIA-INBOUND-STREAM.md#스트림-규칙) 에 있다 | 없음 |

- `execution.message` 는 엔진이 다른 실행 이벤트와 같은 발행 함수(`emitExecution`)로 보낸다. 현재 구현에서는 내부 WebSocket 채널에도 실리고 SSE 로 나간다.
- `execution.sop_trace` 는 외부 fanout 에 넣지 않는다. 절차 id · 판단 근거 · 도구 인자 · 소유권 판정이 들어 있어 웹채팅 위젯이 받는 SSE 로 나가면 안 된다([SOP 추적과 평가](../CLE-SOP/CLE-SOP-EVAL.md#추적-이벤트는-외부-표면으로-보내지-않는다)).
- SOP 에이전트 노드의 `sop_confirmation` 대기는 외부 표면에서 `ai_conversation` 으로 합친다. 외부 `execution.waiting_for_input` 의 대기 유형 값은 늘지 않는다([대기 유형 레지스트리](../CLE-IX/CLE-IX-TYPES.md), [표면별 표시와 응답](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#표면별-표시와-응답)).

**핵심 규약**

- **`seq` 를 함께 쓴다.** SSE 의 `id:` 필드와 EIA 알림 웹훅 페이로드의 `seq` 는 WebSocket 이벤트 봉투의 이벤트 순번과 같은 값이다([External Interaction API 「이벤트 순번을 SSE 와 알림이 같이 쓴다」](../CLE-IX/CLE-EIA.md#이벤트-순번을-sse-와-알림이-같이-쓴다)). `execution.snapshot` 과 `execution.sop_trace` 는 순번을 받지 않는다. 순번 카운터를 올리지 않으므로 SSE 순번에 빈자리를 만들지 않는다.
- **5분 버퍼는 SSE 쪽에 있다.** `seq` 기반 5분 SSE 재전송 버퍼는 Redis Stream 이다(`sse-replay-buffer.ts`). SSE 어댑터(`sse-adapter.service.ts`)가 외부 클라이언트의 `Last-Event-Id` 로 그 버퍼에서 `seq > Last-Event-Id` 인 이벤트를 다시 보낸다. 버퍼의 키와 수명은 [EIA 데이터와 흐름](../CLE-IX/CLE-EIA-DATA.md) 이 정한다. native WebSocket 은 버퍼 없이 `execution.snapshot` 으로 대신한다. 두 전송은 같은 `seq` 공간만 공유하고 버퍼는 공유하지 않는다.
- **트랜잭션 커밋 뒤에 발행한다.** 실행 이벤트의 커밋 후 발행 규약은 SSE 와 EIA 알림 웹훅에도 그대로 적용된다([External Interaction API](../CLE-IX/CLE-EIA.md) 의 트랜잭션과 발송 순서).
- **단일 구현 경로**: 외부 표면은 내부 WebSocket 의 명령·이벤트 처리 경로를 facade 로 감싼 형태로만 구현한다. 두 표면이 갈라지면 유지 부담이 생긴다([External Interaction API 「단일 싱크와 외부 facade」](../CLE-IX/CLE-EIA.md#단일-싱크와-외부-facade), [EIA 수신 API — SSE 이벤트 스트림 「외부 WebSocket 채널은 보류한다」](../CLE-IX/CLE-EIA-INBOUND-STREAM.md#외부-websocket-채널은-보류한다)).
- 외부 WebSocket 채널 신설은 v1 에서 보류했다. 보류 사유와 다시 논의할 조건은 [EIA 수신 API — SSE 이벤트 스트림 「외부 WebSocket 채널은 보류한다」](../CLE-IX/CLE-EIA-INBOUND-STREAM.md#외부-websocket-채널은-보류한다) 에 있다.

## 구현 위치

- `codebase/backend/src/shared/utils/strip-external-only-fields.ts`
- `codebase/backend/src/modules/external-interaction/sse-adapter.service.ts` (SSE 매핑, 재전송 실행)
- `codebase/backend/src/modules/external-interaction/sse-replay-plan.ts` (재전송 판정)
- `codebase/backend/src/modules/external-interaction/sse-replay-buffer.ts` (재전송 버퍼 Redis Stream)
- `codebase/backend/src/modules/external-interaction/sse-signal-bus.ts` (인스턴스 사이 전달)

## Rationale

`execution.sop_trace` 에 순번을 배정하지 않는 이유는 부모 문서의 [`execution.sop_trace` 에는 seq 를 배정하지 않는다](CLE-API-WS-EVENTS.md#executionsop_trace-에는-seq-를-배정하지-않는다)에 있다.
