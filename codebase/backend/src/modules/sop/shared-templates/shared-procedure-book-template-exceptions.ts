import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  PROCEDURE_BOOK_SHARED_TEMPLATE_DEFINITION_INVALID,
  PROCEDURE_BOOK_SHARED_TEMPLATE_REVIEW_REQUIRED,
  PROCEDURE_BOOK_SHARED_TEMPLATE_SOURCE_NOT_APPROVED,
  PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_LIMIT_EXCEEDED,
  PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_NOT_ALLOWED,
  PROCEDURE_BOOK_SHARED_TEMPLATE_VERSION_CONFLICT,
} from '../book/procedure-book-errors';
import { SHARED_TEMPLATE_TARGET_LIMIT } from './shared-procedure-book-template-limits';

// 공유 템플릿 API 가 던지는 예외 팩토리. 근거: NERV `CLE-SOP-TEMPLATE` 「API」.

/**
 * 404 `RESOURCE_NOT_FOUND`. 없는 템플릿과 지금 워크스페이스가 쓸 수 없는 템플릿을 가르지 않는다.
 * 근거: NERV `CLE-SOP-TEMPLATE` REQ-SOPTEMPLATE-010.
 */
export function sharedTemplateNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'RESOURCE_NOT_FOUND',
    message: 'Shared procedure book template not found',
  });
}

/** 422. 확인했다는 표시가 없다. */
export function sharedTemplateReviewRequired(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: PROCEDURE_BOOK_SHARED_TEMPLATE_REVIEW_REQUIRED,
    message: 'Review the procedure book before publishing it as a template',
  });
}

/** 409. 승인 버전이 없는 절차집이다. */
export function sharedTemplateSourceNotApproved(): ConflictException {
  return new ConflictException({
    code: PROCEDURE_BOOK_SHARED_TEMPLATE_SOURCE_NOT_APPROVED,
    message: 'The procedure book has no approved version to publish',
  });
}

/** 409. 두 값은 요청이 준 값이 아니라 지금 값이다. 게시한 템플릿이 없으면 `publishVersion` 이 `null` 이다. */
export function sharedTemplateVersionConflict(current: {
  approvedVersion: number;
  publishVersion: number | null;
}): ConflictException {
  return new ConflictException({
    code: PROCEDURE_BOOK_SHARED_TEMPLATE_VERSION_CONFLICT,
    message:
      'The procedure book was approved or published by another request. Reload and try again.',
    details: {
      approvedVersion: current.approvedVersion,
      publishVersion: current.publishVersion,
    },
  });
}

/** 422. 바꾼 뒤의 공유 대상이 상한을 넘는다. */
export function sharedTemplateTargetLimitExceeded(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_LIMIT_EXCEEDED,
    message: `A template can be shared with up to ${SHARED_TEMPLATE_TARGET_LIMIT} workspaces`,
    details: { limit: SHARED_TEMPLATE_TARGET_LIMIT },
  });
}

/** 422. 없는 워크스페이스와 권한이 없는 워크스페이스를 가르지 않는다. */
export function sharedTemplateTargetNotAllowed(
  workspaceIds: readonly string[],
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_NOT_ALLOWED,
    message: 'The template cannot be shared with some of the workspaces',
    details: { workspaceIds: [...workspaceIds] },
  });
}

/** 422. 어긋난 자리는 응답에 싣지 않는다. 만드는 사람은 그 정의를 볼 수도 고칠 수도 없다. */
export function sharedTemplateDefinitionInvalid(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: PROCEDURE_BOOK_SHARED_TEMPLATE_DEFINITION_INVALID,
    message:
      'The shared template uses a format this server cannot read. It must be published again.',
  });
}
