import type { ProcedureBookBinding } from './procedure-book-definition.schema';

/**
 * 바인딩 응답 경로(`a.b[0].c`)를 다루는 도우미. 근거: NERV `CLE-SOP-BOOK-SCHEMA` 「응답 경로」,
 * `CLE-SOP-BOOK-CHECK` 「바인딩 검사」의 `binding-path-not-in-example` · `binding-path-unverified`.
 *
 * 경로 문법은 저장 때 구조 검사({@link isValidResponsePath})가 이미 봤다. 여기서는 문법이 맞는 경로만 받는다.
 */

interface ResponsePathSegment {
  key: string;
  indexes: number[];
}

const SEGMENT_PATTERN = /^([^.[\]]+)((?:\[\d+\])*)$/;

function parseResponsePath(path: string): ResponsePathSegment[] {
  if (path === '') return [];
  return path.split('.').map((segment) => {
    const match = SEGMENT_PATTERN.exec(segment);
    if (!match) throw new Error(`응답 경로 문법이 틀렸습니다: ${path}`);
    const indexes = [...match[2].matchAll(/\[(\d+)\]/g)].map((m) =>
      Number(m[1]),
    );
    return { key: match[1], indexes };
  });
}

/**
 * 응답 예시에서 경로를 찾는다. 빈 경로는 예시 전체다. 키가 있고 값이 `null` 이어도 찾은 것으로 본다.
 * `null` 이나 스칼라 아래로는 더 내려가지 못한다.
 */
export function findResponsePath(
  root: unknown,
  path: string,
): { found: true; value: unknown } | { found: false } {
  let current: unknown = root;
  for (const segment of parseResponsePath(path)) {
    if (
      current === null ||
      typeof current !== 'object' ||
      Array.isArray(current) ||
      !Object.prototype.hasOwnProperty.call(current, segment.key)
    ) {
      return { found: false };
    }
    current = (current as Record<string, unknown>)[segment.key];
    for (const index of segment.indexes) {
      if (!Array.isArray(current) || index >= current.length) {
        return { found: false };
      }
      current = current[index];
    }
  }
  return { found: true, value: current };
}

/**
 * 배열 첨자를 뺀 경로. Cafe24 응답 필드 목록(`responseFields`)은 배열 첨자 없이 점으로만 잇기 때문에
 * 견주기 전에 바인딩 경로의 `[n]` 을 지운다(`CLE-C24-META` 「응답 필드」).
 */
export function stripResponsePathIndexes(path: string): string {
  return path.replace(/\[\d+\]/g, '');
}

/** 목록 경로와 항목 안 경로를 잇는다. 어느 한쪽이 빈 경로면 다른 쪽이 그대로 결과다. */
export function joinResponsePath(base: string, relative: string): string {
  if (base === '') return relative;
  if (relative === '') return base;
  return `${base}.${relative}`;
}

/**
 * 바인딩이 응답에서 출력을 만드는가. 웹훅은 아니면 응답을 읽지 않는다. 승인 검증과 도구 실행기가 같은 판정을 쓴다
 * (NERV `CLE-SOP-TOOL-SERVICE-MSG` 「웹훅 응답」).
 */
export function readsBindingResponse(
  binding: Pick<ProcedureBookBinding, 'output' | 'rows'>,
): boolean {
  return (
    Object.keys(binding.output ?? {}).length > 0 || binding.rows !== undefined
  );
}

/**
 * MCP · 워크플로우 바인딩이 도구 결과나 최종 출력을 읽는가. 소유자를 응답에서 확인하는 계약(`owner.path`)도 읽는다(NERV
 * `CLE-SOP-TOOL-SERVICE-MCP` · `CLE-SOP-TOOL-SERVICE-WF`).
 */
export function readsOutputOrOwner(
  binding: Pick<ProcedureBookBinding, 'output' | 'rows' | 'owner'>,
): boolean {
  return readsBindingResponse(binding) || binding.owner?.path !== undefined;
}

/** 바인딩이 응답에서 읽는 경로 하나 */
export interface BindingResponsePath {
  /** 바인딩 안에서 이 경로를 적은 자리. 발견의 `path` 로 쓴다. */
  at: string;
  /** 바인딩에 적은 응답 경로 */
  path: string;
  /** 경로의 기준. `response` 는 응답 본문, `list` 는 행 목록 경로(`rows.path`), `item` 은 그 목록의 항목이다. */
  base: 'response' | 'list' | 'item';
}

/**
 * 바인딩이 응답에서 읽는 경로를 모은다. 순서는 `output` · `rows.path` · `rows.fields` · `owner.path` 이고 `list` 는
 * 늘 `item` 보다 앞이다. 행이 있으면 소유자 경로도 목록 항목 기준이다(`CLE-SOP-BOOK-CHECK` `binding-path-not-in-example`).
 * 바인딩 검사의 응답 예시 대조(HTTP · 웹훅 · MCP · 워크플로우)와 응답 필드 목록 대조(Cafe24 · MakeShop)가 같은 목록을 쓴다.
 */
export function collectBindingResponsePaths(
  binding: Pick<ProcedureBookBinding, 'output' | 'rows' | 'owner'>,
): BindingResponsePath[] {
  const { output, rows, owner } = binding;
  const paths: BindingResponsePath[] = Object.entries(output ?? {}).map(
    ([name, path]) => ({
      at: `binding.output.${name}`,
      path,
      base: 'response',
    }),
  );
  if (rows) {
    paths.push({ at: 'binding.rows.path', path: rows.path, base: 'list' });
    for (const [name, path] of Object.entries(rows.fields)) {
      paths.push({ at: `binding.rows.fields.${name}`, path, base: 'item' });
    }
  }
  if (owner?.path !== undefined) {
    paths.push({
      at: 'binding.owner.path',
      path: owner.path,
      base: rows ? 'item' : 'response',
    });
  }
  return paths;
}
