import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ErrorCode } from '../../../nodes/core/error-codes';

// 작성 실행 API 가 던지는 예외 팩토리. 근거: NERV `CLE-SOP-AUTHOR` 「에러」. 원문의 글은 어디에도 싣지 않는다.

/** 이 절차집에 끝나지 않은 작성 실행이 있을 때의 409 코드 */
export const SOP_AUTHORING_RUN_IN_PROGRESS = 'SOP_AUTHORING_RUN_IN_PROGRESS';

/** 읽은 글이 없을 때의 422 코드. 스캔한 PDF 도 여기에 든다. */
export const SOP_AUTHORING_SOURCE_EMPTY = 'SOP_AUTHORING_SOURCE_EMPTY';

/** 글자 수나 PDF 쪽수가 상한을 넘을 때의 422 코드 */
export const SOP_AUTHORING_SOURCE_TOO_LONG = 'SOP_AUTHORING_SOURCE_TOO_LONG';

/** 파일을 읽지 못했을 때의 422 코드 */
export const SOP_AUTHORING_FILE_UNREADABLE = 'SOP_AUTHORING_FILE_UNREADABLE';

export type SopAuthoringUnreadableReason =
  'corrupt' | 'password' | 'encoding' | 'timeout' | 'memory';

export const authoringRunNotFound = (): NotFoundException =>
  new NotFoundException({
    code: 'RESOURCE_NOT_FOUND',
    message: 'Authoring run not found',
  });

export const authoringRunInProgress = (runId: string): ConflictException =>
  new ConflictException({
    code: SOP_AUTHORING_RUN_IN_PROGRESS,
    message:
      'Another authoring run is still in progress for this procedure book',
    details: { runId },
  });

/** 400 `VALIDATION_ERROR`. 글과 파일이 둘 다 있거나 둘 다 없다. */
export function authoringSourceNotSingle(): BadRequestException {
  const message = 'Send either text or a file, not both and not neither';
  return new BadRequestException({
    code: ErrorCode.VALIDATION_ERROR,
    message,
    details: [{ field: 'text', message, code: ErrorCode.INVALID_FIELD }],
  });
}

export const authoringFileTypeInvalid = (): BadRequestException =>
  new BadRequestException({
    code: 'INVALID_FILE_TYPE',
    message: 'Unsupported file type. Allowed: md, txt, pdf',
  });

export const authoringSourceEmpty = (): UnprocessableEntityException =>
  new UnprocessableEntityException({
    code: SOP_AUTHORING_SOURCE_EMPTY,
    message: 'The document has no readable text',
  });

export const authoringSourceTooLong = (
  unit: 'chars' | 'pages',
  limit: number,
): UnprocessableEntityException =>
  new UnprocessableEntityException({
    code: SOP_AUTHORING_SOURCE_TOO_LONG,
    message: `The document is too long. The limit is ${limit} ${
      unit === 'chars' ? 'characters' : 'pages'
    }.`,
    details: { unit, limit },
  });

export const authoringFileUnreadable = (
  reason: SopAuthoringUnreadableReason,
): UnprocessableEntityException =>
  new UnprocessableEntityException({
    code: SOP_AUTHORING_FILE_UNREADABLE,
    message: 'The file could not be read',
    details: { reason },
  });

/** 503 `SERVICE_UNAVAILABLE`. 만든 행은 지웠으므로 같은 요청을 다시 보낼 수 있다. */
export const authoringRunQueueUnavailable = (): HttpException =>
  new ServiceUnavailableException({
    code: 'SERVICE_UNAVAILABLE',
    message: 'The authoring run could not be queued. Try again.',
  });

/** 503 `SERVICE_UNAVAILABLE`. 서버가 내려가는 중이라 PDF 를 읽지 못했다. */
export const authoringPdfInterrupted = (): HttpException =>
  new ServiceUnavailableException({
    code: 'SERVICE_UNAVAILABLE',
    message: 'The server stopped while reading the PDF file. Try again.',
  });

/** 503 `SERVICE_UNAVAILABLE`. 글로 바꾸기를 기다리는 PDF 가 많다. */
export const authoringPdfBusy = (): HttpException =>
  new ServiceUnavailableException({
    code: 'SERVICE_UNAVAILABLE',
    message: 'Too many PDF files are being read. Try again.',
  });
