import { ApiProperty } from '@nestjs/swagger';
import { ProcedureBookUserRefDto } from '../../../procedure-books/dto/responses/procedure-book-response.dto';
import {
  SOP_INBOX_CHANGE_SKIP_REASONS,
  SOP_INBOX_EMBED_STATES,
  SOP_INBOX_FAILURE_REASONS,
  SOP_INBOX_KINDS,
  SOP_INBOX_OUTCOME_REASONS,
  SOP_INBOX_OUTCOMES,
  SOP_INBOX_RESULTS,
  SOP_INBOX_SIMILARITY_STATES,
  SOP_INBOX_STATUSES,
  SOP_INBOX_TEXT_STATES,
  type SopInboxChangeSkipReason,
  type SopInboxEmbedState,
  type SopInboxFailureReason,
  type SopInboxKind,
  type SopInboxOutcome,
  type SopInboxResult,
  type SopInboxSimilarityState,
  type SopInboxSkipReason,
  type SopInboxStatus,
  type SopInboxTextState,
} from '../../sop-inbox.types';

// 근거: NERV `CLE-SOP-INBOX` 「응답」. 값이 없는 필드는 빼지 않고 null 로 싣는다.

/** 개념이나 절차 하나. 최신 승인 버전에 없으면 `label` 에 ID 를 싣는다. */
export class SopInboxTargetRefDto {
  @ApiProperty({ example: 'refund' })
  id: string;

  @ApiProperty({ example: '환불' })
  label: string;
}

/** 마지막으로 판정한 다시 분류 결과 */
export class SopInboxResultDto {
  @ApiProperty({ enum: SOP_INBOX_RESULTS })
  outcome: SopInboxResult;

  @ApiProperty({ description: '판정에 쓴 승인 버전', minimum: 1, example: 4 })
  version: number;

  @ApiProperty({
    type: () => SopInboxTargetRefDto,
    nullable: true,
    description: '찾은 개념',
  })
  concept: SopInboxTargetRefDto | null;

  @ApiProperty({
    type: () => SopInboxTargetRefDto,
    nullable: true,
    description: '찾은 절차',
  })
  procedure: SopInboxTargetRefDto | null;

  @ApiProperty({ format: 'date-time' })
  at: string;
}

/** 항목 하나. 절차집으로 처리하지 못한 고객 메시지다. */
export class SopInboxItemDto {
  @ApiProperty({ type: 'integer', minimum: 1, example: 1042 })
  id: number;

  @ApiProperty({ enum: SOP_INBOX_STATUSES })
  status: SopInboxStatus;

  @ApiProperty({ type: String, nullable: true, example: '광고 문의' })
  dismissReason: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '고객이 보낸 글. 자격 증명은 가린다. 남아 있지 않으면 null',
  })
  text: string | null;

  @ApiProperty({
    enum: SOP_INBOX_TEXT_STATES,
    description:
      '원문 상태. cut 은 저장 상한에서 뒷부분이 잘린 글이고 missing 은 원문이 남아 있지 않다.',
  })
  textState: SopInboxTextState;

  @ApiProperty({ format: 'date-time', description: '메시지를 처리한 시각' })
  at: string;

  @ApiProperty({
    description: '그때 쓴 승인 버전',
    minimum: 1,
    example: 3,
  })
  bookVersion: number;

  @ApiProperty({ format: 'uuid' })
  workflowId: string;

  @ApiProperty({ format: 'uuid' })
  executionId: string;

  @ApiProperty({ format: 'uuid', description: '대화(SOP 세션) ID' })
  sessionId: string;

  @ApiProperty({ minimum: 1, example: 2 })
  turnIndex: number;

  @ApiProperty({
    type: () => ProcedureBookUserRefDto,
    nullable: true,
    description: '상태를 바꾼 사람',
  })
  changedBy: ProcedureBookUserRefDto | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  changedAt: string | null;

  @ApiProperty({
    type: () => SopInboxResultDto,
    nullable: true,
    description:
      '마지막으로 판정한 다시 분류 결과. 판정한 적이 없으면 null. 뒤에 다시 분류가 실패해도 그대로다.',
  })
  result: SopInboxResultDto | null;

  @ApiProperty({
    enum: SOP_INBOX_FAILURE_REASONS,
    nullable: true,
    description:
      '마지막 다시 분류가 실패한 이유. 실패하지 않았거나 다시 분류하지 않았으면 null',
  })
  lastFailureReason: SopInboxFailureReason | null;
}

/** 종류와 기준 개념이 같고 글이 같거나 비슷한 항목의 모음 */
export class SopInboxGroupDto {
  @ApiProperty({
    enum: SOP_INBOX_KINDS,
    description:
      'concept 은 맞는 개념이 없던 항목, procedure 는 개념은 정했지만 맞는 절차가 없던 항목',
  })
  kind: SopInboxKind;

  @ApiProperty({
    type: () => SopInboxTargetRefDto,
    nullable: true,
    description:
      '기준 개념. 개념 공백이거나 기준 개념을 읽지 못한 절차 공백이면 null',
  })
  concept: SopInboxTargetRefDto | null;

  @ApiProperty({
    type: () => [SopInboxItemDto],
    description: '최신 항목부터',
  })
  items: SopInboxItemDto[];
}

/** 비슷한 글을 묶을 수 있는 상태인지 */
export class SopInboxSimilarityDto {
  @ApiProperty({
    enum: SOP_INBOX_SIMILARITY_STATES,
    description:
      'pending 은 임베딩이 없는 항목이 있고 unavailable 은 승인 버전의 임베딩 설정을 쓸 수 없다.',
  })
  state: SopInboxSimilarityState;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    minimum: 0,
    description:
      '원문이 있는 항목 가운데 임베딩이 없는 항목 수. unavailable 이면 null',
  })
  missing: number | null;
}

/** 보강함 조회 결과 */
export class SopInboxDto {
  @ApiProperty({
    type: 'integer',
    nullable: true,
    minimum: 1,
    description: '최신 승인 버전. 승인 버전이 없으면 null',
  })
  latestVersion: number | null;

  @ApiProperty({
    description: '조건에 맞는 항목이 300건을 넘어 최신 것만 실었는지',
  })
  limited: boolean;

  @ApiProperty({ type: () => SopInboxSimilarityDto })
  similarity: SopInboxSimilarityDto;

  @ApiProperty({
    type: () => [SopInboxGroupDto],
    description: '열린 항목이 많은 묶음부터. 같으면 최신 항목이 있는 묶음부터',
  })
  groups: SopInboxGroupDto[];
}

/** 상태를 바꾸지 않고 건너뛴 항목 */
export class SopInboxChangeSkipDto {
  @ApiProperty({ type: 'integer', minimum: 1, example: 1042 })
  id: number;

  @ApiProperty({
    enum: SOP_INBOX_CHANGE_SKIP_REASONS,
    description:
      'not_found 는 이 절차집에 그 항목이 없고 status_changed 는 저장된 상태가 from 과 다르다.',
  })
  reason: SopInboxChangeSkipReason;
}

/** 상태 변경 결과 */
export class SopInboxChangeResultDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'integer' },
    description: '바꾼 항목 ID',
  })
  changed: number[];

  @ApiProperty({ type: () => [SopInboxChangeSkipDto] })
  skipped: SopInboxChangeSkipDto[];
}

/** 임베딩 계산 결과 */
export class SopInboxEmbedResultDto {
  @ApiProperty({
    enum: SOP_INBOX_EMBED_STATES,
    description:
      'unavailable 은 승인 버전의 임베딩 설정을 쓸 수 없고 failed 는 모델 호출이 실패했다.',
  })
  state: SopInboxEmbedState;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    description:
      '임베딩을 저장한 항목 수. failed 여도 앞서 저장한 수를 싣는다.',
  })
  embedded: number;
}

/** 항목 하나의 다시 분류 결과 */
export class SopInboxReclassifiedItemDto {
  @ApiProperty({ type: 'integer', minimum: 1, example: 1042 })
  id: number;

  @ApiProperty({
    enum: SOP_INBOX_OUTCOMES,
    description:
      'failed 는 이유만 저장하고 앞서 판정한 결과를 그대로 둔다. skipped 는 처리하지 않았고 저장하지 않는다.',
  })
  outcome: SopInboxOutcome;

  @ApiProperty({
    enum: SOP_INBOX_OUTCOME_REASONS,
    nullable: true,
    description: 'outcome 이 failed 나 skipped 일 때의 이유',
  })
  reason: SopInboxFailureReason | SopInboxSkipReason | null;

  @ApiProperty({
    enum: SOP_INBOX_STATUSES,
    nullable: true,
    description: '처리한 뒤의 상태. 항목을 찾지 못했으면 null',
  })
  status: SopInboxStatus | null;

  @ApiProperty({ type: () => SopInboxTargetRefDto, nullable: true })
  concept: SopInboxTargetRefDto | null;

  @ApiProperty({ type: () => SopInboxTargetRefDto, nullable: true })
  procedure: SopInboxTargetRefDto | null;
}

/** 다시 분류 결과. 요청한 순서로 싣는다. */
export class SopInboxReclassifyResultDto {
  @ApiProperty({
    type: 'integer',
    nullable: true,
    minimum: 1,
    description: '판정에 쓴 승인 버전. 승인 버전이 없으면 null',
  })
  version: number | null;

  @ApiProperty({ type: () => [SopInboxReclassifiedItemDto] })
  items: SopInboxReclassifiedItemDto[];
}
