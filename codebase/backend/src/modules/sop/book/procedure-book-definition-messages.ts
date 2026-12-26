import { fillTemplate, type PlaceholderName } from './message-template';
import { cutText, MAX_ERROR_VALUE_LENGTH } from './procedure-book-error-limits';

/**
 * 정의 형식 에러의 코드와 영문 문장 표. 근거: NERV `CLE-SOP-BOOK-UI-API` 「정의 형식 에러 항목」 ·
 * `CLE-UI-I18N-BACKEND` 규칙 3.
 *
 * - 키는 에러의 `code` 다. 문장 하나에 코드 하나다. 봉투의 에러 코드와 이름공간이 다르다.
 * - `{{이름}}` 은 끼우는 값이다. 같은 이름으로 `params` 에 싣는다. 정의나 파일에서 온 이름 · 키 · 태그와 YAML 라이브러리가
 *   낸 문구(`detail`)는 번역하지 않는다.
 * - `expected` · `received` 는 값의 종류다. 영문 이름으로 싣고 한국어 화면이 한국어 이름으로 바꾼다.
 * - 한국어 화면의 문장은 프런트엔드 `lib/i18n/procedure-book-definition-labels.ts` 에 같은 키로 있다. 여기에 문장을
 *   더하거나 자리 이름을 바꾸면 그 표도 함께 고친다. 어긋나면 그 표의 시험이 실패한다.
 * - 승인 검증이 내는 문장은 `procedure-book-check-messages.ts` 에 있다.
 */
export const PROCEDURE_BOOK_DEFINITION_MESSAGES = {
  // ── 값의 모양 ──
  'missing-required': 'This field is required.',
  'wrong-type':
    'The value must be of type {{expected}} (received: {{received}}).',
  'unlisted-type':
    'The value must be one of these types: {{expected}} (received: {{received}}).',
  'fixed-value': 'The value must be {{value}}.',
  'unlisted-value': 'The value must be one of: {{allowed}}.',
  'unknown-key': "This key isn't part of the definition format.",
  'too-short': 'The text is too short (minimum length: {{min}}).',
  'below-minimum': 'The value must be {{min}} or greater.',
  'above-maximum': 'The value must be {{max}} or less.',
  'too-few-items': 'The list is too short (minimum items: {{min}}).',
  'too-many-items': 'The list is too long (maximum items: {{max}}).',
  'bad-name':
    'The value must be a string of 1 to {{max}} characters without spaces at the start or end.',
  'unsupported-shape': "The value doesn't match any allowed format.",
  'invalid-value': 'The value is invalid: {{detail}}',

  // ── 바인딩 ──
  'bad-response-path':
    "A response path must look like 'a.b[0].c'. Write one key name and zero or more [n] for each segment. An empty string means the whole body.",
  'owner-path-or-check':
    'The owner check must have either path or check, but not both.',
  'params-without-check': 'params can only be used together with check.',
  'bad-workflow-label':
    "A workflow label must be 1 to {{max}} characters long and start and end with a letter or a digit. It can have spaces, '_' and '-' in between.",
  'bad-parameter-name':
    "A workflow parameter name must start with an English letter or '_' and can only have English letters, digits and '_'.",

  // ── 정의 전체 ──
  'too-many-values': 'The definition has more than {{max}} values.',
  'self-reference': "A value can't refer to itself.",
  'too-deep': "Values can't be nested more than {{max}} levels deep.",
  'forbidden-key': "'{{key}}' can't be used as a key.",

  // ── YAML 파일 ──
  'yaml-duplicate-key': 'The same key appears twice.',
  'yaml-multiple-documents': 'The file has more than one YAML document.',
  'yaml-syntax': "The file can't be read as YAML: {{detail}}",
  'yaml-too-many-aliases': 'A file can have up to {{max}} aliases.',
  'yaml-non-string-key': 'A key must be a string.',
  'yaml-custom-tag': "Custom tags can't be used: {{tag}}",
  'yaml-conversion': "The YAML can't be converted to values: {{detail}}",
  'yaml-root-not-map':
    'The top level of the file must be a map of keys and values.',
  'mixed-formats':
    "The clemvion format, which has formatVersion, can't be mixed with keys of the agent-demo format.",
  'missing-format-version':
    'Without formatVersion, the file is read as the agent-demo format. For the clemvion format, add formatVersion: 1.',
  'duplicate-top-level-key':
    "The top-level key '{{key}}' is also in '{{file}}'.",
} as const;

/**
 * `expected` · `received` 에 싣는 값의 종류 이름. 이름마다 한국어 이름이 프런트엔드 `procedure-book-definition-labels.ts` 에
 * 있다. 이 목록이 실제 검사에서 나오는 이름과 같은지는 이 파일의 시험이, 두 표의 이름이 같은지는 프런트엔드 시험이 본다.
 */
export const PROCEDURE_BOOK_TYPE_NAMES = [
  'string',
  'number',
  'integer',
  'boolean',
  'object',
  'array',
  'null',
] as const;

export type ProcedureBookDefinitionErrorCode =
  keyof typeof PROCEDURE_BOOK_DEFINITION_MESSAGES;

export type DefinitionErrorParams = Record<string, string | number>;

/** 에러 하나의 설명. `message` 는 표의 문장에 `params` 를 끼운 영문이고 끼운 값이 없으면 `params` 가 없다. */
export interface DefinitionErrorText {
  code: ProcedureBookDefinitionErrorCode;
  message: string;
  params?: DefinitionErrorParams;
}

type ParamsOf<Code extends ProcedureBookDefinitionErrorCode> = Record<
  PlaceholderName<(typeof PROCEDURE_BOOK_DEFINITION_MESSAGES)[Code]>,
  string | number
>;

/** 코드의 문장이 끼우는 값. 자리가 없는 문장이면 받지 않는다. */
type ParamsArgument<Code extends ProcedureBookDefinitionErrorCode> = [
  PlaceholderName<(typeof PROCEDURE_BOOK_DEFINITION_MESSAGES)[Code]>,
] extends [never]
  ? []
  : [params: ParamsOf<Code>];

/**
 * 코드의 영문 문장에 값을 끼운다. 자리 이름과 `params` 의 이름이 다르면 컴파일되지 않는다.
 * 긴 문자열은 {@link MAX_ERROR_VALUE_LENGTH} 자로 잘라 끼운다. 문장과 `params` 에 같은 값이 들어간다.
 */
export function definitionErrorText<
  Code extends ProcedureBookDefinitionErrorCode,
>(code: Code, ...args: ParamsArgument<Code>): DefinitionErrorText {
  const given = args[0] as DefinitionErrorParams | undefined;
  const template: string = PROCEDURE_BOOK_DEFINITION_MESSAGES[code];
  if (given === undefined) return { code, message: template };
  const params = Object.fromEntries(
    Object.entries(given).map(([name, value]) => [
      name,
      typeof value === 'string'
        ? cutText(value, MAX_ERROR_VALUE_LENGTH)
        : value,
    ]),
  );
  return { code, message: fillTemplate(template, params), params };
}

/** zod 사용자 검사(`refine` · `addIssue`)의 `params` 에 에러 설명을 실을 때 쓰는 이름 */
const CUSTOM_ISSUE_TEXT = 'definitionError';

/** zod 사용자 검사의 이슈에 싣는 `params`. {@link readCustomIssueText} 가 되읽는다. */
export function customIssueParams(
  text: DefinitionErrorText,
): Record<string, DefinitionErrorText> {
  return { [CUSTOM_ISSUE_TEXT]: text };
}

/** 정의 스키마의 사용자 검사가 실은 에러 설명. 싣지 않은 이슈면 `undefined` 다. */
export function readCustomIssueText(
  params: Record<string, unknown> | undefined,
): DefinitionErrorText | undefined {
  return params?.[CUSTOM_ISSUE_TEXT] as DefinitionErrorText | undefined;
}
