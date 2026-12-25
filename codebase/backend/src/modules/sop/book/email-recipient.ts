import { isEmail } from 'class-validator';

/**
 * 이메일 바인딩의 받는 주소 하나로 쓸 수 있는 값인가. 승인 검증이 고정 주소를, 도구 실행기가 `$input` 에서 온 주소를 본다.
 * 근거: NERV `CLE-SOP-BOOK-CHECK` 「이메일과 웹훅」 · `CLE-SOP-TOOL-SERVICE-MSG` 「받는 주소」.
 *
 * `이름@도메인` 하나만 받는다. 표시 이름과 쉼표로 이은 주소는 `isEmail` 이 거른다. 큰따옴표로 묶은 이름은 `isEmail` 이
 * 받아서 따로 거른다. 그 안에는 쉼표와 `@` 를 적을 수 있다.
 */
export function isEmailRecipient(value: unknown): value is string {
  return typeof value === 'string' && !value.startsWith('"') && isEmail(value);
}
