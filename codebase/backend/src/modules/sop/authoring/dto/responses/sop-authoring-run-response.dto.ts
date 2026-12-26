import { ApiProperty } from '@nestjs/swagger';
import {
  SOP_AUTHORING_FAILURE_REASONS,
  SOP_AUTHORING_PHASES,
  SOP_AUTHORING_RUN_STATUSES,
  SOP_AUTHORING_SOURCE_KINDS,
  type SopAuthoringFailureReason,
  type SopAuthoringPhase,
  type SopAuthoringRunStatus,
  type SopAuthoringSourceKind,
} from '../../sop-authoring.types';
import { SopAuthoringProposalDto } from './sop-authoring-proposal-response.dto';

// 근거: NERV `CLE-SOP-AUTHOR` 「API」. 값이 없는 필드는 빼지 않고 null 로 싣는다.

/** 목록의 작성 실행 */
export class SopAuthoringRunSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ enum: SOP_AUTHORING_RUN_STATUSES })
  status: SopAuthoringRunStatus;

  @ApiProperty({
    enum: SOP_AUTHORING_FAILURE_REASONS,
    nullable: true,
    description: 'failed 로 끝난 이유',
  })
  failureReason: SopAuthoringFailureReason | null;

  @ApiProperty({ enum: SOP_AUTHORING_SOURCE_KINDS })
  sourceKind: SopAuthoringSourceKind;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '올린 파일의 이름. 붙여 넣은 글이면 null',
    example: '환불 규정.pdf',
  })
  sourceName: string | null;

  @ApiProperty({ description: '문서의 글자 수', minimum: 1, example: 4210 })
  sourceChars: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: '제안 항목의 수. 제안이 없으면 null',
    example: 12,
  })
  itemCount: number | null;

  @ApiProperty({ format: 'date-time', description: '요청한 시각' })
  createdAt: string;

  @ApiProperty({ format: 'date-time', type: String, nullable: true })
  finishedAt: string | null;
}

/** 남아 있는 작성 실행 */
export class SopAuthoringRunListDto {
  @ApiProperty({
    type: () => [SopAuthoringRunSummaryDto],
    description: '새것부터 싣는다',
  })
  items: SopAuthoringRunSummaryDto[];
}

/** 작성 실행 */
export class SopAuthoringRunDto extends SopAuthoringRunSummaryDto {
  @ApiProperty({
    description: '취소를 요청했는가. 워커가 읽으면 cancelled 로 끝난다',
  })
  cancelRequested: boolean;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: '제안을 만들 때 읽은 초안의 revision',
    example: 7,
  })
  draftRevision: number | null;

  @ApiProperty({
    enum: SOP_AUTHORING_PHASES,
    nullable: true,
    description:
      '지금 단계. 후보 뽑기, 칸 채우기, 조립 순서다. 시작하기 전이면 null',
  })
  phase: SopAuthoringPhase | null;

  @ApiProperty({
    description: '지금 단계에서 마친 수',
    minimum: 0,
    example: 3,
  })
  phaseDone: number;

  @ApiProperty({
    description: '지금 단계의 전체 수',
    minimum: 0,
    example: 5,
  })
  phaseTotal: number;

  @ApiProperty({ format: 'uuid', description: '쓴 채팅 모델 설정' })
  modelConfigId: string;

  @ApiProperty({ example: 'gpt-5-mini' })
  model: string;

  @ApiProperty({
    description: '지금까지 쓴 입력 토큰',
    minimum: 0,
    example: 18240,
  })
  inputTokens: number;

  @ApiProperty({
    description: '지금까지 쓴 출력 토큰',
    minimum: 0,
    example: 960,
  })
  outputTokens: number;

  @ApiProperty({ format: 'date-time', type: String, nullable: true })
  startedAt: string | null;

  @ApiProperty({
    type: () => SopAuthoringProposalDto,
    nullable: true,
    description: 'completed 일 때만 값이 있다',
  })
  proposal: SopAuthoringProposalDto | null;
}
