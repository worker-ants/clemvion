/**
 * 절차집 영문 문장 표의 `{{이름}}` 자리. 승인 검증 표(`procedure-book-check-messages.ts`)와 정의 형식 에러 표
 * (`procedure-book-definition-messages.ts`)가 함께 쓴다.
 */

/** 문장 틀에 적은 자리 이름 */
export type PlaceholderName<Template extends string> =
  Template extends `${string}{{${infer Name}}}${infer Rest}`
    ? Name | PlaceholderName<Rest>
    : never;

/** 틀의 자리에 값을 끼운다. 치환을 함수로 해서 끼운 값 안의 `$&` · `{{…}}` 를 다시 풀지 않는다. */
export function fillTemplate(
  template: string,
  values: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_placeholder, name: string) =>
    String(values[name]),
  );
}
