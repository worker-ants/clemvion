import { BadRequestException } from '@nestjs/common';
import {
  ParseProcedureBookVersionPipe,
  parseProcedureBookExportTarget,
  parseProcedureBookVersion,
} from './procedure-book-version-param';

describe('parseProcedureBookVersion — `:version` 은 1 이상의 정수다', () => {
  it.each([
    ['1', 1],
    ['42', 42],
    ['2147483647', 2147483647],
  ])('%s 는 받는다', (raw, expected) => {
    expect(parseProcedureBookVersion(raw)).toBe(expected);
  });

  it.each([
    '0',
    '-1',
    '01',
    '1.0',
    '1e3',
    ' 1',
    'abc',
    '',
    'draft',
    // DB 열이 integer 라 이보다 큰 번호는 있을 수 없다
    '2147483648',
    '99999999999999999999',
  ])('%j 는 받지 않는다', (raw) => {
    expect(parseProcedureBookVersion(raw)).toBeUndefined();
  });

  it('문자열이 아니면 받지 않는다', () => {
    expect(parseProcedureBookVersion(3)).toBeUndefined();
    expect(parseProcedureBookVersion(undefined)).toBeUndefined();
  });
});

describe('parseProcedureBookExportTarget — 내보내기 `version` 쿼리는 번호나 draft 다', () => {
  it('draft 와 양의 정수를 받는다', () => {
    expect(parseProcedureBookExportTarget('draft')).toBe('draft');
    expect(parseProcedureBookExportTarget('3')).toBe(3);
  });

  it.each(['Draft', 'latest', '0', ''])('%j 는 받지 않는다', (raw) => {
    expect(parseProcedureBookExportTarget(raw)).toBeUndefined();
  });
});

describe('ParseProcedureBookVersionPipe', () => {
  const pipe = new ParseProcedureBookVersionPipe();

  it('양의 정수 문자열을 숫자로 바꾼다', () => {
    expect(pipe.transform('7')).toBe(7);
  });

  it('아니면 400 VALIDATION_ERROR 다', () => {
    let error: unknown;
    try {
      pipe.transform('0');
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});
