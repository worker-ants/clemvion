/// <reference lib="esnext.temporal" />
import { Injectable } from '@nestjs/common';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { PRODUCT_DEFAULT_TIMEZONE } from '../../common/utils/timezone';
import { WorkspacesService } from '../workspaces/workspaces.service';
import type { QueryStatisticsDto } from './dto/query-statistics.dto';

type DateRangeQuery = Pick<
  QueryStatisticsDto,
  'period' | 'startDate' | 'endDate'
>;

/** 기간 필터가 고른 구간. 근거: NERV `CLE-OBS-STATS` 「기간 해석」. */
export interface StatisticsDateRange {
  startDate: Date;
  /**
   * 구간의 끝. 요청의 `endDate` 와 뜻이 다를 수 있다. 날짜만 오면 종료일 다음 날 0시라 넣지 않는다.
   * 실행 통계의 조건은 {@link endCondition} 으로 만든다. SOP 지표는 언제나 끝을 뺀다.
   */
  endDate: Date;
  /** `endDate` 시각을 구간에 넣는지 */
  endInclusive: boolean;
  /** 하루를 나누는 시간대 */
  timezone: string;
  /** 시작일과 종료일을 모두 날짜로 고른 `custom` 의 날 수. 두 날을 넣어 센다. 그 밖에는 `null` */
  dayCount: number | null;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const PRESET_DAYS: Record<string, number> = {
  '1d': 1,
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

/** 날짜만 온 값. 시각까지 온 값은 `null` */
function plainDate(value: string | undefined): Temporal.PlainDate | null {
  return value && DATE_ONLY.test(value) ? Temporal.PlainDate.from(value) : null;
}

/** 그날의 첫 시각. 서머타임으로 0시가 없거나 두 번 오는 날도 맞게 고른다. */
function startOfDay(date: Temporal.PlainDate, timezone: string): Date {
  return new Date(date.toZonedDateTime(timezone).epochMilliseconds);
}

/**
 * 기간 필터를 시작 · 끝 시각으로 바꾼다. 실행 탭과 SOP 탭이 함께 쓴다.
 *
 * 날짜만 오면 `timezone` 의 하루로 읽고, 시각까지 오면 그 시각을 그대로 쓴다.
 * `custom` 에 `endDate` 가 없으면 지금까지다. `startDate` 가 없는 `custom` 은 7일로 읽는다.
 */
export function resolveStatisticsDateRange(
  query: DateRangeQuery,
  timezone: string,
  now: Date = new Date(),
): StatisticsDateRange {
  const endDay = plainDate(query.endDate);
  const endDate = endDay
    ? startOfDay(endDay.add({ days: 1 }), timezone)
    : query.endDate
      ? new Date(query.endDate)
      : now;
  const end = { endDate, endInclusive: endDay === null, timezone };

  if (query.period === 'custom' && query.startDate) {
    const startDay = plainDate(query.startDate);
    return {
      ...end,
      startDate: startDay
        ? startOfDay(startDay, timezone)
        : new Date(query.startDate),
      dayCount: startDay && endDay ? startDay.until(endDay).days + 1 : null,
    };
  }

  const startDate = new Date(endDate);
  startDate.setDate(
    startDate.getDate() - (PRESET_DAYS[query.period ?? '7d'] ?? 7),
  );
  return { ...end, startDate, dayCount: null };
}

/** SOP 탭과 보강함의 사용자 지정 기간 상한. 요청할 때 이벤트를 읽어 계산하므로 기간이 길수록 조회가 느리다. */
const SOP_MAX_RANGE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 두 날짜로 고른 기간은 날 수로 잰다. 길이로 재면 서머타임이 바뀌는 90일이 한 시간 길어서 막힌다. */
export function exceedsMaxRange(range: StatisticsDateRange): boolean {
  if (range.dayCount !== null) {
    return range.dayCount > SOP_MAX_RANGE_DAYS;
  }
  return (
    range.endDate.getTime() - range.startDate.getTime() >
    SOP_MAX_RANGE_DAYS * DAY_MS
  );
}

/** 구간의 끝 조건. 값은 `:endDate` 로 넘긴다. */
export function endCondition(
  column: string,
  { endInclusive }: Pick<StatisticsDateRange, 'endInclusive'>,
): string {
  return `${column} ${endInclusive ? '<=' : '<'} :endDate`;
}

/** 시각을 `:timezone` 의 날짜로 바꾸는 식. 값은 {@link sqlTimezone} 으로 바꿔 넘긴다. */
export function localDateSql(column: string): string {
  return `TO_CHAR(${column} AT TIME ZONE CAST(:timezone AS text), 'YYYY-MM-DD')`;
}

/**
 * PostgreSQL 에 넘길 시간대. 워크스페이스 설정은 `+09:00` 같은 오프셋도 받는데
 * PostgreSQL 은 이름이 아닌 값을 POSIX 표기로 읽어 부호가 반대다.
 */
export function sqlTimezone(timezone: string): string {
  const offset = /^([+-])(\d{2}):?(\d{2})?$/.exec(timezone);
  if (!offset) return timezone;
  const [, sign, hours, minutes = '00'] = offset;
  return `${sign === '+' ? '-' : '+'}${hours}:${minutes}`;
}

/** `column` 에 구간의 시작 · 끝 조건을 값과 함께 더한다. */
export function andWhereInRange<Entity extends ObjectLiteral>(
  qb: SelectQueryBuilder<Entity>,
  column: string,
  range: StatisticsDateRange,
): void {
  qb.andWhere(`${column} >= :startDate`, {
    startDate: range.startDate,
  }).andWhere(endCondition(column, range), { endDate: range.endDate });
}

/**
 * `column` 을 구간 시간대의 날짜로 묶고 `:timezone` 값을 넣는다. SELECT 에는 {@link localDateSql} 을 쓴다.
 * 앞선 GROUP BY 를 덮으므로 `addGroupBy` 보다 먼저 부른다.
 */
export function groupByLocalDate<Entity extends ObjectLiteral>(
  qb: SelectQueryBuilder<Entity>,
  column: string,
  { timezone }: Pick<StatisticsDateRange, 'timezone'>,
): void {
  qb.groupBy(localDateSql(column)).setParameter(
    'timezone',
    sqlTimezone(timezone),
  );
}

/** 워크스페이스 시간대로 기간 필터를 읽는다. */
@Injectable()
export class StatisticsDateRangeResolver {
  constructor(private readonly workspacesService: WorkspacesService) {}

  async resolve(
    workspaceId: string,
    query: DateRangeQuery,
  ): Promise<StatisticsDateRange> {
    const timezone =
      (await this.workspacesService.getWorkspaceTimezone(workspaceId)) ??
      PRODUCT_DEFAULT_TIMEZONE;
    return resolveStatisticsDateRange(query, timezone);
  }
}
