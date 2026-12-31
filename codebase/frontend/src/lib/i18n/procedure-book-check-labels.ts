import type { ProcedureBookCheckIssue, ProcedureBookCheckKind } from "@/lib/api/procedure-books";
import { fillKoreanTemplate } from "./korean-template";
import type { Locale } from "./types";

/**
 * 절차집 승인 검증 문구의 한국어 표(CLE-UI-I18N-BACKEND 규칙 5).
 *
 * - 백엔드는 영문 `message` 와 끼운 값 `params` 를 보낸다. 영문 표는
 *   `codebase/backend/src/modules/sop/book/procedure-book-check-messages.ts` 다.
 * - 키는 검사 코드다. 한 코드가 여러 문장을 내면 `<코드>:<params.reason>` 이다.
 * - 키와 `{{이름}}` 은 백엔드 표와 같아야 한다. `procedure-book-check-labels.test.ts` 가 두 표를 대조한다.
 */
export const PROCEDURE_BOOK_CHECK_KO: Readonly<Record<string, string>> = {
  // ── ID ──
  "duplicate-id": "ID 가 겹쳐요 ('{{id}}', 먼저 쓴 곳: {{firstKind}})",
  "reserved-id": "'{{id}}' 는 예약어라 ID 로 쓸 수 없어요 (예약어: {{reserved}})",
  "bad-procedure-id": "절차 ID 는 {{max}}자 이하이고 ASCII 인쇄 가능 문자(U+0020~U+007E)만 쓸 수 있어요 ({{length}}자)",

  // ── 클래스 · 인스턴스 · 간선 ──
  "identifier-ambiguous": "식별자 이름 '{{identifier}}' 를 클래스 '{{owner}}' 도 써요. 요청 건 잠금 키의 종류가 정해지지 않아요",
  "dangling-parent": "상위 클래스를 찾을 수 없어요 (parent: '{{parent}}')",
  "parent-cycle": "상위 클래스(parent) 관계가 순환해요",
  "bad-identifier": "식별자가 속성 목록에 없어요 (identifier: '{{identifier}}')",
  "bad-owner": "소유자 속성이 속성 목록에 없어요 (owner: '{{owner}}')",
  "dangling-class": "클래스를 찾을 수 없어요 (classId: '{{classId}}')",
  "dangling-relation": "선언하지 않은 관계예요 ('{{relation}}')",
  "dangling-edge:from": "간선의 출발 ID 가 클래스 · 인스턴스 · 절차에 없어요 (from: '{{id}}')",
  "dangling-edge:to": "간선의 도착 ID 가 클래스 · 인스턴스 · 절차에 없어요 (to: '{{id}}')",

  // ── 가리키는 계약 · 안내 문서 ──
  "dangling-tool:verify": "확인 계약을 찾을 수 없어요 (verifyTool: '{{tool}}')",
  "dangling-tool:action": "실행할 계약을 찾을 수 없어요 (action.toolId: '{{tool}}')",
  "dangling-tool:outcome-check": "결과 확인 계약을 찾을 수 없어요 (action.outcomeCheck.toolId: '{{tool}}')",
  "dangling-tool:guide-search": "안내 문서 검색 계약을 찾을 수 없어요 (guides.search.toolId: '{{tool}}')",
  "dangling-tool:acquire": "조회 단계의 계약을 찾을 수 없어요 (needs.{{need}}: '{{tool}}')",
  "verify-not-read": "확인 계약은 읽기(read) 계약이어야 해요 ('{{tool}}': '{{type}}')",
  "search-tool-misplaced:verify":
    "안내 문서 검색 계약은 확인 계약으로 쓸 수 없어요. 검색은 절차의 guides.search 로만 해요 ('{{tool}}')",
  "search-tool-misplaced:call":
    "안내 문서 검색 계약은 이 자리에서 부를 수 없어요. 검색은 guides.search 로만 해요 ('{{tool}}')",
  "search-without-tool:missing": "안내 문서 검색에 부를 계약(guides.search.toolId)이 없어요",
  "search-without-tool:not-guides": "안내 문서 검색 계약(returns: guides)이 아니에요 ('{{tool}}')",
  "dangling-guide:instance": "안내 문서를 찾을 수 없어요 (guides: '{{guide}}')",
  "dangling-guide:inject": "미리 넣을 안내 문서를 찾을 수 없어요 (guides.inject: '{{guide}}')",

  // ── 도구 계약 ──
  "missing-owner": "접근 권한이 소유자(owner)인데 소유자 확인 규칙(owner)이 없어요",
  "dangling-owner-class": "소유자 확인 클래스를 찾을 수 없어요 (owner.class: '{{classId}}')",
  "bad-owner-via": "소유자 확인 속성이 클래스 '{{classId}}' 에 없어요 (owner.via: '{{via}}')",
  "missing-roles": "접근 권한이 역할(role)인데 필요한 역할(requiredRoles)이 비었어요",
  "search-source-misplaced":
    "찾을 곳(source)은 안내 문서 검색 계약(returns: guides)에만 고를 수 있어요. 찾을 곳을 비우거나 돌려주는 것을 guides 로 바꿔 주세요",
  "search-source-restricted":
    "지식 저장소 문서에는 역할 제한이 없어서 이 계약에 건 제한이 지켜지지 않아요. 접근 권한을 public 으로 두고 필요한 역할(requiredRoles)을 비워 주세요",
  "reserved-output-name": "출력 필드 이름으로 'rows' 를 쓸 수 없어요. 목록 계약의 행이 실행 결과의 output.rows 에 실려요",
  "output-unspecified": "출력 규격(output · rows)이 없어 실행 결과를 검사하지 않아요. 돌려주는 필드를 적어 주세요",
  "unknown-role": "역할 표에 없는 이름이에요 ({{unknown}}). 어떤 고객과도 맞지 않아요 (역할: {{roles}})",

  // ── 안내 문서 ──
  "guide-embedding-too-long":
    "제목 · 빈 줄 · 본문을 이은 글이 {{max}}자를 넘어요 ({{length}}자). 승인 때 문서 하나를 벡터 하나로 임베딩하고 글을 자르지 않아요. 문서를 나눠 주세요",
  "guide-long": "본문이 {{max}}자를 넘어요 ({{length}}자). 문서 하나가 검색 한 단위라 길면 검색이 흐려져요. 나눠 주세요",
  "guide-boundary-tag": "데이터 경계 태그 이름이 있어요. 전달할 때 표시용 문자로 바뀌어요. 지시문을 담은 문서인지 확인해 주세요",

  // ── 절차 연결 ──
  "dangling-extends": "상속할 절차를 찾을 수 없어요 (extends: '{{procedure}}')",
  "extends-cycle": "상속(extends) 관계가 순환해요. 이 절차들과 이들을 상속하는 절차는 컴파일에서 빠져요",
  "dangling-next": "다음 절차를 찾을 수 없어요 (next: '{{procedure}}')",
  "next-cycle": "다음 절차(next) 연결이 순환해요. 절차 연결에는 순환이 없어야 해요",
  "dangling-fallback": "업무 거절 때 옮겨 갈 절차를 찾을 수 없어요 (failure.onBusiness: '{{procedure}}')",
  "unreachable-procedure:concept-only":
    "개념 관계가 가리키지만 시작 절차가 아니고(entry: false) 어느 절차의 next · failure.onBusiness 에도 없어 닿을 수 없어요",
  "unreachable-procedure:no-path": "시작 절차가 아니고 어느 절차의 next · failure.onBusiness 에도 없어 닿을 수 없어요",
  "terminal-before-next":
    "다음 절차(next)가 있는데 종료 조건이 실행에 성공하면 늘 참이라 다음 절차로 넘어가지 않아요. 종료 조건을 지우거나 다음 절차를 빼 주세요",
  "terminal-unfillable-field":
    "종료 조건이 읽는 '{{field}}' 값을 채울 곳이 절차집에 없어요. 조건은 늘 그 값이 없는 것으로 봐요. 이름을 고치거나 조건에서 빼 주세요",
  "missing-unavailable": "조건은 있지만 불가 사유(unavailable)가 없어요. 조건 때문에 고를 수 없을 때 고객에게 이유를 안내하지 못해요",

  // ── 개념 ──
  "concept-to-non-entry":
    "시작할 수 없는 절차(entry: false)로 가는 탐색 관계예요. 이 개념으로 시작한 대화에서는 후보가 되지 않아요. 절차를 시작 가능하게 바꾸거나 관계를 끊어 주세요",
  "concept-untraversable": "탐색하지 않는 관계(traversable: false)로만 절차에 이어져 있어 이 개념으로 분류돼도 절차를 찾지 못해요",
  "concept-without-procedure": "이 개념에서 관계로 닿는 절차가 없어요. 이 개념으로 분류돼도 맞는 절차를 찾지 못해 되물어요",

  // ── 실행 ──
  "escalate-not-stricter":
    "올릴 자동화 수준이 지금 수준보다 높지 않아요 (escalateTo.level: '{{level}}', automation: '{{automation}}')",
  "action-type-mismatch":
    "실행 종류가 계약과 달라요 (action.type: '{{actionType}}', 계약 '{{tool}}': '{{toolType}}')",
  "cud-without-hitl": "상태를 바꾸는 실행은 자동화 수준이 고객 확인(confirm)이나 승인(approve)이어야 해요",
  "retry-without-idempotency": "상태를 바꾸는 실행을 다시 시도하는데 대상 키(action.idempotencyKey)가 없어요",
  "outcome-check-on-read": "읽기(read) 실행에는 결과 확인 조회(outcomeCheck)를 둘 수 없어요",
  "outcome-check-not-read": "결과 확인 계약은 읽기(read) 계약이어야 해요 ('{{tool}}': '{{type}}')",
  "unknown-tool-field": "계약 '{{tool}}' 의 입력에 없는 필드예요 ('{{field}}')",
  "unknown-idempotency-field": "대상 키 항목이 필요한 값에 없어요 ('{{key}}')",
  "unknown-param-source:own": "입력 값 '{{value}}' 가 필요한 값 이름도 $principal.userId 도 아니에요 ({{path}})",
  "unknown-param-source:inherited":
    "입력 값 '{{value}}' 가 필요한 값 이름도 $principal.userId 도 아니에요 ({{path}}, 상속: '{{origin}}')",

  // ── 필요한 값 ──
  "enum-without-values": "선택형(enum)인데 선택지(values)가 없어요 (needs.{{need}})",
  "label-without-value": "선택지(values)에 없는 값에 이름을 붙였어요 (needs.{{need}}: {{values}})",
  "ambiguous-value-label": "이름이 다른 선택지의 값이나 이름과 같아요 (needs.{{need}}: {{labels}})",
  "strict-with-llm-acquire": "엄격한 참조값(strict)에 LLM 이 값을 만드는 단계가 있어요 (needs.{{need}}: {{steps}})",
  "strict-default": "엄격한 참조값(strict)에 기본값 단계가 있어요 (needs.{{need}})",
  "unreadable-default:empty":
    "기본값이 비어 있어서 쓰이지 않아요. 값을 적거나 기본값 단계를 빼 주세요 (needs.{{need}})",
  "unreadable-default:type":
    "기본값을 이 값의 종류로 읽을 수 없어서 쓰이지 않아요. 값을 고치거나 기본값 단계를 빼 주세요 (needs.{{need}})",
  "unreadable-default:enum":
    "기본값이 선택지(values)에 없어서 쓰이지 않아요. 값을 고치거나 기본값 단계를 빼 주세요 (needs.{{need}})",
  "acquire-not-read": "조회 단계의 계약은 읽기(read) 계약이어야 해요 (needs.{{need}}: '{{tool}}')",
  "select-not-owner": "목록에서 고르는 조회 단계는 소유자 계약(access: owner)만 쓸 수 있어요 (needs.{{need}}: '{{tool}}')",
  "ask-internal-identifier:list-or-utterance":
    "목록에서 고르는 시스템 식별자인데 고객이 말한 값도 받아요. 획득 순서에서 extract 를 빼 주세요 (needs.{{need}})",
  "ask-internal-identifier:list-and-lookup":
    "목록에서 고르는 시스템 식별자인데 목록에서 고르지 않는 조회 단계도 이 값을 읽어요. 그 단계를 목록에서 고르게 바꾸거나 빼 주세요 (needs.{{need}}: {{tools}})",
  "ask-internal-identifier:identifier":
    "고객이 알 수 없는 시스템 식별자를 고객에게 물어요. 조회 단계로 채워 주세요 (needs.{{need}})",
  "unfillable-need:own":
    "필수 값인데 얻을 단계가 없어요. 묻기(ask) 앞에 추출(extract) · 조회 · 작성(compose) · 값 있는 분류 · 값 있는 기본값 단계를 두거나 앞 절차 출력을 더해 주세요 (needs.{{need}})",
  "unfillable-need:inherited":
    "필수 값인데 얻을 단계가 없어요. 묻기(ask) 앞에 추출(extract) · 조회 · 작성(compose) · 값 있는 분류 · 값 있는 기본값 단계를 두거나 앞 절차 출력을 더해 주세요 (needs.{{need}}, 상속: '{{origin}}')",
  "compose-unknown-source:own":
    "작성 재료 항목이 대화 기록(conversation)도 아니고 필요한 값 · 앞 절차 출력에도 없어서 재료에서 빠져요 ('{{source}}', {{path}})",
  "compose-unknown-source:inherited":
    "작성 재료 항목이 대화 기록(conversation)도 아니고 필요한 값 · 앞 절차 출력에도 없어서 재료에서 빠져요 ('{{source}}', {{path}}, 상속: '{{origin}}')",
  "compose-conversation-shadows-need:own":
    "작성 재료 항목 'conversation' 은 대화 기록이라 이름이 conversation 인 값이 재료에 들어가지 않아요. 그 값을 재료로 쓰려면 'collected.conversation' 으로 적어 주세요 ({{path}})",
  "compose-conversation-shadows-need:inherited":
    "작성 재료 항목 'conversation' 은 대화 기록이라 이름이 conversation 인 값이 재료에 들어가지 않아요. 그 값을 재료로 쓰려면 'collected.conversation' 으로 적어 주세요 ({{path}}, 상속: '{{origin}}')",

  // ── 조건식이 읽는 항목 ──
  "condition-unknown-field": "조건이 읽는 항목이 필요한 값 · 앞 절차 출력 · 클래스 속성 어디에도 없어요 ('{{field}}')",
  "escalate-unknown-field":
    "자동화 수준을 올리는 조건이 읽는 항목이 필요한 값 · 앞 절차 출력에 없어요 ('{{field}}'). 값이 없으면 늘 올라가요",

  // ── 바인딩 ──
  "binding-missing": "바인딩이 없어요",
  "binding-not-allowed": "안내 문서 검색 계약(returns: guides)에는 바인딩을 적지 않아요",
  "binding-unknown-operation": "{{service}} 메타데이터에 없는 operation 이에요: {{operation}}",
  "binding-unknown-field": "operation 입력 필드에 없는 이름이에요: {{field}}",
  "binding-field-kind-mismatch:array": "{{field}} 는 array 입력이라 JSON 배열로 적어야 해요",
  "binding-field-kind-mismatch:object": "{{field}} 는 object 입력이라 JSON 객체로 적어야 해요",
  "binding-field-kind-mismatch:single-value": "{{field}} 는 단일 값 입력이라 값 식 하나를 적어야 해요",
  "binding-field-kind-mismatch:mcp-type": "도구 인자 {{field}} 는 {{types}} 를 받는데 적은 값은 {{kind}} 예요",
  "binding-field-kind-mismatch:mcp-choice": "도구 인자 {{field}} 가 받지 않는 값이에요: {{value}}",
  "binding-missing-required:unmapped": "필수 입력을 매핑하지 않았어요: {{field}}",
  "binding-missing-required:optional-path":
    "경로 입력 {{field}} 를 선택 계약 입력으로 매핑했어요. 값이 없으면 요청 경로를 만들지 못해요",
  "binding-missing-required:optional-email":
    "이메일 {{field}} 를 선택 계약 입력으로 매핑했어요. 값이 없으면 메일을 보내지 못해요",
  "binding-missing-required:optional-argument":
    "필수 도구 인자 {{field}} 를 선택 계약 입력으로 매핑했어요. 값이 없으면 도구를 부르지 못해요",
  "binding-missing-required:one-of": "다음 입력 가운데 하나 이상을 매핑해야 해요: {{fields}}",
  "binding-missing-required:all-or-none":
    "다음 입력은 함께 매핑하거나 모두 빼야 해요: {{fields}}. 빠진 입력: {{missing}}",
  "binding-side-effect": "읽기 계약이 부수효과가 있는 호출에 바인딩됐어요: {{call}}",
  "binding-write-no-side-effect": "상태를 바꾸는 계약이 부수효과가 없는 호출에 바인딩됐어요: {{call}}",
  "binding-bad-expression":
    "값 식은 $input.<필드> · $principal.userId 가운데 하나예요. $ 로 시작하는 글자 그대로의 값은 $$ 로 적어요: {{expression}}",
  "binding-unknown-input": "계약 입력에 없는 필드예요: {{field}}",
  "binding-output-unmapped:output": "필수 출력을 매핑하지 않았어요: {{field}}",
  "binding-output-unmapped:rows": "필수 행 필드를 매핑하지 않았어요: {{field}}",
  "binding-output-unknown:output": "계약 output 에 없는 필드예요: {{field}}",
  "binding-output-unknown:no-rows": "계약에 rows 가 없는데 바인딩에 rows 가 있어요",
  "binding-output-unknown:rows": "계약 rows 에 없는 필드예요: {{field}}",
  "binding-owner-missing": "소유자 확인 계약(access: owner)에 owner.path 와 owner.check 가 모두 없어요",
  "binding-owner-path-on-write:path":
    "상태를 바꾸는 계약의 바인딩에는 owner.path 를 쓰지 못해요. 소유자는 owner.check 사전 조회로 확인해요",
  "binding-owner-path-on-write:no-check": "상태를 바꾸는 소유자 확인 계약은 owner.check 로 사전 조회해야 해요",
  "binding-owner-check-invalid:not-found": "사전 조회 계약이 없어요: {{tool}}",
  "binding-owner-check-invalid:self": "사전 조회 계약으로 자기 자신을 가리키지 못해요",
  "binding-owner-check-invalid:not-read": "사전 조회 계약은 read 계약이어야 해요: {{tool}}",
  "binding-owner-check-invalid:nested": "사전 조회 계약이 다시 owner.check 로 사전 조회해요: {{tool}}",
  "binding-owner-check-invalid:no-owner-path": "사전 조회 계약의 바인딩에 owner.path 가 없어요: {{tool}}",
  "binding-owner-check-invalid:unknown-param": "사전 조회 계약 입력에 없는 필드예요: {{field}}",
  "binding-owner-check-invalid:missing-param": "사전 조회 계약의 필수 입력을 채우지 않았어요: {{field}}",
  "binding-owner-service:access": "MakeShop 바인딩은 1단계에서 소유자 확인 계약(access: owner)에 쓰지 못해요",
  "binding-owner-service:owner": "MakeShop 바인딩은 1단계에서 owner 를 적지 못해요",
  "binding-owner-service:principal": "MakeShop 바인딩은 1단계에서 $principal.userId 를 쓰지 못해요",
  "binding-write-service:contract": "MakeShop 바인딩은 1단계에서 상태를 바꾸는 계약에 쓰지 못해요",
  "binding-write-service:operation":
    "MakeShop 바인딩은 1단계에서 부수효과가 있는 operation 을 부르지 못해요: {{operation}}",
  "binding-http-path:no-leading-slash": "HTTP path 는 / 로 시작해야 해요",
  "binding-http-path:host": "HTTP path 에 호스트를 적지 못해요. 주소는 연결의 base_url 에서 와요",
  "binding-http-path:scheme": "HTTP path 에 스킴을 적지 못해요. 주소는 연결의 base_url 에서 와요",
  "binding-http-path:query": "HTTP path 에 쿼리 문자열을 적지 못해요. params.query 에 적어요",
  "binding-http-path:parent-segment": "HTTP path 에 .. 을 적지 못해요",
  "binding-http-path:placeholder-unmapped": "params.path 에 값이 없는 자리표시자예요: {{placeholder}}",
  "binding-http-path:placeholder-unknown": "path 에 없는 자리표시자예요: {{placeholder}}",
  "binding-http-path:body-not-allowed": "{{method}} 요청에는 params.body 를 적지 못해요",
  "binding-email-recipient:format":
    "받는 주소가 이메일 주소 하나가 아니에요: {{address}}. 표시 이름은 빼고 항목마다 주소 하나만 적어요",
  "binding-email-recipient:not-text": "받는 주소에는 이메일 주소나 $input.<필드> 를 적어야 해요 (받은 값: {{value}})",
  "binding-email-recipient:principal": "$principal.userId 는 회원 ID 라 받는 주소로 쓸 수 없어요",
  "binding-email-recipient:input-kind": "받는 주소를 글자가 아닌 계약 입력으로 매핑했어요: {{field}}",
  "binding-mcp-schema:missing": "바인딩에 도구 입력 규격(inputSchema)이 없어요",
  "binding-mcp-schema:not-object": "도구 입력 규격의 최상위 종류는 object 여야 해요",
  "binding-mcp-schema:too-large": "도구 입력 규격이 {{limit}}바이트를 넘어요",
  "binding-mcp-read-unverified":
    "읽기 계약이 MCP 도구에 바인딩됐어요: {{operation}}. 이 도구가 조회만 하는지 확인할 방법이 없어요. dry-run 에서는 도구를 부르지 않고 모의 응답을 써요",
  "binding-workflow-read-unverified":
    "읽기 계약이 워크플로우에 바인딩됐어요: {{operation}}. 이 워크플로우가 조회만 하는지 확인할 방법이 없어요. dry-run 에서는 워크플로우를 실행하지 않고 모의 응답을 써요",
  "binding-http-no-example": "바인딩에 응답 예시(responseExample)가 없어요",
  "binding-path-not-in-example:response": "응답 예시에 없는 경로예요: {{path}}",
  "binding-path-not-in-example:item": "응답 예시 목록의 항목에 없는 경로예요: {{path}}",
  "binding-path-not-in-example:list": "응답 예시에서 목록을 찾지 못했어요: {{path}}",
  "binding-path-not-in-example:email-result":
    "이메일 결과에는 messageId · accepted · rejected 만 있어요: {{path}}",
  "binding-path-not-in-example:body-not-list": "응답 예시에서 목록을 찾지 못했어요: (본문 전체)",
  "binding-path-unverified:no-field-list":
    "응답 필드 목록이 없는 operation 이라 출력 · 행 경로를 확인하지 못했어요: {{operation}}",
  "binding-path-unverified:not-in-list": "operation 의 응답 필드 목록에 없는 경로예요: {{path}}",
  "binding-restricted-operation":
    "별도 승인이 필요한 권한 범위의 operation 이에요: {{operation}}. 연결에 그 승인이 없으면 실행 때 실패해요",

  // ── 조건식 ──
  "condition-syntax:no-key": "{{location}}: 연산자 객체에는 키가 하나만 있어야 해요 (받은 키: 없음)",
  "condition-syntax:multiple-keys": "{{location}}: 연산자 객체에는 키가 하나만 있어야 해요 (받은 키: {{keys}})",
  "condition-syntax:unknown-operator": "{{location}}: 알 수 없는 연산자예요 ('{{operator}}')",
  "condition-syntax:argument-count":
    "{{location}}: '{{operator}}' 연산자의 인자는 {{min}}~{{max}}개여야 해요 (받은 개수: {{count}})",
  "condition-syntax:source-tag": "{{location}}: hasSource 의 두 번째 인자는 값 출처 태그여야 해요 (받은 값: {{tag}})",
};

/** 조건식 문법을 보는 검사 코드. 넷이 `condition-syntax:<reason>` 문장을 함께 쓴다. */
export const CONDITION_SYNTAX_CODES: readonly string[] = [
  "bad-condition",
  "bad-terminal",
  "bad-escalate-condition",
  "bad-outcome-condition",
];

/** `params.firstKind` 로 오는 대상 종류의 이름. 절차집에 적은 값이 아니라서 화면 언어에 맞춘다. */
const KIND_NAME_KO: Readonly<Record<ProcedureBookCheckKind, string>> = {
  class: "클래스",
  instance: "인스턴스",
  relation: "관계",
  edge: "간선",
  procedure: "절차",
  tool: "계약",
  guide: "안내 문서",
};

type CheckIssueText = Pick<ProcedureBookCheckIssue, "code" | "message" | "params">;

function messageKey({ code, params }: CheckIssueText): string {
  const prefix = CONDITION_SYNTAX_CODES.includes(code) ? "condition-syntax" : code;
  return params?.reason === undefined ? prefix : `${prefix}:${params.reason}`;
}

function koreanParams(params: Record<string, string | number>): Record<string, string | number> {
  const kind = params.firstKind;
  if (typeof kind !== "string" || !Object.hasOwn(KIND_NAME_KO, kind)) return params;
  return { ...params, firstKind: KIND_NAME_KO[kind as ProcedureBookCheckKind] };
}

/**
 * 승인 검증 항목의 설명을 화면 언어로 돌려준다. 한국어가 아니거나, 표에 문장이 없거나, 문장에 끼울 값이 `params` 에
 * 없으면 서버가 보낸 `message` 를 그대로 돌려준다. `params` 없이 저장된 옛 경고는 `message` 가 한국어다.
 */
export function translateProcedureBookCheckIssue(issue: CheckIssueText, locale: Locale): string {
  if (locale !== "ko") return issue.message;
  const key = messageKey(issue);
  if (issue.code.includes(":")) return issue.message;
  return fillKoreanTemplate(PROCEDURE_BOOK_CHECK_KO, key, koreanParams(issue.params ?? {})) ?? issue.message;
}
