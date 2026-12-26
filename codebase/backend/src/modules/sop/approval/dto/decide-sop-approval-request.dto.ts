import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { PostgresVarchar } from '../../../../common/utils/postgres-text';

/** 메모와 고객 안내에 각각 적용하는 상한 */
export const SOP_APPROVAL_TEXT_MAX = 500;

export const SOP_APPROVAL_DECIDE_ACTIONS = ['approve', 'reject'] as const;
export type SopApprovalDecideAction =
  (typeof SOP_APPROVAL_DECIDE_ACTIONS)[number];

// 근거: NERV `CLE-SOP-APPROVAL-DATA` 「API」. 글은 다듬지 않는다. 고객 안내는 적은 그대로 고객에게 간다.
/** 고객 요청 승인의 결정 */
export class DecideSopApprovalRequestDto {
  @ApiProperty({
    enum: SOP_APPROVAL_DECIDE_ACTIONS,
    description: '승인할지 거절할지',
  })
  @IsIn(SOP_APPROVAL_DECIDE_ACTIONS)
  decision: SopApprovalDecideAction;

  @ApiPropertyOptional({
    description: '담당자끼리 보는 메모. 고객에게 보내지 않는다.',
    example: '입고된 상품을 확인함',
  })
  @IsOptional()
  @IsString()
  @PostgresVarchar(SOP_APPROVAL_TEXT_MAX)
  memo?: string;

  @ApiPropertyOptional({
    description:
      '거절할 때 고객에게 그대로 전할 글. approve 에 붙이면 400 이다.',
    example: '이미 배송이 시작된 주문은 취소할 수 없어요.',
  })
  @IsOptional()
  @IsString()
  @PostgresVarchar(SOP_APPROVAL_TEXT_MAX)
  customerMessage?: string;
}
