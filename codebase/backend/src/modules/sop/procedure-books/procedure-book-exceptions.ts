import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  PROCEDURE_BOOK_CHECK_FAILED,
  PROCEDURE_BOOK_DEFINITION_INVALID,
  PROCEDURE_BOOK_EMBEDDING_FAILED,
  PROCEDURE_BOOK_IMPORT_TIMEOUT,
  PROCEDURE_BOOK_REVISION_CONFLICT,
  type ProcedureBookCheckResult,
  type ProcedureBookDefinitionErrorItem,
} from '../book';

// 절차집 API 가 던지는 예외 팩토리. 응답을 만드는 순수 함수 모음(presenter)과 나눠 둔다.

/**
 * 없는 절차집의 404 문구. 노드 저장 검사 400 의 `details[].message`(`PROCEDURE_BOOK_REF_INVALID_MESSAGE`)도 이 값을 쓴다.
 */
export const PROCEDURE_BOOK_NOT_FOUND_MESSAGE = 'Procedure book not found';

/** 404 `RESOURCE_NOT_FOUND`. 다른 워크스페이스의 절차집도 없는 것으로 본다. 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-004. */
export function procedureBookNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'RESOURCE_NOT_FOUND',
    message: PROCEDURE_BOOK_NOT_FOUND_MESSAGE,
  });
}

/** 404 `RESOURCE_NOT_FOUND`. 그 번호의 승인 버전이 없다. */
export function procedureBookVersionNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'RESOURCE_NOT_FOUND',
    message: 'Procedure book version not found',
  });
}

/** 409 `PROCEDURE_BOOK_REVISION_CONFLICT`. 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-005. */
export function revisionConflict(currentRevision: number): ConflictException {
  return new ConflictException({
    code: PROCEDURE_BOOK_REVISION_CONFLICT,
    message:
      'The procedure book draft was changed by another request. Reload and try again.',
    details: { currentRevision },
  });
}

/** 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 와 틀린 위치 목록(`details.errors`). 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-007. */
export function definitionInvalid(
  errors: ProcedureBookDefinitionErrorItem[],
): BadRequestException {
  return new BadRequestException({
    code: PROCEDURE_BOOK_DEFINITION_INVALID,
    message: 'Procedure book definition is invalid',
    details: { errors },
  });
}

/** 422 `PROCEDURE_BOOK_CHECK_FAILED` 와 검증 결과(`details.check`). 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-013. */
export function checkFailed(
  check: ProcedureBookCheckResult,
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: PROCEDURE_BOOK_CHECK_FAILED,
    message: 'The procedure book draft has check errors',
    details: { check },
  });
}

/**
 * 502 `PROCEDURE_BOOK_EMBEDDING_FAILED`. 제공자의 오류 문구는 싣지 않는다. 같은 요청을 다시 보낼 수 있다.
 * 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-037, `CLE-SOP-BOOK-UI` 「에러」.
 */
export function embeddingFailed(): BadGatewayException {
  return new BadGatewayException({
    code: PROCEDURE_BOOK_EMBEDDING_FAILED,
    message: 'Embedding the procedure book failed. Try again.',
  });
}

/** 422 `PROCEDURE_BOOK_IMPORT_TIMEOUT`. YAML 처리가 시간 상한을 넘었다. 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-048. */
export function importTimeout(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: PROCEDURE_BOOK_IMPORT_TIMEOUT,
    message: 'Processing the YAML files took too long and was stopped',
  });
}

/**
 * 503 `SERVICE_UNAVAILABLE`. 기다리는 가져오기가 한도만큼 있어 받지 않았다. 같은 요청을 다시 보낼 수 있다.
 * 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-049.
 */
export function importQueueFull(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'SERVICE_UNAVAILABLE',
    message: 'Too many procedure book imports are waiting. Try again.',
  });
}
