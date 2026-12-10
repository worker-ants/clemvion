import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsString, MaxLength, Min } from 'class-validator';
import { IsOptionalNonNull } from '../../../../common/utils/optional-non-null';

// 근거: NERV `CLE-SOP-BOOK-UI` 「요청」, `CLE-SOP-BOOK` 「승인」 · 「`procedure_book_version`」.
/** 지금 저장된 초안을 승인하는 요청. */
export class ApproveProcedureBookDto {
  @ApiProperty({
    description:
      '화면이 읽은 초안 revision. 지금 값과 다르면 409 `PROCEDURE_BOOK_REVISION_CONFLICT`',
    minimum: 1,
    example: 7,
  })
  @IsInt()
  @Min(1)
  expectedRevision: number;

  @ApiPropertyOptional({
    description: '승인 메모. 500자 이하',
    maxLength: 500,
    example: '반품 기한을 7일로 바꿈',
  })
  @IsOptionalNonNull()
  @IsString()
  @MaxLength(500)
  note?: string;
}
