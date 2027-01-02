import {
  UNREADABLE_KEY,
  UNREADABLE_ORIGINAL_KEY,
} from './credentials-transformer';
import { RESERVED_KEY_PREFIX, reservedKeyProblems } from './reserved-keys';

describe('reservedKeyProblems', () => {
  it('걸린 최상위 키를 입력 순서대로 모두 적는다', () => {
    expect(
      reservedKeyProblems({ __b: 1, token: 't', __a: null }, 'credentials'),
    ).toEqual([
      {
        field: 'credentials.__b',
        message: 'credentials.__b uses a reserved key prefix "__"',
      },
      {
        field: 'credentials.__a',
        message: 'credentials.__a uses a reserved key prefix "__"',
      },
    ]);
  });

  it('필드 이름 앞에는 받은 이름을 붙인다', () => {
    expect(reservedKeyProblems({ __x: 1 }, 'config')).toEqual([
      {
        field: 'config.__x',
        message: 'config.__x uses a reserved key prefix "__"',
      },
    ]);
  });

  it.each([
    ['입력이 없을 때', undefined],
    ['빈 객체', {}],
    ['밑줄 하나로 시작하는 키', { _token: 't' }],
    ['가운데에 밑줄 둘이 있는 키', { api__key: 'k' }],
    ['안쪽 객체의 키', { default_headers: { __x: '1' } }],
  ])('걸리지 않는다: %s', (_label, value) => {
    expect(reservedKeyProblems(value, 'credentials')).toEqual([]);
  });

  it('복호화하지 못한 자격 증명의 표식 이름은 모두 접두에 걸린다', () => {
    for (const key of [UNREADABLE_KEY, UNREADABLE_ORIGINAL_KEY]) {
      expect(key.startsWith(RESERVED_KEY_PREFIX)).toBe(true);
      expect(reservedKeyProblems({ [key]: true }, 'credentials')).toHaveLength(
        1,
      );
    }
  });
});
