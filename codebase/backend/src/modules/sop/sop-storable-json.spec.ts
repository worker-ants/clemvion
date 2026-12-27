import { MAX_REDACT_DEPTH } from '../../shared/utils/sanitize-error-message';
import { toStorableJson } from './sop-storable-json';

/** 이름, 여는 글, 닫는 글 */
type Nesting = readonly [string, string, string];
const NESTINGS: Nesting[] = [
  ['배열', '[', ']'],
  ['객체', '{"a":', '}'],
];

/** `leaf` 를 `depth` 겹 감싼 값 */
const nested = (
  [, open, close]: Nesting,
  depth: number,
  leaf: string,
): unknown => JSON.parse(`${open.repeat(depth)}${leaf}${close.repeat(depth)}`);

describe('toStorableJson', () => {
  it('저장하지 못하는 글자를 키와 값에서 고친 사본을 돌려준다', () => {
    const source = { 'pass\0word': ['a\0b', 'c\uD800'], n: 1, none: null };
    expect(toStorableJson(source)).toEqual({
      password: ['ab', 'c\uFFFD'],
      n: 1,
      none: null,
    });
    expect(Object.keys(source)).toEqual(['pass\0word', 'n', 'none']);
  });

  describe.each(NESTINGS)('%s 중첩', (...kind) => {
    it('공용 마스킹이 살피는 깊이까지는 그대로 옮긴다', () => {
      const value = nested(kind, MAX_REDACT_DEPTH, '"a"');
      expect(toStorableJson(value)).toEqual(value);
    });

    it('더 깊은 값은 공용 마스킹처럼 통째로 가린다', () => {
      expect(toStorableJson(nested(kind, MAX_REDACT_DEPTH + 1, '"a"'))).toEqual(
        nested(kind, MAX_REDACT_DEPTH, '"***"'),
      );
    });

    it('고객이 아주 깊은 값을 보내도 던지지 않는다', () => {
      expect(() => toStorableJson(nested(kind, 50_000, '1'))).not.toThrow();
    });
  });
});
