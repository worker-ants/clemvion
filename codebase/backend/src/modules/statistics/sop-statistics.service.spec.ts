import { BadRequestException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { CustomValidationPipe } from '../../common/pipes/validation.pipe';
import { buildSopMetricsReport } from '../sop/metrics/sop-metrics-report';
import { QuerySopStatisticsDto } from './dto/query-sop-statistics.dto';
import { SopStatisticsService } from './sop-statistics.service';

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
  const service = new SopStatisticsService(dataSource);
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

  it('사용자 지정 기간은 받은 시작 · 끝 시각을 그대로 쓴다', async () => {
    await service.getReport('ws-1', {
      period: 'custom',
      startDate: '2026-12-01',
      endDate: '2026-12-10',
    });
    expect(args().from.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(args().to.toISOString()).toBe('2026-12-10T00:00:00.000Z');
  });

  it('사용자 지정 기간에 시작 시각이 없으면 끝 시각의 7일 전부터다', async () => {
    await service.getReport('ws-1', {
      period: 'custom',
      endDate: '2026-12-10',
    });
    const from = new Date('2026-12-10');
    from.setDate(from.getDate() - 7);
    expect(args()).toMatchObject({ from, to: new Date('2026-12-10') });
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
      from: new Date('2026-12-10'),
      to: new Date('2026-12-01'),
    });
  });

  it('절차집을 주면 그 절차집으로 좁힌다', async () => {
    await service.getReport('ws-1', {
      period: '7d',
      procedureBookId: 'book-1',
    });
    expect(args().bookId).toBe('book-1');
  });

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
