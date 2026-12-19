/*
 * 의도적 참조: 아래 `../book/*` 내부 함수는 book 모듈이 `book/index` 로 공개하지 않는다. 운영 코드의
 * `proceduresReachableFromConcept` 가 승인 검사와 같은 걸음을 하는지 지키는 동등성 테스트라서(걸음 알고리즘이
 * 두 곳에 있는 중복을 막는 유일한 장치) 일부러 내부 구조를 직접 불러온다. book 쪽에서 이 함수들의 시그니처나
 * 위치를 바꾸면 이 테스트도 함께 고쳐야 한다.
 */
import { compileProcedureBook } from '../book';
import { proceduresFromConcept } from '../book/procedure-book-check-graph';
import { buildDefinitionCheckContext } from '../book/procedure-book-check-context';
import { DefinitionIssueCollector } from '../book/procedure-book-check-issues';
import {
  conceptInstances,
  relationAdjacency,
} from '../book/procedure-book-compile';
import {
  collectCandidates,
  cosine,
  hasComparableVectors,
  narrowBySimilarity,
  procedureAccess,
  proceduresReachableFromConcept,
} from './sop-candidates';
import {
  compileTestBook,
  loadAgentDemoDefinition,
} from './__tests__/sop-test-book';

const book = compileTestBook({
  ontology: {
    classes: [
      { id: '전자제품' },
      { id: '노트북', parent: '전자제품' },
      { id: '증상', anchorable: true },
    ],
    instances: [
      { id: '화면깜빡임', classId: '증상', label: '화면 깜빡임' },
      { id: '그램', classId: '노트북', label: '그램' },
    ],
    relations: [
      { name: 'solved-by', traversable: true },
      { name: 'refund', traversable: true },
      { name: 'mentions' },
    ],
    edges: [
      { from: '화면깜빡임', to: 'driver_update', name: 'solved-by' },
      { from: '화면깜빡임', to: 'repair', name: 'mentions' },
      { from: '전자제품', to: 'return_request', name: 'refund' },
      { from: '그램', to: 'repair', name: 'solved-by' },
    ],
  },
  procedures: [
    { id: 'return_request', label: '반품', entry: true },
    { id: 'repair', label: '수리', entry: true, next: ['pickup'] },
    { id: 'driver_update', label: '드라이버', entry: false },
    { id: 'pickup', label: '수거', entry: false },
  ],
});

describe('proceduresReachableFromConcept', () => {
  it('traversable 관계만 따라가고 따라간 경로를 함께 준다', () => {
    expect(proceduresReachableFromConcept(book, '화면깜빡임', 2)).toEqual([
      { procedureId: 'driver_update', path: ['화면깜빡임', 'driver_update'] },
    ]);
  });

  it('인스턴스의 클래스 부모를 한 걸음으로 본다', () => {
    expect(proceduresReachableFromConcept(book, '그램', 1)).toEqual([
      { procedureId: 'repair', path: ['그램', 'repair'] },
    ]);
    expect(proceduresReachableFromConcept(book, '그램', 2)).toEqual([
      {
        procedureId: 'return_request',
        path: ['그램', '전자제품', 'return_request'],
      },
      { procedureId: 'repair', path: ['그램', 'repair'] },
    ]);
  });

  it('걸음 한도가 0 이면 닿는 절차가 없다', () => {
    expect(proceduresReachableFromConcept(book, '그램', 0)).toEqual([]);
  });
});

describe('승인 검사의 개념 → 절차 걸음과 같다', () => {
  const definition = loadAgentDemoDefinition();
  const compiled = compileProcedureBook(definition);
  const traversable = new Set(
    definition.ontology.relations
      .filter((relation) => relation.traversable)
      .map((relation) => relation.name),
  );
  const adjacency = relationAdjacency(definition.ontology);
  const concepts = conceptInstances(definition.ontology).map((item) => item.id);

  it('agent-demo 의 모든 개념에서 걸음 1 ~ 3 의 결과가 같다', () => {
    expect(concepts.length).toBeGreaterThan(3);
    let nonEmpty = 0;
    for (const hops of [1, 2, 3]) {
      const ctx = buildDefinitionCheckContext(
        definition,
        new DefinitionIssueCollector(),
        hops,
      );
      for (const concept of concepts) {
        const expected = [
          ...proceduresFromConcept(ctx, adjacency, concept, traversable),
        ].sort();
        const actual = proceduresReachableFromConcept(compiled, concept, hops)
          .map((item) => item.procedureId)
          .sort();
        expect({ concept, hops, procedures: actual }).toEqual({
          concept,
          hops,
          procedures: expected,
        });
        if (actual.length > 0) nonEmpty += 1;
      }
    }
    // 비교가 빈 결과끼리만 맞은 것이 아님을 확인한다.
    expect(nonEmpty).toBeGreaterThan(0);
  });
});

describe('collectCandidates', () => {
  it('진입 절차가 아니고 다음 절차로 이어지지도 않은 후보는 걸러진 것으로 남긴다', () => {
    expect(collectCandidates(book, '화면깜빡임', null, 2)).toEqual([
      {
        procedureId: 'driver_update',
        origin: 'concept',
        path: ['화면깜빡임', 'driver_update'],
        nextLinked: false,
        entry: false,
        filtered: 'not_entry',
      },
    ]);
  });

  it('지금 절차의 다음 절차는 진입 절차가 아니어도 후보다', () => {
    expect(collectCandidates(book, null, 'repair', 2)).toEqual([
      {
        procedureId: 'pickup',
        origin: 'next',
        path: ['repair', 'pickup'],
        nextLinked: true,
        entry: false,
      },
    ]);
  });

  it('두 곳의 후보를 정의 순서로 합친다', () => {
    expect(
      collectCandidates(book, '그램', 'repair', 2).map(
        (item) => item.procedureId,
      ),
    ).toEqual(['return_request', 'repair', 'pickup']);
  });
});

describe('narrowBySimilarity', () => {
  it('한도 이하면 그대로 둔다', () => {
    expect(narrowBySimilarity(['a', 'b'], {}, [1, 0], 2)).toEqual(['a', 'b']);
  });

  it('유사도가 높은 것을 남기고 입력 순서를 지킨다. 벡터가 없으면 뒤로 민다', () => {
    const vectors = { a: [0, 1], b: [1, 0], c: [0.9, 0.1] };
    expect(
      narrowBySimilarity(['a', 'b', 'c', 'd'], vectors, [1, 0], 2),
    ).toEqual(['b', 'c']);
    expect(narrowBySimilarity(['d', 'a'], vectors, [1, 0], 1)).toEqual(['a']);
  });

  it('영벡터의 유사도는 0 이다', () => {
    expect(cosine([0, 0], [1, 0])).toBe(0);
  });
});

describe('hasComparableVectors', () => {
  const vectors = { a: [0, 1], b: [1, 0], c: [1, 0, 0] };

  it('저장된 벡터가 모두 질의와 같은 길이일 때만 참이다', () => {
    expect(hasComparableVectors(['a', 'b'], vectors, [1, 0])).toBe(true);
    expect(hasComparableVectors(['a', 'b'], vectors, [1, 0, 0])).toBe(false);
    expect(hasComparableVectors(['a', 'b'], vectors, [1])).toBe(false);
  });

  it('길이가 섞였으면 거짓이고 추릴 후보가 아닌 벡터는 보지 않는다', () => {
    expect(hasComparableVectors(['a', 'c'], vectors, [1, 0])).toBe(false);
    expect(hasComparableVectors(['c'], vectors, [1, 0, 0])).toBe(true);
  });

  it('벡터가 없는 후보는 건너뛰고 하나도 없으면 거짓이다', () => {
    expect(hasComparableVectors(['a', 'none'], vectors, [1, 0])).toBe(true);
    expect(hasComparableVectors(['none'], vectors, [1, 0])).toBe(false);
    // 상속 속성은 저장된 벡터가 아니다.
    expect(hasComparableVectors(['toString'], vectors, [1, 0])).toBe(false);
  });
});

describe('procedureAccess', () => {
  const accessBook = compileTestBook({
    procedures: [
      {
        id: 'open',
        label: '공개',
        entry: true,
        needs: { q: { type: { kind: 'text' }, acquire: [{ api: 'faq' }] } },
      },
      {
        id: 'mine',
        label: '내 주문',
        entry: true,
        action: { toolId: 'orders.cancel', type: 'update' },
      },
      {
        id: 'staff',
        label: '상담원',
        entry: true,
        action: { toolId: 'refund.force', type: 'create' },
      },
    ],
    tools: [
      { id: 'faq', type: 'read' },
      { id: 'orders.cancel', type: 'update', access: 'owner' },
      {
        id: 'refund.force',
        type: 'create',
        access: 'role',
        requiredRoles: ['agent'],
      },
    ],
  });
  const principal = { userId: 'm_1', source: null };
  const procedure = (id: string) =>
    accessBook.procedures.find((item) => item.id === id)!;

  const customer = ['customer'];

  it('공개 도구만 쓰면 principal 이 없어도 된다', () => {
    expect(procedureAccess(accessBook, procedure('open'), null, [])).toBe('ok');
  });

  it('공개가 아닌 도구는 principal 이 있어야 한다', () => {
    expect(procedureAccess(accessBook, procedure('mine'), null, [])).toBe(
      'no_principal',
    );
    expect(
      procedureAccess(accessBook, procedure('mine'), principal, customer),
    ).toBe('ok');
  });

  it('받은 역할이 requiredRoles 와 하나도 겹치지 않으면 role 이다', () => {
    expect(
      procedureAccess(accessBook, procedure('staff'), principal, customer),
    ).toBe('role');
    expect(
      procedureAccess(accessBook, procedure('staff'), principal, [
        'customer',
        'agent',
      ]),
    ).toBe('ok');
  });
});
