import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  Max,
  Min,
} from 'class-validator';
import {
  SOP_INBOX_EMBED_LIMIT,
  SOP_INBOX_RECLASSIFY_LIMIT,
} from '../sop-inbox.types';

function InboxItemIds(description: string, max: number): PropertyDecorator {
  return applyDecorators(
    ApiProperty({
      description,
      type: 'array',
      items: { type: 'integer', minimum: 1 },
      minItems: 1,
      maxItems: max,
      uniqueItems: true,
      example: [1042],
    }),
    IsArray(),
    ArrayMinSize(1),
    ArrayMaxSize(max),
    ArrayUnique(),
    IsInt({ each: true }),
    Min(1, { each: true }),
    Max(Number.MAX_SAFE_INTEGER, { each: true }),
  );
}

// 근거: NERV `CLE-SOP-INBOX` 「임베딩」.
/** 임베딩을 계산할 항목 */
export class EmbedSopInboxDto {
  @InboxItemIds(
    '항목 ID. 이 절차집에 없거나 원문이 없는 항목은 세지 않는다.',
    SOP_INBOX_EMBED_LIMIT,
  )
  ids: number[];
}

// 근거: NERV `CLE-SOP-INBOX` 「다시 분류」.
/** 다시 분류할 항목 */
export class ReclassifySopInboxDto {
  @InboxItemIds(
    '항목 ID. 이 절차집에 없는 항목은 건너뛴다.',
    SOP_INBOX_RECLASSIFY_LIMIT,
  )
  ids: number[];
}
