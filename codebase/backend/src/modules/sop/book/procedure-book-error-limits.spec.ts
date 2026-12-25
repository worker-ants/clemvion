import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import {
  cutText,
  LimitedErrors,
  MAX_DEFINITION_ERRORS,
  MAX_ERROR_PATH_LENGTH,
  MAX_ERRORS_BYTES,
  withinErrorBytes,
} from './procedure-book-error-limits';
import {
  type DefinitionPath,
  formatDefinitionPath,
  pathFields,
  toErrorList,
} from './procedure-book-errors';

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

describe('pathFields', () => {
  const max = MAX_ERROR_PATH_LENGTH;
  const a = (length: number) => 'a'.repeat(length);

  it.each<[string, DefinitionPath]>([
    ['빈 경로', []],
    ['한 조각이 한도와 같다', [a(max)]],
    ['한 조각이 한도보다 한 글자 길다', [a(max + 1)]],
    ['한 조각이 한도보다 두 글자 길다', [a(max + 2)]],
    ['이은 길이가 한도와 같다', ['needs', a(max - 6)]],
    ['이은 길이가 한도보다 한 글자 길다', ['needs', a(max - 5)]],
    ['숫자 조각이 경계에 걸린다', [a(max - 3), 1234, 'tail']],
    ['숫자 조각까지가 한도와 같다', [a(max - 3), 1]],
    ['서로게이트 쌍이 경계에 걸린다', [`${a(max - 2)}😀${a(10)}`]],
    ['서로게이트 쌍이 조각을 줄이는 자리에 걸린다', [`${a(max)}😀`, 'tail']],
    ['뒤 조각의 서로게이트 쌍이 경계에 걸린다', [a(max - 3), '😀😀']],
    ['여러 조각이 쌓여 한도를 넘는다', Array<string>(300).fill('abcd')],
    ['누적 길이가 한도 다음 값과 같다', [a(max), 'b', 'c']],
    ['첫 조각이 빈 문자열이다', ['', a(max + 5), 'b']],
    ['빈 조각 뒤에 숫자가 온다', ['', 0, '', a(max)]],
    ['긴 조각 뒤에 조각이 더 있다', [a(max * 3), 2, 'b']],
  ])('전체를 적은 뒤 자른 값과 같다: %s', (_name, path) => {
    const full = formatDefinitionPath(path);
    const cut = cutText(full, max);
    expect(pathFields(path)).toStrictEqual(
      cut === full ? { path: full } : { path: cut, pathTruncated: true },
    );
  });

  it('같은 긴 키를 쓰는 path 를 여러 개 들고 있어도 힙이 20MB 넘게 늘지 않는다', () => {
    setFlagsFromString('--expose-gc');
    const collect = runInNewContext('gc') as () => void;
    const heapUsed = () => {
      collect();
      return process.memoryUsage().heapUsed;
    };
    const segment = 'k'.repeat(500_000);
    pathFields([segment, 'a']);
    const before = heapUsed();

    const held = Array.from({ length: MAX_DEFINITION_ERRORS }, () =>
      pathFields([segment, 'a']),
    );

    // 고치기 전에는 약 100MB, 고친 뒤에는 1MB 안팎이다.
    expect(heapUsed() - before).toBeLessThan(20_000_000);
    expect(held).toHaveLength(MAX_DEFINITION_ERRORS);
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
