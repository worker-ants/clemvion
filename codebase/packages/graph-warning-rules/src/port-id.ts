/**
 * 노드 설정에서 출력 포트 ID 를 정하는 규칙. 에디터 캔버스, AI 어시스턴트, 순환 경고와 포트를 고르는 백엔드
 * 핸들러(Switch · 텍스트 분류기 · AI 에이전트)가 함께 쓴다. 한쪽만 다른 ID 를 내면 저장된 연결선이 실행이 고른 포트와 이어지지 않는다.
 * 근거: [노드 시스템 구조와 카탈로그 「포트 정의 (PortDef)」](CLE-NODE-ARCH#포트-정의-portdef).
 *
 * 포트의 순서 · 라벨 · 고정 포트는 여기서 정하지 않는다. 화면에 보이는 포트는 백엔드
 * `workflow-assistant/tools/resolve-dynamic-ports.ts` 와 프런트엔드 `node-definitions/resolve-dynamic-ports.ts`
 * 가, 실행이 고를 수 있는 포트는 `node-routing.ts` 가 정한다.
 */

/**
 * 에러 포트 ID. 사용자가 정하는 동적 포트 ID(버튼 · 케이스 · 조건 · 카테고리)로 쓸 수 없다. 엔진이
 * `_selectedPort === 'error'` 와 연결선 `sourcePort === 'error'` 를 문자열로 비교해서 같은 노드에 버튼
 * `error` 와 에러 포트가 있으면 두 연결선을 구분하지 못한다. 근거:
 * [노드 출력 규약 「Principle 6. 동적 포트 ID 이름」](CLE-NODE-OUTPUT-FLOW#principle-6-동적-포트-id-이름) 의 4번.
 */
export const ERROR_PORT_ID = 'error';

/** 동적 포트 ID 로 쓸 수 있는 글자와 길이. */
export const PORT_ID_SLUG_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * 포트를 만드는 설정 배열(케이스 · 카테고리 · 조건 · 버튼 · 캐러셀 항목)을 화면에 그리려고 읽는다. 가져오기 · 옛
 * 데이터 · 스크립트로 들어온 설정은 모양이 다를 수 있다. 배열이 아니면 빈 목록으로, 객체가 아닌 항목은 빈 객체로
 * 본다. 항목을 빼지 않는 것은 순번으로 만드는 대체 ID 가 밀리지 않게 하려는 것이다.
 *
 * 순환 경고는 이 함수를 쓰지 않는다. 모양이 다르면 포트를 알 수 없다고 보고 경고하지 않는다(`node-routing.ts`).
 */
export function readPortEntries<T extends object>(value: unknown): Partial<T>[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry: unknown) =>
    typeof entry === 'object' && entry !== null ? (entry as Partial<T>) : {},
  );
}

/** 앞뒤 공백을 없앤 `id` 가 동적 포트 ID 형식에 맞는지. */
export function isValidStablePortId(id: unknown): id is string {
  return typeof id === 'string' && PORT_ID_SLUG_REGEX.test(id.trim());
}

/**
 * 케이스 · 카테고리 · 조건의 포트 ID. 앞뒤 공백을 없앤 `id` 가 형식에 맞으면 그것을, 아니면 `fallback` 을 쓴다.
 *
 * 스키마가 저장할 때 같은 형식을 검사하지만 가져오기 · 옛 데이터 · 스크립트로 들어온 설정은 스키마를 거치지
 * 않는다. 틀린 ID 가 그대로 라우팅 키가 되면 원인을 찾기 어려워서 여기서 한 번 더 본다.
 */
export function resolveStablePortId(id: unknown, fallback: string): string {
  return isValidStablePortId(id) ? id.trim() : fallback;
}

/**
 * 버튼의 포트 ID. 비어 있거나 문자열이 아닐 때만 `fallback` 을 쓰고 글자와 공백은 검사하지 않는다. 실행도 누른
 * 버튼의 ID 를 그대로 포트로 고른다. {@link resolveStablePortId} 처럼 바꾸면 이미 저장된 버튼 연결선이 끊긴다.
 */
export function resolveButtonPortId(id: unknown, fallback: string): string {
  return typeof id === 'string' && id.length > 0 ? id : fallback;
}

/**
 * 에러 처리 정책이 「에러 포트로 라우팅」인지. 엔진이 읽는 `errorHandling.policy` 만 본다. 옛 평면 키
 * `errorPolicy` 는 엔진이 읽지 않고 설정 패널이 저장할 때 옮긴다.
 */
export function routesToErrorPort(config: Record<string, unknown>): boolean {
  const handling = config.errorHandling as
    { policy?: unknown } | null | undefined;
  return handling?.policy === 'route_to_error_port';
}
