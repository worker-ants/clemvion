import { ApiProperty } from '@nestjs/swagger';
import { MAX_DEFINITION_ERRORS } from '../../../book/procedure-book-error-limits';
import {
  ProcedureBookCheckIssueDto,
  ProcedureBookUserRefDto,
} from './procedure-book-response.dto';

// 근거: NERV `CLE-SOP-BOOK-UI` 「응답」(버전 목록 항목과 버전 하나).
/** 승인 버전 목록 항목. */
export class ProcedureBookVersionSummaryDto {
  @ApiProperty({ example: 3, minimum: 1 })
  version: number;

  @ApiProperty({ format: 'uuid' })
  versionId: string;

  @ApiProperty({ format: 'date-time' })
  approvedAt: string;

  @ApiProperty({ type: () => ProcedureBookUserRefDto })
  approvedBy: ProcedureBookUserRefDto;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '반품 절차 추가',
    description: '승인 메모. 없으면 null',
  })
  note: string | null;

  @ApiProperty({
    type: [String],
    example: ['cafe24'],
    description:
      '바인딩이 쓰는 연결의 서비스 유형. 통합을 쓰지 않는 `workflow` 는 넣지 않는다',
  })
  services: string[];

  @ApiProperty({
    example: 2,
    minimum: 0,
    description: '승인 때 남은 경고의 전체 수',
  })
  warningCount: number;

  @ApiProperty({ example: 'text-embedding-3-small' })
  embeddingModel: string;
}

/**
 * 승인 버전 하나. 목록 항목에 정의 원본과 승인 때 남은 경고를 더한다.
 * 실행용 컴파일 결과와 임베딩 벡터는 싣지 않는다.
 */
export class ProcedureBookVersionDetailDto extends ProcedureBookVersionSummaryDto {
  // 정의 형식: NERV `CLE-SOP-BOOK-SCHEMA`.
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: '승인한 정의 원본(정규형)',
  })
  definition: Record<string, unknown>;

  @ApiProperty({
    type: () => [ProcedureBookCheckIssueDto],
    description: `승인 때 남은 경고. 최대 ${MAX_DEFINITION_ERRORS}건이고 크기가 크면 더 적게 싣는다. 길이가 \`warningCount\` 보다 짧으면 일부를 뺀 것이다`,
  })
  warnings: ProcedureBookCheckIssueDto[];
}
