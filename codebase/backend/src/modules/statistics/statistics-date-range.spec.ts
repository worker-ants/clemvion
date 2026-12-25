import type { SelectQueryBuilder } from 'typeorm';
import type { WorkspacesService } from '../workspaces/workspaces.service';
import {
  StatisticsDateRangeResolver,
  andWhereInRange,
  endCondition,
  groupByLocalDate,
  localDateSql,
  resolveStatisticsDateRange,
  sqlTimezone,
} from './statistics-date-range';

const HOUR_MS = 60 * 60 * 1000;

// 근거: NERV `CLE-OBS-STATS` 「기간 해석」, REQ-STATS-030 ~ 032.
describe('resolveStatisticsDateRange', () => {
  const NOW = new Date('2026-12-25T06:30:00.000Z');

  const custom = (startDate?: string, endDate?: string, tz = 'Asia/Seoul') =>
    resolveStatisticsDateRange(
      { period: 'custom', startDate, endDate },
      tz,
      NOW,
    );

  it('날짜만 오면 그 시간대의 그날 0시부터 종료일 다음 날 0시 전까지다', () => {
    const range = custom('2026-12-20', '2026-12-25');
    expect(range.startDate.toISOString()).toBe('2026-12-19T15:00:00.000Z');
    expect(range.endDate.toISOString()).toBe('2026-12-25T15:00:00.000Z');
    expect(range.endInclusive).toBe(false);
    expect(range.dayCount).toBe(6);
  });

  it('같은 날을 고르면 그 하루다', () => {
    const range = custom('2026-12-25', '2026-12-25');
    expect(range.endDate.getTime() - range.startDate.getTime()).toBe(
      24 * HOUR_MS,
    );
    expect(range.dayCount).toBe(1);
  });

  it.each([
    // 시작하는 날은 2시 → 3시로 건너뛴다.
    ['America/New_York', '2026-03-08', 23],
    // 끝나는 날은 1시가 두 번 온다.
    ['America/New_York', '2026-11-01', 25],
    // 0시가 두 번 오는 날이다. 앞의 0시부터 센다.
    ['America/Havana', '2026-11-01', 25],
    // 0시가 없는 날이다. 그날의 첫 시각인 1시부터 센다.
    ['America/Havana', '2026-03-08', 23],
    ['Asia/Seoul', '2026-03-08', 24],
  ])('%s 의 %s 하루는 %i시간이다', (tz, day, hours) => {
    const range = custom(day, day, tz);
    expect(range.endDate.getTime() - range.startDate.getTime()).toBe(
      hours * HOUR_MS,
    );
    expect(range.dayCount).toBe(1);
  });

  it('0시가 두 번 오는 날은 앞의 0시에서 시작한다', () => {
    expect(
      custom(
        '2026-11-01',
        '2026-11-01',
        'America/Havana',
      ).startDate.toISOString(),
    ).toBe('2026-11-01T04:00:00.000Z');
  });

  it('오프셋으로 적은 시간대도 부호대로 읽는다', () => {
    expect(
      custom('2026-12-25', '2026-12-25', '+09:00').startDate.toISOString(),
    ).toBe('2026-12-24T15:00:00.000Z');
  });

  it('시각까지 온 값은 그 시각을 쓰고 끝 시각을 넣는다', () => {
    const range = custom('2026-12-01T03:00:00.000Z', '2026-12-10T04:00:00Z');
    expect(range.startDate.toISOString()).toBe('2026-12-01T03:00:00.000Z');
    expect(range.endDate.toISOString()).toBe('2026-12-10T04:00:00.000Z');
    expect(range.endInclusive).toBe(true);
    expect(range.dayCount).toBeNull();
  });

  it('시작은 날짜, 끝은 시각이면 각각의 규칙으로 읽는다', () => {
    const range = custom('2026-12-01', '2026-12-10T04:00:00Z');
    expect(range.startDate.toISOString()).toBe('2026-11-30T15:00:00.000Z');
    expect(range.endDate.toISOString()).toBe('2026-12-10T04:00:00.000Z');
    expect(range.endInclusive).toBe(true);
    expect(range.dayCount).toBeNull();
  });

  it('종료일이 없으면 지금까지다', () => {
    const range = custom('2026-12-20');
    expect(range.startDate.toISOString()).toBe('2026-12-19T15:00:00.000Z');
    expect(range.endDate).toEqual(NOW);
    expect(range.endInclusive).toBe(true);
    expect(range.dayCount).toBeNull();
  });

  it.each([
    ['1d', 1],
    ['7d', 7],
    ['30d', 30],
    ['90d', 90],
    [undefined, 7],
  ])('프리셋 %s 는 지금부터 %i일 전까지다', (period, days) => {
    const startDate = new Date(NOW);
    startDate.setDate(startDate.getDate() - days);
    expect(
      resolveStatisticsDateRange({ period }, 'Asia/Seoul', NOW),
    ).toMatchObject({ startDate, endDate: NOW, endInclusive: true });
  });
});

describe('구간 조건과 묶는 식', () => {
  it('끝을 넣는 구간과 빼는 구간의 비교가 다르다', () => {
    expect(endCondition('e.started_at', { endInclusive: true })).toBe(
      'e.started_at <= :endDate',
    );
    expect(endCondition('e.started_at', { endInclusive: false })).toBe(
      'e.started_at < :endDate',
    );
  });

  it('날짜로 묶는 식에 시간대를 넣는다', () => {
    expect(localDateSql('u.created_at')).toBe(
      "TO_CHAR(u.created_at AT TIME ZONE CAST(:timezone AS text), 'YYYY-MM-DD')",
    );
  });

  // PostgreSQL 은 `AT TIME ZONE '+09:00'` 을 UTC-9 로 읽는다(POSIX 부호).
  it.each([
    ['Asia/Seoul', 'Asia/Seoul'],
    ['UTC', 'UTC'],
    ['Etc/GMT-9', 'Etc/GMT-9'],
    ['+09:00', '-09:00'],
    ['+0530', '-05:30'],
    ['-0330', '+03:30'],
    ['+09', '-09:00'],
  ])('%s 는 PostgreSQL 에 %s 로 넘긴다', (timezone, expected) => {
    expect(sqlTimezone(timezone)).toBe(expected);
  });
});

describe('쿼리 빌더 도우미', () => {
  /** 부른 메서드와 인자를 모으는 쿼리 빌더 */
  const builder = () => {
    const calls: unknown[][] = [];
    const qb: Record<string, unknown> = {};
    for (const method of ['andWhere', 'groupBy', 'setParameter']) {
      qb[method] = (...args: unknown[]) => {
        calls.push([method, ...args]);
        return qb;
      };
    }
    return { calls, qb: qb as unknown as SelectQueryBuilder<object> };
  };

  it.each([
    [false, '<'],
    [true, '<='],
  ])(
    'andWhereInRange 는 endInclusive=%s 이면 끝 조건에 %s 를 쓴다',
    (endInclusive, operator) => {
      const { calls, qb } = builder();
      const startDate = new Date('2026-12-20T00:00:00.000Z');
      const endDate = new Date('2026-12-26T00:00:00.000Z');

      andWhereInRange(qb, 'e.started_at', {
        startDate,
        endDate,
        endInclusive,
        timezone: 'UTC',
        dayCount: null,
      });

      expect(calls).toEqual([
        ['andWhere', 'e.started_at >= :startDate', { startDate }],
        ['andWhere', `e.started_at ${operator} :endDate`, { endDate }],
      ]);
    },
  );

  it('groupByLocalDate 는 날짜 식으로 묶고 시간대를 PostgreSQL 표기로 넘긴다', () => {
    const { calls, qb } = builder();

    groupByLocalDate(qb, 'u.created_at', { timezone: '+09:00' });

    expect(calls).toEqual([
      ['groupBy', localDateSql('u.created_at')],
      ['setParameter', 'timezone', '-09:00'],
    ]);
  });
});

describe('StatisticsDateRangeResolver', () => {
  const getWorkspaceTimezone = jest.fn();
  const resolver = new StatisticsDateRangeResolver({
    getWorkspaceTimezone,
  } as unknown as WorkspacesService);
  const query = {
    period: 'custom',
    startDate: '2026-12-25',
    endDate: '2026-12-25',
  };

  beforeEach(() => getWorkspaceTimezone.mockReset());

  it('요청한 워크스페이스의 시간대로 읽는다', async () => {
    getWorkspaceTimezone.mockResolvedValue('America/New_York');
    const range = await resolver.resolve('ws-1', query);
    expect(getWorkspaceTimezone).toHaveBeenCalledWith('ws-1');
    expect(range.timezone).toBe('America/New_York');
    expect(range.startDate.toISOString()).toBe('2026-12-25T05:00:00.000Z');
  });

  it('시간대가 없으면 제품 기본 시간대로 읽는다', async () => {
    getWorkspaceTimezone.mockResolvedValue(undefined);
    const range = await resolver.resolve('ws-1', query);
    expect(range.timezone).toBe('Asia/Seoul');
    expect(range.startDate.toISOString()).toBe('2026-12-24T15:00:00.000Z');
  });
});
