import { SopBindingInvalidError } from './value-expression';

/**
 * 응답 경로 읽기. 정본은 NERV `CLE-SOP-TOOL-STEPS` 「응답 경로」다.
 *
 * - 빈 문자열은 응답 본문 전체다.
 * - 조각은 점으로 나누고 조각마다 키 이름 하나와 그 뒤의 `[n]` 0개 이상이다. 키 이름은 대소문자까지 같아야 한다.
 * - 키가 없거나 첨자가 범위 밖이거나 객체 · 배열이 아닌 값 안으로 들어가려 하면 경로가 끊긴다. 끊긴 경로와
 *   JSON `null` 은 값이 없는 것이다.
 */

export type PathRead = { found: true; value: unknown } | { found: false };

const NOT_FOUND: PathRead = { found: false };
const SEGMENT = /^([^.[\]]+)((?:\[\d+\])*)$/;
const INDEX = /\[(\d+)\]/g;

type Step = { key: string } | { index: number };

/** 경로를 걸음 목록으로 나눈다. 형식이 틀리면 승인 검사가 거르는 바인딩 결함이다. */
function parsePath(path: string): Step[] {
  if (path === '') return [];
  const steps: Step[] = [];
  for (const segment of path.split('.')) {
    const match = SEGMENT.exec(segment);
    if (!match) {
      throw new SopBindingInvalidError('malformed response path');
    }
    steps.push({ key: match[1] });
    for (const index of match[2].matchAll(INDEX)) {
      steps.push({ index: Number(index[1]) });
    }
  }
  return steps;
}

export function readResponsePath(root: unknown, path: string): PathRead {
  let current: unknown = root;
  for (const step of parsePath(path)) {
    if ('key' in step) {
      if (
        current === null ||
        typeof current !== 'object' ||
        Array.isArray(current) ||
        !Object.prototype.hasOwnProperty.call(current, step.key)
      ) {
        return NOT_FOUND;
      }
      current = (current as Record<string, unknown>)[step.key];
    } else {
      if (!Array.isArray(current) || step.index >= current.length) {
        return NOT_FOUND;
      }
      current = current[step.index] as unknown;
    }
  }
  if (current === null || current === undefined) return NOT_FOUND;
  return { found: true, value: current };
}
