import { withEnv } from '../../../shared/testing/env';
import {
  normalizeProcedureBookDefinition,
  type ProcedureBookDefinition,
} from '../book';
import { ProcedureBookChecker } from './procedure-book-checker';

/**
 * 개념 `inq.cancel` 에서 절차 `cancel` 까지 `distance` 걸음인 정의. 앞의 걸음은 상위 클래스를 하나씩 올라가고
 * 마지막 걸음이 절차로 가는 간선이다.
 */
function definitionWithDistance(distance: number): ProcedureBookDefinition {
  const parents = Array.from({ length: distance - 1 }, (_, i) => `Topic${i}`);
  const result = normalizeProcedureBookDefinition({
    formatVersion: 1,
    ontology: {
      classes: [
        {
          id: 'Inquiry',
          anchorable: true,
          ...(parents[0] ? { parent: parents[0] } : {}),
        },
        ...parents.map((id, i) => ({
          id,
          ...(parents[i + 1] ? { parent: parents[i + 1] } : {}),
        })),
      ],
      instances: [{ id: 'inq.cancel', classId: 'Inquiry', label: '취소 문의' }],
      relations: [{ name: 'handled-by', traversable: true }],
      edges: [
        {
          from: parents.at(-1) ?? 'inq.cancel',
          name: 'handled-by',
          to: 'cancel',
        },
      ],
    },
    procedures: [{ id: 'cancel', label: '주문 취소', entry: true }],
    tools: [],
    guides: [],
  });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.definition;
}

/** 관계 깊이 설정이 `hops` 일 때 개념에서 절차에 닿는다고 보는가 */
function reaches(hops: string | undefined, distance: number): boolean {
  return withEnv({ SOP_RELATION_MAX_HOPS: hops }, () =>
    new ProcedureBookChecker()
      .check(definitionWithDistance(distance))
      .issues.every((issue) => issue.code !== 'concept-without-procedure'),
  );
}

describe('ProcedureBookChecker', () => {
  it.each([
    ['1', 1],
    ['2', 2],
    ['3', 3],
    [undefined, 2],
    ['0', 2],
    ['abc', 2],
  ])(
    'SOP_RELATION_MAX_HOPS 가 %s 면 %i 걸음까지만 절차에 닿는다',
    (hops, depth) => {
      expect(reaches(hops, depth)).toBe(true);
      expect(reaches(hops, depth + 1)).toBe(false);
    },
  );

  it('같은 검사기도 바뀐 설정을 다음 검사부터 쓴다', () => {
    const checker = new ProcedureBookChecker();
    const definition = definitionWithDistance(3);
    const codes = () => checker.check(definition).issues.map((i) => i.code);
    expect(withEnv({ SOP_RELATION_MAX_HOPS: undefined }, codes)).toContain(
      'concept-without-procedure',
    );
    expect(withEnv({ SOP_RELATION_MAX_HOPS: '3' }, codes)).not.toContain(
      'concept-without-procedure',
    );
  });
});
