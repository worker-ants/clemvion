import { BadRequestException } from '@nestjs/common';
import { isUuidShaped } from './uuid';

/**
 * keyset 페이지네이션 커서. 정렬 시각(`ts`)과 같은 시각의 동순위를 가르는 행 id(`id`)다.
 *
 * 쓰는 곳은 Background Runs(`GET /api/executions/:executionId/background-runs/:backgroundRunId`)와
 * 로그인 이력(`GET /api/users/me/login-history`) 두 목록이다. 커서는 opaque 문자열이고 형식은
 * base64(JSON `{ s: ISO 시각, i: id }`)다([HTTP API 응답 형식 §8.2](CLE-API-CONV-RESP#82-cursor-방식-대량-노드-실행-목록-등)).
 *
 * 정수 id 하나로 정렬하는 목록은 아래 {@link encodeIdCursor} · {@link decodeIdCursor} 를 쓴다.
 */
export interface KeysetCursor {
  ts: Date;
  id: string;
}

interface KeysetCursorPayload {
  s: string;
  i: string;
}

/**
 * 커서를 만든다. 값을 검증하지 않으므로 테스트에서 일부러 틀린 커서를 만들 때도 쓴다.
 * `ts` 가 문자열이면 그대로 싣는다.
 */
export function encodeKeysetCursor(ts: Date | string, id: string): string {
  const payload: KeysetCursorPayload = {
    s: ts instanceof Date ? ts.toISOString() : ts,
    i: id,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

/**
 * 커서를 푼다. 값이 없거나 빈 문자열이면 첫 페이지라 `null` 이다.
 *
 * 해석하지 못하면 400 `INVALID_CURSOR` 를 던진다. base64 · JSON 이 아니거나, `s` · `i` 가 문자열이
 * 아니거나, `s` 가 날짜가 아니거나, `i` 가 UUID 형태가 아니면 모두 같은 처분이다. 두 목록이 같은
 * 계약을 쓴다([로그인 이력 「조회 API」](CLE-OBS-AUDIT-LOGIN#조회-api)).
 *
 * `i` 를 검증하는 이유: 두 목록의 id 는 Postgres `uuid` 컬럼이라 파싱하지 못하는 값이 바인딩되면
 * SQLSTATE 22P02 가 나고 500 으로 마스킹된다. 술어 선택(`isUuidShaped`)의 근거는 그 함수의 JSDoc 에 있다.
 *
 * 호출부는 이 디코더를 리소스 조회 · 소유권 검사보다 먼저 부른다. 커서는 형태만으로 거부되므로
 * 다른 워크스페이스의 리소스에 잘못된 커서를 보내도 404 가 아니라 400 이고 리소스 존재가 드러나지 않는다.
 */
export function decodeKeysetCursor(
  raw: string | undefined,
): KeysetCursor | null {
  if (!raw) return null;
  const payload = parsePayload(raw);
  if (!payload) throw invalidCursor();
  const ts = new Date(payload.s);
  if (Number.isNaN(ts.getTime()) || !isUuidShaped(payload.i)) {
    throw invalidCursor();
  }
  return { ts, id: payload.i };
}

function parsePayload(raw: string): KeysetCursorPayload | null {
  const parsed = parseObject(raw);
  if (parsed && typeof parsed.s === 'string' && typeof parsed.i === 'string') {
    return parsed as unknown as KeysetCursorPayload;
  }
  return null;
}

/** base64 JSON 객체를 푼다. 객체가 아니거나 풀지 못하면 null 이다. */
function parseObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(raw, 'base64').toString('utf8'),
    );
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * 정수 id 커서에 싣는 id 의 형태. Postgres `bigint` 범위(19자리) 안이 되도록 18자리까지만 받는다. 범위를 넘는 값이
 * 바인딩되면 SQLSTATE 22003 이 나고 500 으로 가려진다.
 */
export const BIGINT_ID_PATTERN = /^\d{1,18}$/;

/**
 * 정수 id 하나로 정렬하는 목록의 커서를 만든다. 형식은 base64(JSON `{ i: "<id>" }`)이고 opaque 문자열로 내보낸다.
 *
 * 쓰는 곳은 SOP 추적 조회(`GET /api/executions/:executionId/sop-trace`, `sop_trace_event.id` 순)다. 값을 검증하지
 * 않으므로 테스트에서 일부러 틀린 커서를 만들 때도 쓴다.
 */
export function encodeIdCursor(id: string): string {
  return Buffer.from(JSON.stringify({ i: id }), 'utf8').toString('base64');
}

/**
 * 정수 id 커서를 푼다. 값이 없거나 빈 문자열이면 첫 페이지라 `null` 이고, 풀면 id 문자열이다.
 *
 * 해석하지 못하면 {@link decodeKeysetCursor} 와 같은 400 `INVALID_CURSOR` 를 던진다. base64 · JSON 객체가 아니거나
 * `i` 가 문자열이 아니거나 `i` 가 18자리 이하의 10진 정수가 아니면 모두 같은 처분이다. 호출부는 리소스 조회 · 소유권
 * 검사보다 먼저 부른다(근거는 {@link decodeKeysetCursor}).
 */
export function decodeIdCursor(raw: string | undefined): string | null {
  if (!raw) return null;
  const parsed = parseObject(raw);
  const id = parsed?.i;
  if (typeof id !== 'string' || !BIGINT_ID_PATTERN.test(id)) {
    throw invalidCursor();
  }
  return id;
}

function invalidCursor(): BadRequestException {
  return new BadRequestException({
    code: 'INVALID_CURSOR',
    message: 'cursor must be a valid opaque token',
  });
}
