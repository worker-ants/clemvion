import { BadRequestException } from '@nestjs/common';
import {
  decodeIdCursor,
  decodeKeysetCursor,
  encodeIdCursor,
  encodeKeysetCursor,
} from './keyset-cursor';

const ID = '3f1c2b4a-8d7e-4f60-9a1b-2c3d4e5f6a7b';
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const TS = '2026-05-01T00:00:00.000Z';

function b64(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64');
}

/** 디코더가 던진 예외의 HTTP 상태와 코드. 던지지 않으면 null 이다. */
function failure(raw: string): { status: number; code: unknown } | null {
  try {
    decodeKeysetCursor(raw);
    return null;
  } catch (err) {
    expect(err).toBeInstanceOf(BadRequestException);
    const e = err as BadRequestException;
    return {
      status: e.getStatus(),
      code: (e.getResponse() as { code?: unknown }).code,
    };
  }
}

describe('keyset 커서', () => {
  it('인코딩한 커서는 같은 시각 · id 로 풀린다', () => {
    const raw = encodeKeysetCursor(new Date(TS), ID);
    expect(decodeKeysetCursor(raw)).toEqual({ ts: new Date(TS), id: ID });
  });

  it('시각을 문자열로 받으면 그대로 싣는다', () => {
    const raw = encodeKeysetCursor(TS, ID);
    expect(JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))).toEqual({
      s: TS,
      i: ID,
    });
  });

  it('nil UUID 처럼 Postgres 가 받는 id 는 통과한다', () => {
    expect(decodeKeysetCursor(encodeKeysetCursor(TS, NIL_UUID))?.id).toBe(
      NIL_UUID,
    );
  });

  it.each([undefined, ''])('값이 %j 이면 첫 페이지라 null 이다', (raw) => {
    expect(decodeKeysetCursor(raw)).toBeNull();
  });

  it.each([
    ['base64 JSON 이 아니다', 'not-a-cursor'],
    ['옛 로그인 이력 형식(평문 시각|id)', `${TS}|${ID}`],
    ['JSON 이 객체가 아니다', b64('"text"')],
    ['JSON null', b64('null')],
    ['s 가 없다', b64(JSON.stringify({ i: ID }))],
    ['i 가 없다', b64(JSON.stringify({ s: TS }))],
    ['s 가 문자열이 아니다', b64(JSON.stringify({ s: 1, i: ID }))],
    ['i 가 문자열이 아니다', b64(JSON.stringify({ s: TS, i: 1 }))],
    ['s 가 날짜가 아니다', encodeKeysetCursor('not-a-date', ID)],
    ['i 가 UUID 형태가 아니다', encodeKeysetCursor(TS, 'not-a-uuid')],
  ])('%s 이면 400 INVALID_CURSOR 다', (_label, raw) => {
    expect(failure(raw)).toEqual({ status: 400, code: 'INVALID_CURSOR' });
  });
});

describe('정수 id 커서', () => {
  /** 디코더가 던진 예외의 HTTP 상태와 코드. 던지지 않으면 null 이다. */
  function idFailure(raw: string): { status: number; code: unknown } | null {
    try {
      decodeIdCursor(raw);
      return null;
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      const e = err as BadRequestException;
      return {
        status: e.getStatus(),
        code: (e.getResponse() as { code?: unknown }).code,
      };
    }
  }

  it('인코딩한 커서는 같은 id 로 풀린다', () => {
    expect(decodeIdCursor(encodeIdCursor('1042'))).toBe('1042');
  });

  it.each([undefined, ''])('값이 %p 이면 첫 페이지라 null 이다', (raw) => {
    expect(decodeIdCursor(raw)).toBeNull();
  });

  it('bigint 안에 드는 18자리 id 는 받는다', () => {
    expect(decodeIdCursor(encodeIdCursor('999999999999999999'))).toBe(
      '999999999999999999',
    );
  });

  it.each([
    ['base64 JSON 이 아님', '%%%'],
    ['JSON 이 객체가 아님', b64('"1042"')],
    ['i 가 없음', b64('{}')],
    ['i 가 숫자 타입', b64('{"i":1042}')],
    ['i 가 음수', encodeIdCursor('-1')],
    ['i 가 소수', encodeIdCursor('1.5')],
    [
      'i 가 19자리(bigint 범위 밖일 수 있음)',
      encodeIdCursor('9999999999999999999'),
    ],
    ['i 에 공백', encodeIdCursor(' 1042')],
    ['시각 커서(UUID id)', encodeKeysetCursor(TS, ID)],
  ])('%s 이면 400 INVALID_CURSOR 다', (_label, raw) => {
    expect(idFailure(raw)).toEqual({ status: 400, code: 'INVALID_CURSOR' });
  });
});
