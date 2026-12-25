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
  exceedsMaxRange,
  StatisticsDateRangeResolver,
} from './statistics-date-range';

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
