import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Allow,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { ChangeSharedTemplateTargetsDto } from '../../shared-templates/dto/change-shared-template-targets.dto';
import {
  SHARED_TEMPLATE_DESCRIPTION_MAX_LENGTH,
  SHARED_TEMPLATE_NAME_MAX_LENGTH,
} from '../../shared-templates/shared-procedure-book-template-limits';
import { PROCEDURE_BOOK_VERSION_MAX } from '../procedure-book-version-param';

// 근거: NERV `CLE-SOP-TEMPLATE` 「게시하기」 · 「API」.
/** 최신 승인 버전을 공유 템플릿으로 게시하는 요청. 공유 대상은 더할 것과 뺄 것만 보낸다. */
export class PublishProcedureBookDto extends ChangeSharedTemplateTargetsDto {
  @ApiProperty({
    description:
      '확인한 승인 버전의 번호. 최신 승인 버전이 아니면 409 `PROCEDURE_BOOK_SHARED_TEMPLATE_VERSION_CONFLICT`',
    minimum: 1,
    example: 3,
  })
  @IsInt()
  @Min(1)
  @Max(PROCEDURE_BOOK_VERSION_MAX)
  approvedVersion: number;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    description:
      '화면이 읽은 게시 버전. 처음 게시하면 null 이다. 지금 값과 다르면 409 `PROCEDURE_BOOK_SHARED_TEMPLATE_VERSION_CONFLICT`',
    minimum: 1,
    example: null,
  })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(PROCEDURE_BOOK_VERSION_MAX)
  expectedPublishVersion: number | null;

  @ApiProperty({
    description: '공유 대상에 보이는 이름',
    example: '본점 CS 절차',
    minLength: 1,
    maxLength: SHARED_TEMPLATE_NAME_MAX_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(SHARED_TEMPLATE_NAME_MAX_LENGTH)
  name: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      '공유 대상에 보이는 설명. 빼거나 null 이면 설명이 없다. 다시 게시할 때도 전에 있던 설명이 지워진다',
    maxLength: SHARED_TEMPLATE_DESCRIPTION_MAX_LENGTH,
    example: '교환 · 반품 문의 처리',
  })
  @IsOptional()
  @IsString()
  @MaxLength(SHARED_TEMPLATE_DESCRIPTION_MAX_LENGTH)
  description?: string | null;

  // 값의 형식은 검사하지 않는다. `true` 가 아니면 서비스가 400 이 아니라 422 로 거절한다.
  @ApiProperty({
    type: Boolean,
    description:
      '확인할 자리를 확인했다는 표시. true 가 아니면 422 `PROCEDURE_BOOK_SHARED_TEMPLATE_REVIEW_REQUIRED`',
    example: true,
  })
  @Allow()
  reviewed: unknown;
}
