import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Min } from 'class-validator';

// 근거: NERV `CLE-SOP-BOOK-UI` 「요청」, `CLE-SOP-BOOK` 「되돌리기」.
/** 옛 승인 버전을 초안으로 불러오는 요청. */
export class RestoreProcedureBookVersionDto {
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
