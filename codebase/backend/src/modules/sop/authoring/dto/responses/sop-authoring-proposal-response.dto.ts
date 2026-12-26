import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  SOP_AUTHORING_ITEM_KINDS,
  SOP_AUTHORING_PROBLEM_CODES,
  type SopAuthoringItemKind,
  type SopAuthoringProblemCode,
} from '../../sop-authoring.types';

// 근거: NERV `CLE-SOP-AUTHOR-PROPOSAL` 「제안의 모양」. 값이 없는 필드는 빼지 않고 null 로 싣는다. `params.numbers` 만
// `SOP_AUTHORING_NUMBER_NOT_IN_EVIDENCE` 일 때 붙는 값이라 다른 코드에서는 뺀다.

/** 고를 수 없는 이유의 값 */
export class SopAuthoringProblemParamsDto {
  @ApiPropertyOptional({
    type: [String],
    description: '근거 문장에 없는 수',
    example: ['14'],
  })
  numbers?: string[];
}

/** 항목을 고를 수 없는 이유 */
export class SopAuthoringProblemDto {
  @ApiProperty({ enum: SOP_AUTHORING_PROBLEM_CODES })
  code: SopAuthoringProblemCode;

  @ApiProperty({ type: () => SopAuthoringProblemParamsDto })
  params: SopAuthoringProblemParamsDto;
}

/** 원문에서 잘라 낸 근거 문장 */
export class SopAuthoringEvidenceDto {
  @ApiProperty({ example: '환불은 배송 완료 뒤 7일 안에 접수한다.' })
  text: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '문장이 있는 절의 제목',
    example: '환불',
  })
  section: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'PDF 의 쪽 번호. PDF 가 아니면 null',
    example: 3,
  })
  page: number | null;
}

/** 제안 항목 하나 */
export class SopAuthoringItemDto {
  @ApiProperty({
    description: '작성 실행 안에서 항목을 가리키는 값',
    example: 'procedure-1',
  })
  key: string;

  @ApiProperty({ enum: SOP_AUTHORING_ITEM_KINDS })
  kind: SopAuthoringItemKind;

  // 형태는 정해져 있지만 기준이 둘이 되지 않게 연다. 절차 · 인스턴스 · 안내 문서의 형태는 NERV `CLE-SOP-BOOK-SCHEMA` 가 정한다.
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      '절차집 정의 형식의 절차 · 인스턴스 · 안내 문서. 다른 제안 항목을 가리키는 칸은 비어 있다',
  })
  definition: Record<string, unknown>;

  @ApiProperty({
    type: [String],
    description: '절차가 처리할 제안 개념의 key',
  })
  conceptKeys: string[];

  @ApiProperty({
    type: [String],
    description: '절차에 넣을 제안 안내 문서의 key',
  })
  guideKeys: string[];

  @ApiProperty({
    type: [String],
    description: '절차가 처리할, 저장된 초안의 개념 ID',
  })
  existingConceptIds: string[];

  @ApiProperty({ type: () => [SopAuthoringEvidenceDto] })
  evidence: SopAuthoringEvidenceDto[];

  @ApiProperty({
    description: '원문에서 찾지 못해 버린 인용문의 수',
    minimum: 0,
    example: 0,
  })
  droppedQuoteCount: number;

  @ApiProperty({
    description: '안내 문서에서 길이 때문에 뺀 문장이 있는가',
  })
  truncated: boolean;

  @ApiProperty({
    type: () => [SopAuthoringProblemDto],
    description: '비어 있어야 고를 수 있다',
  })
  problems: SopAuthoringProblemDto[];
}

/** 절차집에 맞는 계약이 없는 도구 */
export class SopAuthoringNeededToolDto {
  @ApiProperty({ example: '환불 접수' })
  name: string;

  @ApiProperty({ example: '주문의 환불을 접수한다' })
  purpose: string;

  @ApiProperty({
    type: [String],
    description: '이 도구가 필요한 절차의 key',
  })
  itemKeys: string[];
}

/** 읽지 못한 부분의 자리 */
export class SopAuthoringUnreadPartDto {
  @ApiProperty({ type: String, nullable: true, description: '절 제목' })
  section: string | null;

  @ApiProperty({ type: Number, nullable: true, description: 'PDF 의 쪽 번호' })
  page: number | null;
}

/** 문서에서 만든 제안 */
export class SopAuthoringProposalDto {
  @ApiProperty({
    type: () => [SopAuthoringItemDto],
    description: '절차 · 개념 · 안내 문서 순서로 싣는다',
  })
  items: SopAuthoringItemDto[];

  @ApiProperty({ type: () => [SopAuthoringNeededToolDto] })
  neededTools: SopAuthoringNeededToolDto[];

  @ApiProperty({
    description: '상한을 넘어 뺀 항목의 수',
    minimum: 0,
    example: 0,
  })
  droppedItemCount: number;

  @ApiProperty({ type: () => [SopAuthoringUnreadPartDto] })
  unreadParts: SopAuthoringUnreadPartDto[];
}
