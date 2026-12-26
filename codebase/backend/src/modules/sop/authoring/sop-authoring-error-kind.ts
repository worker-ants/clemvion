import { SopAuthoringModelError } from './sop-authoring-llm';

/**
 * 로그에 남길 에러의 종류. 근거: NERV `CLE-SOP-AUTHOR` 「작성 실행」.
 *
 * 제공자 · Redis · DB · JSON 에러의 글에는 보내거나 저장하려던 원문의 조각이 섞일 수 있어 글은 쓰지 않는다.
 */
export function authoringErrorKind(err: unknown): string {
  if (err instanceof SopAuthoringModelError) {
    return `${err.name}(${err.kind}${err.status === undefined ? '' : ` ${err.status}`})`;
  }
  if (typeof err !== 'object' || err === null) return typeof err;
  const { name, code } = err as { name?: unknown; code?: unknown };
  const kind = typeof name === 'string' ? name : 'Error';
  return typeof code === 'string' ? `${kind}(${code})` : kind;
}
