import { ApiProperty } from '@nestjs/swagger';

// 근거: NERV `CLE-SOP-TEMPLATE` 「API」.
/** 공유 템플릿 목록 항목. 정의는 싣지 않는다. */
export class SharedProcedureBookTemplateDto {
  /** 공유 템플릿 ID */
  @ApiProperty({ format: 'uuid' })
  id: string;

  /** 게시할 때 적은 이름 */
  @ApiProperty({ example: '본점 CS 절차' })
  name: string;

  /** 게시할 때 적은 설명 */
  @ApiProperty({ type: String, nullable: true, example: null })
  description: string | null;

  @ApiProperty({
    example: '본점',
    description: '게시한 워크스페이스의 이름',
  })
  publisherName: string;

  @ApiProperty({
    example: 2,
    minimum: 1,
    description:
      '게시할 때마다 1씩 오르는 번호. 절차집의 승인 버전 번호와 다르다',
  })
  publishVersion: number;

  @ApiProperty({ format: 'date-time', description: '마지막 게시 시각' })
  publishedAt: string;

  @ApiProperty({
    type: [String],
    example: ['cafe24'],
    description:
      '바인딩이 쓰는 연결의 서비스 유형. 통합을 쓰지 않는 `workflow` 는 넣지 않는다(이름표는 `workflowLabels`)',
  })
  services: string[];

  @ApiProperty({
    type: [String],
    example: ['교환 접수'],
    description:
      '워크플로우 바인딩에 나오는 이름표. 같은 이름표는 한 번만 싣는다',
  })
  workflowLabels: string[];

  @ApiProperty({
    example: false,
    description: '노드가 고른 지식 저장소에서 찾는 도구 계약이 있으면 true',
  })
  usesKnowledgeBase: boolean;

  @ApiProperty({
    example: true,
    description: '지금 워크스페이스가 게시했으면 true, 공유받았으면 false',
  })
  owned: boolean;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: '원본 절차집. 공유받은 템플릿이거나 원본을 지웠으면 null',
  })
  procedureBookId: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 3,
    minimum: 0,
    description: '공유 대상 수. 공유받은 템플릿이면 null',
  })
  shareCount: number | null;
}

/** 공유 템플릿 목록 응답. 고정 목록이라 `items` 하나에 싣는다. */
export class SharedProcedureBookTemplateListDto {
  /** 게시했거나 공유받은 템플릿 */
  @ApiProperty({
    type: () => [SharedProcedureBookTemplateDto],
    description: '게시했거나 공유받은 템플릿',
  })
  items: SharedProcedureBookTemplateDto[];
}

/** 공유 대상 하나. */
export class SharedProcedureBookTemplateShareDto {
  /** 공유받은 워크스페이스 ID */
  @ApiProperty({ format: 'uuid' })
  workspaceId: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '2호점',
    description: '요청한 사람이 속하지 않은 워크스페이스면 null',
  })
  workspaceName: string | null;
}

/** 게시한 워크스페이스의 관리자가 보는 공유 템플릿 하나. 게시와 공유 대상 바꾸기도 이 모양으로 답한다. */
export class SharedProcedureBookTemplateDetailDto extends SharedProcedureBookTemplateDto {
  @ApiProperty({
    type: () => [SharedProcedureBookTemplateShareDto],
    description: '공유 대상. 공유한 순서다',
  })
  shares: SharedProcedureBookTemplateShareDto[];
}
