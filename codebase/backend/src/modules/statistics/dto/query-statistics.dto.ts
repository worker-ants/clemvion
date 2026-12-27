import { IsOptional, IsIn, IsUUID } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsCalendarDateString } from './is-calendar-date-string.validator';

export class QueryStatisticsDto {
  /** 조회 기간 구분 (1d | 7d | 30d | 90d | custom). custom 선택 시 startDate/endDate 사용 */
  @ApiPropertyOptional({
    description:
      '조회 기간 구분. 1d/7d/30d/90d 는 현재 시각 기준 상대 구간, custom 은 startDate~endDate 구간 사용',
    enum: ['1d', '7d', '30d', '90d', 'custom'],
    default: '7d',
    example: '7d',
  })
  @IsOptional()
  @IsIn(['1d', '7d', '30d', '90d', 'custom'])
  period?: string = '7d';

  /** 특정 워크플로우로 필터링할 UUID (미지정 시 전체 대상) */
  @ApiPropertyOptional({
    description:
      '특정 워크플로우로 필터링할 UUID. 빈 문자열은 null 로 변환되어 전체 집계됨',
    format: 'uuid',
    example: 'b2f7c1d4-6e8a-4a7f-9b3c-1234567890ab',
    nullable: true,
  })
  @IsOptional()
  @IsUUID()
  @Transform(({ value }: { value: unknown }) => (value === '' ? null : value))
  workflowId?: string | null;

  /** custom 기간 시작일 (날짜 또는 ISO 8601 시각) */
  @ApiPropertyOptional({
    description:
      'custom 기간 시작일. period=custom 일 때만 사용. 날짜(YYYY-MM-DD)만 보내면 워크스페이스 시간대의 그날 0시부터, 시각까지 보내면(시간대를 붙인 ISO 8601) 그 시각부터 집계합니다. 달력에 없는 날짜는 400 입니다',
    example: '2026-03-01',
  })
  @IsOptional()
  @IsCalendarDateString()
  startDate?: string;

  /** custom 기간 종료일 (날짜 또는 ISO 8601 시각) */
  @ApiPropertyOptional({
    description:
      'custom 기간 종료일. 날짜(YYYY-MM-DD)만 보내면 워크스페이스 시간대의 그날이 끝날 때까지 집계합니다. 시각까지 보내면(시간대를 붙인 ISO 8601) 실행 통계는 그 시각을 넣고 SOP 지표와 보강함은 뺍니다. 미지정 시 현재 시각을 사용. 달력에 없는 날짜는 400 입니다',
    example: '2026-04-14',
  })
  @IsOptional()
  @IsCalendarDateString()
  endDate?: string;
}
