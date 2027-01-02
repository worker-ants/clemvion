import { VALUE_MASK_MARKER } from '@workflow/masked-markers';

/**
 * 이메일 주소를 일부만 남기고 가린다. 로컬 파트의 첫 글자와 도메인을 남겨 어느 계정인지 짐작할 수 있게 한다.
 * `alice@example.com` → `a***@example.com`. 로컬 파트가 한 글자면 그 글자도 가린다.
 */
export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 0) return VALUE_MASK_MARKER;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const masked =
    local.length <= 1 ? VALUE_MASK_MARKER : `${local[0]}${VALUE_MASK_MARKER}`;
  return `${masked}@${domain}`;
}
