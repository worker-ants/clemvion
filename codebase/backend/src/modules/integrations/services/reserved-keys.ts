import type { InvalidReference } from '../../../common/utils/reference-in-scope';

/**
 * 암호화해 저장하는 객체(통합 `credentials` · 인증 설정 `config`)의 최상위 키로 사용자에게서 받지 않는 접두.
 * `credentials-transformer.ts` 가 복호화하지 못한 값을 나타내는 표식(`UNREADABLE_KEY` · `UNREADABLE_ORIGINAL_KEY`)이
 * 이 접두를 쓴다.
 */
export const RESERVED_KEY_PREFIX = '__';

/**
 * 사용자가 보낸 객체의 최상위 키 가운데 {@link RESERVED_KEY_PREFIX} 로 시작하는 것을 입력 순서대로 모두 모은다. 그대로
 * 저장하면 `encryptJson` 이 표식으로 보고 `__original_ciphertext` 에 적힌 값을 암호화하지 않고 저장한다(REQ-AUTHCFG-032, CLE-T-WANRPY).
 * 거부는 부르는 쪽이 `throwInvalidReferences` 로 한다. 서버가 만드는 값(OAuth 토큰 등)에는 부르지 않는다.
 *
 * @param fieldPrefix 오류의 `field` 와 문구 앞에 붙는 요청 필드 이름(`credentials` · `config`)
 */
export function reservedKeyProblems(
  input: Record<string, unknown> | undefined,
  fieldPrefix: string,
): InvalidReference[] {
  return Object.keys(input ?? {})
    .filter((key) => key.startsWith(RESERVED_KEY_PREFIX))
    .map((key) => ({
      field: `${fieldPrefix}.${key}`,
      message: `${fieldPrefix}.${key} uses a reserved key prefix "${RESERVED_KEY_PREFIX}"`,
    }));
}
