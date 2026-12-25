import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { QueryStatisticsDto } from '../../../statistics/dto/query-statistics.dto';
import {
  SOP_INBOX_STATUS_FILTERS,
  type SopInboxStatusFilter,
} from '../sop-inbox.types';

// 근거: NERV `CLE-SOP-INBOX` 「요청」. 기간 규칙은 `CLE-OBS-STATS` 「SOP 탭」과 같다.
/** 보강함 조회 조건. 기간은 통계의 SOP 탭과 같은 규칙으로 읽는다. */
export class QuerySopInboxDto extends OmitType(QueryStatisticsDto, [
  'workflowId',
] as const) {
  @ApiPropertyOptional({
    description:
      '상태. open 은 새 항목과 검토 중인 항목이다. 비우면 open 이다.',
    enum: SOP_INBOX_STATUS_FILTERS,
    default: 'open',
  })
  @IsOptional()
  @IsIn(SOP_INBOX_STATUS_FILTERS)
  status?: SopInboxStatusFilter;
}
