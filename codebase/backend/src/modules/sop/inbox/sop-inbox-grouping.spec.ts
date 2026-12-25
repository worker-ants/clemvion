import {
  groupInboxItems,
  normalizeInboxText,
  planInboxSimilarity,
  sortInboxGroups,
  type SopInboxGroupable,
} from './sop-inbox-grouping';

function item(
  id: number,
  text: string | null,
  over: Partial<SopInboxGroupable> = {},
): SopInboxGroupable {
  return { id, text, kind: 'concept', conceptId: null, ...over };
}

/** `[a, b, 유사도]` 목록으로 만든 조회 함수. 적지 않은 쌍은 비슷하지 않은 글이다. */
function similarity(...pairs: [number, number, number][]) {
  const map = new Map(
    pairs.flatMap(([a, b, value]) => [
      [`${a}:${b}`, value],
      [`${b}:${a}`, value],
    ]),
  );
  return (a: number, b: number) => map.get(`${a}:${b}`) ?? null;
}

const none = similarity();
const idsOf = (groups: { items: { id: number }[] }[]) =>
  groups.map((group) => group.items.map((entry) => entry.id));

describe('normalizeInboxText', () => {
  it('앞뒤 공백을 지우고 이어진 공백을 하나로 줄인다', () => {
    expect(normalizeInboxText('  환불\n\t 해   주세요 ')).toBe(
      '환불 해 주세요',
    );
  });
});

describe('groupInboxItems', () => {
  it('정리한 글이 같으면 유사도가 없어도 한 묶음이다', () => {
    const groups = groupInboxItems(
      [item(1, '환불 해주세요'), item(2, '환불  해주세요 '), item(3, '교환')],
      none,
    );
    expect(idsOf(groups)).toEqual([[1, 2], [3]]);
  });

  it('유사도가 기준값 이상이면 한 묶음이고 모자라면 따로 둔다', () => {
    const groups = groupInboxItems(
      [item(1, '가'), item(2, '나'), item(3, '다')],
      similarity([1, 2, 0.75], [1, 3, 0.7499]),
    );
    expect(idsOf(groups)).toEqual([[1, 2], [3]]);
  });

  it('대표하고만 견준다. 묶음의 다른 항목과 비슷해도 넣지 않는다', () => {
    const groups = groupInboxItems(
      [item(1, '가'), item(2, '나'), item(3, '다')],
      similarity([1, 2, 0.9], [2, 3, 0.99]),
    );
    expect(idsOf(groups)).toEqual([[1, 2], [3]]);
  });

  it('맞는 묶음이 여럿이면 유사도가 가장 높은 묶음에 넣는다', () => {
    const groups = groupInboxItems(
      [item(1, '가'), item(2, '나'), item(3, '다')],
      similarity([1, 3, 0.8], [2, 3, 0.95]),
    );
    expect(idsOf(groups)).toEqual([[1], [2, 3]]);
  });

  it('같은 글은 더 비슷해 보이는 다른 묶음보다 앞선다', () => {
    const groups = groupInboxItems(
      [item(1, '가'), item(2, '나'), item(3, '나')],
      similarity([1, 3, 0.99]),
    );
    expect(idsOf(groups)).toEqual([[1], [2, 3]]);
  });

  it('들어온 순서와 상관없이 id 가 작은 항목부터 본다', () => {
    const items = [item(1, '가'), item(2, '나'), item(3, '다')];
    const lookup = similarity([1, 2, 0.8], [2, 3, 0.8]);
    expect(idsOf(groupInboxItems([...items].reverse(), lookup))).toEqual(
      idsOf(groupInboxItems(items, lookup)),
    );
  });

  it('새 항목이 더해져도 앞선 항목의 묶음은 그대로다', () => {
    const lookup = similarity([1, 2, 0.8], [1, 4, 0.9], [3, 4, 0.8]);
    const before = groupInboxItems(
      [item(1, '가'), item(2, '나'), item(3, '다')],
      lookup,
    );
    const after = groupInboxItems(
      [item(1, '가'), item(2, '나'), item(3, '다'), item(4, '라')],
      lookup,
    );
    expect(
      idsOf(after).map((group) => group.filter((entry) => entry !== 4)),
    ).toEqual(idsOf(before));
  });

  it('종류나 기준 개념이 다르면 글이 같아도 나눈다', () => {
    const groups = groupInboxItems(
      [
        item(1, '환불'),
        item(2, '환불', { kind: 'procedure', conceptId: 'refund' }),
        item(3, '환불', { kind: 'procedure', conceptId: 'exchange' }),
        item(4, '환불', { kind: 'procedure', conceptId: 'refund' }),
      ],
      similarity([1, 2, 1], [2, 3, 1]),
    );
    expect(idsOf(groups)).toEqual([[1], [2, 4], [3]]);
    expect(groups.map(({ kind, conceptId }) => [kind, conceptId])).toEqual([
      ['concept', null],
      ['procedure', 'refund'],
      ['procedure', 'exchange'],
    ]);
  });

  it('기준 개념을 모르는 절차 공백은 그런 항목끼리만 견준다', () => {
    const groups = groupInboxItems(
      [
        item(1, '환불'),
        item(2, '환불', { kind: 'procedure', conceptId: null }),
        item(3, '환불', { kind: 'procedure', conceptId: null }),
      ],
      none,
    );
    expect(idsOf(groups)).toEqual([[1], [2, 3]]);
  });

  it('개념 id 에 구분자처럼 보이는 글자가 있어도 다른 개념과 섞지 않는다', () => {
    const groups = groupInboxItems(
      [
        item(1, '환불', { kind: 'procedure', conceptId: 'null' }),
        item(2, '환불', { kind: 'procedure', conceptId: null }),
      ],
      none,
    );
    expect(idsOf(groups)).toEqual([[1], [2]]);
  });

  it('원문이 없는 항목은 서로 묶지 않는다', () => {
    const groups = groupInboxItems(
      [item(1, null), item(2, null), item(3, '가')],
      similarity([1, 2, 1], [1, 3, 1]),
    );
    expect(idsOf(groups)).toEqual([[1], [2], [3]]);
  });

  it('빈 글도 원문이 있는 항목이라 같은 글끼리 묶는다', () => {
    expect(idsOf(groupInboxItems([item(1, ''), item(2, ' ')], none))).toEqual([
      [1, 2],
    ]);
  });
});

describe('planInboxSimilarity', () => {
  it('묶음 후보마다 정리한 글 하나에 임베딩이 있는 항목 하나만 견준다', () => {
    const plan = planInboxSimilarity(
      [
        item(1, '환불'),
        item(2, '환불 '),
        item(3, '교환'),
        item(4, '환불', { kind: 'procedure', conceptId: 'refund' }),
        item(5, '취소'),
        item(6, null),
      ],
      new Set([2, 3, 4, 6]),
    );
    expect(plan.ids).toEqual([2, 3, 4]);
    // 같은 후보끼리만 같은 번호를 쓴다
    expect(plan.buckets[0]).toBe(plan.buckets[1]);
    expect(plan.buckets[2]).not.toBe(plan.buckets[0]);
  });

  it('글이 같은 항목은 대신 견준 항목의 유사도를 쓴다', () => {
    const items = [item(1, '환불'), item(2, '환불 '), item(3, '환불요')];
    const plan = planInboxSimilarity(items, new Set([2, 3]));
    const lookup = plan.lookup([{ a: 2, b: 3, similarity: 0.9 }]);
    expect(lookup(1, 3)).toBe(0.9);
    expect(lookup(3, 1)).toBe(0.9);
    expect(idsOf(groupInboxItems(items, lookup))).toEqual([[1, 2, 3]]);
  });

  it('임베딩이 없는 글은 유사도가 없다', () => {
    const plan = planInboxSimilarity([item(1, '가'), item(2, '나')], new Set());
    expect(plan.ids).toEqual([]);
    expect(plan.lookup([])(1, 2)).toBeNull();
  });
});

describe('sortInboxGroups', () => {
  const entry = (id: number, open: boolean, at: string) => ({
    ...item(id, String(id)),
    status: open ? ('new' as const) : ('dismissed' as const),
    at: new Date(at),
  });
  const group = (...items: ReturnType<typeof entry>[]) => ({
    kind: 'concept' as const,
    conceptId: null,
    items,
  });

  it('열린 항목이 많은 묶음, 최신 항목이 있는 묶음 순서이고 안은 최신순이다', () => {
    const sorted = sortInboxGroups([
      group(entry(1, true, '2026-12-01T00:00:00Z')),
      group(
        entry(2, true, '2026-12-02T00:00:00Z'),
        entry(3, false, '2026-12-09T00:00:00Z'),
      ),
      group(
        entry(4, true, '2026-12-01T00:00:00Z'),
        entry(5, true, '2026-12-01T00:00:00Z'),
      ),
    ]);
    expect(idsOf(sorted)).toEqual([[5, 4], [3, 2], [1]]);
  });
});
