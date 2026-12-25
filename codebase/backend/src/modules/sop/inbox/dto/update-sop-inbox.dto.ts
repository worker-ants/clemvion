import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  SOP_INBOX_DISMISS_REASON_MAX,
  SOP_INBOX_EDITABLE_STATUSES,
  SOP_INBOX_LIST_LIMIT,
  SOP_INBOX_STATUSES,
  type SopInboxEditableStatus,
  type SopInboxStatus,
} from '../sop-inbox.types';

/** 상태를 바꿀 항목 하나 */
export class SopInboxStatusChangeItemDto {
  @ApiProperty({
    description: '항목 ID',
    type: 'integer',
    minimum: 1,
    example: 1042,
  })
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  id: number;

  @ApiProperty({
    description:
      '화면에 보인 상태. 저장된 상태가 이 값과 다르면 바꾸지 않고 건너뛴다.',
    enum: SOP_INBOX_STATUSES,
  })
  @IsIn(SOP_INBOX_STATUSES)
  from: SopInboxStatus;
}

// 근거: NERV `CLE-SOP-INBOX` 「요청」 · 「상태 전이」(REQ-SOPINBOX-005 · 006).
/** 보강함 항목의 상태 변경. 해결(`resolved`)은 다시 분류만 정하므로 받지 않는다. */
export class UpdateSopInboxDto {
  @ApiProperty({
    description: '바꿀 항목. 같은 항목을 두 번 싣지 않는다.',
    type: () => [SopInboxStatusChangeItemDto],
    minItems: 1,
    maxItems: SOP_INBOX_LIST_LIMIT,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SOP_INBOX_LIST_LIMIT)
  @ArrayUnique((item: SopInboxStatusChangeItemDto) => item?.id)
  @ValidateNested({ each: true })
  @Type(() => SopInboxStatusChangeItemDto)
  items: SopInboxStatusChangeItemDto[];

  @ApiProperty({
    description: '바꿀 상태',
    enum: SOP_INBOX_EDITABLE_STATUSES,
  })
  @IsIn(SOP_INBOX_EDITABLE_STATUSES)
  status: SopInboxEditableStatus;

  @ApiPropertyOptional({
    description:
      '제외 사유. status 가 dismissed 면 필요하고 다른 상태면 쓰지 않는다. 앞뒤 공백은 지운다.',
    minLength: 1,
    maxLength: SOP_INBOX_DISMISS_REASON_MAX,
    example: '광고 문의',
  })
  @ValidateIf(
    (dto: UpdateSopInboxDto) =>
      dto.status === 'dismissed' || dto.dismissReason !== undefined,
  )
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(SOP_INBOX_DISMISS_REASON_MAX)
  dismissReason?: string;
}
