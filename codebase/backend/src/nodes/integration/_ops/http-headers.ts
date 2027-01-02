/**
 * 요청 헤더를 이름의 대소문자를 구분하지 않고 합치는 함수. HTTP 전송 경로(`http-operation.ts`)와 통합 연결 테스트
 * (`modules/integrations/http-connection-tester.ts`)가 함께 쓴다.
 *
 * fetch 는 `{ Authorization: 'a', authorization: 'b' }` 를 `a, b` 한 줄로 이어 보낸다. 객체 전개로만 합치면 통합의 인증
 * 값이 사용자가 적은 값과 섞여 나간다(CLE-T-J2CN91). 연결 테스트가 이 파일을 가져오므로 `http-credentials.ts` 처럼 다른
 * 모듈을 import 하지 않는다.
 */

/**
 * 여러 출처의 헤더를 합친다. 이름이 대소문자만 다르면 같은 헤더로 보고 뒤에 나온 것의 이름과 값만 남긴다. 한 출처 안에서
 * 겹쳐도 같다. 겹치지 않는 헤더의 이름은 적힌 그대로 둔다.
 */
export function mergeHeaders(
  ...sources: readonly (Record<string, string> | undefined)[]
): Record<string, string> {
  const merged = new Map<string, [name: string, value: string]>();
  for (const source of sources) {
    for (const [name, value] of Object.entries(source ?? {})) {
      merged.set(name.toLowerCase(), [name, value]);
    }
  }
  return Object.fromEntries(merged.values());
}

/** 이름이 대소문자를 구분하지 않고 `name` 과 같은 헤더를 뺀 새 객체. */
export function omitHeader(
  headers: Record<string, string>,
  name: string,
): Record<string, string> {
  const lower = name.toLowerCase();
  return Object.fromEntries(
    Object.entries(headers).filter(([key]) => key.toLowerCase() !== lower),
  );
}
