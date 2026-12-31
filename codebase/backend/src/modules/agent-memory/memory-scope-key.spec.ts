import {
  MEMORY_SCOPE_KEY_MAX_LENGTH,
  memoryScopeKeyOf,
} from './memory-scope-key';

describe('memoryScopeKeyOf', () => {
  it.each([
    ['앞뒤 공백', '  user:42 ', 'user:42'],
    ['제어 문자', 'user\u0000:\n42', 'user:42'],
    ['숫자', 1024, '1024'],
    ['음수', -7, '-7'],
    ['가장 큰 안전한 정수', Number.MAX_SAFE_INTEGER, '9007199254740991'],
    ['짝이 없는 서로게이트', 'user\ud83d:42', 'user:42'],
    ['이모지', 'user:😀', 'user:😀'],
    ['문자열 0', '0', '0'],
  ])('%s 가 든 값은 다듬어 쓴다', (_label, value, expected) => {
    expect(memoryScopeKeyOf(value)).toBe(expected);
  });

  it.each([
    ['없는 값', undefined],
    ['null', null],
    ['빈 문자열', ''],
    ['공백', ' \n '],
    ['0', 0],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['소수', 1.5],
    ['반올림됐을 수 있는 큰 숫자', Number.MAX_SAFE_INTEGER + 1],
    ['불리언', true],
    ['객체', { id: 1 }],
    ['배열', ['a']],
  ])('%s 은 범위 키로 쓰지 않는다', (_label, value) => {
    expect(memoryScopeKeyOf(value)).toBeNull();
  });

  it('긴 값은 한도 안으로 줄이고 이미 만든 키는 바꾸지 않는다', () => {
    const long = 'x'.repeat(2000);
    const key = memoryScopeKeyOf(long)!;
    expect(key).toHaveLength(MEMORY_SCOPE_KEY_MAX_LENGTH);
    expect(memoryScopeKeyOf(key)).toBe(key);
    expect(memoryScopeKeyOf(`${long}y`)).not.toBe(key);
  });

  it('긴 값을 이모지 가운데에서 잘라도 저장할 수 있는 문자열이 된다', () => {
    const cutInside = `${'x'.repeat(446)}😀${'x'.repeat(2000)}`;
    const key = memoryScopeKeyOf(cutInside)!;
    expect(key).toHaveLength(MEMORY_SCOPE_KEY_MAX_LENGTH - 1);
    expect(key).not.toMatch(/\p{Surrogate}/u);
    expect(memoryScopeKeyOf(key)).toBe(key);
  });
});
