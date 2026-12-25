import type { QueryStatisticsDto } from './dto/query-statistics.dto';

/** 기간 필터가 고른 구간. 끝을 넣을지 뺄지는 집계마다 다르다(실행 통계는 넣고 SOP 지표는 뺀다). */
export interface StatisticsDateRange {
  startDate: Date;
  endDate: Date;
}

/**
 * 기간 필터를 시작 · 끝 시각으로 바꾼다. 실행 탭과 SOP 탭이 함께 쓴다.
 *
 * `custom` 은 `startDate` ~ `endDate` 이고 `endDate` 가 없으면 지금까지다. `startDate` 가 없는 `custom` 은 7일로 읽는다.
 */
export function resolveStatisticsDateRange(
  query: Pick<QueryStatisticsDto, 'period' | 'startDate' | 'endDate'>,
): StatisticsDateRange {
  const endDate = query.endDate ? new Date(query.endDate) : new Date();

  if (query.period === 'custom' && query.startDate) {
    return { startDate: new Date(query.startDate), endDate };
  }

  const startDate = new Date(endDate);
  switch (query.period) {
    case '1d':
      startDate.setDate(startDate.getDate() - 1);
      break;
    case '30d':
      startDate.setDate(startDate.getDate() - 30);
      break;
    case '90d':
      startDate.setDate(startDate.getDate() - 90);
      break;
    case '7d':
    default:
      startDate.setDate(startDate.getDate() - 7);
      break;
  }

  return { startDate, endDate };
}
