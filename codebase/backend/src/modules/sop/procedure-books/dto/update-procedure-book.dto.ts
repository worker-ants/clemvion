import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDefined,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { IsOptionalNonNull } from '../../../../common/utils/optional-non-null';

// 근거: NERV `CLE-SOP-BOOK-UI` 「요청」, `CLE-SOP-BOOK` 「초안」.
/**
 * 절차집 수정 · 초안 저장 요청. 준 필드만 바꾼다.
 *
 * - `definition` 을 주면 초안 전체를 바꾸고 revision 을 1 올린다. 이때 `expectedRevision` 이 필요하다.
 * - 이름 · 설명만 바꾸면 초안이 그대로라 revision 도 그대로다.
 */
export class UpdateProcedureBookDto {
  @ApiPropertyOptional({ example: 'CS 절차', minLength: 1, maxLength: 100 })
  @IsOptionalNonNull()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: '설명. null 이면 지운다',
  })
  @IsOptional()
  @IsString()
  description?: string | null;

  // 정의 형식: NERV `CLE-SOP-BOOK-SCHEMA`.
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: '초안 정의 전체(정규형)',
  })
  @IsOptionalNonNull()
  @IsObject()
  definition?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      '화면이 읽은 초안 revision. `definition` 을 주면 필요하다. 지금 값과 다르면 409 `PROCEDURE_BOOK_REVISION_CONFLICT`',
    minimum: 1,
    example: 7,
  })
  // 키를 생략하면 건너뛰되 `definition` 이 있으면 반드시 검사한다. null 은 늘 거부한다.
  @ValidateIf(
    (dto: UpdateProcedureBookDto, value: unknown) =>
      value !== undefined || dto.definition !== undefined,
  )
  @IsDefined({
    message: 'expectedRevision is required when definition is given',
  })
  @IsInt()
  @Min(1)
  expectedRevision?: number;
}
