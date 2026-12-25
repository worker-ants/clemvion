import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { QuerySopInboxDto } from './query-sop-inbox.dto';
import { EmbedSopInboxDto, ReclassifySopInboxDto } from './sop-inbox-ids.dto';
import { UpdateSopInboxDto } from './update-sop-inbox.dto';

/** 전역 ValidationPipe 와 같은 옵션으로 검사해 실패한 최상위 속성을 모은다. */
async function failed<T extends object>(
  cls: new () => T,
  plain: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, plain), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((error) => error.property);
}

const items = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: index + 1, from: 'new' }));
const ids = (count: number) =>
  Array.from({ length: count }, (_, index) => index + 1);

describe('UpdateSopInboxDto (REQ-SOPINBOX-006)', () => {
  const change = (extra: Record<string, unknown>) =>
    failed(UpdateSopInboxDto, {
      items: items(1),
      status: 'reviewing',
      ...extra,
    });

  it.each(['new', 'reviewing'])('%s 는 사유 없이 받는다', async (status) => {
    expect(await change({ status })).toEqual([]);
  });

  it('resolved 는 받지 않는다', async () => {
    expect(await change({ status: 'resolved' })).toEqual(['status']);
  });

  it.each([
    ['없음', undefined],
    ['빈 글', ''],
    ['공백뿐인 글', '   '],
    ['null', null],
    ['501자', 'ㄱ'.repeat(501)],
  ])('dismissed 의 사유가 %s 이면 거절한다', async (_label, dismissReason) => {
    expect(await change({ status: 'dismissed', dismissReason })).toEqual([
      'dismissReason',
    ]);
  });

  it('dismissed 의 사유는 500자까지 받고 앞뒤 공백을 지운다', async () => {
    const reason = 'ㄱ'.repeat(500);
    expect(
      await change({ status: 'dismissed', dismissReason: ` ${reason} ` }),
    ).toEqual([]);
    expect(
      plainToInstance(UpdateSopInboxDto, { dismissReason: ` ${reason} ` })
        .dismissReason,
    ).toBe(reason);
  });

  it('항목은 1건부터 300건까지 받는다', async () => {
    expect(await change({ items: [] })).toEqual(['items']);
    expect(await change({ items: items(300) })).toEqual([]);
    expect(await change({ items: items(301) })).toEqual(['items']);
  });

  it.each([
    ['같은 항목을 두 번', [...items(1), ...items(1)]],
    ['이전 상태가 없음', [{ id: 1 }]],
    ['모르는 이전 상태', [{ id: 1, from: 'open' }]],
    ['정수가 아닌 ID', [{ id: '1', from: 'new' }]],
    ['0 이하의 ID', [{ id: 0, from: 'new' }]],
    ['빈 항목', [null]],
  ])('항목이 %s 이면 거절한다', async (_label, value) => {
    expect(await change({ items: value })).toEqual(['items']);
  });
});

describe.each([
  ['EmbedSopInboxDto', EmbedSopInboxDto, 100],
  ['ReclassifySopInboxDto', ReclassifySopInboxDto, 20],
] as const)('%s', (_name, cls, max) => {
  const check = (value: unknown) => failed<object>(cls, { ids: value });

  it(`ID 는 1건부터 ${max}건까지 받는다`, async () => {
    expect(await check([])).toEqual(['ids']);
    expect(await check(ids(max))).toEqual([]);
    expect(await check(ids(max + 1))).toEqual(['ids']);
  });

  it.each([
    ['겹친 ID', [1, 1]],
    ['글자', ['1']],
    ['소수', [1.5]],
    ['0', [0]],
    ['정수로 정확히 나타낼 수 없는 수', [2 ** 53]],
    ['배열이 아님', 1],
  ])('%s 이면 거절한다', async (_label, value) => {
    expect(await check(value)).toEqual(['ids']);
  });
});

describe('QuerySopInboxDto', () => {
  it('비워도 되고 기간은 7일이다', async () => {
    expect(await failed(QuerySopInboxDto, {})).toEqual([]);
    expect(plainToInstance(QuerySopInboxDto, {}).period).toBe('7d');
  });

  it.each([
    [{ status: 'new' }, ['status']],
    [{ period: '14d' }, ['period']],
    [{ startDate: '어제' }, ['startDate']],
    [{ workflowId: '11111111-1111-4111-8111-111111111111' }, ['workflowId']],
  ])('%j 이면 거절한다', async (query, expected) => {
    expect(await failed(QuerySopInboxDto, query)).toEqual(expected);
  });
});
