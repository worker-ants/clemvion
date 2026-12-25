import {
  cutText,
  LimitedErrors,
  MAX_DEFINITION_ERRORS,
  MAX_ERRORS_BYTES,
  withinErrorBytes,
} from './procedure-book-error-limits';
import { toErrorList } from './procedure-book-errors';

/** 정의 형식 에러의 한도. 근거: NERV `CLE-SOP-BOOK-UI-API` 「정의 형식 에러의 한도」. */

describe('cutText', () => {
  it('한도까지는 그대로 둔다', () => {
    expect(cutText('가나다', 3)).toBe('가나다');
    expect(cutText('', 3)).toBe('');
  });

  it('넘으면 줄임표까지 한도에 맞춘다', () => {
    expect(cutText('가나다라', 3)).toBe('가나…');
  });

  it('두 글자로 적는 문자를 반으로 자르지 않는다', () => {
    expect(cutText('가😀나다', 3)).toBe('가…');
    expect(cutText('가😀나다', 4)).toBe('가😀…');
  });
});

describe('LimitedErrors', () => {
  const fill = (count: number) => {
    const errors = new LimitedErrors<number>();
    const create = jest.fn((index: number) => index);
    for (let index = 0; index < count; index += 1) {
      errors.add(() => create(index));
    }
    return { errors, create };
  };

  it('한도까지는 모두 담고 넘었다고 하지 않는다', () => {
    const { errors } = fill(MAX_DEFINITION_ERRORS);
    expect(errors.items).toHaveLength(MAX_DEFINITION_ERRORS);
    expect(errors.total).toBe(MAX_DEFINITION_ERRORS);
    expect(errors.isOver).toBe(false);
  });

  it('넘은 에러는 만들지 않고 세기만 한다', () => {
    const { errors, create } = fill(MAX_DEFINITION_ERRORS + 2);
    expect(errors.items).toHaveLength(MAX_DEFINITION_ERRORS);
    expect(errors.items.at(-1)).toBe(MAX_DEFINITION_ERRORS - 1);
    expect(errors.total).toBe(MAX_DEFINITION_ERRORS + 2);
    expect(errors.isOver).toBe(true);
    expect(create).toHaveBeenCalledTimes(MAX_DEFINITION_ERRORS);
  });
});

describe('withinErrorBytes', () => {
  const bytesOf = (items: readonly string[]) =>
    Buffer.byteLength(JSON.stringify(items));

  /** JSON 으로 적으면 `bytes` 바이트가 되는 문자열 두 개짜리 배열. `가` 는 3바이트다. */
  const pairOf = (bytes: number): [string, string] => {
    const rest = bytes - bytesOf(['', '']);
    const korean = '가'.repeat(Math.floor(rest / 6));
    return [korean, 'a'.repeat(rest - Buffer.byteLength(korean))];
  };

  it('배열 전체가 한도와 같으면 모두 싣는다', () => {
    const items = pairOf(MAX_ERRORS_BYTES);
    expect(bytesOf(items)).toBe(MAX_ERRORS_BYTES);
    expect(withinErrorBytes(items)).toEqual(items);
  });

  it('한 바이트라도 넘으면 넘기 전 항목까지만 싣는다', () => {
    const items = pairOf(MAX_ERRORS_BYTES + 1);
    expect(withinErrorBytes(items)).toEqual([items[0]]);
  });

  it('빈 목록은 그대로다', () => {
    expect(withinErrorBytes([])).toEqual([]);
  });

  it('응답 목록에 적용하고 찾은 수는 그대로 알린다', () => {
    const item = {
      path: 'a',
      code: 'invalid-value' as const,
      message: 'a'.repeat(MAX_ERRORS_BYTES / 2),
    };
    expect(toErrorList({ total: 3 }, [item, item, item], true)).toEqual({
      errors: [item],
      totalErrors: 3,
      totalErrorsExact: true,
    });
  });
});
