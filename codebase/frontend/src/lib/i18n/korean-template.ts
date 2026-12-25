import { interpolate } from "./core";

/**
 * 한국어 표에서 문장을 골라 서버가 보낸 값을 끼운다. 표에 키가 없거나 문장에 끼울 값이 `params` 에 없으면
 * `undefined` 다. 호출하는 쪽은 그때 서버가 보낸 영문 `message` 를 보인다(CLE-UI-I18N-BACKEND 규칙 5).
 */
export function fillKoreanTemplate(
  table: Readonly<Record<string, string>>,
  key: string,
  params: Record<string, string | number>,
): string | undefined {
  // 키는 서버가 준 문자열이라 `constructor` 처럼 객체의 기본 속성 이름일 수 있다.
  if (!Object.hasOwn(table, key)) return undefined;
  const names = [...table[key].matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]);
  if (names.some((name) => !Object.hasOwn(params, name))) return undefined;
  return interpolate(table[key], params);
}
