import { errorMessage } from '../../../common/utils/error-message';
import { sanitizeLlmErrorMessage } from '../../llm/utils/sanitize-error.util';

/** 코드로 볼 수 있는 값. DB 의 SQLSTATE(`22000`)와 `ECONNREFUSED` · `invalid_api_key` 같은 이름이다. */
const ERROR_CODE = /^\w{1,40}$/;

/**
 * 서버 로그에 남길 검색 실패의 사유. 원문에는 검색어나 키, 접속 정보가 섞일 수 있어서 싣지 않는다.
 *
 * 정리한 문장은 모르는 오류를 모두 한 문장으로 바꾼다. 임베딩 장애와 DB 장애를 로그에서 가를 수 있도록
 * 오류의 종류와 코드를 앞에 붙인다.
 */
export function describeSearchError(err: unknown): string {
  const kind = err instanceof Error ? err.constructor.name : typeof err;
  const code = (err as { code?: unknown } | null | undefined)?.code;
  const label =
    typeof code === 'string' && ERROR_CODE.test(code)
      ? `${kind}(${code})`
      : kind;
  return `${label} ${sanitizeLlmErrorMessage(errorMessage(err))}`;
}
