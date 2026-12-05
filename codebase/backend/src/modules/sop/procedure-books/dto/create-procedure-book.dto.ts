import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

// 근거: NERV `CLE-SOP-BOOK-UI` 「요청」, `CLE-SOP-BOOK` REQ-SOPBOOK-001.
/**
 * 절차집 만들기 요청.
 *
 * `templateKey` 도 없으면 빈 정의로 만든다. YAML 파일(`files`)로 만드는 길은 가져오기와 함께 연다.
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
}
