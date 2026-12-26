import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';
import {
  SOP_APPROVAL_STATUSES,
  type SopApprovalStatus,
} from '../../runner/sop-runner.types';

export const SOP_APPROVAL_STATUS_FILTERS = [
  ...SOP_APPROVAL_STATUSES,
  'all',
] as const;
export type SopApprovalStatusFilter = SopApprovalStatus | 'all';

// 근거: NERV `CLE-SOP-APPROVAL-DATA` 「API」. 순서는 상태가 정해서 정렬과 검색 조건을 받지 않는다.
/** 고객 요청 승인 목록의 조회 조건 */
export class QuerySopApprovalRequestDto extends OmitType(PaginationQueryDto, [
  'sort',
  'order',
  'search',
] as const) {
  @ApiPropertyOptional({
    description: '상태. 비우면 pending 이다.',
    enum: SOP_APPROVAL_STATUS_FILTERS,
    default: 'pending',
  })
  @IsOptional()
  @IsIn(SOP_APPROVAL_STATUS_FILTERS)
  status?: SopApprovalStatusFilter;

  @ApiPropertyOptional({
    description: '승인 요청 UUID. 주면 상태와 관계없이 그 요청만 돌려준다.',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  approvalRequestId?: string;
}
