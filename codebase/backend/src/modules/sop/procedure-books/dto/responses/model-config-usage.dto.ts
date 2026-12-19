import { ApiProperty } from '@nestjs/swagger';

/** 최신 승인 버전이 이 모델 설정으로 임베딩한 절차집 하나. */
export class ModelConfigUsageDto {
  @ApiProperty({ format: 'uuid' })
  procedureBookId: string;

  @ApiProperty({ example: '환불 · 교환 절차' })
  procedureBookName: string;

  @ApiProperty({
    example: 3,
    minimum: 1,
    description:
      '이 설정을 쓰는 절차집 승인 버전 번호. 그 절차집의 최신 승인 버전이다',
  })
  version: number;
}

// 근거: NERV `CLE-AI-MODELS` 「API」.
/** 모델 설정의 사용처 조회 응답. 고정 목록이라 `items` 하나에 싣는다. */
export class ModelConfigUsageListDto {
  @ApiProperty({ type: () => [ModelConfigUsageDto] })
  items: ModelConfigUsageDto[];
}
