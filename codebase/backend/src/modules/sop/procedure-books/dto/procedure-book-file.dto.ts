import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNotEmpty,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { PROCEDURE_BOOK_IMPORT_MAX_FILES } from '../procedure-book-import-limits';

// 근거: NERV `CLE-SOP-BOOK-UI` 「요청」, `CLE-SOP-BOOK-SCHEMA` 「가져오기」.
/** 가져올 YAML 파일 하나. 구조 에러의 위치를 알릴 때 `name` 을 파일 이름으로 쓴다. */
export class ProcedureBookFileDto {
  @ApiProperty({ example: 'book.yaml', minLength: 1, maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  @ApiProperty({
    description: 'YAML 문자열',
    example: 'formatVersion: 1\nprocedures: []\n',
  })
  @IsString()
  content: string;
}

/**
 * `files` 속성에 거는 검증 묶음. 배열이고 1개부터 `PROCEDURE_BOOK_IMPORT_MAX_FILES` 개까지이며 항목마다
 * `ProcedureBookFileDto` 다.
 * 만들기와 가져오기가 같은 모양을 받는다.
 *
 * 개수가 틀려도 class-validator 는 항목을 모두 검사한다. 작은 파일 2만 개면 그 검사에 수십 ms 가 들어서
 * 상한 바로 뒤의 항목까지만 남기고 검사한다. 남긴 개수가 상한보다 하나 많으므로 요청은 그대로 400 이다.
 */
export function ProcedureBookFiles(): PropertyDecorator {
  return (target: object, propertyKey: string | symbol): void => {
    IsArray()(target, propertyKey);
    ArrayMinSize(1)(target, propertyKey);
    ArrayMaxSize(PROCEDURE_BOOK_IMPORT_MAX_FILES)(target, propertyKey);
    ValidateNested({ each: true })(target, propertyKey);
    Type(() => ProcedureBookFileDto)(target, propertyKey);
    Transform(({ value }: { value: unknown }) =>
      Array.isArray(value)
        ? value.slice(0, PROCEDURE_BOOK_IMPORT_MAX_FILES + 1)
        : value,
    )(target, propertyKey);
  };
}
