import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { WorkspaceRoleRejection } from '../../../common/constants/workspace-roles';
import { ErrorCode } from '../../../nodes/core/error-codes';
import type { SopApprovalStatus } from '../runner/sop-runner.types';

// 고객 요청 승인 API 가 던지는 예외 팩토리. 근거: NERV `CLE-SOP-APPROVAL-DATA` 「API」.

/** 이미 결정 · 만료 · 종료됐거나 시한이 지났거나 실행이 끝난 요청을 결정하려 할 때의 409 코드 */
export const SOP_APPROVAL_NOT_PENDING = 'SOP_APPROVAL_NOT_PENDING';

/** 404 `RESOURCE_NOT_FOUND`. 다른 워크스페이스나 다른 절차집의 요청도 없는 것으로 본다. */
export const sopApprovalRequestNotFound = (): NotFoundException =>
  new NotFoundException({
    code: 'RESOURCE_NOT_FOUND',
    message: 'Approval request not found',
  });

/** `status` 는 저장된 상태다. 시한이 지났거나 실행이 끝났어도 정리 작업이 돌기 전이면 `pending` 이다. */
export const sopApprovalNotPending = (
  status: SopApprovalStatus,
): ConflictException =>
  new ConflictException({
    code: SOP_APPROVAL_NOT_PENDING,
    message: 'The approval request can no longer be decided',
    details: { status },
  });

export const sopApprovalForbidden = (
  rejection: WorkspaceRoleRejection,
): ForbiddenException => new ForbiddenException({ ...rejection });

/** 400 `VALIDATION_ERROR`. 고객 안내는 거절할 때만 받는다. */
export function customerMessageWithApprove(): BadRequestException {
  const message = 'customerMessage is only allowed when decision is reject';
  return new BadRequestException({
    code: ErrorCode.VALIDATION_ERROR,
    message,
    details: [
      { field: 'customerMessage', message, code: ErrorCode.INVALID_FIELD },
    ],
  });
}
