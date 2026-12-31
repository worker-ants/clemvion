import { ApiProperty } from '@nestjs/swagger';

/** 절차집을 참조하는 노드 하나. */
export class ProcedureBookUsageNodeDto {
  @ApiProperty({ format: 'uuid' })
  nodeId: string;

  @ApiProperty({ example: 'SOP 에이전트' })
  nodeName: string;
}

// 근거: NERV `CLE-SOP-BOOK-UI` 「응답」.
/**
 * 절차집을 쓰는 워크플로우 하나와 그 안의 SOP 에이전트 노드.
 * 삭제의 409 `PROCEDURE_BOOK_IN_USE` 가 `details.usages` 에 이 모양을 싣는다.
 */
export class ProcedureBookUsageDto {
  @ApiProperty({ format: 'uuid' })
  workflowId: string;

  @ApiProperty({ example: '주문 문의 응대' })
  workflowName: string;

  @ApiProperty({ type: () => [ProcedureBookUsageNodeDto] })
  nodes: ProcedureBookUsageNodeDto[];
}

/** 사용처 조회 응답. 고정 목록이라 `items` 하나에 싣는다. */
export class ProcedureBookUsageListDto {
  @ApiProperty({ type: () => [ProcedureBookUsageDto] })
  items: ProcedureBookUsageDto[];
}
