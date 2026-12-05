import { ApiProperty } from '@nestjs/swagger';
import {
  IsString,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
  Validate,
} from 'class-validator';
import {
  PROCEDURE_BOOK_EXPORT_VERSION_MESSAGE,
  parseProcedureBookExportTarget,
} from '../procedure-book-version-param';

@ValidatorConstraint({ name: 'procedureBookExportVersion', async: false })
class ProcedureBookExportVersionConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return parseProcedureBookExportTarget(value) !== undefined;
  }

  defaultMessage(): string {
    return PROCEDURE_BOOK_EXPORT_VERSION_MESSAGE;
  }
}

// 근거: NERV `CLE-SOP-BOOK-UI` 「API」 · 「가져오기와 내보내기」.
/** 절차집 내보내기 쿼리. */
export class ExportProcedureBookQueryDto {
  @ApiProperty({
    description: '내보낼 승인 버전 번호. 초안이면 draft',
    example: 'draft',
    pattern: '^(draft|[1-9][0-9]*)$',
  })
  @IsString()
  @Validate(ProcedureBookExportVersionConstraint)
  version: string;
}
