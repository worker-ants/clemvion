import { checkProcedureBook } from './procedure-book-check';
import * as checkContext from './procedure-book-check-context';
import {
  CheckIssueCollector,
  type CheckTarget,
  DefinitionIssueCollector,
  limitCheckIssue,
  limitCheckIssues,
  PROCEDURE_BOOK_CHECK_TARGET_KINDS,
  type ProcedureBookCheckIssue,
  type ProcedureBookCheckResult,
  summarizeProcedureBookCheck,
} from './procedure-book-check-issues';
import {
  PROCEDURE_BOOK_CHECK_MESSAGES,
  type ProcedureBookCheckMessageKey,
  formatCheckMessage,
} from './procedure-book-check-messages';
import type {
  ProcedureBookDefinition,
  ProcedureBookDefinitionInput,
} from './procedure-book-definition.schema';
import { normalizeProcedureBookDefinition } from './procedure-book-definition';
import {
  cutText,
  MAX_CHECK_MESSAGE_LENGTH,
  MAX_DEFINITION_ERRORS,
  MAX_ERROR_PATH_LENGTH,
  MAX_ERROR_VALUE_LENGTH,
  MAX_ERRORS_BYTES,
} from './procedure-book-error-limits';

/** 승인 검증 결과의 한도. 근거: NERV `CLE-SOP-BOOK-UI-API` 「승인 검증 결과의 한도」. */

const MAX = MAX_DEFINITION_ERRORS;

function definitionOf(
  input: Omit<ProcedureBookDefinitionInput, 'formatVersion'>,
): ProcedureBookDefinition {
  const result = normalizeProcedureBookDefinition({
    formatVersion: 1,
    ...input,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.definition;
}

const range = (count: number) => Array.from({ length: count }, (_, i) => i);

/**
 * 발견 수를 정해 둔 정의. 경고가 붙는 절차를 앞에, 오류가 붙는 절차를 뒤에 둔다. 도구마다 바인딩 검사의 오류가 하나씩
 * 나온다.
 */
function check(counts: {
  warnings?: number;
  errors?: number;
  bindingErrors?: number;
}): ProcedureBookCheckResult {
  const { warnings = 0, errors = 0, bindingErrors = 0 } = counts;
  return checkProcedureBook(
    definitionOf({
      procedures: [
        { id: 'start', label: '시작', entry: true },
        ...range(warnings).map((i) => ({ id: `w${i}`, label: '경고' })),
        ...range(errors).map((i) => ({
          id: `e${i}`,
          label: '오류',
          entry: true,
          next: ['missing'],
        })),
      ],
      tools: range(bindingErrors).map((i) => ({
        id: `t${i}`,
        type: 'read' as const,
        output: { status: { kind: 'string' as const } },
      })),
    }),
    { operations: { describe: () => null } },
  );
}

const targets = (result: ProcedureBookCheckResult) =>
  result.issues.map((issue) => issue.target);
const names = (prefix: string, count: number) =>
  range(count).map((i) => `${prefix}${i}`);
const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

describe('승인 검증 결과의 한도 — 싣는 수', () => {
  it('한도와 같으면 모두 싣는다', () => {
    const result = check({ warnings: 100, errors: 60, bindingErrors: 40 });
    expect(result).toMatchObject({
      ok: false,
      errorCount: 100,
      warningCount: 100,
    });
    expect(targets(result)).toEqual([
      ...names('w', 100),
      ...names('e', 60),
      ...names('t', 40),
    ]);
  });

  it('오류가 한도보다 많으면 앞의 오류만 싣고 수는 모두 센다', () => {
    const result = check({ warnings: 5, errors: MAX + 1 });
    expect(result).toMatchObject({
      ok: false,
      errorCount: MAX + 1,
      warningCount: 5,
    });
    expect(targets(result)).toEqual(names('e', MAX));
  });

  it('합이 한도를 넘으면 오류를 먼저 담고 남은 자리에 앞의 경고를 담는다', () => {
    const result = check({ warnings: 150, errors: 100 });
    expect(result).toMatchObject({
      ok: false,
      errorCount: 100,
      warningCount: 150,
    });
    // 실은 발견끼리의 순서는 정의 순서 그대로다.
    expect(targets(result)).toEqual([...names('w', 100), ...names('e', 100)]);
  });

  it('경고만 한도보다 많으면 승인할 수 있고 앞의 경고만 싣는다', () => {
    const result = check({ warnings: MAX + 50 });
    expect(result).toMatchObject({
      ok: true,
      errorCount: 0,
      warningCount: MAX + 50,
    });
    expect(targets(result)).toEqual(names('w', MAX));
  });

  it('정의 검사의 경고가 많아도 바인딩 검사의 오류를 싣는다', () => {
    const result = check({ warnings: MAX + 50, bindingErrors: 3 });
    expect(result).toMatchObject({
      ok: false,
      errorCount: 3,
      warningCount: MAX + 50,
    });
    expect(targets(result)).toEqual([...names('w', MAX - 3), ...names('t', 3)]);
  });

  it('오류가 정의 검사에서 한도를 채우면 바인딩 검사의 오류는 세기만 한다', () => {
    const result = check({ errors: MAX + 10, bindingErrors: 3 });
    expect(result.errorCount).toBe(MAX + 13);
    expect(targets(result)).toEqual(names('e', MAX));
  });
});

/** 모든 절차가 시작 절차라서 순환 말고는 발견이 없는 정의를 검사한다. */
function checkLinks(
  links: readonly { id: string; next: readonly string[] }[],
): ProcedureBookCheckResult {
  return checkProcedureBook(
    definitionOf({
      procedures: links.map(({ id, next }) => ({
        id,
        label: '절차',
        entry: true,
        next: [...next],
      })),
    }),
    { operations: { describe: () => null } },
  );
}

/** 정의 순서와 탐색 순서가 어긋나게 절차 사이를 이은 목록. 같은 씨앗이면 같은 목록이다. */
function tangledLinks(size: number, fanOut: number, seed: number) {
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const ids = range(size).map((i) => `p${i}`);
  for (let i = size - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids.map((id) => ({
    id,
    next: range(fanOut).map(() => `p${Math.floor(random() * size)}`),
  }));
}

/**
 * 견줄 기준. 순환을 모두 만들어 정의 순서가 가장 앞선 절차부터 적고, 그 절차의 순서로 늘어놓는다. 같은 절차에서 시작하는
 * 순환은 찾은 순서를 지킨다.
 */
function expectedCycleTargets(
  links: readonly { id: string; next: readonly string[] }[],
): string[] {
  const position = new Map(links.map(({ id }, index) => [id, index]));
  const nextOf = new Map(links.map(({ id, next }) => [id, new Set(next)]));
  const visited = new Set<string>();
  const path: string[] = [];
  const found: { index: number; target: string }[] = [];
  const visit = (id: string): void => {
    visited.add(id);
    path.push(id);
    for (const target of nextOf.get(id) ?? []) {
      if (path.includes(target)) {
        const cycle = path.slice(path.indexOf(target));
        const index = Math.min(...cycle.map((item) => position.get(item)!));
        const start = cycle.indexOf(links[index].id);
        const turned = [...cycle.slice(start), ...cycle.slice(0, start)];
        found.push({
          index,
          target: [...turned, turned[0]].join(' → '),
        });
      } else if (!visited.has(target)) {
        visit(target);
      }
    }
    path.pop();
  };
  for (const { id } of links) if (!visited.has(id)) visit(id);
  return found.sort((a, b) => a.index - b.index).map((item) => item.target);
}

describe('승인 검증 결과의 한도 — 순환', () => {
  it.each([
    ['한도 안', 40, 3, false],
    ['한도 초과', 200, 4, true],
  ])(
    '겹친 순환의 수 · 순서 · 대상 · 문장이 모두 만들어 고른 것과 같다 (%s)',
    (_name, size, fanOut, over) => {
      for (const seed of [1, 2, 3, 4, 5]) {
        const links = tangledLinks(size, fanOut, seed);
        const targets = expectedCycleTargets(links);
        expect(targets.length > MAX).toBe(over);
        expect(targets.length).toBeGreaterThan(1);

        expect(checkLinks(links)).toEqual({
          ok: false,
          errorCount: targets.length,
          warningCount: 0,
          issues: targets.slice(0, MAX).map((target) => {
            const cut = cutText(target, MAX_ERROR_PATH_LENGTH);
            return {
              severity: 'error',
              code: 'next-cycle',
              kind: 'procedure',
              target: cut,
              message: PROCEDURE_BOOK_CHECK_MESSAGES['next-cycle'],
              ...(cut === target ? {} : { targetTruncated: true }),
            };
          }),
        });
      }
    },
  );

  it('담지 않는 순환은 대상을 만들지 않는다', () => {
    const label = jest.spyOn(checkContext, 'cycleLabel');
    try {
      const result = checkLinks(
        names('p', MAX + 5).map((id) => ({ id, next: [id] })),
      );
      expect(result.errorCount).toBe(MAX + 5);
      expect(label).toHaveBeenCalledTimes(MAX);
    } finally {
      label.mockRestore();
    }
  });
});

describe('승인 검증 결과의 한도 — 글자 수', () => {
  const only = (result: ProcedureBookCheckResult, code: string) => {
    const found = result.issues.filter((issue) => issue.code === code);
    expect(found).toHaveLength(1);
    return found[0];
  };

  const withField = (field: string) =>
    only(
      checkProcedureBook(
        definitionOf({
          procedures: [
            {
              id: 'start',
              label: '시작',
              entry: true,
              condition: { '==': [{ var: field }, '가'] },
              unavailable: '안내',
            },
          ],
        }),
        { operations: { describe: () => null } },
      ),
      'condition-unknown-field',
    );

  it('끼우는 값은 한도까지 그대로 싣는다', () => {
    const field = '가'.repeat(MAX_ERROR_VALUE_LENGTH);
    const issue = withField(field);
    expect(issue.params).toEqual({ field });
    expect(issue.message).toContain(`'${field}'`);
  });

  it('끼우는 값이 길면 자르고 문장에도 자른 값을 쓴다', () => {
    const field = '가'.repeat(MAX_ERROR_VALUE_LENGTH + 1);
    const cut = `${'가'.repeat(MAX_ERROR_VALUE_LENGTH - 1)}…`;
    const issue = withField(field);
    expect(issue.params).toEqual({ field: cut });
    expect(issue.message).toBe(
      formatCheckMessage('condition-unknown-field', { field: cut }),
    );
  });

  const cycleOf = (ids: readonly string[]) =>
    only(
      checkProcedureBook(
        definitionOf({
          procedures: ids.map((id, index) => ({
            id,
            label: '절차',
            entry: index === 0,
            next: [ids[(index + 1) % ids.length]],
          })),
        }),
        { operations: { describe: () => null } },
      ),
      'next-cycle',
    );

  it('순환 대상은 한도까지 그대로 싣고 한 글자라도 넘으면 자른다', () => {
    // 90자 ID 아홉 개, 마지막 ID, 다시 첫 ID 를 ` → ` 열 개로 잇는다.
    const idsOf = (last: number) => [
      ...range(9).map((i) => `${i}`.padEnd(90, 'a')),
      'z'.repeat(last),
    ];
    const labelOf = (ids: readonly string[]) => [...ids, ids[0]].join(' → ');

    const whole = cycleOf(idsOf(70));
    expect(whole.target).toBe(labelOf(idsOf(70)));
    expect(whole.target).toHaveLength(MAX_ERROR_PATH_LENGTH);
    expect(whole).not.toHaveProperty('targetTruncated');

    const cut = cycleOf(idsOf(71));
    expect(cut.target).toBe(cutText(labelOf(idsOf(71)), MAX_ERROR_PATH_LENGTH));
    expect(cut.target).toHaveLength(MAX_ERROR_PATH_LENGTH);
    expect(cut.targetTruncated).toBe(true);
  });

  it('긴 순환 대상은 자르고 잘랐다고 알린다', () => {
    const ids = range(40).map((i) => `p${i}`.padEnd(50, '-'));
    const issue = cycleOf(ids);
    expect(issue.target).toBe(
      cutText([...ids, ids[0]].join(' → '), MAX_ERROR_PATH_LENGTH),
    );
    expect(issue.targetTruncated).toBe(true);
    expect(issue).not.toHaveProperty('pathTruncated');
  });
});

describe('CheckIssueCollector', () => {
  const at = (index: number, rest: Partial<CheckTarget> = {}): CheckTarget => ({
    kind: 'procedure',
    target: `p${index}`,
    index,
    ...rest,
  });

  it('담지 않을 발견은 만들지 않고 세기만 한다', () => {
    const issues = new DefinitionIssueCollector();
    let made = 0;
    const values = {
      get procedure() {
        made += 1;
        return 'x';
      },
    };
    for (const index of range(MAX)) {
      issues.error('dangling-next', at(index), { procedure: 'x' });
    }
    issues.error('dangling-next', at(MAX), values);
    expect(made).toBe(0);
    expect(summarizeProcedureBookCheck(issues).errorCount).toBe(MAX + 1);
  });

  it('담지 않을 발견의 대상은 만들지 않는다', () => {
    const issues = new DefinitionIssueCollector();
    const target = jest.fn(() => 'p');
    for (const index of range(MAX + 5)) {
      issues.error('next-cycle', { kind: 'procedure', index, target }, {});
    }
    const result = summarizeProcedureBookCheck(issues);
    expect(target).toHaveBeenCalledTimes(MAX);
    expect(result.errorCount).toBe(MAX + 5);
    expect(targets(result)).toEqual(range(MAX).map(() => 'p'));
  });

  it('나중에 냈어도 정의에서 앞에 놓인 발견을 담는다', () => {
    const issues = new DefinitionIssueCollector();
    for (const index of range(MAX)) issues.error('next-cycle', at(index), {});
    issues.error('parent-cycle', at(0, { kind: 'class', target: 'c' }), {});
    const result = summarizeProcedureBookCheck(issues);
    expect(result.errorCount).toBe(MAX + 1);
    expect(targets(result)).toEqual(['c', ...names('p', MAX - 1)]);
  });

  it('모두 모아 늘어놓은 뒤 고른 것과 같은 결과를 낸다', () => {
    // 같은 씨앗이면 같은 수열을 내는 난수(mulberry32)
    const random = (seed: number) => () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (const seed of range(30)) {
      const next = random(seed);
      const size = Math.floor(next() * 3 * MAX);
      const errorRate = next();
      const parts = range(2).map(() => {
        const collector = new DefinitionIssueCollector();
        const all: {
          rank: number;
          index: number;
          id: string;
          error: boolean;
        }[] = [];
        for (const n of range(size)) {
          const rank = Math.floor(
            next() * PROCEDURE_BOOK_CHECK_TARGET_KINDS.length,
          );
          const index = Math.floor(next() * 40);
          const error = next() < errorRate;
          const id = `${seed}-${n}`;
          const target = at(index, {
            kind: PROCEDURE_BOOK_CHECK_TARGET_KINDS[rank],
            target: id,
          });
          if (error) collector.error('next-cycle', target, {});
          else collector.warning('guide-boundary-tag', target, {});
          all.push({ rank, index, id, error });
        }
        // Array.prototype.sort 는 같은 자리의 낸 순서를 지킨다.
        all.sort((a, b) => a.rank - b.rank || a.index - b.index);
        return { collector, all };
      });
      const all = parts.flatMap((part) => part.all);
      const kept = new Set(
        [...all.filter((i) => i.error), ...all.filter((i) => !i.error)].slice(
          0,
          MAX,
        ),
      );
      const result = summarizeProcedureBookCheck(
        ...parts.map((part) => part.collector),
      );
      const errorCount = all.filter((i) => i.error).length;
      expect(result).toMatchObject({
        ok: errorCount === 0,
        errorCount,
        warningCount: all.length - errorCount,
      });
      expect(targets(result)).toEqual(
        all.filter((i) => kept.has(i)).map((i) => i.id),
      );
    }
  });

  /** 글자 수 한도를 꽉 채워 한 건이 수 KB 인 발견 */
  const large = (
    index: number,
  ): [CheckTarget, { value: string; path: string }, string] => [
    at(index, { target: `${index}`.padEnd(MAX_ERROR_PATH_LENGTH, '가') }),
    {
      value: '나'.repeat(MAX_ERROR_VALUE_LENGTH),
      path: '다'.repeat(MAX_ERROR_VALUE_LENGTH),
    },
    '라'.repeat(MAX_ERROR_PATH_LENGTH),
  ];

  it('전체 크기가 한도를 넘으면 경고부터 뺀다', () => {
    const issues = new DefinitionIssueCollector();
    for (const index of range(60)) {
      issues.warning(
        'compose-unknown-source:own',
        at(index),
        {
          source: '나'.repeat(MAX_ERROR_VALUE_LENGTH),
          path: '다'.repeat(MAX_ERROR_VALUE_LENGTH),
        },
        large(index)[2],
      );
    }
    for (const index of range(60)) {
      issues.error('unknown-param-source:own', ...large(index + 60));
    }
    const result = summarizeProcedureBookCheck(issues);
    expect(result).toMatchObject({ errorCount: 60, warningCount: 60 });
    expect(bytesOf(result.issues)).toBeLessThanOrEqual(MAX_ERRORS_BYTES);
    const errors = result.issues.filter((i) => i.severity === 'error');
    const warnings = result.issues.filter((i) => i.severity === 'warning');
    expect(errors).toHaveLength(60);
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.length).toBeLessThan(60);
    expect(result.issues).toEqual([...warnings, ...errors]);
    expect(warnings.map((i) => i.target)).toEqual(names('p', warnings.length));
  });

  it('오류만으로 크기 한도를 넘으면 오류도 뒤에서부터 뺀다', () => {
    const issues = new DefinitionIssueCollector();
    issues.warning('guide-boundary-tag', at(0), {});
    for (const index of range(MAX)) {
      issues.error('unknown-param-source:own', ...large(index));
    }
    const result = summarizeProcedureBookCheck(issues);
    expect(result).toMatchObject({
      ok: false,
      errorCount: MAX,
      warningCount: 1,
    });
    expect(bytesOf(result.issues)).toBeLessThanOrEqual(MAX_ERRORS_BYTES);
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.issues.length).toBeLessThan(MAX);
    expect(targets(result)).toEqual(
      range(result.issues.length).map((i) => large(i)[0].target),
    );
  });

  it('긴 path 는 자르고 잘랐다고 알린다', () => {
    const issues = new CheckIssueCollector<'next-cycle', never>();
    issues.error('next-cycle', at(0), {}, 'a'.repeat(MAX_ERROR_PATH_LENGTH));
    issues.error(
      'next-cycle',
      at(1),
      {},
      'a'.repeat(MAX_ERROR_PATH_LENGTH + 1),
    );
    const [whole, cut] = summarizeProcedureBookCheck(issues).issues;
    expect(whole.path).toHaveLength(MAX_ERROR_PATH_LENGTH);
    expect(whole).not.toHaveProperty('pathTruncated');
    expect(cut.path).toBe(`${'a'.repeat(MAX_ERROR_PATH_LENGTH - 1)}…`);
    expect(cut.pathTruncated).toBe(true);
    expect(cut).not.toHaveProperty('targetTruncated');
  });
});

describe('limitCheckIssue · limitCheckIssues', () => {
  const issue: ProcedureBookCheckIssue = {
    severity: 'warning',
    code: 'guide-long',
    kind: 'guide',
    target: 'g',
    path: 'body',
    message: 'm',
    params: { max: 1, length: 2 },
  };

  it('한도 안의 발견은 키 순서까지 그대로다', () => {
    expect(JSON.stringify(limitCheckIssue(issue))).toBe(JSON.stringify(issue));
    const bare: ProcedureBookCheckIssue = {
      severity: 'error',
      code: 'next-cycle',
      kind: 'procedure',
      target: 'a',
      message: 'm',
    };
    expect(JSON.stringify(limitCheckIssue(bare))).toBe(JSON.stringify(bare));
  });

  it('한도를 두기 전에 저장한 발견도 모든 칸을 자른다', () => {
    const long = 'a'.repeat(5_000);
    const cut = limitCheckIssue({
      ...issue,
      target: long,
      path: long,
      message: long,
      params: { reason: long, max: 1 },
    });
    expect(cut).toEqual({
      ...issue,
      target: cutText(long, MAX_ERROR_PATH_LENGTH),
      targetTruncated: true,
      path: cutText(long, MAX_ERROR_PATH_LENGTH),
      pathTruncated: true,
      message: cutText(long, MAX_CHECK_MESSAGE_LENGTH),
      params: { reason: cutText(long, MAX_ERROR_VALUE_LENGTH), max: 1 },
    });
    // 이미 자른 발견에 다시 적용해도 같다. 잘랐다는 표시도 남는다.
    expect(limitCheckIssue(cut)).toEqual(cut);
  });

  it('목록은 수와 크기의 한도까지 앞에서부터 남긴다', () => {
    const many = range(MAX + 1).map((i) => ({ ...issue, target: `g${i}` }));
    expect(limitCheckIssues(many)).toEqual(many.slice(0, MAX));
    const long = many.map((item) => ({ ...item, message: '가'.repeat(2_000) }));
    const kept = limitCheckIssues(long);
    expect(kept).toEqual(long.slice(0, kept.length));
    expect(kept.length).toBeLessThan(MAX);
    expect(bytesOf(kept)).toBeLessThanOrEqual(MAX_ERRORS_BYTES);
    expect(bytesOf(long.slice(0, kept.length + 1))).toBeGreaterThan(
      MAX_ERRORS_BYTES,
    );
  });

  it('새로 만드는 설명은 끼우는 값이 모두 한도만큼 길어도 잘리지 않는다', () => {
    const value = '가'.repeat(MAX_ERROR_VALUE_LENGTH);
    const everyValue = new Proxy({}, { get: () => value }) as Record<
      string,
      string
    >;
    const lengths = (
      Object.keys(
        PROCEDURE_BOOK_CHECK_MESSAGES,
      ) as ProcedureBookCheckMessageKey[]
    ).map((key) => formatCheckMessage(key, everyValue as never).length);
    expect(Math.max(...lengths)).toBeGreaterThan(MAX_ERROR_VALUE_LENGTH);
    expect(Math.max(...lengths)).toBeLessThan(MAX_CHECK_MESSAGE_LENGTH);
  });
});
