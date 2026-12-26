import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Validate,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { IsOptionalNonNull } from '../../../../common/utils/optional-non-null';
import { PROCEDURE_BOOK_IMPORT_MAX_FILES } from '../procedure-book-import-limits';
import {
  ProcedureBookFileDto,
  ProcedureBookFiles,
} from './procedure-book-file.dto';

/** `files` 에 거는 검사. `templateKey` 와 함께 주면 실패한다. */
@ValidatorConstraint({ name: 'filesWithoutTemplateKey', async: false })
class FilesWithoutTemplateKeyConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    return (args.object as CreateProcedureBookDto).templateKey === undefined;
  }

  defaultMessage(): string {
    return 'templateKey and files cannot be given together';
  }
}

/** `sharedTemplateId` 에 거는 검사. 초안을 채우는 다른 방법과 함께 주면 실패한다. */
@ValidatorConstraint({ name: 'sharedTemplateIdAlone', async: false })
class SharedTemplateIdAloneConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const dto = args.object as CreateProcedureBookDto;
    return dto.templateKey === undefined && dto.files === undefined;
  }

  defaultMessage(): string {
    return 'sharedTemplateId cannot be given together with templateKey or files';
  }
}

// 근거: NERV `CLE-SOP-BOOK-UI` 「요청」, `CLE-SOP-BOOK` REQ-SOPBOOK-001, `CLE-SOP-TEMPLATE` 「API」.
/**
 * 절차집 만들기 요청.
 *
 * `templateKey` · `files` · `sharedTemplateId` 는 하나만 줄 수 있다. 모두 없으면 빈 정의로 만든다.
 */
export class CreateProcedureBookDto {
  @ApiProperty({ example: 'CS 절차', minLength: 1, maxLength: 100 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '주문 · 배송 문의 처리',
  })
  @IsOptional()
  @IsString()
  description?: string | null;

  @ApiPropertyOptional({
    description: '템플릿 키. 이 키의 템플릿으로 초안을 채운다',
    example: 'cafe24-cs-standard',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  templateKey?: string;

  @ApiPropertyOptional({
    type: () => [ProcedureBookFileDto],
    minItems: 1,
    maxItems: PROCEDURE_BOOK_IMPORT_MAX_FILES,
    description:
      'YAML 파일들. 가져오기와 같은 규칙으로 읽어 초안을 채운다. templateKey 와 함께 줄 수 없다',
  })
  @IsOptionalNonNull()
  @Validate(FilesWithoutTemplateKeyConstraint)
  @ProcedureBookFiles()
  files?: ProcedureBookFileDto[];

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      '공유 템플릿 UUID. 지금 게시 버전의 정의로 초안을 채운다. templateKey 나 files 와 함께 줄 수 없다',
  })
  @IsOptionalNonNull()
  @Validate(SharedTemplateIdAloneConstraint)
  @IsUUID()
  sharedTemplateId?: string;
}
