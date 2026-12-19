import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Min } from 'class-validator';
import { PROCEDURE_BOOK_IMPORT_MAX_FILES } from '../procedure-book-import-limits';
import {
  ProcedureBookFileDto,
  ProcedureBookFiles,
} from './procedure-book-file.dto';

// 근거: NERV `CLE-SOP-BOOK-UI` 「요청」, `CLE-SOP-BOOK` 「초안」.
/**
 * 절차집 가져오기 요청. YAML 파일들을 합쳐 초안 전체를 바꾼다.
 *
 * clemvion 형식과 agent-demo 형식을 모두 받는다. `formatVersion` 이 없으면 agent-demo 형식으로 읽는다.
 */
export class ImportProcedureBookDto {
  @ApiProperty({
    type: () => [ProcedureBookFileDto],
    minItems: 1,
    maxItems: PROCEDURE_BOOK_IMPORT_MAX_FILES,
  })
  @ProcedureBookFiles()
  files: ProcedureBookFileDto[];

  @ApiProperty({
    description:
      '화면이 읽은 초안 revision. 지금 값과 다르면 409 `PROCEDURE_BOOK_REVISION_CONFLICT`',
    minimum: 1,
    example: 7,
  })
  @IsInt()
  @Min(1)
  expectedRevision: number;
}
