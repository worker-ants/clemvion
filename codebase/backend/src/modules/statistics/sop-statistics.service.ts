import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { throwInvalidReferences } from '../../common/utils/reference-in-scope';
// 배럴(`sop/metrics`)은 스크립트만 가져온다(`sop-metrics-nest-boundary.spec.ts`).
import {
  buildSopMetricsReport,
  type SopMetricsReport,
} from '../sop/metrics/sop-metrics-report';
import { QuerySopStatisticsDto } from './dto/query-sop-statistics.dto';
import {
  StatisticsDateRangeResolver,
  type StatisticsDateRange,
} from './statistics-date-range';

/** 사용자 지정 기간의 상한. 지표를 요청할 때 계산하므로 기간이 길수록 조회가 느리다. */
const SOP_STATISTICS_MAX_RANGE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 두 날짜로 고른 기간은 날 수로 잰다. 길이로 재면 서머타임이 바뀌는 90일이 한 시간 길어서 막힌다. */
function exceedsMaxRange(range: StatisticsDateRange): boolean {
  if (range.dayCount !== null) {
    return range.dayCount > SOP_STATISTICS_MAX_RANGE_DAYS;
  }
  return (
    range.endDate.getTime() - range.startDate.getTime() >
    SOP_STATISTICS_MAX_RANGE_DAYS * DAY_MS
  );
}

/**
 * 통계 화면의 SOP 탭. 리포트 명령 `report:sop-metrics` 와 같은 계산을 쓰고 값을 다시 가공하지 않는다.
 * 근거: NERV `CLE-OBS-STATS` 「SOP 탭」 · 「API」.
 */
@Injectable()
export class SopStatisticsService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly dateRangeResolver: StatisticsDateRangeResolver,
  ) {}

  async getReport(
    workspaceId: string,
    query: QuerySopStatisticsDto,
  ): Promise<SopMetricsReport> {
    const range = await this.dateRangeResolver.resolve(workspaceId, query);
    // 프리셋은 모두 90일 안이다. `90d` 는 달력 날짜로 빼므로 서머타임이 있는 시간대에서는 90 × 24시간과 다를 수 있어 보지 않는다.
    if (query.period === 'custom' && exceedsMaxRange(range)) {
      throwInvalidReferences([
        {
          field: 'startDate',
          message: 'SOP statistics range must be at most 90 days',
        },
      ]);
    }
    return buildSopMetricsReport(this.dataSource, {
      workspaceId,
      from: range.startDate,
      // 리포트 계산은 끝 시각을 뺀다. 날짜만 오면 다음 날 0시라 종료일 당일이 모두 들어간다.
      to: range.endDate,
      bookId: query.procedureBookId ?? null,
    });
  }
}
