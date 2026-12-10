import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsObject } from 'class-validator';
import { IsOptionalNonNull } from '../../../../common/utils/optional-non-null';

// 근거: NERV `CLE-SOP-BOOK-UI` 「요청」, `CLE-SOP-BOOK-CHECK` 「언제 도는가」.
/** 승인 검증만 돌리는 요청. 아무것도 저장하지 않는다. */
export class CheckProcedureBookDto {
  // 정의 형식: NERV `CLE-SOP-BOOK-SCHEMA`.
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      '검증할 정의(정규형). 없으면 지금 저장된 초안을 검증한다. 구조가 틀리면 400 `PROCEDURE_BOOK_DEFINITION_INVALID`',
  })
  @IsOptionalNonNull()
  @IsObject()
  definition?: Record<string, unknown>;
}
