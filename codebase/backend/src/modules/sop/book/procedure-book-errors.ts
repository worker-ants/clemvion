import type { z } from 'zod';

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
 * 구조 에러 하나. 400 응답의 `details.errors[]` 항목 모양이다(`CLE-SOP-BOOK-UI-API` 「에러」).
 *
 * - `file` · `line` · `column` 은 YAML 가져오기에서 위치를 찾았을 때만 싣는다. 줄과 열은 1부터 센다.
 * - `path` 는 정의 안 경로다(`procedures[3].needs.주문번호.type.kind`). 최상위 자체면 빈 문자열이다.
 *   YAML 가져오기에서는 그 파일에 적힌 이름으로 적는다. agent-demo 형식 파일이면 `models` · `knowledge` 다.
 */
export interface ProcedureBookDefinitionErrorItem {
  file?: string;
  line?: number;
  column?: number;
  path: string;
  message: string;
}

export type DefinitionPath = readonly (string | number)[];

/** 위치를 찾기 전의 에러. 경로는 조각 배열이다. */
export interface DefinitionIssue {
  path: DefinitionPath;
  message: string;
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

const EXPECTED_PHRASE: Record<string, string> = {
  string: '문자열이어야 합니다',
  number: '숫자여야 합니다',
  int: '정수여야 합니다',
  boolean: '불리언이어야 합니다',
  object: '객체여야 합니다',
  record: '객체여야 합니다',
  array: '배열이어야 합니다',
};

const EXPECTED_NAME: Record<string, string> = {
  string: '문자열',
  number: '숫자',
  int: '정수',
  boolean: '불리언',
  object: '객체',
  record: '객체',
  array: '배열',
  null: 'null',
};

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

function describeValue(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return '배열';
  switch (typeof value) {
    case 'string':
      return '문자열';
    case 'number':
      return '숫자';
    case 'boolean':
      return '불리언';
    case 'object':
      return '객체';
    default:
      return typeof value;
  }
}

function formatAllowedValues(values: readonly unknown[]): string {
  return values.map((value) => JSON.stringify(value)).join(' · ');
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
 * zod 이슈를 한국어 메시지의 구조 에러로 바꾼다.
 *
 * union 실패는 입력의 종류가 맞은 갈래가 하나뿐이면 그 갈래의 이슈로 내려간다. 그래야 `acquire` 단계나 바인딩 값처럼
 * 여러 모양을 받는 자리에서도 틀린 필드를 짚는다.
 */
export function issuesFromZod(
  issues: readonly ZodIssue[],
  input: unknown,
  basePath: DefinitionPath = [],
): DefinitionIssue[] {
  const out: DefinitionIssue[] = [];
  for (const issue of issues) {
    const path = [...basePath, ...toPathSegments(issue.path)];
    out.push(...issueToDefinitionIssues(issue, path, input));
  }
  return out;
}

function issueToDefinitionIssues(
  issue: ZodIssue,
  path: (string | number)[],
  input: unknown,
): DefinitionIssue[] {
  if (
    (issue.code === 'invalid_type' ||
      issue.code === 'invalid_value' ||
      issue.code === 'invalid_union') &&
    !lookup(input, path).found
  ) {
    return [{ path, message: '필수 항목이 없습니다' }];
  }
  switch (issue.code) {
    case 'invalid_type': {
      const { value } = lookup(input, path);
      const phrase =
        EXPECTED_PHRASE[issue.expected] ??
        `${issue.expected} 형식이어야 합니다`;
      return [
        { path, message: `${phrase} (받은 값: ${describeValue(value)})` },
      ];
    }
    case 'invalid_value':
      return [
        {
          path,
          message:
            issue.values.length === 1
              ? `${formatAllowedValues(issue.values)} 만 쓸 수 있습니다`
              : `${formatAllowedValues(issue.values)} 가운데 하나여야 합니다`,
        },
      ];
    case 'unrecognized_keys':
      return issue.keys.map((key) => ({
        path: [...path, key],
        message: '정의 형식에 없는 키입니다',
        atKey: true,
      }));
    case 'too_small':
      // 글자 수 한도(origin 이 string)일 때만 단위 「자」를 붙인다. 개수 한도에는 붙이지 않는다.
      return [
        {
          path,
          message: `${String(issue.minimum)}${issue.origin === 'string' ? '자' : ''} 이상이어야 합니다`,
        },
      ];
    case 'too_big':
      return [{ path, message: `${String(issue.maximum)} 이하여야 합니다` }];
    case 'invalid_key':
      return [
        {
          path,
          message:
            issue.issues[0]?.message ??
            '이름은 앞뒤 공백이 없는 1~100자 문자열이어야 합니다',
          atKey: true,
        },
      ];
    case 'invalid_union':
      return unionToDefinitionIssues(issue, path, input);
    default:
      return [{ path, message: issue.message }];
  }
}

function unionToDefinitionIssues(
  issue: z.core.$ZodIssueInvalidUnion,
  path: (string | number)[],
  input: unknown,
): DefinitionIssue[] {
  const discriminated = issue as z.core.$ZodIssueInvalidUnion & {
    discriminator?: string;
    options?: unknown[];
  };
  if (discriminated.discriminator !== undefined) {
    // discriminatedUnion 의 판별 키가 틀렸다. zod 는 path 에 판별 키를 이미 붙여 준다.
    const options = discriminated.options ?? [];
    return [
      {
        path,
        message: `${formatAllowedValues(options)} 가운데 하나여야 합니다`,
      },
    ];
  }

  const matched = issue.errors.filter((branch) => !failedOnTypeOnly(branch));
  if (matched.length === 1) {
    return issuesFromZod(matched[0], input, path);
  }

  const expected = new Set<string>();
  for (const branch of issue.errors) {
    if (failedOnTypeOnly(branch)) {
      for (const branchIssue of branch) {
        if (branchIssue.code === 'invalid_type') {
          expected.add(
            EXPECTED_NAME[branchIssue.expected] ?? branchIssue.expected,
          );
        }
      }
    }
  }
  const { value } = lookup(input, path);
  if (matched.length === 0 && expected.size > 0) {
    return [
      {
        path,
        message: `${[...expected].join(' · ')} 가운데 하나여야 합니다 (받은 값: ${describeValue(value)})`,
      },
    ];
  }
  return [{ path, message: '허용된 형식이 아닙니다' }];
}
