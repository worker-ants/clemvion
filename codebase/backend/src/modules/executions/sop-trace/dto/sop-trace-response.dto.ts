import { ApiProperty } from '@nestjs/swagger';

// 근거: [SOP 판단 추적 「공통 필드」 「조회 API」](CLE-SOP-EVAL-TRACE#조회-api)
/** SOP 추적 이벤트 한 건. */
export class SopTraceEventDto {
  @ApiProperty({
    description: '이벤트 id. 실행 안에서 저장 순서대로 오르는 정수다',
    example: 1042,
  })
  id: number;

  @ApiProperty({
    description:
      '이벤트 종류(node_start · llm · plan · acquire · tool_call · reply · node_end 등)',
    example: 'acquire',
  })
  type: string;

  @ApiProperty({ description: '실행 UUID', format: 'uuid' })
  executionId: string;

  @ApiProperty({ description: 'SOP 에이전트 노드 UUID', format: 'uuid' })
  nodeId: string;

  @ApiProperty({ description: '노드 실행 UUID', format: 'uuid' })
  nodeExecutionId: string;

  @ApiProperty({ description: '대화(SOP 세션) UUID', format: 'uuid' })
  sessionId: string;

  @ApiProperty({ description: '대화 안의 턴 번호', example: 3 })
  turnIndex: number;

  @ApiProperty({
    description: '케이스 id. 케이스에 묶이지 않은 이벤트는 null',
    nullable: true,
    type: String,
    example: 'c1',
  })
  caseId: string | null;

  @ApiProperty({ description: '안내 문서(북) UUID', format: 'uuid' })
  bookId: string;

  @ApiProperty({ description: '안내 문서 버전', example: 4 })
  bookVersion: number;

  @ApiProperty({
    description: '이벤트 시각 (ISO 8601)',
    example: '2026-12-03T09:00:01.250Z',
  })
  at: string;

  // 근거: [응답 자격 증명 마스킹 §3.12 SOP 절차 추적](CLE-API-EGRESS-SURFACE#312-sop-절차-추적)
  @ApiProperty({
    description:
      '종류별 내용. 자격 증명으로 판별된 값은 가려서 반환한다(저장 원문과 다를 수 있다)',
    type: 'object',
    additionalProperties: true,
  })
  data: Record<string, unknown>;
}

/** `GET /api/executions/:executionId/sop-trace` 응답의 `data`. */
export class SopTracePageDto {
  @ApiProperty({
    description: '이벤트 목록. id 오름차순',
    type: [SopTraceEventDto],
  })
  items: SopTraceEventDto[];

  @ApiProperty({
    description:
      '다음 페이지 커서(opaque 문자열). 더 읽을 이벤트가 없으면 null',
    nullable: true,
    type: String,
  })
  nextCursor: string | null;

  @ApiProperty({ description: '더 읽을 이벤트가 있는지' })
  hasMore: boolean;
}
