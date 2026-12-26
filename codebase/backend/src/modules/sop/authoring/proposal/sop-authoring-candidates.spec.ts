import type { SopAuthoringOutlineCandidate } from './sop-authoring-answers';
import { pickCandidates } from './sop-authoring-candidates';
import { SopAuthoringDocument } from './sop-authoring-document';

const TEXT = [
  '# 환불',
  '환불은 7일 안에 신청한다.',
  '배송비는 고객이 낸다.',
  '# 교환',
  '교환은 한 번만 할 수 있다.',
  '배송비는 고객이 낸다.',
].join('\n');

const document = new SopAuthoringDocument({ text: TEXT, pages: [] });
const second = TEXT.indexOf('# 교환');
const FIRST_CHUNK = { start: 0, end: second };
const SECOND_CHUNK = { start: second, end: TEXT.length };

const candidate = (
  overrides: Partial<SopAuthoringOutlineCandidate> = {},
): SopAuthoringOutlineCandidate => ({
  kind: 'procedure',
  name: '환불 접수',
  idName: 'refund',
  quotes: ['환불은 7일 안에 신청한다'],
  ...overrides,
});

const pick = (
  first: SopAuthoringOutlineCandidate[],
  next: SopAuthoringOutlineCandidate[] = [],
  { saved = [], limit = 40 }: { saved?: string[]; limit?: number } = {},
) =>
  pickCandidates(
    document,
    [
      { chunk: FIRST_CHUNK, candidates: first },
      { chunk: SECOND_CHUNK, candidates: next },
    ],
    saved,
    limit,
  );

describe('pickCandidates', () => {
  it('공백과 대소문자만 다른 이름을 하나로 합치고 근거를 원문 순서로 놓는다', () => {
    const { candidates } = pick(
      [candidate({ name: 'VIP 환불', idName: '' })],
      [
        candidate({
          name: 'vip환불',
          quotes: ['교환은 한 번만 할 수 있다', '문서에 없는 글이다 정말로'],
        }),
      ],
    );

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      name: 'VIP 환불',
      idName: 'refund',
      dropped: 1,
    });
    expect(
      candidates[0].evidence.map((range) => document.slice(range)),
    ).toEqual(['환불은 7일 안에 신청한다.', '교환은 한 번만 할 수 있다.']);
  });

  it('이름이 같아도 종류가 다르면 따로 둔다', () => {
    expect(
      pick([candidate(), candidate({ kind: 'concept' })]).candidates,
    ).toHaveLength(2);
  });

  it('겹치는 인용문은 하나로 만든다', () => {
    const { candidates } = pick([
      candidate({ quotes: ['환불은 7일 안에', '7일 안에 신청한다'] }),
    ]);

    expect(candidates[0].evidence).toHaveLength(1);
  });

  it('여러 번 나오는 글은 후보가 나온 조각의 것을 근거로 쓴다', () => {
    const { candidates } = pick(
      [],
      [candidate({ name: '교환', quotes: ['배송비는 고객이 낸다'] })],
    );

    expect(candidates[0].evidence[0].start).toBe(TEXT.lastIndexOf('배송비는'));
  });

  it('저장된 초안에 같은 이름의 개념이 있으면 새 개념을 뺀다', () => {
    const { candidates, dropped } = pick(
      [candidate({ kind: 'concept', name: '환불 문의' }), candidate()],
      [],
      { saved: ['환불문의'] },
    );

    expect(candidates.map(({ kind }) => kind)).toEqual(['procedure']);
    expect(dropped).toBe(0);
  });

  it('상한을 넘으면 문서 순서로 뒤의 것부터 빼고 뺀 수를 준다', () => {
    const { candidates, dropped } = pick(
      [
        candidate({ name: '뒤', quotes: ['배송비는 고객이 낸다'] }),
        candidate({ name: '앞' }),
      ],
      [candidate({ name: '끝', quotes: ['교환은 한 번만 할 수 있다'] })],
      { limit: 2 },
    );

    expect(candidates.map(({ name }) => name)).toEqual(['앞', '뒤']);
    expect(dropped).toBe(1);
  });

  const NOWHERE = ['문서에 없는 글이다 정말로'];
  const REFUND = ['환불은 7일 안에 신청한다'];
  const EXCHANGE = ['교환은 한 번만 할 수 있다'];

  it.each<[string, string[], string[], number]>([
    ['둘 다 찾았으면 앞의 것', EXCHANGE, REFUND, TEXT.indexOf('환불은')],
    ['앞만 찾았으면 앞의 것', EXCHANGE, NOWHERE, TEXT.indexOf('교환은')],
    ['뒤만 찾았으면 뒤의 것', NOWHERE, EXCHANGE, TEXT.indexOf('교환은')],
    ['둘 다 못 찾았으면 먼저 나온 조각의 처음', NOWHERE, NOWHERE, 0],
  ])('합친 후보의 자리는 근거를 %s이다', (_, first, next, position) => {
    const { candidates } = pick(
      [candidate({ quotes: first })],
      [candidate({ quotes: next })],
    );

    expect(candidates).toEqual([expect.objectContaining({ position })]);
  });

  it('근거를 찾지 못한 후보는 나온 조각의 자리에 남긴다', () => {
    const { candidates } = pick(
      [candidate()],
      [candidate({ name: '없는 일', quotes: ['문서에 없는 글이다 정말로'] })],
    );

    expect(candidates[1]).toMatchObject({
      name: '없는 일',
      evidence: [],
      dropped: 1,
      position: second,
    });
  });
});
