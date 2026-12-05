import {
  BadRequestException,
  Injectable,
  type PipeTransform,
} from '@nestjs/common';

/** `procedure_book_version.version` 은 integer 열이다. 이보다 큰 번호는 있을 수 없다. */
export const PROCEDURE_BOOK_VERSION_MAX = 2_147_483_647;

/** 내보낼 대상. 승인 버전 번호이거나 초안이다. */
export type ProcedureBookExportTarget = number | 'draft';

/**
 * 경로 `:version` 과 내보내기 `version` 쿼리의 버전 번호를 읽는다. 1 이상의 정수를 앞의 0 없이 적은 문자열만 받는다.
 * 근거: NERV `CLE-SOP-BOOK-UI` 「API」(`:version` 은 1 이상의 정수다).
 *
 * @returns 받지 못하면 `undefined`
 */
export function parseProcedureBookVersion(raw: unknown): number | undefined {
  if (typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw)) return undefined;
  const version = Number(raw);
  return version <= PROCEDURE_BOOK_VERSION_MAX ? version : undefined;
}

/** 내보내기 `version` 쿼리가 틀렸을 때의 400 메시지. DTO 검증이 쓴다. */
export const PROCEDURE_BOOK_EXPORT_VERSION_MESSAGE =
  'version must be a positive integer or "draft"';

/** 내보내기 `version` 쿼리를 읽는다. 버전 번호이거나 `draft` 다. 받지 못하면 `undefined` 다. */
export function parseProcedureBookExportTarget(
  raw: unknown,
): ProcedureBookExportTarget | undefined {
  return raw === 'draft' ? 'draft' : parseProcedureBookVersion(raw);
}

/** 경로 `:version` 을 숫자로 바꾼다. 1 이상의 정수가 아니면 400 `VALIDATION_ERROR` 다. */
@Injectable()
export class ParseProcedureBookVersionPipe implements PipeTransform<
  string,
  number
> {
  transform(value: string): number {
    const version = parseProcedureBookVersion(value);
    if (version === undefined) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: `version must be a positive integer up to ${PROCEDURE_BOOK_VERSION_MAX}`,
      });
    }
    return version;
  }
}
