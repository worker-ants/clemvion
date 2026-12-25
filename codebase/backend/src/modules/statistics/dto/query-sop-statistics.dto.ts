import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsUUID } from 'class-validator';
import { QueryStatisticsDto } from './query-statistics.dto';

// 근거: NERV `CLE-OBS-STATS` 「API」. 지표를 워크플로우로 나누는 정의가 없어 `workflowId` 를 받지 않는다.
/** SOP 제품 지표 조회 조건. `workflowId` 를 보내면 모르는 필드로 거부한다. */
export class QuerySopStatisticsDto extends OmitType(QueryStatisticsDto, [
  'workflowId',
] as const) {
  /** 특정 절차집으로 좁힐 UUID (미지정 시 워크스페이스의 모든 절차집) */
  @ApiPropertyOptional({
    description:
      '특정 절차집으로 좁힐 UUID. 빈 문자열은 null 로 변환되어 모든 절차집을 집계합니다. 없는 절차집이나 다른 워크스페이스의 절차집이면 에러가 아니라 대화 0건인 리포트를 반환합니다.',
    format: 'uuid',
    example: 'b2f7c1d4-6e8a-4a7f-9b3c-1234567890ab',
    nullable: true,
  })
  @IsOptional()
  @IsUUID()
  @Transform(({ value }: { value: unknown }) => (value === '' ? null : value))
  procedureBookId?: string | null;
}
