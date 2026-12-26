import { ApiProperty } from '@nestjs/swagger';
import type { ReviewItem } from '../../../book/procedure-book-review-items';

const REVIEW_ITEM_KINDS = [
  'guide',
  'customer_message',
  'procedure',
  'condition',
  'ontology',
  'tool',
  'http',
  'email',
  'webhook',
  'mcp',
  'workflow',
  'shop',
] as const satisfies readonly ReviewItem['kind'][];

const REVIEW_ELEMENT_TYPES = [
  'procedure',
  'tool',
  'guide',
  'class',
  'instance',
  'relation',
] as const satisfies readonly ReviewItem['element']['type'][];

// 근거: NERV `CLE-SOP-TEMPLATE` 「확인할 자리」.
/** 글이 있는 요소. */
export class ProcedureBookReviewElementDto {
  /** 요소의 종류 */
  @ApiProperty({ enum: REVIEW_ELEMENT_TYPES, example: 'procedure' })
  type: ReviewItem['element']['type'];

  /** 정의에 적힌 요소의 ID */
  @ApiProperty({ example: 'cancel-order' })
  id: string;
}

/** 게시하기 전에 사람이 확인할 자리 하나. */
export class ProcedureBookReviewItemDto {
  /** 화면에서 묶어 보여 주는 갈래 */
  @ApiProperty({ enum: REVIEW_ITEM_KINDS, example: 'procedure' })
  kind: ReviewItem['kind'];

  /** 글이 있는 요소 */
  @ApiProperty({ type: () => ProcedureBookReviewElementDto })
  element: ProcedureBookReviewElementDto;

  @ApiProperty({
    example: 'needs.orderId.description',
    description:
      '요소 안의 자리. 다른 글이 없는 요소는 빈 문자열이고 value 는 요소의 ID 다',
  })
  path: string;

  /** 확인할 글 */
  @ApiProperty({ example: '주문 번호' })
  value: string;
}

/** 게시할 승인 버전과 확인할 자리. */
export class ProcedureBookPublishReviewDto {
  @ApiProperty({
    example: 3,
    minimum: 1,
    description: '최신 승인 버전의 번호. 게시 요청의 approvedVersion 에 싣는다',
  })
  approvedVersion: number;

  /** 게시하기 전에 사람이 확인할 자리 */
  @ApiProperty({
    type: () => [ProcedureBookReviewItemDto],
    description: '게시하기 전에 사람이 확인할 자리',
  })
  items: ProcedureBookReviewItemDto[];
}
