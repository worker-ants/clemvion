import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsNotEmpty,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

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
 * `files` 속성에 거는 검증 묶음. 배열이고 하나 이상이며 항목마다 `ProcedureBookFileDto` 다.
 * 만들기와 가져오기가 같은 모양을 받는다.
 */
export function ProcedureBookFiles(): PropertyDecorator {
  return (target: object, propertyKey: string | symbol): void => {
    IsArray()(target, propertyKey);
    ArrayMinSize(1)(target, propertyKey);
    ValidateNested({ each: true })(target, propertyKey);
    Type(() => ProcedureBookFileDto)(target, propertyKey);
  };
}
