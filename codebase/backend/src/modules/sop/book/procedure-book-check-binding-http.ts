import {
  checkEffect,
  checkOutputMapping,
  checkValueExpressions,
} from './procedure-book-check-binding-common';
import type {
  HttpBinding,
  ToolCheck,
} from './procedure-book-check-binding-context';
import { checkResponseExample } from './procedure-book-check-binding-example';
import { checkOwner } from './procedure-book-check-binding-owner';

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
  const at = 'binding.path';

  if (!path.startsWith('/')) {
    t.issues.error('binding-http-path:no-leading-slash', t.at, {}, at);
  } else if (path.startsWith('//')) {
    t.issues.error('binding-http-path:host', t.at, {}, at);
  }
  if (path.includes('://')) {
    t.issues.error('binding-http-path:scheme', t.at, {}, at);
  }
  if (path.includes('?')) {
    t.issues.error('binding-http-path:query', t.at, {}, at);
  }
  if (path.includes('..')) {
    t.issues.error('binding-http-path:parent-segment', t.at, {}, at);
  }

  const placeholders = [
    ...new Set([...path.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1])),
  ];
  const pathParams = binding.params?.path ?? {};
  for (const name of placeholders) {
    if (!Object.hasOwn(pathParams, name)) {
      t.issues.error(
        'binding-http-path:placeholder-unmapped',
        t.at,
        { placeholder: `{${name}}` },
        at,
      );
    }
  }
  for (const key of Object.keys(pathParams)) {
    if (!placeholders.includes(key)) {
      t.issues.error(
        'binding-http-path:placeholder-unknown',
        t.at,
        { placeholder: `{${key}}` },
        `binding.params.path.${key}`,
      );
    }
  }
  if (HTTP_READ_METHODS.has(method) && binding.params?.body !== undefined) {
    t.issues.error(
      'binding-http-path:body-not-allowed',
      t.at,
      { method },
      'binding.params.body',
    );
  }
}
