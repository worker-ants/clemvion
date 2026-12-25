import { BadRequestException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { CustomValidationPipe } from '../../common/pipes/validation.pipe';
import { buildSopMetricsReport } from '../sop/metrics/sop-metrics-report';
import type { WorkspacesService } from '../workspaces/workspaces.service';
import { QuerySopStatisticsDto } from './dto/query-sop-statistics.dto';
import { SopStatisticsService } from './sop-statistics.service';
import { StatisticsDateRangeResolver } from './statistics-date-range';

// 지표 계산은 `sop-metrics-report.spec.ts` 와 e2e 가 본다. 여기서는 조회 조건을 리포트 인자로 바꾸는 것만 본다.
jest.mock('../sop/metrics/sop-metrics-report', () => ({
  buildSopMetricsReport: jest.fn(),
}));

const buildReport = buildSopMetricsReport as unknown as jest.Mock;

// 근거: NERV `CLE-OBS-STATS` 「API」, REQ-STATS-022 ~ 024 · 028.
describe('SopStatisticsService.getReport', () => {
  const NOW = new Date('2026-12-25T00:00:00.000Z');
  const DAY_MS = 24 * 60 * 60 * 1000;
  const dataSource = { query: jest.fn() } as unknown as DataSource;
  const getWorkspaceTimezone = jest.fn();
  const service = new SopStatisticsService(
    dataSource,
    new StatisticsDateRangeResolver({
      getWorkspaceTimezone,
    } as unknown as WorkspacesService),
  );
  const report = { metricsVersion: 2 };

  /** 리포트 계산에 넘긴 인자 */
  const args = () =>
    buildReport.mock.calls[0][1] as {
      workspaceId: string;
      from: Date;
      to: Date;
      bookId: string | null;
    };

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    buildReport.mockReset();
    buildReport.mockResolvedValue(report);
    getWorkspaceTimezone.mockReset();
    getWorkspaceTimezone.mockResolvedValue('Asia/Seoul');
  });

  afterEach(() => jest.useRealTimers());

  it.each([
    ['1d', 1],
    ['7d', 7],
    ['30d', 30],
    ['90d', 90],
  ])('기간 %s 는 지금부터 %i일 전까지다', async (period, days) => {
    await expect(service.getReport('ws-1', { period })).resolves.toBe(report);
    expect(buildReport.mock.calls[0][0]).toBe(dataSource);
    const expected = new Date(NOW);
    expected.setDate(expected.getDate() - days);
    expect(args()).toEqual({
      workspaceId: 'ws-1',
      from: expected,
      to: NOW,
      bookId: null,
    });
  });

  it('시각까지 온 사용자 지정 기간은 받은 시작 · 끝 시각을 그대로 쓴다', async () => {
    await service.getReport('ws-1', {
      period: 'custom',
      startDate: '2026-12-01T01:00:00Z',
      endDate: '2026-12-10T02:00:00Z',
    });
    expect(args().from.toISOString()).toBe('2026-12-01T01:00:00.000Z');
    expect(args().to.toISOString()).toBe('2026-12-10T02:00:00.000Z');
  });

  // 리포트 계산은 끝 시각을 뺀다. 그래서 다음 날 0시를 넘기면 종료일 당일이 모두 들어간다.
  it('날짜만 온 사용자 지정 기간은 종료일 다음 날 0시까지다', async () => {
    await service.getReport('ws-1', {
      period: 'custom',
      startDate: '2026-12-01',
      endDate: '2026-12-10',
    });
    expect(getWorkspaceTimezone).toHaveBeenCalledWith('ws-1');
    expect(args().from.toISOString()).toBe('2026-11-30T15:00:00.000Z');
    expect(args().to.toISOString()).toBe('2026-12-10T15:00:00.000Z');
  });

  it('사용자 지정 기간에 시작 시각이 없으면 끝 시각의 7일 전부터다', async () => {
    await service.getReport('ws-1', {
      period: 'custom',
      endDate: '2026-12-10',
    });
    const to = new Date('2026-12-10T15:00:00.000Z');
    const from = new Date(to);
    from.setDate(from.getDate() - 7);
    expect(args()).toMatchObject({ from, to });
  });

  // 실행 통계도 같은 요청을 거절하지 않고 0건으로 답한다. 빈 리포트가 나오는지는 e2e 가 본다.
  it('시작이 끝보다 늦어도 거절하지 않고 받은 구간을 그대로 넘긴다', async () => {
    await expect(
      service.getReport('ws-1', {
        period: 'custom',
        startDate: '2026-12-10',
        endDate: '2026-12-01',
      }),
    ).resolves.toBe(report);
    expect(args()).toMatchObject({
      from: new Date('2026-12-09T15:00:00.000Z'),
      to: new Date('2026-12-01T15:00:00.000Z'),
    });
  });

  it('절차집을 주면 그 절차집으로 좁힌다', async () => {
    await service.getReport('ws-1', {
      period: '7d',
      procedureBookId: 'book-1',
    });
    expect(args().bookId).toBe('book-1');
  });

  // 두 날을 넣어 센 날 수로 잰다. 2026-10-03 부터 90일째가 2026-12-31 이다.
  it.each([
    ['Asia/Seoul', '2026-10-03', '2026-12-31'],
    // 11월 1일이 25시간이라 길이는 90 × 24시간보다 한 시간 길다.
    ['America/New_York', '2026-10-03', '2026-12-31'],
  ])(
    '날짜로 고른 90일은 계산한다: %s',
    async (timezone, startDate, endDate) => {
      getWorkspaceTimezone.mockResolvedValue(timezone);
      await service.getReport('ws-1', { period: 'custom', startDate, endDate });
      expect(buildReport).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['Asia/Seoul', '2026-10-02', '2026-12-31'],
    // 3월 8일이 23시간이라 91일의 길이가 91 × 24시간보다 한 시간 짧다.
    ['America/New_York', '2026-02-01', '2026-05-02'],
  ])(
    '날짜로 고른 91일은 400 이다: %s',
    async (timezone, startDate, endDate) => {
      getWorkspaceTimezone.mockResolvedValue(timezone);
      await expect(
        service.getReport('ws-1', { period: 'custom', startDate, endDate }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(buildReport).not.toHaveBeenCalled();
    },
  );

  it('사용자 지정 기간이 꼭 90일이면 계산한다', async () => {
    await service.getReport('ws-1', {
      period: 'custom',
      startDate: new Date(NOW.getTime() - 90 * DAY_MS).toISOString(),
      endDate: NOW.toISOString(),
    });
    expect(buildReport).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['끝 시각을 준 때', NOW.toISOString()],
    ['끝 시각을 비워 지금까지인 때', undefined],
  ])('사용자 지정 기간이 90일보다 길면 400 이다: %s', async (_, endDate) => {
    const err = await service
      .getReport('ws-1', {
        period: 'custom',
        startDate: new Date(NOW.getTime() - 90 * DAY_MS - 1).toISOString(),
        endDate,
      })
      .then(
        () => null,
        (err_: unknown) => err_,
      );
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'startDate', code: 'INVALID_FIELD' }],
    });
    expect(buildReport).not.toHaveBeenCalled();
  });
});

describe('QuerySopStatisticsDto', () => {
  const pipe = new CustomValidationPipe();
  const transform = (value: Record<string, unknown>) =>
    pipe.transform(value, { type: 'query', metatype: QuerySopStatisticsDto });
  const UUID = 'b2f7c1d4-6e8a-4a7f-9b3c-1234567890ab';

  it('기간을 비우면 7일이고 절차집을 받는다', async () => {
    await expect(transform({ procedureBookId: UUID })).resolves.toMatchObject({
      period: '7d',
      procedureBookId: UUID,
    });
  });

  it('빈 절차집은 전체로 읽는다', async () => {
    await expect(transform({ procedureBookId: '' })).resolves.toMatchObject({
      procedureBookId: null,
    });
  });

  it.each([
    ['workflowId', { workflowId: UUID }],
    ['procedureBookId', { procedureBookId: 'not-a-uuid' }],
    ['period', { period: '365d' }],
    ['startDate', { period: 'custom', startDate: 'yesterday' }],
  ])('%s 가 어긋나면 400 이다', async (field, query) => {
    const err = await transform(query).then(
      () => null,
      (err_: unknown) => err_,
    );
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field, code: 'INVALID_FIELD' }],
    });
  });
});
