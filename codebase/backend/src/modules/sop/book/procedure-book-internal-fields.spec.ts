import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findProcedureBookTemplate } from '../templates/procedure-book-templates';
import {
  editProcedure,
  runnerBook,
  runnerBookInput,
} from '../runner/__tests__/sop-runner-book';
import { normalizeTestDefinition } from '../runner/__tests__/sop-test-book';
import {
  compileProcedureBook,
  type CompiledProcedureBook,
} from './procedure-book-compile';
import type { ProcedureBookDefinition } from './procedure-book-definition.schema';
import {
  isInternalField,
  needNamesReadingInternalField,
} from './procedure-book-internal-fields';
import { importProcedureBookYaml } from './procedure-book-yaml';

/**
 * 내부용 필드를 읽는 값의 이름 모으기.
 * 근거: NERV `CLE-SOP-BOOK-CHECK-DEFINITION` 「내부용 필드를 읽는 값의 기본값」, Task `CLE-T-P0SDY6`.
 */

type BookInput = Parameters<typeof editProcedure>[0];

/** 테스트 절차집은 `orders.get` 의 `memo` 만 내부용이고, 주문 조회 절차가 `메모` 로 받는다. */
const names = (edit?: (input: BookInput) => void): string[] =>
  [...needNamesReadingInternalField(runnerBook(edit))].sort();

const ITEMS_TOOL = {
  id: 'orders.items',
  type: 'read',
  input: { orderNo: { kind: 'string' } },
  output: { total: { kind: 'number' }, note: { kind: 'string' } },
  rows: {
    code: { kind: 'string', internal: true },
    note: { kind: 'string', internal: true },
    name: { kind: 'string' },
  },
};

/** 주소 변경 절차의 `주소` 를 조회 단계 하나로 채우게 한다. */
const addressFrom =
  (step: Record<string, unknown>) =>
  (input: BookInput): void => {
    (input.tools as unknown[]).push(ITEMS_TOOL);
    editProcedure(input, 'address', {
      needs: {
        주문번호: { type: { kind: 'string' }, acquire: ['extract', 'ask'] },
        주소: {
          type: { kind: 'string' },
          acquire: [{ params: { orderNo: '주문번호' }, ...step }, 'ask'],
        },
      },
    });
  };

describe('needNamesReadingInternalField', () => {
  it('절차의 outputs 가 내부용 출력 필드를 가리키면 그 이름을 모은다', () => {
    expect(names()).toEqual(['메모']);
  });

  it('결과 확인 조회의 outputs 는 결과 확인 계약의 출력 필드로 본다', () => {
    expect(
      names((input) => {
        const cancel = (
          input.procedures as { id: string; action: Record<string, unknown> }[]
        ).find((procedure) => procedure.id === 'cancel')!;
        editProcedure(input, 'cancel', {
          action: {
            ...cancel.action,
            outcomeCheck: {
              ...(cancel.action['outcomeCheck'] as object),
              outputs: { 취소상태: 'status', 확인메모: 'memo' },
            },
          },
        });
      }),
    ).toEqual(['메모', '확인메모']);
  });

  it('outputs 는 행 필드(rows)를 보지 않는다 (action 과 결과 확인 조회)', () => {
    expect(
      names((input) => {
        const tools = input.tools as { id: string; rows?: unknown }[];
        for (const id of ['orders.cancel', 'orders.get']) {
          tools.find((tool) => tool.id === id)!.rows = {
            x: { kind: 'string', internal: true },
          };
        }
        const cancel = (
          input.procedures as { id: string; action: Record<string, unknown> }[]
        ).find((procedure) => procedure.id === 'cancel')!;
        editProcedure(input, 'cancel', {
          action: {
            ...cancel.action,
            outcomeCheck: {
              ...(cancel.action['outcomeCheck'] as object),
              outputs: { 확인행값: 'x' },
            },
          },
          outputs: { 행값: 'x' },
        });
      }),
    ).toEqual(['메모']);
  });

  it.each([
    [
      '목록에서 고르고 pick 이 내부용 행 필드다',
      { api: 'orders.items', path: 'rows', select: true, pick: 'code' },
      true,
    ],
    [
      'path 없이 pick 만 적었다',
      { api: 'orders.items', select: true, pick: 'code' },
      true,
    ],
    [
      'pick 이 내부용이 아닌 행 필드다',
      { api: 'orders.items', path: 'rows', select: true, pick: 'name' },
      false,
    ],
    [
      'pick 을 비워 행 전체를 고른다',
      { api: 'orders.items', path: 'rows', select: true },
      false,
    ],
    [
      '고르지 않고 path 가 내부용 출력 필드다',
      { api: 'orders.get', path: 'memo' },
      true,
    ],
    [
      '내부용 출력 필드의 안쪽을 읽는다',
      { api: 'orders.get', path: 'memo.text' },
      true,
    ],
    [
      '같은 이름의 행 필드만 내부용이다',
      { api: 'orders.items', path: 'note' },
      false,
    ],
  ])('조회 단계: %s', (_label, step, internal) => {
    expect(names(addressFrom(step))).toEqual(
      internal ? ['메모', '주소'] : ['메모'],
    );
  });

  it('절차집의 다른 절차가 내부용 필드로 채우는 이름이면 그 절차에 조회 단계가 없어도 모은다', () => {
    // `메모` 는 주문 조회 절차의 출력이고 주소 변경 절차는 같은 이름을 기본값으로 채운다.
    const found = needNamesReadingInternalField(
      runnerBook((input) => {
        editProcedure(input, 'address', {
          needs: {
            메모: {
              type: { kind: 'string' },
              acquire: ['default'],
              default: '없음',
            },
          },
          action: undefined,
          automation: undefined,
          outputs: undefined,
        });
      }),
    );

    expect(found.has('메모')).toBe(true);
  });
});

describe('isInternalField', () => {
  const fields = {
    memo: { kind: 'string', internal: true },
    status: { kind: 'string' },
  } as Parameters<typeof isInternalField>[0];

  it.each([
    ['memo', true],
    ['memo.text', true],
    ['memo[0].text', true],
    ['status', false],
    ['status.memo', false],
    ['unknown', false],
    ['', false],
  ])('%s → %s', (path, internal) => {
    expect(isInternalField(fields, path)).toBe(internal);
  });

  it('필드 계약이 없으면 내부용이 아니다', () => {
    expect(isInternalField(undefined, 'memo')).toBe(false);
  });
});

const evalDir = join(__dirname, '..', '..', '..', '..', 'eval', 'sop');

function goldenDefinition(): ProcedureBookDefinition {
  const imported = importProcedureBookYaml(
    ['fixtures/book.yaml', 'fixtures/knowledge.yaml'].map((name) => ({
      name,
      content: readFileSync(join(evalDir, name), 'utf8'),
    })),
  );
  if (!imported.ok) throw new Error(JSON.stringify(imported.errors));
  return imported.definition;
}

const templateDefinition = (): ProcedureBookDefinition =>
  findProcedureBookTemplate('cafe24-cs-standard')!.definition;

/** 정의 검사는 원본 정의에서, runner 는 컴파일 결과에서 이름을 모은다. 두 결과가 갈리면 경고와 표시가 어긋난다. */
describe('원본 정의와 컴파일 결과에서 모은 이름이 같다', () => {
  const memoStep = {
    api: 'orders.get',
    params: { orderNo: '주문번호' },
    path: 'memo',
  };
  const stringType = { kind: 'string' };

  /** `address` 의 값을 `exchange` 가 상속한다. 같은 이름을 고쳐 적거나 새 값을 더할 수 있다. */
  const inheriting = (
    parent: Record<string, unknown>,
    child: Record<string, unknown>,
  ): ProcedureBookDefinition => {
    const input = runnerBookInput();
    editProcedure(input, 'address', {
      needs: {
        주문번호: { type: stringType },
        주소: { type: stringType },
        ...parent,
      },
    });
    editProcedure(input, 'exchange', { extends: 'address', needs: child });
    return normalizeTestDefinition(input);
  };

  it.each([
    ['골든 절차집', goldenDefinition, 1],
    ['템플릿 cafe24-cs-standard', templateDefinition, 1],
    [
      '상속한 절차만 조회 단계를 적었다',
      () => inheriting({ 사유: { type: stringType, acquire: [memoStep] } }, {}),
      2,
    ],
    [
      '상속받은 절차가 같은 값을 고객에게 묻게 고쳤다',
      () =>
        inheriting(
          { 사유: { type: stringType, acquire: [memoStep] } },
          { 사유: { type: stringType, acquire: ['ask'] } },
        ),
      2,
    ],
    [
      '상속받은 절차가 같은 값을 조회 단계로 고쳤다',
      () =>
        inheriting(
          { 사유: { type: stringType, acquire: ['ask'] } },
          { 사유: { type: stringType, acquire: [memoStep] } },
        ),
      2,
    ],
  ])('%s', (_label, load, atLeast) => {
    const definition = load();
    const compiled = compileProcedureBook(definition);
    const fromDefinition = [...needNamesReadingInternalField(definition)];
    const fromCompiled = [...needNamesReadingInternalField(compiled)];

    expect(fromCompiled.sort()).toEqual(fromDefinition.sort());
    // 상속이 있고 모은 이름도 있어야 비교한 것이 된다.
    expect(
      compiled.procedures.some(
        (procedure) => procedure.inheritedFrom.length > 0,
      ),
    ).toBe(true);
    expect(fromDefinition.length).toBeGreaterThanOrEqual(atLeast);
  });
});

/**
 * 내부용 필드를 읽는 값에 기본값을 적은 절차집은 저장소에 없다. 생기면 그 값이 확인 카드에서 빠지므로 의도한 것인지
 * 확인하고 이 테스트를 고친다.
 */
describe('저장소의 절차집에는 내부용 필드를 읽는 값의 기본값이 없다', () => {
  const goldenBook = (): CompiledProcedureBook =>
    compileProcedureBook(goldenDefinition());
  const templateBook = (): CompiledProcedureBook =>
    compileProcedureBook(templateDefinition());

  const defaultNames = (book: CompiledProcedureBook): string[] => [
    ...new Set(
      book.procedures.flatMap((procedure) =>
        Object.entries(procedure.needs)
          .filter(([, need]) => need.default !== undefined)
          .map(([name]) => name),
      ),
    ),
  ];

  it.each([
    ['골든 절차집', goldenBook],
    ['템플릿 cafe24-cs-standard', templateBook],
  ])('%s', (_label, load) => {
    const book = load();
    const defaults = defaultNames(book);
    const internal = needNamesReadingInternalField(book);

    // 어느 한쪽이 비면 겹치는지 본 것이 아니다.
    expect(defaults).not.toHaveLength(0);
    expect(defaults.filter((name) => internal.has(name))).toEqual([]);
  });

  it('템플릿의 품목코드는 내부용 필드를 읽는 값으로 모은다', () => {
    expect(needNamesReadingInternalField(templateBook()).has('품목코드')).toBe(
      true,
    );
  });
});
