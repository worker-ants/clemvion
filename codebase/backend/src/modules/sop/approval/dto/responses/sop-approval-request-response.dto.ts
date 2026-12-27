import { ApiProperty } from '@nestjs/swagger';
import { SOP_VALUE_SOURCES } from '../../../eval/sop-golden-expect';
import { ProcedureBookUserRefDto } from '../../../procedure-books/dto/responses/procedure-book-response.dto';
import {
  SOP_APPROVAL_CLOSE_REASONS,
  SOP_APPROVAL_RESULTS,
  SOP_APPROVAL_STATUSES,
  SOP_APPROVER_ROLES,
  type SopActionCheck,
  type SopApprovalActionCopy,
  type SopApprovalActionParam,
  type SopApprovalCloseReason,
  type SopApprovalResult,
  type SopApprovalStatus,
  type SopApproverRole,
  type SopValueSource,
} from '../../../runner/sop-runner.types';

// 근거: NERV `CLE-SOP-APPROVAL-DATA` 「API」. 값이 없는 필드는 빼지 않고 null 로 싣는다.

const EFFECTS = [
  'read',
  'create',
  'update',
  'delete',
] as const satisfies readonly SopApprovalActionCopy['effect'][];

const CHECK_KINDS = [
  'semantic',
  'intent',
] as const satisfies readonly SopActionCheck['kind'][];

const CHECK_VERDICTS = [
  'true',
  'false',
  'undecidable',
] as const satisfies readonly SopActionCheck['verdict'][];

/** 글, 수, 참거짓, 목록, 객체가 모두 올 수 있는 값 */
const ANY_VALUE = {
  oneOf: [
    { type: 'string' },
    { type: 'number' },
    { type: 'boolean' },
    { type: 'array', items: {} },
    { type: 'object', additionalProperties: true },
  ],
  nullable: true,
};

/** 승인할 action 의 입력값 하나 */
export class SopApprovalRequestParamDto implements SopApprovalActionParam {
  @ApiProperty({ description: '입력값 이름', example: 'reason' })
  name: string;

  @ApiProperty({ description: '표시 이름', example: '취소 사유' })
  label: string;

  @ApiProperty({
    ...ANY_VALUE,
    description:
      '고객이 확정한 값. 입력값 이름이나 표시 이름이 비밀번호 · user_password 처럼 자격 증명을 뜻하거나 값이 자격 증명 모양이면 *** 로 가린다',
  })
  value: unknown;

  @ApiProperty({
    enum: SOP_VALUE_SOURCES,
    description: '값을 어디에서 받았는가',
  })
  source: SopValueSource;

  @ApiProperty({ description: '고객 화면에는 보이지 않는 값인가' })
  internal: boolean;
}

/** 의미 검증이나 의도 부합 검증의 결과 하나 */
export class SopApprovalRequestCheckDto implements SopActionCheck {
  @ApiProperty({
    enum: CHECK_KINDS,
    description: 'semantic 은 의미 검증, intent 는 의도 부합 검증',
  })
  kind: SopActionCheck['kind'];

  @ApiProperty({ description: '검증한 대상', example: 'reason' })
  target: string;

  @ApiProperty({
    enum: CHECK_VERDICTS,
    description: '검증 결과. undecidable 은 판단하지 못했다는 뜻',
  })
  verdict: SopActionCheck['verdict'];

  @ApiProperty({ description: '그렇게 본 까닭' })
  reason: string;
}

/** 고객이 확정한 action 의 사본 */
export class SopApprovalRequestActionDto implements SopApprovalActionCopy {
  @ApiProperty({ description: '절차 ID', example: 'cancel_order' })
  procedureId: string;

  @ApiProperty({ description: '절차 이름', example: '주문 취소' })
  procedureLabel: string;

  @ApiProperty({
    description: '도구 계약 ID',
    example: 'cancel_order_api',
  })
  toolContractId: string;

  @ApiProperty({ description: '도구 이름', example: '주문 취소 접수' })
  toolLabel: string;

  @ApiProperty({ enum: EFFECTS, description: '도구가 하는 일의 종류' })
  effect: SopApprovalActionCopy['effect'];

  @ApiProperty({
    type: String,
    nullable: true,
    description: '부르는 외부 API 이름',
    example: 'cafe24 order_cancel',
  })
  api: string | null;

  @ApiProperty({
    type: () => [SopApprovalRequestParamDto],
    description: '고객이 확정한 입력값',
  })
  params: SopApprovalRequestParamDto[];

  @ApiProperty({
    type: () => [SopApprovalRequestCheckDto],
    description: '고객이 확정하기 전에 한 검증의 결과',
  })
  checks: SopApprovalRequestCheckDto[];
}

/** 고객 요청 승인 하나 */
export class SopApprovalRequestDto {
  @ApiProperty({ format: 'uuid', description: '승인 요청 UUID' })
  id: string;

  @ApiProperty({
    enum: SOP_APPROVAL_STATUSES,
    description: '승인 요청의 상태',
  })
  status: SopApprovalStatus;

  @ApiProperty({
    enum: SOP_APPROVAL_CLOSE_REASONS,
    nullable: true,
    description: 'closed 인 까닭. 다른 상태면 null',
  })
  closeReason: SopApprovalCloseReason | null;

  @ApiProperty({
    enum: SOP_APPROVER_ROLES,
    description: '결정할 수 있는 가장 낮은 역할',
  })
  approverRole: SopApproverRole;

  @ApiProperty({ description: '고객이 확정한 시각' })
  createdAt: Date;

  @ApiProperty({ description: '결정할 수 있는 시한' })
  expiresAt: Date;

  @ApiProperty({
    type: () => ProcedureBookUserRefDto,
    nullable: true,
    description: '결정한 사람. 결정하지 않았으면 null',
  })
  decidedBy: ProcedureBookUserRefDto | null;

  @ApiProperty({ type: Date, nullable: true, description: '결정한 시각' })
  decidedAt: Date | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '담당자끼리 보는 메모',
  })
  memo: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '거절할 때 고객에게 그대로 전한 글',
  })
  customerMessage: string | null;

  @ApiProperty({
    enum: SOP_APPROVAL_RESULTS,
    nullable: true,
    description: '승인한 action 의 처리 결과. 아직 정해지지 않았으면 null',
  })
  result: SopApprovalResult | null;

  @ApiProperty({
    type: Date,
    nullable: true,
    description: '결정이나 만료를 대화에 반영한 시각',
  })
  appliedAt: Date | null;

  @ApiProperty({
    description: '시험 실행의 요청인가. 승인해도 외부 서비스를 바꾸지 않는다',
  })
  dryRun: boolean;

  @ApiProperty({
    type: () => SopApprovalRequestActionDto,
    description: '고객이 확정한 action',
  })
  action: SopApprovalRequestActionDto;

  @ApiProperty({ format: 'uuid', description: '워크플로우 UUID' })
  workflowId: string;

  @ApiProperty({ format: 'uuid', description: '실행 UUID' })
  executionId: string;
}
