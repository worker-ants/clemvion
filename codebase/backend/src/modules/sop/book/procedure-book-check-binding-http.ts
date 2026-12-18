import {
  checkEffect,
  checkOutputMapping,
  checkValueExpressions,
} from './procedure-book-check-binding-common';
import type {
  HttpBinding,
  ToolCheck,
} from './procedure-book-check-binding-context';
import { checkOwner } from './procedure-book-check-binding-owner';
import {
  type BindingResponsePath,
  collectBindingResponsePaths,
  findResponsePath,
} from './procedure-book-response-path';

/**
 * HTTP 바인딩 검사. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」 · 「부수효과 판정」.
 * HTTP 바인딩은 operation 메타데이터를 보지 않고 작성자가 적은 응답 예시로 경로를 확인한다.
 */

/** 부수효과가 없는 HTTP 메서드(「부수효과 판정」) */
const HTTP_READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

/** HTTP 바인딩 하나를 본다. */
export function checkHttpBinding(t: ToolCheck, binding: HttpBinding): void {
  checkHttpPath(t, binding);
  checkHttpParams(t, binding);
  checkEffect(
    t,
    !HTTP_READ_METHODS.has(binding.method),
    'binding.method',
    `HTTP ${binding.method}`,
  );
  checkResponseExample(t, binding);
  checkOutputMapping(t, binding);
  checkOwner(t, binding);
}

function checkHttpParams(t: ToolCheck, binding: HttpBinding): void {
  const params = binding.params ?? {};
  for (const [part, values] of [
    ['path', params.path],
    ['query', params.query],
    ['body', params.body],
  ] as const) {
    for (const [key, value] of Object.entries(values ?? {})) {
      checkValueExpressions(t, value, `binding.params.${part}.${key}`);
    }
  }
}

function checkHttpPath(t: ToolCheck, binding: HttpBinding): void {
  const { path, method } = binding;
  const pathError = (message: string, at = 'binding.path'): void =>
    t.issues.error('binding-http-path', t.at, message, at);

  if (!path.startsWith('/')) {
    pathError('HTTP path 는 / 로 시작해야 합니다');
  } else if (path.startsWith('//')) {
    pathError(
      'HTTP path 에 호스트를 적지 못합니다. 주소는 연결의 base_url 에서 옵니다',
    );
  }
  if (path.includes('://')) {
    pathError(
      'HTTP path 에 스킴을 적지 못합니다. 주소는 연결의 base_url 에서 옵니다',
    );
  }
  if (path.includes('?')) {
    pathError(
      'HTTP path 에 쿼리 문자열을 적지 못합니다. params.query 에 적습니다',
    );
  }
  if (path.includes('..')) {
    pathError('HTTP path 에 .. 을 적지 못합니다');
  }

  const placeholders = [
    ...new Set([...path.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1])),
  ];
  const pathParams = binding.params?.path ?? {};
  for (const name of placeholders) {
    if (!Object.hasOwn(pathParams, name)) {
      pathError(`params.path 에 값이 없는 자리표시자입니다: {${name}}`);
    }
  }
  for (const key of Object.keys(pathParams)) {
    if (!placeholders.includes(key)) {
      pathError(
        `path 에 없는 자리표시자입니다: {${key}}`,
        `binding.params.path.${key}`,
      );
    }
  }
  if (HTTP_READ_METHODS.has(method) && binding.params?.body !== undefined) {
    pathError(
      `${method} 요청에는 params.body 를 적지 못합니다`,
      'binding.params.body',
    );
  }
}

/**
 * 출력 · 행 · 소유자 경로가 응답 예시에 있는지 본다. 행이 있으면 행 필드와 소유자 경로는 예시 목록의 항목에서
 * 찾고, 항목 하나에라도 있으면 통과다. 목록을 찾지 못하면 항목 기준 경로는 보지 않는다. 키가 있고 값이 `null` 이어도
 * 있는 것으로 본다.
 */
function checkResponseExample(t: ToolCheck, binding: HttpBinding): void {
  const example = binding.responseExample;
  if (example === undefined) {
    t.issues.error(
      'binding-http-no-example',
      t.at,
      'HTTP 바인딩에 응답 예시(responseExample)가 없습니다',
      'binding.responseExample',
    );
    return;
  }
  // `collectBindingResponsePaths` 는 `list` 를 `item` 보다 앞에 둔다. 그래서 항목 기준 경로를 볼 때 목록을 이미 찾았다.
  let items: readonly unknown[] | undefined;
  for (const entry of collectBindingResponsePaths(binding)) {
    switch (entry.base) {
      case 'response':
        if (!findResponsePath(example, entry.path).found) {
          notInExample(t, entry, false);
        }
        break;
      case 'list':
        items = findExampleList(example, entry.path);
        if (!items) listNotInExample(t, entry.path);
        break;
      case 'item':
        if (items && !inSomeItem(items, entry.path)) {
          notInExample(t, entry, true);
        }
        break;
    }
  }
}

/** 응답 예시에서 행 목록을 찾는다. 경로에 배열이 없으면 `undefined` 다. */
function findExampleList(
  example: unknown,
  path: string,
): readonly unknown[] | undefined {
  const list = findResponsePath(example, path);
  return list.found && Array.isArray(list.value) ? list.value : undefined;
}

function inSomeItem(items: readonly unknown[], path: string): boolean {
  return items.some((item) => findResponsePath(item, path).found);
}

function notInExample(
  t: ToolCheck,
  { at, path }: BindingResponsePath,
  inItems: boolean,
): void {
  t.issues.error(
    'binding-path-not-in-example',
    t.at,
    inItems
      ? `응답 예시 목록의 항목에 없는 경로입니다: ${path}`
      : `응답 예시에 없는 경로입니다: ${path}`,
    at,
  );
}

function listNotInExample(t: ToolCheck, rowsPath: string): void {
  t.issues.error(
    'binding-path-not-in-example',
    t.at,
    `응답 예시에서 목록을 찾지 못했습니다: ${rowsPath === '' ? '(본문 전체)' : rowsPath}`,
    'binding.rows.path',
  );
}
