---
id: "CLE-UI-I18N-GUARD"
title: "다국어 — 자동 가드"
type: "convention"
version: 3
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-UI-I18N"
ancestors: ["CLE-VISION", "CLE-UI", "CLE-UI-I18N"]
area: "CLE-UI"
content_hash: "c8de225766fb8e59f6b0feb101aeb5a2440af199def6e943a27df8a5ea9ebeb9"
read_as: "approved_fallback"
task: "CLE-T-J2CN91"
source_paths: []
mirror_sha256: "a1e310f533ae7cb9af2039f5265fe59d12cbcb5b041dabf179963ce6030f15fe"
etag: "sha256-68637bca6a82f6d7a6379bd0674fa1a4a727902d702e937d9171bf768c3ab4fb"
---
## 개요

이 문서는 [다국어와 화면 문구](CLE-UI-I18N.md) 의 하위 문서다. 부모 규약을 검사하는 자동 가드의 위치와 종류 및 가드를 둔 이유를 다룬다. 「규칙 N」 은 부모 [규칙](CLE-UI-I18N.md#규칙) 의 번호이고 「동반 갱신 N」 은 부모 [동반 갱신 규율](CLE-UI-I18N.md#동반-갱신-규율) 의 번호다.

## 자동 가드 요약

| 규칙 | 가드 위치 | 가드 종류 |
| --- | --- | --- |
| 1(화면 문자열 하드코딩) | `hardcoded-korean-ratchet.test.ts` 의 baseline 단방향 래칫(`hardcoded-korean-baseline.json`) | 단방향 래칫. 파일별 한국어 수가 baseline 을 넘거나 새 파일에 한국어 줄이 생기면 실패한다 |
| 2(ko/en 동등성) | `i18n.test.ts` 의 `dict parity (ko ↔ en)` | 빌드 실패 |
| 2(위젯 화면 틀 ko/en 동등성) | 위젯 로컬 카탈로그 동등성 테스트(`catalog.test.ts`, [웹채팅 위젯](../CLE-WEBCHAT/CLE-WEBCHAT-WIDGET.md)) | 빌드 실패 |
| 3(백엔드 라벨 매핑) | `backend-labels.test.ts` 의 `backend-labels parity`. 백엔드 `*.schema.ts` 에서 정적으로 뽑은 `warningRules[].message`·`NodeMetadata.label`·`NodeMetadata.description` 과 매핑 표 키의 차집합을 본다. 정적 파싱이라 동적 메시지(`` `${...}` ``), 명령형 `validateConfig` 반환, import 한 상수는 보지 못한다. 캔버스 저장을 거부하는 고정 문구는 같은 테스트가 손으로 적은 목록을 서버 소스와 `WARNING_KO` 에 대조하고([워크플로우 에디터 §저장이 거부되거나 실패할 때](../CLE-WF/CLE-WF-EDITOR.md#저장이-거부되거나-실패할-때)) 문서 처리 에러 문구는 서버 소스에서 읽어 `DOCUMENT_ERROR_KO` 에 대조한다 | 빌드 실패 |
| 4(`ui.*` 메타 매핑) | `ui-label-parity.test.ts`. 백엔드 `*.schema.ts` 를 문자열로 읽어 정규식으로 `label`·`hint`·`group`·`itemLabel` 리터럴을 뽑고(`z.toJSONSchema` 런타임 덤프가 아니라 정적 파싱이라 `label: someConst` 같은 동적 표현은 보지 못한다), `LABEL_KO`·`OPTION_LABEL_KO`·`NODE_LABEL_KO`·`HINT_KO`·`GROUP_KO`·`ITEM_LABEL_KO` 에 있는지 본다. [인터랙션 타입 레지스트리](../CLE-IX/CLE-IX-TYPES.md) 와 같은 "갱신 위치 여럿을 함께 바꾼다" 원칙이다 | 단방향 래칫. `KNOWN_MISSES` baseline 을 넘으면 빌드 실패 |
| 5(코드·동적 메시지 매핑) | `backend-labels.test.ts` 의 그래프 경고 규칙 ID 동등성(`GRAPH_WARNING_RULES_BY_TYPE` 의 규칙, 그래프 수준 규칙(`UNESCAPABLE_CYCLE_RULE_ID`), 테스트의 백엔드 전용 목록에 등록한 규칙의 `ruleId` 가 모두 `GRAPH_WARNING_KO` 에 있는가. 백엔드 전용 규칙은 그 목록에 등록해야 가드가 본다. [그래프 경고 규칙](../CLE-WF/CLE-WF-WARN.md) 참고)과 등록 에러 코드 동등성(사용자 노출용으로 등록한 코드, 처음은 `GRAPH_VALIDATION_FAILED`, 이 `ERROR_KO` 에 있는가). 어시스턴트 SSE `error` 코드는 위 등록 코드 집합에 들어가지 않는다. 백엔드 테스트(`workflow-assistant-stream-errors.spec.ts`)가 프론트엔드 소스의 `ERROR_MESSAGE_KEYS` 리터럴을 읽어 백엔드 문구 표와 맞춘다. 프론트엔드만 바꾼 변경에서도 이 테스트가 돈다. 코드마다 사전 문구가 나오는지는 프론트엔드 테스트(`assistant-message-error.test.tsx`)가 따로 본다. 통합 화면 에러 코드는 `integration-error-codes.test.ts` 가 코드마다 사전 키를 단언하고 매핑 값의 타입(`TranslationKey`)이 사전에 없는 키를 타입 검사에서 막는다. 연결 테스트의 전송 · MCP 실패 코드와 이유 코드는 프론트엔드 `connection-test-codes.contract.test.ts` 가 백엔드 상수와 대조한다. 공용 코드 매핑은 프론트엔드 `server-error-messages.test.ts` 가 영문 응답 문구 가드와 같은 범위(`SCANNED_PATHS`)의 백엔드 코드와 대조한다. SOP 도구 실행기 코드는 `backend-labels.test.ts` 가 백엔드 `SOP_TOOL_CODES` 키와 `ERROR_KO` 의 `SOP_TOOL_*` 키를 맞추고 `sop-trace-labels.test.ts` 가 「절차 추적」 탭 표 `TOOL_CODE` · `ERROR_CLASS` 의 키를 백엔드 코드 표 · 분류 유니온과 맞춘다(둘 다 백엔드 원문을 정규식으로 읽는다). 절차집 승인 검증 문구와 형식 에러 문구는 `procedure-book-check-labels.test.ts` 와 `procedure-book-definition-labels.test.ts` 가 백엔드 영문 표와 프론트엔드 표의 키 · 끼우는 값 이름을 맞춘다. 영문으로 옮긴 범위의 응답 `message` 에 한국어가 들어가는 것은 백엔드 `server-message-language.spec.ts` 가 막는다. 두 가드가 보는 범위는 [백엔드 문구 매핑 §코드와 동적 메시지 매핑 (규칙 5)](CLE-UI-I18N-BACKEND.md#코드와-동적-메시지-매핑-규칙-5) 이 정한다 | 빌드 실패 |
| 5(원천 표 4행인 통합 화면 에러 토스트의 괄호에 붙는 서버 `message`, [백엔드 문구 매핑 §코드와 동적 메시지 매핑 (규칙 5)](CLE-UI-I18N-BACKEND.md#코드와-동적-메시지-매핑-규칙-5)) | 없음 | 사람 검수. 표에 코드를 더하는 리뷰에서 확인한다 |
| 6(섹션 라벨) | `locale.test.ts` 의 `SECTION_LABELS_BY_LOCALE coverage` | 빌드 실패 |
| 6(영어 형제 파일은 본문만) | `registry.test.ts` 의 영어 형제 파일 프론트매터 검사 | 빌드 실패 |
| 7(용어와 문체) | 없음 | 사람 검수 |
| 8(내부 기준 문서 노출) | `no-internal-refs.test.ts` 의 본문 패턴 가드 | 결정적인 패턴만 빌드 실패. 로드맵 문구는 자동 검출이 어려워 `user-guide-writer` 에이전트와 사람 검수가 맡는다. 나머지는 `documentation-reviewer`(사후)나 사람 검수. OpenAPI 공개 문장의 같은 금지는 [OpenAPI 문서화](../CLE-API/CLE-API-SWAGGER.md) 규칙 17 이 정한다 |
| 동반 갱신 2(노드 가이드) | `nodes-coverage.test.ts`. 백엔드 노드 디렉터리 집합과 `02-nodes/<cat>.mdx` 본문의 노드 항목 차집합을 본다 | 빌드 실패 |
| 동반 갱신 3(가이드 낡음) | 통합 · 트리거 가이드의 GUI 흐름 절에 앵커가 있는가: `integrations-coverage.test.ts`, `triggers-coverage.test.ts`. 가이드에 둔 앵커의 심볼이 코드에 있는가: `impl-anchor-existence.test.ts`([사용자 가이드 근거 규약](../CLE-ENG/CLE-ENG-GUIDEEVIDENCE.md)). 개념 설명 절과 그 밖의 페이지: 없음 | 앵커 의무와 심볼 실재는 빌드 실패, 나머지는 사람 검수 |

## 구현 위치

- `codebase/frontend/src/lib/api/__tests__/connection-test-codes.contract.test.ts`
- `codebase/frontend/src/lib/i18n/__tests__/i18n.test.ts`
- `codebase/frontend/src/lib/i18n/__tests__/backend-labels.test.ts`
- `codebase/frontend/src/lib/i18n/__tests__/ui-label-parity.test.ts`
- `codebase/frontend/src/lib/i18n/__tests__/hardcoded-korean-ratchet.test.ts`
- `codebase/frontend/src/lib/docs/__tests__/no-internal-refs.test.ts`
- `codebase/frontend/src/lib/docs/__tests__/nodes-coverage.test.ts`
- `codebase/frontend/src/lib/docs/__tests__/locale.test.ts`
- `codebase/frontend/src/lib/docs/__tests__/registry.test.ts`

## Rationale

### ko/en 동등성을 빌드 실패로 강제하는 이유

한쪽 키만 더하고 다른 쪽을 잊으면, 그 로케일에서 사전 경로가 비어 키 자체(예: `"node.aiAgent.maxTurns"`)가 화면에 드러난다. 동등성 가드는 커밋 시점에 이 결손을 확실하게 막는다.

### 노드 가이드 누락을 가드로 막는 이유

사전 키 동등성 가드는 사전만 본다. 백엔드에 노드를 더하고 `02-nodes/<cat>.mdx` 카탈로그에 노드 항목을 더하는 것을 잊는 일이 가드를 통과해 뒤 변경으로 메워져 왔다. 백엔드 노드 디렉터리와 MDX 본문의 차집합 검증이 이것을 확실하게 막는다.

### 하드코딩 한국어 가드를 단방향 래칫으로 둔 이유

기존 코드에는 하드코딩 한국어가 남아 있어(주석·JSDoc 같은 정당한 잔존 포함) 한 번에 0 으로 만들 수 없다. baseline 허용 목록 단방향 래칫(줄면 통과한다)으로 "지금보다 늘지 않는다" 만 강제하면 점진적으로 0 에 다가갈 수 있다. ESLint 사용자 규칙은 후속 과제다.

### 영어 형제 파일 누락을 위반으로 보지 않는 이유

가이드 로케일 규약이 한국어 본문과 안내 배너 폴백을 정상 동작으로 정한다. 영어 번역은 점진적으로 늘어나는 자산이다. 형제 파일이 없다고 빌드를 실패시키면 한국어 작성까지 막혀 작성 동력이 떨어진다. 영어 비율은 경고만 하는 단방향 래칫으로 따로 둘 수 있다.


