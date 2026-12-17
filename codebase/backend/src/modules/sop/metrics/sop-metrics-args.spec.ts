import { parseSopMetricsArgs, SopMetricsArgsError } from './sop-metrics-args';

const WS = '11111111-2222-4333-8444-555555555555';
const BOOK = '66666666-7777-4888-9999-000000000000';

describe('parseSopMetricsArgs', () => {
  it('워크스페이스 · 기간을 읽고 절차집은 빼도 된다', () => {
    expect(
      parseSopMetricsArgs([
        '--',
        '--workspace-id',
        WS,
        '--from=2026-12-01',
        '--to',
        '2026-12-08T00:00:00+09:00',
      ]),
    ).toEqual({
      workspaceId: WS,
      from: new Date('2026-12-01T00:00:00.000Z'),
      to: new Date('2026-12-07T15:00:00.000Z'),
      bookId: null,
    });
  });

  it('절차집을 받는다', () => {
    expect(
      parseSopMetricsArgs([
        '--workspace-id',
        WS,
        '--from',
        '2026-12-01T00:00:00Z',
        '--to',
        '2026-12-01T12:30:00.500Z',
        '--book-id',
        BOOK,
      ]).bookId,
    ).toBe(BOOK);
  });

  it.each([
    [['--from', '2026-12-01', '--to', '2026-12-02'], '--workspace-id 가 없다'],
    [['--workspace-id', WS, '--to', '2026-12-02'], '--from 이 없다'],
    [['--workspace-id', WS, '--from', '2026-12-01'], '--to 가 없다'],
    [
      ['--workspace-id', 'ws', '--from', '2026-12-01', '--to', '2026-12-02'],
      '--workspace-id 는 UUID 다',
    ],
    [
      [
        '--workspace-id',
        WS,
        '--from',
        '2026-12-01',
        '--to',
        '2026-12-02',
        '--book-id',
        'x',
      ],
      '--book-id 는 UUID 다',
    ],
    [
      ['--workspace-id', WS, '--from', '2026-12-02', '--to', '2026-12-02'],
      '--from 은 --to 보다 앞이어야 한다',
    ],
    [
      [
        '--workspace-id',
        WS,
        '--from',
        '2026-12-01',
        '--to',
        '2026-12-02',
        '--dry-run',
      ],
      '모르는 인자: --dry-run',
    ],
    [
      ['--workspace-id', WS, '--workspace-id', WS],
      '--workspace-id 를 두 번 줬다',
    ],
    [['--workspace-id'], '--workspace-id 에 값이 없다'],
  ])('%j → %s', (argv, message) => {
    expect(() => parseSopMetricsArgs(argv)).toThrow(
      new SopMetricsArgsError(message),
    );
  });

  it.each([
    '2026-02-30', // 없는 날짜를 다음 달로 넘기지 않는다
    '2026-13-01',
    '2026-12-01T24:00:00Z',
    '2026-12-01T10:00:00', // 시간대가 없으면 서버 시간대에 따라 뜻이 달라진다
    '12/01/2026',
    'yesterday',
  ])('날짜 %s 는 받지 않는다', (value) => {
    expect(() =>
      parseSopMetricsArgs([
        '--workspace-id',
        WS,
        '--from',
        value,
        '--to',
        '2027-01-01',
      ]),
    ).toThrow(SopMetricsArgsError);
  });
});
