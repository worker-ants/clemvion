import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { BIGINT_ID_PATTERN } from '../../../../common/utils/keyset-cursor';
import { UUID_SHAPE_PATTERN } from '../../../../common/utils/uuid';

export const SOP_TRACE_DEFAULT_LIMIT = 500;
export const SOP_TRACE_MAX_LIMIT = 2000;

// 근거: [SOP 판단 추적 「조회 API」](CLE-SOP-EVAL-TRACE#조회-api)
/**
 * `GET /api/executions/:executionId/sop-trace` 의 쿼리. 형식에 맞지 않는 값은 400 `VALIDATION_ERROR` 다.
 *
 * 두 id 는 Postgres `uuid` 컬럼에 바인딩되므로 파싱할 수 있는 형태(`isUuidShaped`)만 받는다. `afterId` 는
 * `bigint` 범위 안의 10진 정수만 받는다. 해석할 수 없는 `cursor` 는 서비스가 400 `INVALID_CURSOR` 로 답한다.
 */
export class QuerySopTraceDto {
  @ApiPropertyOptional({
    description: '대화(SOP 세션) 하나로 좁힌다',
    format: 'uuid',
  })
  @IsOptional()
  @Matches(UUID_SHAPE_PATTERN, { message: 'sessionId must be a UUID' })
  sessionId?: string;

  @ApiPropertyOptional({
    description: '노드 실행 하나로 좁힌다',
    format: 'uuid',
  })
  @IsOptional()
  @Matches(UUID_SHAPE_PATTERN, { message: 'nodeExecutionId must be a UUID' })
  nodeExecutionId?: string;

  @ApiPropertyOptional({
    description:
      '이 id 보다 큰 이벤트만 읽는다. 실시간으로 받은 마지막 id 뒤를 채울 때 쓴다. `cursor` 와 함께 오면 `cursor` 를 따른다.',
    example: '1042',
  })
  @IsOptional()
  @Matches(BIGINT_ID_PATTERN, {
    message: 'afterId must be a non-negative integer of at most 18 digits',
  })
  afterId?: string;

  @ApiPropertyOptional({
    description:
      '앞 응답의 `nextCursor` (opaque 문자열). 첫 페이지는 생략한다. 서버 내부 구조에 기대지 말고 받은 값을 그대로 보낸다.',
  })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({
    description: '페이지당 이벤트 수',
    minimum: 1,
    maximum: SOP_TRACE_MAX_LIMIT,
    default: SOP_TRACE_DEFAULT_LIMIT,
    example: SOP_TRACE_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SOP_TRACE_MAX_LIMIT)
  limit?: number = SOP_TRACE_DEFAULT_LIMIT;
}
