import { ConflictException, NotFoundException } from '@nestjs/common';
import { PROCEDURE_BOOK_REVISION_CONFLICT } from '../book';

// 절차집 API 가 던지는 예외 팩토리. 응답을 만드는 순수 함수 모음(presenter)과 나눠 둔다.

/** 404 `RESOURCE_NOT_FOUND`. 다른 워크스페이스의 절차집도 없는 것으로 본다. 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-004. */
export function procedureBookNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'RESOURCE_NOT_FOUND',
    message: 'Procedure book not found',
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
