---
id: "CLE-API-EGRESS-NODEOUTPUT"
title: "응답 자격 증명 마스킹 — 노드 출력과 설정"
type: "convention"
version: 2
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-API-EGRESS-SURFACE"
ancestors: ["CLE-VISION", "CLE-API", "CLE-API-EGRESS", "CLE-API-EGRESS-SURFACE"]
area: "CLE-API"
content_hash: "d2e406209ad14f597f2dde1d174f154399aa55eebaa39d671528fc922cf429d0"
read_as: "approved_fallback"
task: "CLE-T-1E6YFR"
source_paths: []
mirror_sha256: "f8c99d9f1d38c512d3c52e87f7847f2e1eb550bc8a48bd24ed6320df08f3c3ad"
etag: "sha256-ade99f101f94418af42b349502bef9d1932ab5c307c4e317db5dafd7271c2334"
---
## 개요

이 문서는 [응답 자격 증명 마스킹 — 실행 표면](CLE-API-EGRESS-SURFACE.md) 의 하위 문서다. 외부 `nodeOutput` 허용 목록(§3.8)과 노드 설정 에코 `config`(§3.9)의 마스킹을 정한다. §N 은 옛 스펙 절 번호다. 「규칙 N」 과 §1 · §2 는 [응답 자격 증명 마스킹](CLE-API-EGRESS.md) 에 있고 §5 ~ §7 은 [재제출 거부와 마스커 좌표계](CLE-API-EGRESS-PIPELINE.md) 에 있다.

## 3.8 외부 `nodeOutput` 의 fail-closed 허용 목록

결정일: 2026-08-23

2026-08-24 에 보완했다.

옛 방어는 deny-list(`EXTERNAL_STRIPPED_FIELDS = ['llmCalls']`) 한 칸이라 새 핸들러 키가 기본으로 통과했다. 실제로 엔진 내부 `_retryState`(`NodeExecution.outputData` 에 저장)가 그렇게 나가고 있었다. 런타임 fail-closed 허용 목록(`allowlistNodeOutputKeys`)을 도입했다.

| 표면 | 상태 | 근거 |
|---|---|---|
| EIA 단발 상태 조회 입력 대기 `nodeOutput` | **fail-closed 허용 목록** | 노드 출력(`NodeHandlerOutput`) 형태라 키 집합이 타입에 묶인다 |
| EIA 단발 상태 조회 종결 `result` | deny-list 유지 (**의도적 제외**) | `Execution.outputData` 는 작성자가 정의한 워크플로우 출력이다. 허용 목록을 걸면 정상 데이터가 잘린다 |
| EIA 단발 상태 조회 종결 `error` | deny-list 유지 (**의도적 제외**) | 위와 같다(자유 형식 에러 payload) |
| SSE·fanout `waiting_for_input` 의 `nodeOutput`, `buttonConfig.nodeOutput` | **fail-closed 허용 목록** (2026-08-23) | 같은 `nodeOutput` 이니 같은 강도여야 한다. `emitExecutionEvent`·`emitNodeEvent` 가 `toFanoutEnvelope` 한 함수를 함께 쓰는 단일 관문이라 호출부 변경 없이 닫혔다 |
| SSE·fanout `execution.node.completed`·`.failed` 의 **`envelope.output`** | **fail-closed 허용 목록** (2026-08-24) | 같은 `NodeExecution.outputData` 를 **다른 키**로 싣는다. 같은 관문에서 같은 목록으로 닫았고 기본 출력에도 건다 |

- **내부 WebSocket(에디터)은 대상이 아니다.** `toFanoutEnvelope` 를 부를 때 wire 이벤트 봉투는 이미 `broadcastToChannel` 로 나갔고 fanout 은 새 복제본을 좁힌다. 에디터 디버깅 가치를 지키는 strip-only 결정(§5)이 그대로다.
- **외부 수신자에게는 동작 변경이다.** SSE·채팅 채널로 나가는 `execution.node.completed`·`.failed` payload 의 `output` 최상위에서 목록 밖 키가 사라진다. EIA 알림 웹훅은 영향 밖이다(`FANOUT_EVENTS` 허용 목록 5종 `waiting_for_input`, `completed`, `failed`, `cancelled`, `ai_message` 에 `node.*` 가 없다). 과거 응답에는 `_retryState` 같은 엔진 내부 필드가 이미 나갔을 수 있고 그것을 닫는 것이 이 변경의 목적이다. 알려진 소비처(웹채팅 위젯, 채팅 채널 렌더러)는 실측상 영향이 없지만 **제3자 웹훅 구독자는 확인 범위 밖**이다.
- **남은 위험은 하나다.** `ai-turn-orchestrator.service.ts` 의 `finalAdapted ?? context.nodeOutputCache[node.id]` 폴백은 평탄한 view 를 `outputData` 로 쓸 수 있다(e2e 285건에서는 나타나지 않았다). 그 형태가 오면 목록 밖 키가 떨어지는 것이 fail-closed 의 정의이고 그 동작을 캐너리가 고정한다. "평탄한 view 를 `outputData` 로 영속하는 것이 옳은가" 는 영속 계약 문제라 별건으로 추적한다.
- 노드 출력과 도메인 값(`output` 필드)의 구분은 [노드 출력 규약 「Principle 0. 노드 출력의 다섯 필드」](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-0-노드-출력의-다섯-필드) 가 정본이다.

허용 목록은 세 갈래다.

| 갈래 | 키 | 무엇이 지키나 |
|---|---|---|
| 노드 출력 공개 키 | `config`·`output`·`meta`·`port`·`status`. AI 노드의 `config` 는 이 목록을 지난 뒤 다시 뺀다([실행 표면 §3.13](CLE-API-EGRESS-SURFACE.md#313-외부로-나가는-ai-노드의-설정과-시스템-메시지)) | **컴파일 시점 assertion**. 그 타입에 공개 키가 늘면 빌드가 깨진다 |
| wire 전용 (위젯 파서) | `formConfig`·`conversationConfig`·`buttonConfig`·`interactionType` | 리터럴 테스트, `NodeHandlerOutput` 키와 이름이 겹치면 빌드가 깨지는 assertion |
| wire 전용 (채팅 채널 렌더러) | `payload`·`title`·`rendered`·`nodeType` | 리터럴 테스트, `NodeHandlerOutput` 키와 이름이 겹치면 빌드가 깨지는 assertion |

- 뒤 두 갈래는 노드 출력 타입에 없다. 그래서 막는 수단이 둘로 나뉜다(2026-11-06).
  - 목록이 줄어드는 것은 **리터럴 테스트**가 막는다. 목록에서 파생한 fixture 는 목록이 줄면 케이스도 함께 줄어 조용히 통과한다(실측으로 확인한 형태).
  - 이름 충돌은 **컴파일 시점 assertion** 이 막는다. `NodeHandlerOutput` 의 키(엔진 내부 `_resumeState`·`_retryState` 포함)가 wire 전용 8키와 겹치면 빌드가 깨진다. 8키의 리터럴 union 과 `NODE_OUTPUT_ALLOWED_KEYS` 배열은 양방향으로 묶어 둘이 어긋나면 빌드가 깨진다.
- **이름 기반 허용 목록의 한계.** 허용 목록은 키 이름만 본다. 엔진 내부 필드가 wire 전용 8키와 같은 이름으로 `nodeOutput` 최상위에 붙으면 목록을 통과한다. `NodeHandlerOutput` 타입에 선언된 필드는 위 assertion 이 막는다. 타입 밖에서 붙는 필드는 막지 못한다. 그래서 리뷰에서 두 가지를 확인한다.
  - (가) `nodeOutput` 최상위에 새 필드를 붙일 때 이름이 wire 전용 8키와 겹치지 않는가.
  - (나) 새 발행 경로가 `toFanoutEnvelope` 를 지나는가. 타입과 소스 스캔 테스트가 막지만 별칭을 거친 단언은 막지 못한다(§6).
- 채팅 채널 4키를 표면별 별도 목록으로 가르지 않았다. Discord·Telegram·Slack 렌더러는 `nodeOutput` 을 평탄한 옛 형태(`nodeOutput.rendered` 등)로 읽고 위젯은 `output.rendered` 처럼 한 겹 아래로 읽는데 목록을 표면별로 나누면 손으로 맞출 지점이 둘 생긴다. 표면을 열거하는 것과 같은 이유로 **목록은 하나, 갈래는 주석**으로 둔다.
- **이름이 겹치는 두 쌍을 갈라 둔다.**
  - `nodeOutput.nodeType`(카드 렌더 서브타입 `chart`·`table`·`carousel`, 외부 노출 대상)은 wire 최상위 `waitingNodeType`(`node.type`, 외부 소비 매핑 없는 WebSocket 내부 부가 식별자)과 **다른 필드**다. 값 공간이 겹쳐 오독하기 쉽지만 담긴 객체가 다르다. 엔진은 `nodeOutput` 안에 `nodeType` 을 넣지 않으며 허용 목록 항목은 렌더러의 방어적 읽기를 깨지 않으려는 예방적 허용이다([WebSocket 이벤트와 명령](CLE-API-WS-EVENTS.md)).
  - `nodeOutput.payload`(핸들러가 만든 옛 카드 렌더 데이터)는 알림 웹훅 페이로드 최상위 `payload` 와 **같은 키 이름이지만 중첩 수준이 다른 별개 필드**다. 웹훅 wire 에서는 `<봉투>.payload.….nodeOutput.payload` 로 같은 이름이 두 층에 실린다.
- 작성자 설정에 값으로 박힌 시크릿은 여전히 값·키 기반 마스킹 소관이다.

## 3.9 노드 설정 에코 `config`

결정일: 2026-08-24

노드 핸들러가 노드 출력에 싣는 실행 시 설정(설정 에코, `NodeHandlerOutput.config`)이다. 실행 상세의 설정 탭이 이 값을 보이고 뷰어도 그 탭을 본다([실행 내역](../CLE-EXEC/CLE-EXEC-HISTORY.md)).

- **DB 에는 원문으로 저장하고 나가는 자리에서만 가린다.** REST 는 `redactStoredDataForResponse`, WebSocket 은 `maskWireEnvelope` 이고 둘 다 공유 `deepRedactSecrets*` 를 쓴다. `Execution.error`·`outputData` 가 이미 따르던 egress-only 원칙(§1.1)에 설정 에코도 맞췄다.
- **표현식은 원문을 읽는다.** 그래서 DB 를 직접 읽는 사람은 원문을 본다. 엔진 경계 마스킹을 없앤 경위는 Rationale "설정 에코의 경계 마스킹을 없앤 이유" 에 있다.
- **안전 전제**는 두 마스커의 키 축이 어긋나지 않는 것이다. §7 의 포함 관계 캐너리가 이를 확인한다.

이 변경의 대가는 둘이다.

1. **같은 워크스페이스 안 노드 사이 자격 증명 전달.** 표현식이 `config` 를 원문으로 읽으므로 작성자는 한 노드의 `config.apiKey` 를 다른 노드 본문에 실어 제3자 엔드포인트로 보낼 수 있다. 예전 경계 마스킹이 이 경로도 막았지만 그 차단은 기능 결함의 부산물이었다(정상 워크플로우도 함께 깨졌다). 워크플로우 작성 권한이 있는 사용자는 애초에 노드 설정에서 그 자격 증명을 볼 수 있다. 워크스페이스 경계는 넘지 않는다.
2. **생성 시점 한 곳의 안전(safe-by-construction)에서 출구마다 지키는 안전(safe-by-convention)으로 바뀌었다.** `NodeHandlerOutput.config` 에는 원문과 마스킹 값을 가르는 브랜딩이 없어 두 관문을 우회하는 새 출구가 생겨도 컴파일러가 잡지 못한다. 지금 출구는 둘이고 둘 다 공유 마스커를 지난다(실측). **새 출구를 여는 사람은 이 절을 읽어야 한다.**

두 대가는 자격 증명이 노드 `config` 에 평문 문자열로 앉는 자리에서만 생긴다. 그 자리는 좁다.

| 노드·모드 | 해당 여부 | 이유 |
|---|---|---|
| Send Email | 해당 없음 | 자격 증명은 `integrationId` 가 가리키는 통합에서 오고 `config` 에 앉지 않는다([Send Email 노드](../CLE-NODE-INT/CLE-NODE-EMAIL.md)) |
| HTTP Request `authentication='integration'` | 해당 없음 | 같은 `integrationId` 간접화다. 설정 에코는 필드를 명시 열거하고 `url` 은 `sanitizeUrlCredentials` 결과로 바꾼다([HTTP Request 노드](../CLE-NODE-INT/CLE-NODE-HTTP.md)) |
| HTTP Request `authentication='custom'` | **남는 표면** | 사용자가 `headers`·`body` 에 값을 직접 적는 모드다. 스키마가 없어 간접화할 참조도 없다 |

- 간접화(`llmConfigId`·`integrationId`)는 이미 표준이다. 남은 과제는 사용자 자유 입력 자리를 다루는 일이고 이 좁힌 형태로 후속 작업에 올렸다.
- 새 핸들러와 통합이 `config` 에 시크릿 평문을 싣지 않게 하는 것은 이와 별개인 상시 불변식이다([노드 출력 규약 — 설정 에코 「Principle 7. 설정 에코 원칙」](../CLE-NODE/CLE-NODE-OUTPUT-ECHO.md#principle-7-설정-에코-원칙)).
- **외부로 나가는 AI 노드의 `config` 는 가리지 않고 키째 뺀다(2027-01-01).** 화면을 그리는 노드의 `config` 는 그대로 싣는다. 기준과 근거는 [실행 표면 §3.13](CLE-API-EGRESS-SURFACE.md#313-외부로-나가는-ai-노드의-설정과-시스템-메시지) 에 있다.

## 구현 위치

전체 목록은 [응답 자격 증명 마스킹 §구현 위치](CLE-API-EGRESS.md#구현-위치) 에 있다.

- `codebase/backend/src/shared/utils/strip-external-only-fields.ts`
- `codebase/backend/src/shared/utils/redact-stored-error.ts` (`redactStoredErrorForResponse`, `redactStoredDataForResponse`)
- `codebase/backend/src/modules/websocket/websocket.service.ts` (`sanitizePayloadForWs`, `CREDENTIAL_KEY_PATTERN`, `MAX_SANITIZE_DEPTH`, `toFanoutEnvelope`, `maskWireEnvelope`, `emitKbEvent`, `emitBackgroundRunEvent`, `emitSopTraceEvent`)
- `codebase/backend/src/modules/websocket/websocket-events.types.ts` (`FanoutEnvelope`, `FanoutExecutionChannelEvent`)
- `codebase/backend/src/nodes/core/node-output-allowlist.ts` (`NODE_OUTPUT_ALLOWED_KEYS`, wire 전용 키 이름 충돌 assertion, `narrowExternalNodeOutput`)
- `codebase/backend/src/nodes/core/node-component.registry.ts` (`NodeComponentRegistry`. 노드 종류의 노드 카테고리)

## Rationale

### 설정 에코의 경계 마스킹을 없앤 이유

결정일: 2026-08-24

예전에는 엔진 경계(`handler-output.adapter.ts` 의 `maskSensitiveFields`)에서 설정 에코를 저장 전에 가려 DB·WebSocket·REST 모든 경로가 가린 값을 받았다. 그런데 표현식 컨텍스트(`expression-resolver.service.ts`)가 같은 `config` 를 읽는다. `migrate-node-output-refs.ts` 가 사용자를 `$node["X"].config.<field>` 참조로 옮겨 놓은 뒤라 리터럴 `****abcd` 가 워크플로우에 흘러들었다. 그래서 경계 마스킹을 없애고 나가는 시점 마스킹만 남겼다(§3.9). 설정 탭의 안전성 결론은 그대로다. 그 엔드포인트가 REST 나가는 관문을 지나므로 뷰어가 보는 값은 여전히 가려진다. 바뀐 것은 어디서 가리느냐다. 이 변경의 대가 두 가지는 §3.9 에 적었다.

### 허용 목록 확대를 한때 미뤘다가 닫은 경위

결정일: 2026-08-23

2026-08-24 에 닫았다.

2026-08-23 초판의 "REST 와 SSE 는 같은 강도다" 는 구현보다 넓은 서술이었다. 입력 대기의 두 자리는 닫혔지만 `execution.node.completed`·`.failed` 는 같은 `NodeExecution.outputData` 를 `output` 이라는 다른 키로 최상위에 싣는다. 발행 지점은 6곳이다(`execution-engine` 2, `form-interaction` 1, `button-interaction` 1, `ai-turn-orchestrator` 2).

그때 미룬 근거는 버튼 재개 경로의 평탄한 record(`{type, buttonId, …}`)에 정본 목록을 걸면 `{}` 가 된다는 측정이었다. 그 record 는 메모리 `nodeOutputCache` 에만 들어간다. `nodeExec.outputData` 에 들어가는 것은 `buildResumedStructuredOutput(...)` 이 만든 노드 출력이라 키가 모두 목록 안이다. e2e 뒤 DB 의 `node_execution.output_data` 93행을 조회해 평탄한 record 가 한 행도 없음을 확인하고(2026-08-24) 같은 목록을 그대로 걸었다. 처음에는 "그 객체에 목록을 걸면 어떻게 되나" 를 쟀다. 물었어야 할 것은 "그 객체가 이 표면에 도달하나" 였다.
