import { ApiProperty } from '@nestjs/swagger';

// 근거: NERV `CLE-SOP-BOOK-UI` 「템플릿」 · 「응답」.
/** 템플릿 하나. 정의는 싣지 않는다. 템플릿으로 만든 절차집의 초안에서 정의를 본다. */
export class ProcedureBookTemplateDto {
  @ApiProperty({ example: 'cafe24-cs-standard' })
  key: string;

  @ApiProperty({ example: 'Cafe24 쇼핑몰 CS 표준 절차집' })
  name: string;

  @ApiProperty({
    type: [String],
    example: ['cafe24'],
    description:
      '템플릿 정의의 바인딩이 쓰는 연결의 서비스 유형. 통합을 쓰지 않는 `workflow` 는 넣지 않는다',
  })
  services: string[];
}

/** 템플릿 목록 응답. 고정 목록이라 `items` 하나에 싣는다. */
export class ProcedureBookTemplateListDto {
  @ApiProperty({ type: () => [ProcedureBookTemplateDto] })
  items: ProcedureBookTemplateDto[];
}
