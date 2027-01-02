---
id: "CLE-UI-I18N-BACKEND"
title: "다국어와 화면 문구 — 백엔드 문구 매핑"
type: "convention"
version: 20
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-UI-I18N"
ancestors: ["CLE-VISION", "CLE-UI", "CLE-UI-I18N"]
area: "CLE-UI"
content_hash: "780d84d4f0f46221615568db6d8bed12aae1c5389452f07cb0a185305c148dfe"
read_as: "approved_fallback"
task: "CLE-T-J2CN91"
source_paths: []
mirror_sha256: "ce8663bc74fbe5bae9d9a20ade690e6d60338a454508296bd2088256fb7a2955"
etag: "sha256-4178ffd77989c423d32c6869d8ebd1b98506125fb4a99f382799e03351556336"
---
## 개요

이 문서는 [다국어와 화면 문구](CLE-UI-I18N.md) 의 하위 문서로 백엔드가 내보내는 사용자 노출 문자열을 프론트엔드가 지역화하는 규칙(부모 [규칙](CLE-UI-I18N.md#규칙) 3 · 4 · 5 의 세부)을 정한다. 가드는 부모 [자동 가드 요약](CLE-UI-I18N.md#자동-가드-요약), 갱신 의무는 [동반 갱신 규율](CLE-UI-I18N.md#동반-갱신-규율) 에 있다. "규칙 N" 은 부모 규칙 목록의 번호다.

## 백엔드 영문 원문과 정적 매핑 (규칙 3)

백엔드(`codebase/backend/`)가 사용자에게 보이는 응답으로 내보내는 `warningRules[].message`, 캔버스 저장을 거부하는 고정 문구([워크플로우 에디터](../CLE-WF/CLE-WF-EDITOR.md#저장이-거부되거나-실패할-때)), 노드 스키마 `label`·`description`, 지식 저장소 문서의 처리 에러 문구는 영문 원문으로 둔다. 한국어는 프론트엔드 `codebase/frontend/src/lib/i18n/backend-labels.ts` 의 매핑 표(`WARNING_KO`, `NODE_LABEL_KO`, `NODE_DESCRIPTION_KO`, `DOCUMENT_ERROR_KO`)에 등록한다. 이것은 영문 문자열 전체를 키로 쓰는 정적 매핑이다. 정적 문자열 키로 나타낼 수 없는 코드 기반·동적 메시지는 규칙 5 가 다룬다.

- 금지: 백엔드 응답에 한국어를 직접 넣는 것. 지역화할 수 없게 된다.
- 금지: 백엔드만 위 문구를 새로 내보내고 프론트엔드 매핑을 빠뜨리는 것.
- 매핑이 없으면 `pickKo` 같은 폴백으로 영문이 그대로 보인다. 이것은 의도한 안전장치이지만 매핑 누락은 규칙 위반이다.
- 어시스턴트 SSE `error` 이벤트의 `message` 도 영문 원문이다. 서버는 코드별 고정 영문만 보낸다. 한국어 문구는 프론트엔드가 코드로 고른 `assistant.*` 사전 키에서 온다(규칙 5).
- 매핑 대상이 아닌 값: 트리거의 `chat_channel_last_error` 다. 서버가 저장한 진단 원문을 번역하지 않고 보여 주는 필드다. 자격 증명 모양은 서버가 응답에서 가린다([응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md#310-트리거-응답의-마지막-오류)). 키로 쓸 코드가 없다. 코드로 저장하는 진단 필드는 규칙 5 를 따른다. 화면은 고정폭 글꼴로 원문임을 드러내고 곁의 안내 문구만 화면 문구 사전을 거친다. 이 면제를 지키는 가드는 없다([근거](#진단-원문을-매핑하지-않는-이유)).

## zod ui 메타 매핑 (규칙 4)

백엔드 `*ConfigSchema` 가 `z.toJSONSchema` 로 내보내는 `ui.*` 메타는 그 자체가 사용자에게 보이는 영문이다. AI 에이전트 노드의 `Presentation Tools` 그룹, `Description override`, `Defaults overlay` 라벨이 번역되지 않던 회귀를 막으려고 다음 다섯 키에도 같은 매핑 의무를 둔다.

| 백엔드 `ui` 키(영문 원문) | 프론트엔드 `backend-labels.ts` 매핑 표 |
| --- | --- |
| `ui.label` | `LABEL_KO` |
| `ui.hint` | `HINT_KO` |
| `ui.group` | `GROUP_KO` |
| `ui.itemLabel`(field-array) | `ITEM_LABEL_KO` |
| `ui.options[].label`(select 위젯) | `OPTION_LABEL_KO` |

`ui.placeholder` 도 별도 매핑 표(`PLACEHOLDER_KO`, `translateBackendPlaceholder`)가 있다. 그러나 지금 placeholder 값은 대부분 표현식 예시(`$input.items`, `{{ ... }}`)라 강제 매핑 대상에서 뺀다(`EXCLUDE_VALUE_PREFIXES`). 위 다섯은 빌드에서 강제하고 placeholder 는 폴백만 적용한다.

## 코드와 동적 메시지 매핑 (규칙 5)

일부 백엔드 메시지는 (a) 코드만 안정적이고 메시지는 던지는 자리마다 다르거나(`ErrorCode` enum, `GRAPH_VALIDATION_FAILED`), (b) `Parallel "${node.label}" ... depth > 2` 처럼 실행 중 값을 끼운 동적 문자열이라 문자열 키로 번역할 수 없다. 이 두 부류는 코드나 규칙 ID 를 안정 키로 쓰고, 끼운 값은 따로 받는다.

| 원천(영문 원문) | 키 | 프론트엔드 매핑 표 | 번역 함수 |
| --- | --- | --- | --- |
| API 에러 응답 봉투 코드(`GRAPH_VALIDATION_FAILED` 등), 노드 `output.error.code`(`ErrorCode` enum), SOP 도구 실행기 코드(`SOP_TOOL_*`, 처리 넘김 출력 `detail.code` · 추적 이벤트 `tool_call` · `knowledge` 의 `code`, [SOP 에이전트 노드 — 실행 「도구 실행기 코드」](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#도구-실행기-코드)) | 에러 코드(UPPER_SNAKE) | `ERROR_KO` | `translateBackendError(code, params, locale, fallback)` |
| `graphWarningRules[].message`(노드를 넘는 동적 경고) | 규칙 ID(`ruleId`, 예: `parallel:nested-depth-exceeded`) | `GRAPH_WARNING_KO` | `translateGraphWarning(result, locale)` |
| AI 어시스턴트 SSE `error` 이벤트의 `code`: `ASSISTANT_NO_LLM_CONFIG` · `ASSISTANT_STREAM_FAILED` · `ASSISTANT_TOO_MANY_TOOL_CALLS` · `LLM_RATE_LIMIT` · `LLM_CONNECTION_ERROR` · `LLM_OUTPUT_MALFORMED` · `LLM_STREAMING_UNSUPPORTED`([에러 코드 규약과 카탈로그 §6.25](../CLE-API/CLE-API-ERRCODES.md#625-ai-어시스턴트-스트림-도메인-문서-참조)) | 에러 코드(UPPER_SNAKE) | 어시스턴트 패널 모듈의 `ERROR_MESSAGE_KEYS`(`ReadonlyMap`, 코드 → `assistant.*` 사전 키). 사전 키에는 ko/en 짝이 있다. `ERROR_KO` 에는 올리지 않는다 | `t(key)` |
| 통합 화면 에러 응답 코드(REST 봉투): `CAFE24_PRIVATE_APP_ALREADY_CONNECTED` · `CAFE24_PRIVATE_APP_INSTALL_PENDING` · `MAKESHOP_INSTALL_PENDING` · `EDITOR_REQUIRED` · `ADMIN_REQUIRED` · `INTEGRATION_NAME_TAKEN` · `INTEGRATION_OWNER_NOT_MEMBER`([통합 관리 「에러 코드」](../CLE-INT/CLE-INT-MANAGE.md#에러-코드)) | 에러 코드(UPPER_SNAKE) | `integration-error-codes.ts` 의 `INTEGRATION_ERROR_CODE_TO_I18N`(코드 → `integrations.*` 사전 키). 사전 키에는 ko/en 짝이 있다. `ERROR_KO` 에는 올리지 않는다 | `formatIntegrationErrorToast(err, t, fallbackKey)` |
| 여러 화면이 같은 뜻으로 받는 에러 응답 코드(REST 봉투): 인증 · 세션 · 2단계 · 패스키 코드(`PASSWORD_INVALID` · `SESSION_NOT_FOUND` · `RATE_LIMITED` 등), 워크스페이스 가드 코드(`NOT_A_MEMBER` · `EDITOR_REQUIRED` · `ADMIN_REQUIRED` · `OWNER_REQUIRED` · `WORKSPACE_NOT_FOUND`), 워크스페이스 관리 · 사용자 코드(`MEMBER_NOT_FOUND` · `SOLE_OWNER_CANNOT_LEAVE` · `PASSWORD_REQUIRED` 등), 초대 서비스의 소문자 코드(`invitation_expired` 등 11개, [예외 등록부 §3](../CLE-API/CLE-API-ERRCODES-EXCEPT.md#3-예외-등록-코드)), 5xx 코드(`OAUTH_CONFIG_MISSING` · `INTERNAL_ERROR`) | 에러 코드(UPPER_SNAKE, 초대 코드만 lower_snake) | `server-error-messages.ts` 의 `SERVER_ERROR_CODE_TO_I18N`(코드 → `errors.codes.*` 사전 키). 사전 키에는 ko/en 짝이 있다. `ERROR_KO` 에는 올리지 않는다 | `serverErrorMessage(err, t, fallback, overrides?)` · `resolveServerError(err, overrides?)` |
| 절차집 승인 검증 결과의 `issues[].message`([승인 검증 「결과 형식」](../CLE-SOP/CLE-SOP-BOOK-CHECK.md#결과-형식)) | 검사 코드(`issues[].code`). 문장이 여럿인 코드는 `코드:reason`(`params.reason`) | `procedure-book-check-labels.ts` 의 `PROCEDURE_BOOK_CHECK_KO` | `translateProcedureBookCheckIssue(issue, locale)` |
| 절차집 정의 형식 에러의 `details.errors[].message`([절차집 API 「정의 형식 에러 항목」](../CLE-SOP/CLE-SOP-BOOK-UI-API.md#정의-형식-에러-항목)) | 문장 코드(`details.errors[].code`) | `procedure-book-definition-labels.ts` 의 `PROCEDURE_BOOK_DEFINITION_KO` | `translateProcedureBookDefinitionError(error, locale)` |
| 저장하는 알림의 `title` · `message`(초대 알림만, [알림 「화면 문구」](../CLE-OBS/CLE-OBS-NOTIFY-INBOX.md#화면-문구)) | 문구 코드(`messageCode`) | `lib/notifications/text.ts` 의 `NOTIFICATION_TEXT_KEYS`(코드 → `invitations.notification.*` 사전 키) | `notificationText(notification, t)` |
| 연결 테스트 결과의 `code` · `unverifiedReason`(200 결과 객체)와 교체 실패의 `details.testCode`([통합 관리 — 연결 테스트](../CLE-INT/CLE-INT-MANAGE-RUN.md#연결-테스트)) | 결과 코드(UPPER_SNAKE) | `integration-error-codes.ts` 의 `CONNECTION_TEST_CODE_TO_I18N` · `UNVERIFIED_REASON_TO_I18N`(코드 → `integrations.*` 사전 키). `ERROR_KO` 에는 올리지 않는다 | `connectionTestFailureMessage(result, t)` · `unverifiedSuccessMessage(result, t)` |

- **끼워 넣기 계약**: 1 · 2 · 6 · 7행의 백엔드는 영문 `message`(원문이자 폴백)와 함께 동적 값을 `params: Record<string, string | number>` 로 보낸다. 그래프 경고는 `GraphWarningRule.evaluate` 의 반환 타입 `{ message, params? }` 가 그 계약이다([그래프 경고 규칙](../CLE-WF/CLE-WF-WARN.md)). 프론트엔드 템플릿은 기존 `core.ts` 의 `interpolate()` 와 `{{name}}` 이중 중괄호를 그대로 쓴다. 새 끼워 넣기 문법을 만들지 않는다. 이 네 행의 표에 매핑이 없거나 한국어가 아닌 로케일이면 영문 `message` 로 폴백한다. 6 · 7행은 문장에 끼울 값이 `params` 에 없을 때도 `message` 로 폴백한다. 3행(어시스턴트)은 `params` 를 쓰지 않는다. 3행에서는 표에 없는 코드만 서버가 보낸 영문 `message` 로 폴백한다. 그 `message` 는 백엔드 문구 표에 있는 코드면 코드별 고정 영문이고 없는 코드면 공통 폴백 문구다([워크플로우 AI 어시스턴트 §에러 처리](../CLE-WF/CLE-WF-ASSIST.md#에러-처리)). 4행(통합 화면)도 `params` 를 쓰지 않는다. 4행이 끼워 넣는 값은 설치 대기 409 의 `details.pendingInstallExpiresAt` 하나다. 그 값이 있으면 화면 시각으로 바꿔 `integrations.retryAfterPendingInstallExpiry` 문구의 `{{expiresAt}}` 에 넣고 사전 문구 뒤에 붙인다. 5행도 `params` 를 쓰지 않는다. 코드로 문구를 고르는 일은 `resolveServerError` 하나가 맡는다. 화면은 자기 표(`overrides`, 코드 → 사전 키)와 실패 문구(`fallback`)를 넘긴다. 순서는 화면 표, 5행 표, 서버 `message`, 실패 문구다. 응답 본문이 없으면(네트워크 에러 포함) 실패 문구다. 표는 자기 키만 본다. `constructor` 같은 객체 기본 속성 이름은 코드로 보지 않는다(1행의 `ERROR_KO` 도 같다). 코드는 대소문자를 그대로 맞춘다. 4행도 같은 해석을 쓴다. `INTEGRATION_ERROR_CODE_TO_I18N` 이 화면 표다. 두 표에 다 있는 코드(`EDITOR_REQUIRED` · `ADMIN_REQUIRED`)는 통합 화면에서 4행 문구를, 그 밖의 화면에서 5행 문구를 쓴다. 화면 표에서 고른 코드면 사전 문구 뒤 괄호에 서버 `message` 를 붙이고 5행 표에서 고른 코드면 사전 문구만 보인다.
- **세션 REST 코드**: 어시스턴트 세션 REST API 의 코드(`ASSISTANT_SESSION_*`)는 1행을 따른다.
- **SOP 도구 실행기 코드**: 1행을 따른다. `ERROR_KO` 의 문장은 `params` 가 없는 고정 문장이다. 추적 이벤트에 영문 메시지가 실리지 않아 「절차 추적」 탭의 영어 화면에는 설명 문장 없이 분류와 짧은 표기만 보인다. 분류 7개와 짧은 표기는 탭에 보이는 값의 표기라 `editor.sopTrace.*` 사전 키(ko/en 짝)로 둔다([근거](#sop-도구-실행기-코드의-설명-문장은-error_ko-에-두고-영어-문장을-따로-두지-않는다)).
- **노드 에러 문구**: 노드 실행의 에러와 실행 상세의 실행 에러는 1행을 따른다. 화면은 `translateNodeError(code, message, locale)` 로 문구를 고르고 코드는 `extractNodeErrorCode` 한 곳에서 꺼낸다. 그래서 실시간 이벤트 · REST 스냅샷 · 실행 상세에 같은 문구가 보인다. 서버가 끊은 실행(시간 한도 · 안전 종료)은 노드 이벤트에 코드가 없어 뒤이어 온 `execution.failed` 의 코드를 메시지가 같은 실패 노드에 채운다(`ERROR_PORT_FALLBACK` 제외). 노드 에러에는 `params` 가 없으므로 그 코드의 `ERROR_KO` 문장에 `{{name}}` 자리를 두지 않는다. 문구를 한국어로 바꿨으면 오류 탭에 영문 원문도 보인다([근거](#오류-탭에-노드-에러의-영문-원문을-함께-보인다)). Background 본문 결과의 `skipped` 행에도 원문을 함께 보인다. 이 행은 타임라인에 나오지 않아 오류 탭에서 볼 수 없다.
- **도메인별로 표를 나눈다**: 에러 코드(UPPER_SNAKE), 규칙 ID(`domain:kebab`), 절차집의 승인 검증 코드와 형식 에러 코드(둘 다 kebab)는 네임스페이스가 다르다. 한 표에 섞으면 출처 구분과 동등성 가드가 흐려진다. 표시 면이 다른 어시스턴트 SSE 코드도 같은 이유로 따로 둔다.
- **3 · 4 · 5 · 8 · 9행은 ko/en 짝이 있는 사전 키를 쓴다**: 영어 화면의 안내도 사전 문구로 보이고 규칙 1 · 2 의 가드를 함께 받는다.
- **어시스턴트 에러 코드는 `ERROR_KO` 밖에 둔다(2026-10-24)**: 문구는 표시 면마다 하나라서 코드 문자열이 같아도 면이 다르면 표도 다르다. 노드 `output.error.code` 와 문자열이 같은 `LLM_RATE_LIMIT` 을 노드 화면용으로 `ERROR_KO` 에 등록해도 어시스턴트 에러 버블의 문구는 바뀌지 않는다([근거](#어시스턴트-에러-코드를-컴포넌트-지역-표로-매핑하는-이유)).
- **통합 화면 에러 코드도 `ERROR_KO` 밖에 둔다(2026-10-30)**: 이 표를 읽는 곳은 통합 화면뿐이다. 코드의 뜻과 화면 동작은 [통합 관리 「에러 코드」](../CLE-INT/CLE-INT-MANAGE.md#에러-코드) 가 정본이다([근거](#통합-화면-에러-코드를-통합-화면-모듈의-표로-매핑하는-이유)).
- **공용 코드 매핑도 `ERROR_KO` 밖에 둔다(2026-11-27)**: 5행 코드는 로그인 · 세션 · 설정 화면처럼 여러 화면이 같은 뜻으로 받는다. 한 화면에서만 다르게 읽어야 하는 코드는 그 화면의 표가 먼저 고른다(로그인 2단계의 `TOTP_INVALID`, 소유자 이양의 `OWNER_REQUIRED`, 이메일 인증 · 비밀번호 재설정의 `VALIDATION_ERROR`, 캔버스 저장의 `DUPLICATE_NODE_LABEL` 등, [근거](#여러-화면이-같이-받는-코드는-공용-코드-매핑에서-고른다)).
- **승인 검증 문구**: 조건식 문법 에러를 알리는 네 코드(`bad-condition` · `bad-terminal` · `bad-escalate-condition` · `bad-outcome-condition`)는 `condition-syntax:<reason>` 문장을 함께 쓴다. `condition-syntax` 는 검사 코드가 아닌 공용 문장 키다. `params` 의 값은 그대로 끼우고 절차집에 적은 값이 아닌 대상 종류 이름(`firstKind`)만 한국어로 바꾼다([근거](#승인-검증-문구는-한국어-문장만-프론트엔드-표에-둔다)).
- **절차집 형식 에러 문구**: 문장마다 코드가 하나라서 `reason` 이 없다. 값의 종류 이름(`expected` · `received`)만 한국어로 바꾼다. 정의나 파일에서 온 값과 YAML 라이브러리의 영문 문구(`detail`)는 그대로 끼운다.
- **5행 폴백에 보이는 서버 `message`**: 5행 표에 없는 코드는 서버 `message` 가 화면에 그대로 보인다. 그래서 5행 화면이 받는 코드의 서버 `message` 는 던지는 자리의 코드별 고정 영문이어야 하고 예외 원문을 넣지 않는다. 처리하지 못한 예외는 전역 필터가 고정 문구로 바꾼다([에러 응답과 클라이언트 처리](../CLE-API/CLE-API-ERROR.md)). `HttpException` 으로 던진 5xx 도 전역 필터가 `code` 는 그대로 두고 `message` 를 고정 문구로 바꾼다(2026-11-27, NERV Task `CLE-T-KKJ2A0`). 그래서 5xx `message` 로 원인을 알리던 `OAUTH_CONFIG_MISSING` 과 `INTERNAL_ERROR` 의 문구는 5행 표에서 고른다.
- **4행 괄호에 붙는 서버 `message`**: 4행 표에 올리는 코드의 서버 `message` 는 코드별 고정 문구여야 한다. 예외 원문, 다른 사용자의 식별자, 통합 ID 를 넣지 않는다. 서버 `message` 에 넣어도 되는 값은 요청자가 그 요청에 넣은 값뿐이고 지금은 `CAFE24_PRIVATE_APP_ALREADY_CONNECTED` 의 상점 식별자 하나다. 표에 코드를 더할 때 리뷰에서 이 조건을 확인한다. 가드는 없다([근거](#통합-화면-에러-토스트는-표에-있는-코드도-서버-message-를-괄호에-붙인다)).
- **9행(연결 테스트 결과)**: 실패는 사전 문구 뒤 괄호에 서버 `message` 를 붙이고 표에 없는 코드는 서버 `message` 만 보인다. 4행과 달리 이 `message` 는 드라이버 · 서버 원문을 담을 수 있는 진단 정보다. 자격 증명 교체의 실패도 `details.testCode` 로 이 표를 먼저 본다([근거](#연결-테스트-결과는-서버-원문도-괄호에-보인다)).
- 금지: 백엔드 응답에 한국어를 직접 넣는 것, `Accept-Language` 로 서버에서 지역화하는 것. 규칙 3 의 영문 원문 원칙을 어기고 사전이 둘로 갈린다.
- **영문으로 옮긴 범위**: 인증 · 트리거 모듈, 가드 거부 본문(NERV Task `CLE-T-CHP94Z`, [워크스페이스 가드 「가드 거부 에러 코드」](../CLE-ACCT/CLE-ACCT-WS-AUTHZ.md#가드-거부-에러-코드)), `modules/workspaces`(워크스페이스 · 초대 서비스)와 `modules/users` 의 응답 문구(2026-11-28, NERV Task `CLE-T-MBMPX5`)가 코드별 고정 영문이다. 초대 서비스의 소문자 코드는 화면이 `code` 로 분기해 바꾸지 않았고 5행 표에도 그 철자로 올린다. 새 코드의 선례가 아니다. 백엔드 테스트(`server-message-language.spec.ts`)가 이 범위의 한국어 응답 문구를 막는다. 절차집의 승인 검증 문구(NERV Task `CLE-T-GWBPH5`)와 형식 에러 문구(NERV Task `CLE-T-6B5T4H`)도 2026-12-25 에 영문으로 옮겼고 이 가드가 `modules/sop/book` 을 본다. 초대 인앱 알림은 영문 원문을 저장한다(8행).
- **의무와 점진의 경계**: 등록된 모든 `GraphWarningRule.id` 는 `GRAPH_WARNING_KO` 매핑과 동적 값 `params` 노출이 의무다(새 규칙을 더하면 같은 변경 안에서). `GRAPH_VALIDATION_FAILED` 의 `ERROR_KO` 매핑도 의무다. `ErrorCode` enum 전체의 `ERROR_KO` 매핑은 한꺼번에 강제하지 않는다. 영문 폴백 상태에서 사용자에게 자주 보이는 순서로 늘린다. 동등성을 강제하는 집합은 여덟이다. 그래프 경고 규칙 전체, 사용자 노출용으로 명시 등록한 API 에러 코드 집합, 어시스턴트 SSE `error` 코드 집합(백엔드 문구 표와 `ERROR_MESSAGE_KEYS` 가 같은 코드를 가진다), SOP 도구 실행기 코드 집합, 절차집 승인 검증 문구, 절차집 형식 에러 문구, 알림 문구 코드(양쪽 테스트가 `codebase/shared-fixtures/notifications/message-codes.json` 과 대조한다), 연결 테스트의 전송 · MCP 실패 코드와 이유 코드(9행, `connection-test-codes.contract.test.ts`)다. 절차집 문구 둘은 백엔드 영문 표와 프론트엔드 표(6 · 7행)의 키와 끼우는 값 이름이 같아야 한다(`procedure-book-check-labels.test.ts` · `procedure-book-definition-labels.test.ts`). 승인 검증 문구는 백엔드 검사 코드마다 영문 문장도 있어야 한다. SOP 도구 실행기 코드는 백엔드 `SOP_TOOL_CODES` 의 키, `ERROR_KO` 의 `SOP_TOOL_*` 키, 탭 짧은 표기 표 `TOOL_CODE` 의 키가 같아야 한다. 분류 표 `ERROR_CLASS` 의 키는 백엔드 `SopErrorClass` 의 값과 같아야 한다. 통합 화면 에러 코드는 백엔드 코드 집합과의 동등성이 아니라 매핑 완결성만 강제한다. `INTEGRATION_ERROR_CODE_TO_I18N` 에 올린 코드마다 사전 키가 있어야 한다. 백엔드가 통합 화면에 보일 코드를 새로 내도 이 표에 저절로 들어오지 않는다. 5행 공용 코드 매핑은 두 가지를 강제한다. 표에 올린 코드마다 ko/en 사전 키가 있어야 하고, 위 가드가 보는 모듈(가드 모듈의 `SCANNED_PATHS`)이 내는 코드는 표에 있거나 매핑하지 않는 코드 목록에 있어야 한다(`server-error-messages.test.ts`). 그 밖의 코드는 점진 대상이다.
- **정적 매핑 가드와의 경계**: 규칙 3 의 가드(P1-B)는 `*.schema.ts` 의 정적 `warningRules[].message` 만 본다. 저장 거부 문구는 같은 테스트가 손으로 적은 목록으로, 문서 처리 에러 문구는 서버 소스에서 읽어 대조한다. 동적 `graphWarningRules` 메시지와 에러 코드는 그 가드 밖이다. 이것은 규칙 5 의 가드(P3-C-1, P3-C-2)가 맡는다. 어시스턴트 SSE 코드와 통합 화면 에러 코드를 보는 테스트는 [자동 가드 요약](CLE-UI-I18N.md#자동-가드-요약) 의 5 행에 있다.

## 구현 위치

- `codebase/frontend/src/components/editor/assistant-panel/{assistant-message,assistant-message-error.test}.tsx` (어시스턴트 에러 버블, `ERROR_MESSAGE_KEYS`)
- `codebase/frontend/src/lib/api/integration-error-codes.ts` (통합 화면 에러 코드 매핑, `INTEGRATION_ERROR_CODE_TO_I18N` · `formatIntegrationErrorToast`. 연결 테스트 결과 매핑)
- `codebase/frontend/src/lib/api/server-error-messages.ts` (공용 코드 해석, `SERVER_ERROR_CODE_TO_I18N` · `resolveServerError` · `serverErrorMessage`)
- `codebase/frontend/src/lib/api/__tests__/{integration-error-codes,server-error-messages,connection-test-codes.contract}.test.ts`
- `codebase/backend/src/repo-guards/__tests__/{server-message-language.spec,server-message-language-guard}.ts` (한국어 응답 문구 가드, 대조 범위 `SCANNED_PATHS`)
- `codebase/frontend/src/lib/notifications/text.ts` (알림 문구)
- `codebase/backend/src/modules/auth/auth-error-bodies.ts` (`AUTH_ERROR_BODIES`)
- `codebase/backend/src/modules/workflow-assistant/workflow-assistant-stream-errors.{ts,spec.ts}` (어시스턴트 SSE `error` 이벤트의 코드별 고정 영문)
- `codebase/frontend/src/lib/i18n/__tests__/{backend-labels.test,sop-tool-codes-source}.ts` (SOP 도구 실행기 코드 대조 · 문장 검사)
- `codebase/frontend/src/components/editor/run-results/sop-trace/sop-trace-labels.ts` (분류 · 짧은 표기 표 `ERROR_CLASS` · `TOOL_CODE`)
- `codebase/frontend/src/lib/i18n/backend-labels.ts` (`translateNodeError`)
- `codebase/frontend/src/lib/i18n/{procedure-book-check-labels,procedure-book-definition-labels,korean-template}.ts` (절차집 문구 표, `fillKoreanTemplate`)
- `codebase/frontend/src/lib/i18n/__tests__/{procedure-book-check-labels,procedure-book-definition-labels}.test.ts`
- `codebase/frontend/src/lib/websocket/execution-event-payload.ts` (`extractNodeErrorCode`)
- `codebase/frontend/src/lib/stores/execution-store.ts` (노드 결과의 `errorCode`)
- `codebase/frontend/src/components/editor/run-results/{background-run-section,__tests__/node-error-localization.test}.tsx`

## Rationale

### 백엔드 문자열을 영문 원문으로 두는 이유

백엔드 응답에 한국어를 직접 넣으면 (a) 로케일을 더할 때 백엔드 코드를 한꺼번에 고쳐야 하고, (b) 프론트엔드 다국어 체계와 떨어진 섬이 생기고, (c) 백엔드 테스트가 한국어 문자열에 매달려 회귀 부담이 는다.

### 진단 원문을 매핑하지 않는 이유

결정일: 2026-10-05

`chat_channel_last_error` 는 [채팅 채널 「채널 건강도」](../CLE-CHAT/CLE-CHAT-CORE.md#채널-건강도) 의 원인마다 다른 출처의 문구를 담는다. 어댑터 실패면 그 에러 메시지(프로바이더 응답 포함)이고 그 밖의 원인은 서버가 정한 문구다. 필드 하나에 출처 둘이 섞여 있어 고정 문구(`Workflow not found for this trigger`)까지 필드 전체를 면제한다. 규칙 3 의 정적 키로는 프로바이더 메시지와 값이 끼는 문구(`Inbound rate limit exceeded (N/min)`)를 잡지 못한다. 규칙 5 로 옮기려면 서버가 코드와 `params` 를 따로 저장해야 해 동작이 바뀐다. [채팅 채널](../CLE-CHAT/CLE-CHAT-CORE.md#r-cc-25-워크플로우가-다른-워크스페이스에-있으면-202-ignored-와-degraded-로-답한다) 이 이 필드를 «화면에 보이는 필드» 로 본 것과는 부딪치지 않는다. 보이되 진단용 원문이라 번역하지 않는다. 저장할 때 원문을 바꾸지 않는 점은 [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md) 의 «진단용 필드» 와 같다(시크릿 저장소 평문(봇 토큰)만은 프로바이더 API 클라이언트가 원문을 만들 때 지운다).

### 어시스턴트 에러 코드를 컴포넌트 지역 표로 매핑하는 이유

결정일: 2026-10-24

[워크플로우 AI 어시스턴트 §에러 처리](../CLE-WF/CLE-WF-ASSIST.md#에러-처리) 의 에러 버블은 SSE `error` 이벤트의 코드로 안내 문구를 고른다. 이 원천은 규칙 5 의 원천 표 3행이고 코드와 사전 키의 대응은 그 문서가 정본이다.

- **표에 없는 코드는 서버 영문으로 폴백한다.** 에러 버블이 비지 않게 하려는 것이다. 서버 `message` 는 고정 문구라 예외 원문은 나가지 않는다.
- **기각: 어시스턴트 코드를 `ERROR_KO` 에 더한다.** `ERROR_KO` 에는 한국어 템플릿만 있어 영어 로케일에서는 서버 영문이 보인다. `LLM_CONNECTION_ERROR` · `LLM_OUTPUT_MALFORMED` 는 노드에서 `LLM_CALL_FAILED` 로 나타나서 노드용 표에 둘 이유도 없다([에러 코드 규약과 카탈로그 §6.17](../CLE-API/CLE-API-ERRCODES.md#617-llm-클라이언트-도메인-문서-참조)).
- **기각: `backend-labels.ts` 안에 어시스턴트 전용 표를 둔다.** 읽는 곳이 에러 버블 하나라 그 모듈에 둔다.
- **두 표의 코드 집합은 백엔드 테스트가 프론트엔드 리터럴을 읽어 맞춘다(2026-11-12).** 프론트엔드만 바꾼 변경에서도 백엔드 테스트(`workflow-assistant-stream-errors.spec.ts`)가 돌도록 그 프론트엔드 파일을 `backend-checks` 의 경로 목록에 올렸고(NERV Task `CLE-T-GXCJAB`) 하네스 테스트(`test_cross_stack_reads_ci_coverage.py`)가 등재를 고정한다.
- **대조의 남은 한계.** 백엔드 테스트는 `export const ERROR_MESSAGE_KEYS` 선언의 `new Map([["CODE", "assistant.key"], ...])` 리터럴에서만 코드를 뽑는다. 표의 모양이나 위치를 바꾸면 추출식도 같은 변경에서 고쳐야 한다. 코드를 하나도 뽑지 못하면 실패한다. 프론트엔드 테스트의 코드 목록은 사람이 적고 `ERROR_MESSAGE_KEYS` 와만 맞춘다.
- **기각: 두 패키지가 함께 쓰는 상수 패키지(`codebase/packages/*`)에 코드 집합을 둔다(2026-11-12).** 문구 표는 여전히 양쪽에 남는다. `LLM_*` 코드의 정의([LLM 클라이언트](../CLE-AI/CLE-AI-LLM-STREAM.md#스트리밍-에러-매핑))가 백엔드 밖으로 나가거나 두 곳에 적힌다. 대조의 한계가 실제 누락으로 이어지면 다시 본다.
- **규칙 3 과의 관계.** `LLM_OUTPUT_MALFORMED` · `ASSISTANT_TOO_MANY_TOOL_CALLS` 도 다른 코드와 같이 고정 영문을 보낸다. 서버 `message` 의 문구는 [워크플로우 AI 어시스턴트 §에러 처리](../CLE-WF/CLE-WF-ASSIST.md#에러-처리) 가 정한다. LLM 클라이언트 안내문을 코드별 허용 목록으로 통과시키는 안은 기각했다. 그 목록이 `LLM_OUTPUT_MALFORMED` 의 한국어 안내문을 그대로 내보내 규칙 3 과 어긋났기 때문이다.

### 통합 화면 에러 코드를 통합 화면 모듈의 표로 매핑하는 이유

결정일: 2026-10-30

에러 안내에는 ko/en 문구가 모두 있어야 하고 표시 면은 통합 화면 하나다. `ERROR_KO` 에 더하는 안은 영어 로케일에서 서버 영문이 보이고 매핑 경로가 둘이 되어 기각했다.

### 통합 화면 에러 토스트는 표에 있는 코드도 서버 `message` 를 괄호에 붙인다

결정일: 2026-10-30

서버 문구는 괄호 안의 보조 정보다.

- **서버 `message` 를 보여도 되는 전제.** 이 표의 코드는 모두 규칙 5 의 «4행 괄호에 붙는 서버 `message`» 조건을 지킨다. 상점 식별자는 요청자가 Cafe24 `oauth/begin` 에 방금 입력한 값이다. `INTEGRATION_OWNER_NOT_MEMBER` 는 `message` 에 통합을 만든 사람을 넣지 않는다([통합 관리 「에러 코드」](../CLE-INT/CLE-INT-MANAGE.md#에러-코드)).
- **받아들인 잔여.** 영어 로케일에서는 비슷한 영문이 괄호에 한 번 더 보이고 한국어 로케일에서는 괄호 안만 영문이다. 표에 없는 가드 코드(`NOT_A_MEMBER` 등)는 5행 표의 사전 문구로 보인다.

### 연결 테스트 결과는 서버 원문도 괄호에 보인다

결정일: 2027-01-02

원인을 가리는 것이 연결 테스트의 목적인데 드라이버 오류와 상태 코드는 원문에만 있다(NERV Task `CLE-T-KJJ68T`). 차단된 주소와 가드 오류의 원문은 서버가 고정 문구로 바꾸고 비밀값은 싣지 않는다([서비스별 인증 방식과 자격 증명](../CLE-INT/CLE-INT-AUTH.md)). 사전 문구만 보이는 안은 기각했다. 코드 하나에 원인이 여럿이다.

### 여러 화면이 같이 받는 코드는 공용 코드 매핑에서 고른다

결정일: 2026-11-27

인증 · 트리거 모듈과 워크스페이스 가드 거부의 서버 `message` 를 영문으로 옮기면서(NERV Task `CLE-T-MNX9KP` · `CLE-T-1K5CWP` · `CLE-T-CHP94Z`) 그 문구를 그대로 보이던 화면은 한국어 로케일에서도 영문을 보이게 됐다. 인증 · 계정 · 워크스페이스 화면은 같은 코드를 같은 뜻으로 받아서 매핑 하나를 함께 쓴다(5행). 서버 `message` 폴백은 표에 아직 없는 코드에서도 안내가 비지 않게 하려는 것이다. 통합 화면(4행)도 표에 없는 코드는 5행 표를 먼저 본다.

- **기각: 서버가 한국어 문구를 보낸다.** 규칙 5 의 금지에 어긋나고 영어 로케일 사용자는 계속 한국어를 본다.
- **기각: 화면마다 자기 매핑만 둔다.** 같은 코드(`RATE_LIMITED` · `SESSION_NOT_FOUND` · 가드 코드)를 여러 화면이 받는다. 한 화면에서 매핑을 빠뜨리면 영문으로 보이고 사전 키도 흩어진다.
- **기각: 5행 코드를 `ERROR_KO` 에 더한다.** 3 · 4행과 같은 이유다.
- **2026-11-28 에 워크스페이스 · 초대 · 사용자 서비스로 넓혔다.** 화면마다 4행과 5행의 순서가 어긋나지 않게 해석 함수도 하나로 모았다.
- **받아들인 한계.** 대조 범위 밖 모듈의 코드는 서버 문구로 폴백한다. 가드는 `throw new …Exception(…)` 의 인자와 응답 문구 상수만 본다. 변수에 담아 던지거나 헬퍼 함수를 거친 문구는 잡지 못하며 테스트가 이 한계를 픽스처로 고정한다. 그래서 인증 모듈의 에러 본문은 상수(`AUTH_ERROR_BODIES`)로 모아 테스트가 같은 값을 본다.

### SOP 도구 실행기 코드의 설명 문장은 `ERROR_KO` 에 두고 영어 문장을 따로 두지 않는다

결정일: 2026-12-18

- **설명 문장은 백엔드 고정 영문 메시지의 한국어판이다.** 규칙 3 의 영문 원문 원칙대로 영문 정본은 백엔드 `SOP_TOOL_CODES` 한 곳이고 프론트엔드는 한국어만 더한다.
- **기각: 문장을 ko/en 짝 사전 키로 둔다.** 영문 문장이 백엔드와 사전 두 곳에 생겨 어긋날 수 있다. 3 · 4 · 5행은 영어 화면에도 문장이 보여야 해서 사전을 썼다. 이 탭의 영어 화면에서는 분류와 짧은 표기로 실패 종류를 알 수 있다.
- **분류와 짧은 표기는 탭 사전에 둔다.** 코드를 사전 키로 그대로 쓰지 않고 camelCase 키로 옮긴 표(`TOOL_CODE`)를 둔다.
- **대조 가드는 백엔드 원문을 정규식으로 읽는다.** 프론트엔드 테스트가 백엔드 모듈을 import 하지 않는 기존 방식(`backend-labels parity` 의 `*.schema.ts` 정적 파싱)과 같다. 표 형식이 바뀌어 읽지 못하면 테스트가 실패한다.

### 오류 탭에 노드 에러의 영문 원문을 함께 보인다

결정일: 2026-12-18

`ERROR_KO` 의 문장은 코드마다 하나라 이번 실행의 원인(쿼리의 어느 자리가 틀렸는지, 코드 노드가 던진 메시지)은 영문 `message` 에만 있다. 그래서 에러를 자세히 보는 오류 탭에 원문을 함께 보인다.

- **노드 에러는 `ERROR_KO`(1행)를 쓴다.** 영문 정본은 백엔드 `message` 한 곳이고 프론트엔드는 한국어 문장만 더한다. 영어 화면에는 원인이 담긴 `message` 가 그대로 보인다.
- **기각: 모든 화면에 원문을 함께 보인다.** 대화의 에러 줄과 노드 설정 패널은 짧은 안내다.
- **`details` 를 문구에 끼워 넣지 않는다.** 코드마다 어떤 값을 `params` 로 보낼지 백엔드와 정한 계약이 없다.

### 승인 검증 문구는 한국어 문장만 프론트엔드 표에 둔다

결정일: 2026-12-25

- **영어 문장의 정본은 백엔드 표 하나다.** 영어 화면은 `message` 를 그대로 보인다. 응답 형식의 근거와 기각한 안은 [승인 검증](../CLE-SOP/CLE-SOP-BOOK-CHECK.md#설명은-영문으로-보내고-한국어-문장은-화면이-고른다) 에 있다.
- **끼울 값이 없으면 `message` 로 폴백한다.** 승인할 때 저장한 경고에는 `params` 가 없던 때의 것이 있다. 한국어 문장에 빈자리를 남기지 않으려는 것이다.
- **기각: ko/en 짝 사전 키로 둔다.** 영어 문장이 백엔드와 사전 두 곳에 생겨 어긋날 수 있다. 사전은 ko/en 끝 키가 같아야 해서(규칙 2) 한국어 문장만 둘 수 없다. 그래서 사전 밖의 파일에 둔다.
- **형식 에러 문구도 같은 방식이다(NERV Task `CLE-T-6B5T4H`).** 표는 승인 검증과 따로 둔다. 형식 에러의 코드는 문장의 이름이고 승인 검증의 코드는 판정의 이름이라 키를 만드는 규칙이 다르다. 응답 형식의 근거는 [절차집 API](../CLE-SOP/CLE-SOP-BOOK-UI-API.md#정의-형식-에러도-영문으로-보내고-한국어-문장은-화면이-고른다) 에 있다.
