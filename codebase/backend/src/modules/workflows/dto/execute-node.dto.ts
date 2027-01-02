import { IsObject, IsOptional, IsUUID } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

/**
 * `POST /api/workflows/:id/nodes/:nodeId/execute` 요청 본문 (§1.3 단일 노드 실행).
 *
 * 대상 노드(`:nodeId`)는 path parameter 로 전달되므로 본문에 포함하지 않는다.
 * 입력은 `previousExecutionId` 실행의 상류 노드 출력으로 채운다. 가져올 출력이 하나도 없으면 `input` 을 쓴다. 두 값을
 * 합치지는 않는다.
 */
export class ExecuteNodeDto {
  @ApiPropertyOptional({
    description:
      '상류 노드 출력을 가져올 직전 실행의 ID. 그 출력을 입력으로 쓴다. 들어오는 연결이 하나이고 상류 노드가 다른 포트로 끝났으면 빈 입력으로 실행한다.',
    format: 'uuid',
    example: '3f5a9b0c-2b8d-4e9a-8f1b-7c9e2d4a5b6c',
  })
  @IsOptional()
  @IsUUID()
  previousExecutionId?: string;

  @ApiPropertyOptional({
    description:
      '수동 입력(JSON). previousExecutionId 를 주지 않았거나 그 실행에서 가져올 상류 출력이 하나도 없을 때 쓴다.',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  input?: Record<string, unknown>;
}
