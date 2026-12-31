import { fillTemplate, type PlaceholderName } from './message-template';

/**
 * 승인 검증이 내는 설명의 영문 표. 근거: NERV `CLE-SOP-BOOK-CHECK` 「결과 형식」 · `CLE-UI-I18N-BACKEND` 규칙 3.
 *
 * - 키는 검사 코드다. 한 코드가 여러 문장을 내면 `<코드>:<reason>` 으로 나누고 `reason` 을 이슈의 `params.reason` 에 싣는다.
 * - 조건식 문장은 조건식 검사 코드 넷이 함께 쓴다. 키는 검사 코드 대신 `condition-syntax:<reason>` 이다.
 * - `{{이름}}` 은 끼우는 값이다. 같은 이름으로 `params` 에 싣는다. 절차집 정의에서 온 값은 번역하지 않는다.
 * - 한국어 화면의 문장은 프런트엔드 `lib/i18n/procedure-book-check-labels.ts` 에 같은 키로 있다. 여기에 문장을 더하거나
 *   자리 이름을 바꾸면 그 표도 함께 고친다. 어긋나면 그 표의 시험이 실패한다.
 */
export const PROCEDURE_BOOK_CHECK_MESSAGES = {
  // ── ID ──
  'duplicate-id': "Duplicate ID '{{id}}' (first used by: {{firstKind}}).",
  'reserved-id':
    "'{{id}}' is a reserved word and can't be used as an ID (reserved words: {{reserved}}).",
  'bad-procedure-id':
    'A procedure ID can have up to {{max}} printable ASCII characters (U+0020-U+007E). This ID has {{length}} characters.',

  // ── 클래스 · 인스턴스 · 간선 ──
  'identifier-ambiguous':
    "Class '{{owner}}' also uses the identifier name '{{identifier}}', so the type of the case lock key can't be determined.",
  'dangling-parent': "The parent class was not found (parent: '{{parent}}').",
  'parent-cycle': 'The parent classes form a cycle.',
  'bad-identifier':
    "The identifier is not in the property list (identifier: '{{identifier}}').",
  'bad-owner':
    "The owner property is not in the property list (owner: '{{owner}}').",
  'dangling-class': "The class was not found (classId: '{{classId}}').",
  'dangling-relation': "The relation is not declared ('{{relation}}').",
  'dangling-edge:from':
    "The start ID of the edge is not a class, instance or procedure (from: '{{id}}').",
  'dangling-edge:to':
    "The end ID of the edge is not a class, instance or procedure (to: '{{id}}').",

  // ── 가리키는 계약 · 안내 문서 ──
  'dangling-tool:verify':
    "The verify contract was not found (verifyTool: '{{tool}}').",
  'dangling-tool:action':
    "The contract to run was not found (action.toolId: '{{tool}}').",
  'dangling-tool:outcome-check':
    "The outcome check contract was not found (action.outcomeCheck.toolId: '{{tool}}').",
  'dangling-tool:guide-search':
    "The guide search contract was not found (guides.search.toolId: '{{tool}}').",
  'dangling-tool:acquire':
    "The contract of the lookup step was not found (needs.{{need}}: '{{tool}}').",
  'verify-not-read':
    "The verify contract must be a read contract ('{{tool}}': '{{type}}').",
  'search-tool-misplaced:verify':
    "A guide search contract can't be used as a verify contract. Guides are searched only through guides.search of a procedure ('{{tool}}').",
  'search-tool-misplaced:call':
    "A guide search contract can't be called here. Guides are searched only through guides.search ('{{tool}}').",
  'search-without-tool:missing':
    'The guide search has no contract to call (guides.search.toolId).',
  'search-without-tool:not-guides':
    "The contract is not a guide search contract (returns: guides) ('{{tool}}').",
  'dangling-guide:instance': "The guide was not found (guides: '{{guide}}').",
  'dangling-guide:inject':
    "The always-included guide was not found (guides.inject: '{{guide}}').",

  // ── 도구 계약 ──
  'missing-owner':
    'Access is owner, but the owner check rule (owner) is missing.',
  'dangling-owner-class':
    "The owner check class was not found (owner.class: '{{classId}}').",
  'bad-owner-via':
    "Class '{{classId}}' doesn't have the owner check property (owner.via: '{{via}}').",
  'missing-roles':
    'Access is role, but the required roles (requiredRoles) are empty.',
  'search-source-misplaced':
    "Only a guide search contract (returns: guides) can choose where to search. Remove 'source' or change 'returns' to guides.",
  'search-source-restricted':
    "Knowledge base documents have no role restrictions, so access can't be limited for a contract that searches a knowledge base. Set access to public and leave requiredRoles empty.",
  'reserved-output-name':
    "'rows' can't be used as an output field name. The rows of a list contract are stored in output.rows of the result.",
  'output-unspecified':
    "The contract has no output specification (output or rows), so its result isn't checked. Add the fields it returns.",
  'unknown-role':
    'These names are not in the role table ({{unknown}}). They never match any customer (roles: {{roles}}).',

  // ── 안내 문서 ──
  'guide-embedding-too-long':
    "The title, a blank line and the body together exceed {{max}} characters ({{length}} characters). Each guide is embedded as one vector on approval and the text isn't cut. Split the guide.",
  'guide-long':
    'The body exceeds {{max}} characters ({{length}} characters). Each guide is one search unit, so a long guide makes search less precise. Split it.',
  'guide-boundary-tag':
    'The guide contains the name of a data boundary tag. It is replaced with display characters when it is passed on. Check whether the guide contains instructions.',

  // ── 절차 연결 ──
  'dangling-extends':
    "The procedure to extend was not found (extends: '{{procedure}}').",
  'extends-cycle':
    'The inheritance (extends) between procedures forms a cycle. These procedures and the ones that extend them are left out when the procedure book is compiled.',
  'dangling-next': "The next procedure was not found (next: '{{procedure}}').",
  'next-cycle':
    "The next procedure (next) links form a cycle. Procedure links can't contain a cycle.",
  'dangling-fallback':
    "The procedure to move to on a business failure was not found (failure.onBusiness: '{{procedure}}').",
  'unreachable-procedure:concept-only':
    "A concept relation points to this procedure, but it isn't an entry procedure (entry: false) and no procedure lists it in next or failure.onBusiness, so it can't be reached.",
  'unreachable-procedure:no-path':
    "This is not an entry procedure and no procedure lists it in next or failure.onBusiness, so it can't be reached.",
  'terminal-before-next':
    'The procedure has next procedures (next), but the terminal condition is always true after a successful action, so it never moves on to them. Remove the terminal condition or the next procedures.',
  'terminal-unfillable-field':
    "The terminal condition reads '{{field}}', but nothing in the procedure book fills that value, so the condition always treats it as missing. Fix the name or remove it from the condition.",
  'missing-unavailable':
    "The procedure has a condition but no message for when it is unavailable (unavailable). Customers can't be told why it can't be chosen.",

  // ── 개념 ──
  'concept-to-non-entry':
    "This traversable relation leads to a procedure that can't start a conversation (entry: false). It won't be a candidate in conversations that start from this concept. Make the procedure an entry procedure or remove the relation.",
  'concept-untraversable':
    "This concept is linked to procedures only through relations that aren't traversed (traversable: false), so no procedure is found even when a message is classified as this concept.",
  'concept-without-procedure':
    'No procedure can be reached from this concept through relations. When a message is classified as this concept, no matching procedure is found and the customer is asked again.',

  // ── 실행 ──
  'escalate-not-stricter':
    "The escalated automation level is not higher than the current one (escalateTo.level: '{{level}}', automation: '{{automation}}').",
  'action-type-mismatch':
    "The action type differs from the contract (action.type: '{{actionType}}', contract '{{tool}}': '{{toolType}}').",
  'cud-without-hitl':
    'An action that changes state needs the automation level customer confirmation (confirm) or approval (approve).',
  'retry-without-idempotency':
    'An action that changes state is retried without target key values (action.idempotencyKey).',
  'outcome-check-on-read':
    "A read action can't have an outcome check (outcomeCheck).",
  'outcome-check-not-read':
    "The outcome check contract must be a read contract ('{{tool}}': '{{type}}').",
  'unknown-tool-field':
    "The field is not in the input of contract '{{tool}}' ('{{field}}').",
  'unknown-idempotency-field':
    "The target key value is not one of the needs ('{{key}}').",
  'unknown-param-source:own':
    "The input value '{{value}}' is neither the name of a need nor $principal.userId ({{path}}).",
  'unknown-param-source:inherited':
    "The input value '{{value}}' is neither the name of a need nor $principal.userId ({{path}}, inherited from '{{origin}}').",

  // ── 필요한 값 ──
  'enum-without-values':
    'The kind is enum, but there are no allowed values (needs.{{need}}).',
  'label-without-value':
    'Names are given to values that are not in the allowed values (needs.{{need}}: {{values}}).',
  'ambiguous-value-label':
    'A name is the same as the value or name of another allowed value (needs.{{need}}: {{labels}}).',
  'strict-with-llm-acquire':
    'A strict value has steps where the LLM creates the value (needs.{{need}}: {{steps}}).',
  'strict-default': 'A strict value has a default step (needs.{{need}}).',
  'unreadable-default:empty':
    'The default value is empty, so it is never used. Write a value or remove the default step (needs.{{need}}).',
  'unreadable-default:type':
    "The default value can't be read as the type of this value, so it is never used. Fix the value or remove the default step (needs.{{need}}).",
  'unreadable-default:enum':
    'The default value is not one of the allowed values (values), so it is never used. Fix the value or remove the default step (needs.{{need}}).',
  'acquire-not-read':
    "The contract of a lookup step must be a read contract (needs.{{need}}: '{{tool}}').",
  'select-not-owner':
    "A lookup step that chooses from a list can only use an owner contract (access: owner) (needs.{{need}}: '{{tool}}').",
  'ask-internal-identifier:list-or-utterance':
    'This system identifier is chosen from a list, but a value typed by the customer is also accepted. Remove extract from the acquire order (needs.{{need}}).',
  'ask-internal-identifier:list-and-lookup':
    'This system identifier is chosen from a list, but a lookup step that does not choose from a list also reads it. Make that step choose from a list or remove it (needs.{{need}}: {{tools}}).',
  'ask-internal-identifier:identifier':
    "The customer is asked for a system identifier they can't know. Fill it with a lookup step (needs.{{need}}).",
  'unfillable-need:own':
    'The value is required, but no step can get it. Add an extract, lookup, compose, classify (with values) or default (with a value) step before ask, or an output of an earlier procedure (needs.{{need}}).',
  'unfillable-need:inherited':
    "The value is required, but no step can get it. Add an extract, lookup, compose, classify (with values) or default (with a value) step before ask, or an output of an earlier procedure (needs.{{need}}, inherited from '{{origin}}').",
  'compose-unknown-source:own':
    "The compose source is neither the conversation (conversation) nor a need or an output of an earlier procedure, so it is left out ('{{source}}', {{path}}).",
  'compose-unknown-source:inherited':
    "The compose source is neither the conversation (conversation) nor a need or an output of an earlier procedure, so it is left out ('{{source}}', {{path}}, inherited from '{{origin}}').",
  'compose-conversation-shadows-need:own':
    "The compose source 'conversation' means the conversation history, so the value named conversation isn't included. To use that value, write 'collected.conversation' ({{path}}).",
  'compose-conversation-shadows-need:inherited':
    "The compose source 'conversation' means the conversation history, so the value named conversation isn't included. To use that value, write 'collected.conversation' ({{path}}, inherited from '{{origin}}').",

  // ── 조건식이 읽는 항목 ──
  'condition-unknown-field':
    "The condition reads a value that is not a need, an output of an earlier procedure or a class property ('{{field}}').",
  'escalate-unknown-field':
    "The escalation condition reads a value that is not a need or an output of an earlier procedure ('{{field}}'). Without the value it always escalates.",

  // ── 바인딩 ──
  'binding-missing': 'The contract has no binding.',
  'binding-not-allowed':
    "A guide search contract (returns: guides) can't have a binding.",
  'binding-unknown-operation':
    'The operation is not in the {{service}} metadata: {{operation}}.',
  'binding-unknown-field':
    'The operation has no input field with this name: {{field}}.',
  'binding-field-kind-mismatch:array':
    '{{field}} is an array input, so write a JSON array.',
  'binding-field-kind-mismatch:object':
    '{{field}} is an object input, so write a JSON object.',
  'binding-field-kind-mismatch:single-value':
    '{{field}} is a single-value input, so write one value expression.',
  'binding-field-kind-mismatch:mcp-type':
    'The tool argument {{field}} takes {{types}}, but the mapped value is {{kind}}.',
  'binding-field-kind-mismatch:mcp-choice':
    "The tool argument {{field}} doesn't accept this value: {{value}}.",
  'binding-missing-required:unmapped':
    'A required input is not mapped: {{field}}.',
  'binding-missing-required:optional-path':
    "The path input {{field}} is mapped to an optional contract input. Without a value the request path can't be built.",
  'binding-missing-required:optional-email':
    "The email {{field}} is mapped to an optional contract input. Without a value the email can't be sent.",
  'binding-missing-required:optional-argument':
    "The required tool argument {{field}} is mapped to an optional contract input. Without a value the tool can't be called.",
  'binding-missing-required:one-of':
    'Map at least one of these inputs: {{fields}}.',
  'binding-missing-required:all-or-none':
    'Map all of these inputs or none of them: {{fields}}. Missing inputs: {{missing}}.',
  'binding-side-effect':
    'A read contract is bound to a call that has side effects: {{call}}.',
  'binding-write-no-side-effect':
    'A contract that changes state is bound to a call without side effects: {{call}}.',
  'binding-bad-expression':
    'A value expression must be $input.<field> or $principal.userId. Write a literal value that starts with $ as $$: {{expression}}.',
  'binding-unknown-input': 'The field is not in the contract input: {{field}}.',
  'binding-output-unmapped:output':
    'A required output is not mapped: {{field}}.',
  'binding-output-unmapped:rows':
    'A required row field is not mapped: {{field}}.',
  'binding-output-unknown:output':
    'The field is not in the contract output: {{field}}.',
  'binding-output-unknown:no-rows':
    "The binding has rows, but the contract doesn't.",
  'binding-output-unknown:rows':
    'The field is not in the contract rows: {{field}}.',
  'binding-owner-missing':
    'The owner contract (access: owner) has neither owner.path nor owner.check.',
  'binding-owner-path-on-write:path':
    "The binding of a contract that changes state can't use owner.path. The owner is checked with the owner.check pre-check.",
  'binding-owner-path-on-write:no-check':
    'An owner contract that changes state needs an owner.check pre-check.',
  'binding-owner-check-invalid:not-found':
    'The pre-check contract was not found: {{tool}}.',
  'binding-owner-check-invalid:self':
    "A contract can't be its own pre-check contract.",
  'binding-owner-check-invalid:not-read':
    'The pre-check contract must be a read contract: {{tool}}.',
  'binding-owner-check-invalid:nested':
    'The pre-check contract uses owner.check itself: {{tool}}.',
  'binding-owner-check-invalid:no-owner-path':
    'The binding of the pre-check contract has no owner.path: {{tool}}.',
  'binding-owner-check-invalid:unknown-param':
    'The field is not in the input of the pre-check contract: {{field}}.',
  'binding-owner-check-invalid:missing-param':
    'A required input of the pre-check contract is not filled: {{field}}.',
  'binding-owner-service:access':
    "In phase 1, MakeShop bindings can't be used for owner contracts (access: owner).",
  'binding-owner-service:owner':
    "In phase 1, MakeShop bindings can't have owner.",
  'binding-owner-service:principal':
    "In phase 1, MakeShop bindings can't use $principal.userId.",
  'binding-write-service:contract':
    "In phase 1, MakeShop bindings can't be used for contracts that change state.",
  'binding-write-service:operation':
    "In phase 1, MakeShop bindings can't call operations with side effects: {{operation}}.",
  'binding-http-path:no-leading-slash': 'The HTTP path must start with /.',
  'binding-http-path:host':
    "The HTTP path can't include a host. The address comes from base_url of the connection.",
  'binding-http-path:scheme':
    "The HTTP path can't include a scheme. The address comes from base_url of the connection.",
  'binding-http-path:query':
    "The HTTP path can't include a query string. Write it in params.query.",
  'binding-http-path:parent-segment': "The HTTP path can't include '..'.",
  'binding-http-path:placeholder-unmapped':
    'The placeholder has no value in params.path: {{placeholder}}.',
  'binding-http-path:placeholder-unknown':
    'The placeholder is not in the path: {{placeholder}}.',
  'binding-http-path:body-not-allowed':
    "A {{method}} request can't have params.body.",
  'binding-email-recipient:format':
    "The recipient isn't a single email address: {{address}}. Leave out the display name and write one address per item.",
  'binding-email-recipient:not-text':
    'The recipient must be an email address or $input.<field> (received: {{value}}).',
  'binding-email-recipient:principal':
    "$principal.userId is a member ID, so it can't be a recipient.",
  'binding-email-recipient:input-kind':
    "The recipient is mapped to a contract input that isn't text: {{field}}.",
  'binding-mcp-schema:missing':
    'The binding has no tool input schema (inputSchema).',
  'binding-mcp-schema:not-object':
    'The top-level type of the tool input schema must be object.',
  'binding-mcp-schema:too-large':
    'The tool input schema is larger than {{limit}} bytes.',
  'binding-http-no-example':
    'The binding has no response example (responseExample).',
  'binding-path-not-in-example:response':
    'The path is not in the response example: {{path}}.',
  'binding-path-not-in-example:item':
    'The path is not in the list items of the response example: {{path}}.',
  'binding-path-not-in-example:list':
    'No list was found in the response example at this path: {{path}}.',
  'binding-path-not-in-example:email-result':
    'An email result only has messageId, accepted and rejected: {{path}}.',
  'binding-path-not-in-example:body-not-list':
    'The response example as a whole is not a list, and no list path is set.',
  'binding-path-unverified:no-field-list':
    "The operation has no response field list, so the output and row paths couldn't be checked: {{operation}}.",
  'binding-path-unverified:not-in-list':
    'The path is not in the response field list of the operation: {{path}}.',
  'binding-restricted-operation':
    "The operation belongs to a permission scope that needs separate approval: {{operation}}. If the connection doesn't have that approval, it fails at run time.",
  'binding-mcp-read-unverified':
    'A read contract is bound to an MCP tool: {{operation}}. There is no way to check that the tool only reads. A dry run uses a mock response instead of calling it.',
  'binding-workflow-read-unverified':
    'A read contract is bound to a workflow: {{operation}}. There is no way to check that the workflow only reads. A dry run uses a mock response instead of running it.',

  // ── 조건식 ──
  'condition-syntax:no-key':
    '{{location}}: an operator object must have exactly one key (received no keys).',
  'condition-syntax:multiple-keys':
    '{{location}}: an operator object must have exactly one key (received keys: {{keys}}).',
  'condition-syntax:unknown-operator':
    "{{location}}: unknown operator ('{{operator}}').",
  'condition-syntax:argument-count':
    "{{location}}: the '{{operator}}' operator takes {{min}} to {{max}} arguments (received {{count}}).",
  'condition-syntax:source-tag':
    '{{location}}: the second argument of hasSource must be a value source tag (received: {{tag}}).',
} as const;

export type ProcedureBookCheckMessageKey =
  keyof typeof PROCEDURE_BOOK_CHECK_MESSAGES;

/** 검사 코드 `Code` 가 내는 문장의 키 */
export type CheckMessageKeyOf<Code extends string> = Extract<
  ProcedureBookCheckMessageKey,
  Code | `${Code}:${string}`
>;

/** 문장에 끼울 값. 틀에 적은 이름이 하나라도 빠지면 컴파일되지 않는다. */
export type CheckMessageParams<Key extends ProcedureBookCheckMessageKey> =
  Record<
    PlaceholderName<(typeof PROCEDURE_BOOK_CHECK_MESSAGES)[Key]>,
    string | number
  >;

/** 조건식 문장을 가르는 `reason` */
export type ConditionSyntaxReason =
  ConditionReasonOf<ProcedureBookCheckMessageKey>;
type ConditionReasonOf<Key> = Key extends `condition-syntax:${infer Reason}`
  ? Reason
  : never;

/** 틀에 값을 끼운 영문 설명. 끼운 값 안의 `{{…}}` 는 다시 바꾸지 않는다. */
export function formatCheckMessage<Key extends ProcedureBookCheckMessageKey>(
  key: Key,
  params: CheckMessageParams<Key>,
): string {
  return fillTemplate(PROCEDURE_BOOK_CHECK_MESSAGES[key], params);
}
