/**
 * UUID v1–v5 형식 검증. `background:run:<id>` / `execution:<id>` 등 UUID 가 식별자인
 * 채널 가드에서 임의 문자열이 DB 쿼리로 전달되는 것을 방어(채널 구독 비-UUID 선차단). 빈 문자열 / 비-UUID
 * 형식이면 false.
 *
 * CLE-API-WS-MSG 「구독 인가」: 옛 `websocket.gateway.ts` 의 로컬 함수를 channel authorizer 들이 공유하도록
 * shared util 로 승격(authorizer 가 각 도메인 모듈로 분리되며 gateway 로컬 함수를 못 씀).
 */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/**
 * canonical 8-4-4-4-12 hex 형태인지만 본다. 버전 · variant nibble 은 보지 않는다.
 *
 * `isValidUuid` 는 "우리가 발급하는 UUID(v1–v5, RFC variant)인가"를 보고, 이 함수는 "Postgres 가
 * `uuid` 컬럼 값으로 파싱할 수 있는가"를 본다. 그래서 nil UUID(`00000000-…`) · v6/v7 · 비-RFC variant 를
 * 받아들인다. 클라이언트가 보낸 식별자를 `isValidUuid` 로 거르면 DB 가 정상 조회할 수 있는 값까지
 * 400 이 되어, 403(멤버 아님)이어야 할 응답이 400 으로 바뀐다.
 *
 * 용도는 클라이언트가 보낸 식별자를 쿼리에 바인딩하기 전에 거르는 것이다. Postgres 가 파싱하지 못하는
 * 값은 SQLSTATE 22P02 가 되고 전역 예외 필터에서 500 `INTERNAL_ERROR` 로 가려진다. 그래서 입구마다
 * 400 으로 일찍 거부한다. 서버가 서명한 값(JWT 클레임 등)은 거르지 않는다. 거기서 400 을 내면 서버
 * 버그를 클라이언트 오류로 보고하게 된다([에러 코드 §6.4 유효성 검증](CLE-API-ERRCODES-SYSVAL#64-유효성-검증)
 * 의 `X-Workspace-Id` 형식 에러 행).
 *
 * Postgres 는 하이픈 없는 형태 · 중괄호 형태도 받지만 여기서는 canonical 형태만 통과시킨다. 이 저장소의
 * 클라이언트는 그 형태를 보내지 않고, 거부해도 400(형식 오류)이라 응답의 의미가 바뀌지 않는다.
 *
 * 새 호출부를 만들면 그 호출부의 테스트에 nil UUID 통과와 비-UUID 거부를 함께 둔다. 호출부를 세는 방법은
 * `uuid.spec.ts` 의 docstring 에 있다.
 */
export const UUID_SHAPE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidShaped(value: string): boolean {
  return UUID_SHAPE_PATTERN.test(value);
}
