import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { QueryStatisticsDto } from './query-statistics.dto';

const EXPORT_FORMATS = ['json', 'csv'] as const;

/** 통계 내보내기 조회 조건. 기간 필터에 파일 형식을 더한다. */
export class ExportStatisticsQueryDto extends QueryStatisticsDto {
  /** 파일 형식 (json | csv) */
  @ApiPropertyOptional({
    description:
      '파일 형식. json 은 요약 · 시계열 · 오류 · 상위 워크플로우를 모두 담고 csv 는 일자별 실행 집계만 담습니다. csv 의 date 는 워크스페이스 시간대의 날짜입니다',
    enum: EXPORT_FORMATS,
    default: 'json',
    example: 'csv',
  })
  @IsOptional()
  @IsIn(EXPORT_FORMATS)
  format?: (typeof EXPORT_FORMATS)[number] = 'json';
}
