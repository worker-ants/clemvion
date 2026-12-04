import {
  compileProcedureBook,
  NONE_CONCEPT_ID,
  resolveInheritanceChain,
  procedureIndex,
} from './procedure-book-compile';
import type {
  ProcedureBookDefinition,
  ProcedureBookDefinitionInput,
} from './procedure-book-definition.schema';
import { normalizeProcedureBookDefinition } from './procedure-book-definition';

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

const stringNeed = (acquire: string[] = ['extract']) => ({
  type: { kind: 'string' as const },
  acquire: acquire as ['extract'],
});

describe('compileProcedureBook — 상속', () => {
  const definition = definitionOf({
    procedures: [
      {
        id: 'base',
        label: '공통',
        condition: { has: '주문번호' },
        needs: { 주문번호: stringNeed(), 사유: stringNeed(['ask']) },
        next: ['done'],
        outputs: { 결과: 'result' },
        automation: 'confirm',
      },
      {
        id: 'middle',
        label: '중간',
        extends: 'base',
        condition: { '==': [{ var: '상태' }, '배송중'] },
        needs: { 상태: stringNeed() },
      },
      {
        id: 'leaf',
        label: '말단',
        entry: true,
        extends: 'middle',
        needs: { 사유: stringNeed(['compose']) },
        next: ['other'],
      },
      { id: 'done', label: '끝' },
      { id: 'other', label: '다른 끝' },
    ],
  });
  const compiled = compileProcedureBook(definition);
  const leaf = compiled.procedures.find((item) => item.id === 'leaf');

  it('조상부터 자손 순서로 needs 를 합치고 같은 이름은 자손 것을 쓴다', () => {
    expect(Object.keys(leaf?.needs ?? {})).toEqual([
      '주문번호',
      '사유',
      '상태',
    ]);
    expect(leaf?.needs.사유.acquire).toEqual(['compose']);
  });

  it('조상들과 자신의 condition 을 모두 and 로 묶는다', () => {
    expect(leaf?.condition).toEqual({
      and: [{ has: '주문번호' }, { '==': [{ var: '상태' }, '배송중'] }],
    });
    expect(
      compiled.procedures.find((item) => item.id === 'base')?.condition,
    ).toEqual({ has: '주문번호' });
  });

  it('조건이 하나도 없으면 condition 키가 없다', () => {
    const done = compiled.procedures.find((item) => item.id === 'done');
    expect(done).not.toHaveProperty('condition');
  });

  it('next 는 자신부터 조상 쪽으로 처음 비어 있지 않은 목록을 쓴다', () => {
    expect(leaf?.next).toEqual(['other']);
    expect(
      compiled.procedures.find((item) => item.id === 'middle')?.next,
    ).toEqual(['done']);
  });

  it('실행 정보는 상속하지 않는다', () => {
    expect(leaf?.outputs).toEqual({});
    expect(leaf?.automation).toBe('auto');
  });

  it('상속 사슬을 가장 먼 조상부터 남긴다', () => {
    expect(leaf?.inheritedFrom).toEqual(['base', 'middle']);
    expect(
      compiled.procedures.find((item) => item.id === 'base')?.inheritedFrom,
    ).toEqual([]);
  });

  it('입력 정의를 바꾸지 않는다', () => {
    expect(definition.procedures[2].needs).toEqual({
      사유: {
        type: { kind: 'string' },
        required: true,
        grounding: 'loose',
        acquire: ['compose'],
      },
    });
    expect(definition.procedures[2].next).toEqual(['other']);
    leaf?.next.push('mutated');
    expect(definition.procedures[2].next).toEqual(['other']);
  });

  it('시작 절차 ID 를 정의 순서로 모은다', () => {
    expect(compiled.entryProcedureIds).toEqual(['leaf']);
  });
});

describe('compileProcedureBook — 상속 순환과 끊긴 상속', () => {
  const definition = definitionOf({
    procedures: [
      { id: 'a', label: 'A', entry: true, extends: 'b' },
      { id: 'b', label: 'B', extends: 'a' },
      { id: 'c', label: 'C', entry: true, extends: 'a' },
      { id: 'd', label: 'D', extends: 'missing', needs: { x: stringNeed() } },
      { id: 'e', label: 'E', extends: 'd' },
    ],
  });

  it('순환 안의 절차와 순환으로 이어지는 절차는 결과에서 빠진다', () => {
    const compiled = compileProcedureBook(definition);
    expect(compiled.procedures.map((item) => item.id)).toEqual(['d', 'e']);
    expect(compiled.entryProcedureIds).toEqual([]);
  });

  it('상속할 절차가 없으면 거기까지만 푼다', () => {
    const compiled = compileProcedureBook(definition);
    const e = compiled.procedures.find((item) => item.id === 'e');
    expect(e?.inheritedFrom).toEqual(['d']);
    expect(Object.keys(e?.needs ?? {})).toEqual(['x']);
  });

  it('사슬 찾기는 끊긴 상속과 순환을 구분한다', () => {
    const byId = procedureIndex(definition.procedures);
    expect(
      resolveInheritanceChain(definition.procedures[3], byId).problem,
    ).toEqual({
      kind: 'dangling',
      missing: 'missing',
    });
    expect(
      resolveInheritanceChain(definition.procedures[2], byId).problem,
    ).toEqual({
      kind: 'cycle',
    });
    expect(resolveInheritanceChain(definition.procedures[4], byId)).toEqual({
      chain: [definition.procedures[3], definition.procedures[4]],
      problem: { kind: 'dangling', missing: 'missing' },
    });
  });
});

describe('compileProcedureBook — 개념과 개념 체계', () => {
  const definition = definitionOf({
    ontology: {
      classes: [{ id: 'Symptom', anchorable: true }, { id: 'Product' }],
      instances: [
        {
          id: 'sym.power',
          classId: 'Symptom',
          label: '전원',
          description: '전원이 안 켜짐',
          guides: ['g1'],
        },
        { id: 'tv', classId: 'Product', label: 'TV' },
        { id: 'sym.noise', classId: 'Symptom', label: '소음' },
      ],
      relations: [
        { name: 'resolved-by', traversable: true },
        { name: 'similar', direction: 'both' },
      ],
      edges: [
        { from: 'sym.power', name: 'resolved-by', to: 'as' },
        { from: 'sym.power', name: 'similar', to: 'sym.noise' },
        { from: '__proto__', name: 'resolved-by', to: 'as' },
      ],
    },
    procedures: [{ id: 'as', label: 'AS', entry: true }],
    guides: [{ id: 'g1', title: '전원', body: '본문' }],
  });
  const compiled = compileProcedureBook(definition);

  it('anchorable 클래스의 인스턴스를 정의 순서로 개념에 넣고 끝에 「해당 없음」을 넣는다', () => {
    expect(compiled.concepts).toEqual([
      {
        id: 'sym.power',
        label: '전원',
        description: '전원이 안 켜짐',
        classId: 'Symptom',
        guides: ['g1'],
        system: false,
      },
      {
        id: 'sym.noise',
        label: '소음',
        classId: 'Symptom',
        guides: [],
        system: false,
      },
      { id: NONE_CONCEPT_ID, label: '해당 없음', guides: [], system: true },
    ]);
  });

  it('개념 체계가 비어도 「해당 없음」 하나는 있다', () => {
    expect(compileProcedureBook(definitionOf({})).concepts).toEqual([
      { id: 'NONE', label: '해당 없음', guides: [], system: true },
    ]);
  });

  it('인접 목록은 간선마다 정방향 걸음을, direction: both 관계는 역방향 걸음도 넣는다', () => {
    expect(compiled.adjacency).toEqual({
      'sym.power': [
        { name: 'resolved-by', to: 'as' },
        { name: 'similar', to: 'sym.noise' },
      ],
      'sym.noise': [{ name: 'similar', to: 'sym.power' }],
      ['__proto__']: [{ name: 'resolved-by', to: 'as' }],
    });
    expect(Object.hasOwn(compiled.adjacency, '__proto__')).toBe(true);
  });

  it('개념 체계 · 계약 · 안내 문서는 정의 그대로 싣는다', () => {
    expect(compiled.formatVersion).toBe(1);
    expect(compiled.ontology).toBe(definition.ontology);
    expect(compiled.tools).toBe(definition.tools);
    expect(compiled.guides).toBe(definition.guides);
  });
});
