import type { z } from 'zod';
import {
  definitionErrorText,
  type DefinitionErrorText,
  readCustomIssueText,
} from './procedure-book-definition-messages';
import {
  cutText,
  LimitedErrors,
  MAX_ERROR_PATH_LENGTH,
  withinErrorBytes,
} from './procedure-book-error-limits';

/** 정의가 YAML 로 읽히지 않거나 구조가 틀렸을 때의 에러 코드. 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-007. */
export const PROCEDURE_BOOK_DEFINITION_INVALID =
  'PROCEDURE_BOOK_DEFINITION_INVALID';

/**
 * 초안 저장 · 가져오기 · 옛 버전 불러오기 · 승인의 `expectedRevision` 이 지금 `draft_revision` 과 다를 때의 409 코드.
 * `details.currentRevision` 에 지금 값을 싣는다. 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-005.
 */
export const PROCEDURE_BOOK_REVISION_CONFLICT =
  'PROCEDURE_BOOK_REVISION_CONFLICT';

/**
 * 저장된 워크플로우 정의의 SOP 에이전트 노드가 참조하는 절차집을 지우려 할 때의 409 코드.
 * `details.usages` 에 사용처를 싣는다. 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-028.
 */
export const PROCEDURE_BOOK_IN_USE = 'PROCEDURE_BOOK_IN_USE';

/**
 * 결정을 기다리거나 결정 · 만료를 아직 대화에 반영하지 않은 고객 요청 승인이 있는 절차집을 지우려 할 때의 409 코드.
 * `details.openApprovalRequests` 에 그 수를 싣는다. 근거: NERV `CLE-SOP-APPROVAL-DATA` 「API」.
 */
export const PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN =
  'PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN';

/**
 * 승인을 요청한 초안의 승인 검증에 오류가 있을 때의 422 코드. `details.check` 에 검증 결과를 싣는다.
 * 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-013.
 */
export const PROCEDURE_BOOK_CHECK_FAILED = 'PROCEDURE_BOOK_CHECK_FAILED';

/**
 * 승인할 때 개념 · 진입 절차 · 안내 문서 임베딩 호출이 실패했을 때의 502 코드. 같은 요청을 다시 보낼 수 있다.
 * 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-037.
 */
export const PROCEDURE_BOOK_EMBEDDING_FAILED =
  'PROCEDURE_BOOK_EMBEDDING_FAILED';

/**
 * 만들기 · 가져오기의 YAML 처리가 시간 상한을 넘었을 때의 422 코드. 같은 파일을 다시 보내면 또 넘는다.
 * 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-048.
 */
export const PROCEDURE_BOOK_IMPORT_TIMEOUT = 'PROCEDURE_BOOK_IMPORT_TIMEOUT';

/**
 * 확인할 자리를 확인했다는 표시(`reviewed: true`) 없이 절차집을 게시하려 할 때의 422 코드. `details` 는 없다.
 * 근거: NERV `CLE-SOP-TEMPLATE` REQ-SOPTEMPLATE-005.
 */
export const PROCEDURE_BOOK_SHARED_TEMPLATE_REVIEW_REQUIRED =
  'PROCEDURE_BOOK_SHARED_TEMPLATE_REVIEW_REQUIRED';

/**
 * 게시 요청의 승인 버전이 최신이 아니거나 `expectedPublishVersion` 이 지금 게시 버전과 다를 때의 409 코드.
 * `details.approvedVersion` · `details.publishVersion` 에 지금 값을 싣는다. 근거: NERV `CLE-SOP-TEMPLATE` REQ-SOPTEMPLATE-003.
 */
export const PROCEDURE_BOOK_SHARED_TEMPLATE_VERSION_CONFLICT =
  'PROCEDURE_BOOK_SHARED_TEMPLATE_VERSION_CONFLICT';

/** 승인 버전이 없는 절차집을 게시하려 할 때의 409 코드. `details` 는 없다. 근거: NERV `CLE-SOP-TEMPLATE` 「API」. */
export const PROCEDURE_BOOK_SHARED_TEMPLATE_SOURCE_NOT_APPROVED =
  'PROCEDURE_BOOK_SHARED_TEMPLATE_SOURCE_NOT_APPROVED';

/**
 * 새로 더하는 공유 대상 가운데 없는 워크스페이스나 요청한 사람이 편집자 이상이 아닌 워크스페이스가 있을 때의 422 코드.
 * 둘을 가르지 않고 `details.workspaceIds` 에 함께 싣는다. 근거: NERV `CLE-SOP-TEMPLATE` REQ-SOPTEMPLATE-006.
 */
export const PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_NOT_ALLOWED =
  'PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_NOT_ALLOWED';

/** 바꾼 뒤의 공유 대상이 상한을 넘을 때의 422 코드. `details` 는 `{ limit }` 다. 근거: NERV `CLE-SOP-TEMPLATE` 「API」. */
export const PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_LIMIT_EXCEEDED =
  'PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_LIMIT_EXCEEDED';

/**
 * 공유 템플릿의 정의가 지금 형식에 맞지 않아 절차집을 만들 수 없을 때의 422 코드. `details` 는 없다. 만드는 사람이 고칠 수
 * 없어서 `PROCEDURE_BOOK_DEFINITION_INVALID` 와 나눴다. 근거: NERV `CLE-SOP-TEMPLATE` REQ-SOPTEMPLATE-009.
 */
export const PROCEDURE_BOOK_SHARED_TEMPLATE_DEFINITION_INVALID =
  'PROCEDURE_BOOK_SHARED_TEMPLATE_DEFINITION_INVALID';

/**
 * 구조 에러 하나. 400 응답의 `details.errors[]` 항목 모양이다(`CLE-SOP-BOOK-UI-API` 「에러」).
 *
 * - `file` · `line` · `column` 은 YAML 가져오기에서 위치를 찾았을 때만 싣는다. 줄과 열은 1부터 센다.
 * - `path` 는 정의 안 경로다(`procedures[3].needs.주문번호.type.kind`). 최상위 자체면 빈 문자열이다.
 *   YAML 가져오기에서는 그 파일에 적힌 이름으로 적는다. agent-demo 형식 파일이면 `models` · `knowledge` 다.
 * - `pathTruncated` 는 `path` 를 잘랐을 때만 `true` 로 싣는다. 자른 경로로 정의 안의 자리를 찾지 않는다.
 * - `code` · `message` · `params` 는 설명이다. 문장의 정본은 `procedure-book-definition-messages.ts` 다.
 */
export interface ProcedureBookDefinitionErrorItem extends DefinitionErrorText {
  file?: string;
  line?: number;
  column?: number;
  path: string;
  pathTruncated?: true;
}

/**
 * 400 응답의 `details` 에 싣는 구조 에러 목록. 양의 한도는 `procedure-book-error-limits.ts` 가 정한다.
 * 근거: NERV `CLE-SOP-BOOK-UI-API` 「정의 형식 에러의 한도」.
 */
export interface ProcedureBookDefinitionErrorList {
  /** 앞에서부터 한도까지 */
  errors: ProcedureBookDefinitionErrorItem[];
  /** 찾은 에러의 수. `errors` 에 싣지 않은 것도 센다. */
  totalErrors: number;
  /** `totalErrors` 가 전부인가. 검사를 중간에 멈췄으면 `false` 이고 그 수 이상이 있다. */
  totalErrorsExact: boolean;
}

export type DefinitionPath = readonly (string | number)[];

/** 위치를 찾기 전의 에러. 경로는 조각 배열이다. */
export interface DefinitionIssue {
  path: DefinitionPath;
  text: DefinitionErrorText;
  /** 표에 없는 키처럼 값보다 키 자체를 가리켜야 하는 에러 */
  atKey?: boolean;
}

/** `procedures[3].needs.주문번호` 꼴로 적는다. */
export function formatDefinitionPath(path: DefinitionPath): string {
  let out = '';
  for (const segment of path) {
    if (typeof segment === 'number') {
      out += `[${segment}]`;
    } else {
      out += out === '' ? segment : `.${segment}`;
    }
  }
  return out;
}

/**
 * 자른 결과가 같게 나오는 범위에서 경로의 앞부분만 남긴다. 에러마다 긴 경로 문자열을 새로 만들지 않으려는 것이다.
 * 정의에 있던 키 문자열은 그대로 참조할 수 있다.
 */
function headOfPath(path: DefinitionPath): DefinitionPath {
  // 한도보다 한 글자는 더 남아야 잘랐는지 알 수 있다.
  const enough = MAX_ERROR_PATH_LENGTH + 1;
  const head: (string | number)[] = [];
  let length = 0;
  for (const segment of path) {
    const part =
      typeof segment === 'string' ? segment.slice(0, enough) : segment;
    head.push(part);
    length += String(part).length;
    if (length >= enough) break;
  }
  return head;
}

/** 응답에 싣는 `path`. 길면 자르고 잘랐다는 표시를 함께 싣는다. */
export function pathFields(
  path: DefinitionPath,
): Pick<ProcedureBookDefinitionErrorItem, 'path' | 'pathTruncated'> {
  const full = formatDefinitionPath(headOfPath(path));
  const cut = cutText(full, MAX_ERROR_PATH_LENGTH);
  return cut === full ? { path: full } : { path: cut, pathTruncated: true };
}

/** 모은 에러를 응답에 싣는 목록으로 바꾼다. `exact` 는 검사를 끝까지 했는지다. */
export function toErrorList(
  found: Pick<LimitedErrors<unknown>, 'total'>,
  errors: readonly ProcedureBookDefinitionErrorItem[],
  exact: boolean,
): ProcedureBookDefinitionErrorList {
  return {
    errors: withinErrorBytes(errors),
    totalErrors: found.total,
    totalErrorsExact: exact,
  };
}

/** 값의 종류 이름. zod 이름을 응답에 싣는 이름으로 바꾼다. 여기 없는 이름은 그대로 싣는다. */
const TYPE_NAME: Readonly<Record<string, string>> = {
  int: 'integer',
  record: 'object',
};

/** 목록을 문자열 하나로 이을 때의 구분자. 화면이 종류 목록을 이 구분자로 나눠 이름마다 바꾼다. */
const LIST_SEPARATOR = ', ';

type ZodIssue = z.core.$ZodIssue;

function toPathSegments(path: readonly PropertyKey[]): (string | number)[] {
  return path.map((segment) =>
    typeof segment === 'number' ? segment : String(segment),
  );
}

/** 입력에서 경로의 값을 찾는다. 키가 없으면 `found: false` 다. */
function lookup(
  input: unknown,
  path: DefinitionPath,
): { found: boolean; value: unknown } {
  let current: unknown = input;
  for (const segment of path) {
    if (Array.isArray(current) && typeof segment === 'number') {
      if (segment < 0 || segment >= current.length) {
        return { found: false, value: undefined };
      }
      current = current[segment];
    } else if (
      current !== null &&
      typeof current === 'object' &&
      !Array.isArray(current) &&
      Object.prototype.hasOwnProperty.call(current, String(segment))
    ) {
      current = (current as Record<string, unknown>)[String(segment)];
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: current };
}

function typeNameOf(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

function formatAllowedValues(values: readonly unknown[]): string {
  return values.map((value) => JSON.stringify(value)).join(LIST_SEPARATOR);
}

/** `bigint` 는 JSON 으로 보내지 못해서 문자열로 바꾼다. */
function toParamNumber(value: number | bigint): string | number {
  return typeof value === 'bigint' ? String(value) : value;
}

/** 갈래 하나가 「입력의 종류부터 맞지 않았다」로만 실패했는가 */
function failedOnTypeOnly(branch: readonly ZodIssue[]): boolean {
  return (
    branch.length > 0 &&
    branch.every(
      (issue) => issue.path.length === 0 && issue.code === 'invalid_type',
    )
  );
}

/**
 * zod 이슈를 구조 에러로 바꾼다.
 *
 * union 실패는 입력의 종류가 맞은 갈래가 하나뿐이면 그 갈래의 이슈로 내려간다. 그래야 `acquire` 단계나 바인딩 값처럼
 * 여러 모양을 받는 자리에서도 틀린 필드를 짚는다.
 *
 * 한도를 넘은 이슈는 세기만 한다. zod 가 끝까지 검사한 뒤라 `total` 은 전체 수다.
 */
export function issuesFromZod(
  issues: readonly ZodIssue[],
  input: unknown,
): LimitedErrors<DefinitionIssue> {
  const out = new LimitedErrors<DefinitionIssue>();
  addZodIssues(out, issues, input, []);
  return out;
}

function addZodIssues(
  out: LimitedErrors<DefinitionIssue>,
  issues: readonly ZodIssue[],
  input: unknown,
  basePath: DefinitionPath,
): void {
  for (const issue of issues) {
    const path = [...basePath, ...toPathSegments(issue.path)];
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        out.add(() => ({
          path: [...path, key],
          text: definitionErrorText('unknown-key'),
          atKey: true,
        }));
      }
      continue;
    }
    const branch =
      issue.code === 'invalid_union' && lookup(input, path).found
        ? onlyMatchedBranch(issue)
        : undefined;
    if (branch === undefined) {
      out.add(() => toDefinitionIssue(issue, path, input));
    } else {
      addZodIssues(out, branch, input, path);
    }
  }
}

function toDefinitionIssue(
  issue: Exclude<ZodIssue, z.core.$ZodIssueUnrecognizedKeys>,
  path: (string | number)[],
  input: unknown,
): DefinitionIssue {
  if (
    (issue.code === 'invalid_type' ||
      issue.code === 'invalid_value' ||
      issue.code === 'invalid_union') &&
    !lookup(input, path).found
  ) {
    return { path, text: definitionErrorText('missing-required') };
  }
  switch (issue.code) {
    case 'invalid_type':
      return {
        path,
        text: definitionErrorText('wrong-type', {
          expected: TYPE_NAME[issue.expected] ?? issue.expected,
          received: typeNameOf(lookup(input, path).value),
        }),
      };
    case 'invalid_value': {
      const allowed = formatAllowedValues(issue.values);
      return {
        path,
        text:
          issue.values.length === 1
            ? definitionErrorText('fixed-value', { value: allowed })
            : definitionErrorText('unlisted-value', { allowed }),
      };
    }
    case 'too_small': {
      const min = toParamNumber(issue.minimum);
      // 글자 수(origin 이 string)와 목록 길이(array)의 한도는 숫자 한도와 문장이 다르다.
      if (issue.origin === 'string') {
        return { path, text: definitionErrorText('too-short', { min }) };
      }
      return {
        path,
        text: definitionErrorText(
          issue.origin === 'array' ? 'too-few-items' : 'below-minimum',
          { min },
        ),
      };
    }
    case 'too_big':
      return {
        path,
        text: definitionErrorText(
          issue.origin === 'array' ? 'too-many-items' : 'above-maximum',
          { max: toParamNumber(issue.maximum) },
        ),
      };
    case 'invalid_key':
      // 레코드 키가 이름 규칙에 어긋났다. 이유는 키를 검사한 안쪽 이슈에 있다.
      return { path, text: textOf(issue.issues[0] ?? issue), atKey: true };
    case 'invalid_union':
      return { path, text: unionText(issue, path, input) };
    default:
      return { path, text: textOf(issue) };
  }
}

/** 스키마의 사용자 검사가 실은 설명. 없으면 zod 가 낸 문구를 끼운다. */
function textOf(issue: ZodIssue): DefinitionErrorText {
  const custom =
    issue.code === 'custom' ? readCustomIssueText(issue.params) : undefined;
  return (
    custom ?? definitionErrorText('invalid-value', { detail: issue.message })
  );
}

type UnionIssue = z.core.$ZodIssueInvalidUnion & {
  discriminator?: string;
  options?: unknown[];
};

/** 입력의 종류가 맞은 갈래가 하나뿐이면 그 갈래의 이슈. 판별 키가 틀렸거나 갈래를 정할 수 없으면 `undefined` 다. */
function onlyMatchedBranch(issue: UnionIssue): readonly ZodIssue[] | undefined {
  if (issue.discriminator !== undefined) return undefined;
  const matched = issue.errors.filter((branch) => !failedOnTypeOnly(branch));
  return matched.length === 1 ? matched[0] : undefined;
}

/** {@link onlyMatchedBranch} 가 갈래를 정하지 못한 union 실패의 설명 */
function unionText(
  issue: UnionIssue,
  path: DefinitionPath,
  input: unknown,
): DefinitionErrorText {
  if (issue.discriminator !== undefined) {
    // discriminatedUnion 의 판별 키가 틀렸다. zod 는 path 에 판별 키를 이미 붙여 준다.
    return definitionErrorText('unlisted-value', {
      allowed: formatAllowedValues(issue.options ?? []),
    });
  }

  const expected = new Set<string>();
  for (const branch of issue.errors) {
    if (failedOnTypeOnly(branch)) {
      for (const branchIssue of branch) {
        if (branchIssue.code === 'invalid_type') {
          expected.add(TYPE_NAME[branchIssue.expected] ?? branchIssue.expected);
        }
      }
    }
  }
  if (issue.errors.every(failedOnTypeOnly) && expected.size > 0) {
    return definitionErrorText('unlisted-type', {
      expected: [...expected].join(LIST_SEPARATOR),
      received: typeNameOf(lookup(input, path).value),
    });
  }
  return definitionErrorText('unsupported-shape');
}
