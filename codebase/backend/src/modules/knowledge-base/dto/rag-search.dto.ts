import {
  IsArray,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RagSearchDto {
  /** 검색 쿼리 문자열 */
  @ApiProperty({
    description: '검색 쿼리 문자열. 임베딩 후 벡터 유사도로 검색합니다.',
    example: '환불 정책 알려줘',
  })
  @IsString()
  @IsNotEmpty()
  query: string;

  /** 검색 대상 지식 베이스 ID 목록 */
  @ApiProperty({
    description: '검색 대상 지식 베이스 UUID 목록',
    type: [String],
    format: 'uuid',
    example: ['3fa85f64-5717-4562-b3fc-2c963f66afa6'],
  })
  @IsArray()
  @IsUUID('4', { each: true })
  knowledgeBaseIds: string[];

  /** 반환할 최대 유사 청크 개수 (inject-cap 상한) */
  @ApiPropertyOptional({
    description:
      '반환할 최대 유사 청크 개수(inject-cap 상한). 미지정 시 고정 default 가 아니라 token-budget + inject-cap 동적 점수 컷이 최종 주입 수를 결정한다.',
    minimum: 1,
    maximum: 50,
    example: 5,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  topK?: number;

  /** 점수 하한 (0~1). 리랭킹 여부에 따라 대는 점수가 다르다. */
  @ApiPropertyOptional({
    description:
      '점수 하한(기본 0.7). 리랭킹하지 않으면 유사도에 적용합니다. 리랭킹하면 저장소에 정한 하한이 없을 때만 리랭킹 점수에 적용하고 리랭킹에 실패하면 적용하지 않습니다.',
    minimum: 0,
    maximum: 1,
    example: 0.7,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  threshold?: number;
}
