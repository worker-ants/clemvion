import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  decodeIdCursor,
  encodeIdCursor,
} from '../../../common/utils/keyset-cursor';
import { redactStoredDataForResponse } from '../../../shared/utils/redact-stored-error';
import {
  redactSopTraceNames,
  SopTraceEventEntry,
  toSopTraceEventView,
} from '../../sop/trace';
import { ExecutionsService } from '../executions.service';
import {
  QuerySopTraceDto,
  SOP_TRACE_DEFAULT_LIMIT,
} from './dto/query-sop-trace.dto';
import {
  SopTraceEventDto,
  SopTracePageDto,
} from './dto/sop-trace-response.dto';

/**
 * SOP 절차 추적 조회(`GET /api/executions/:executionId/sop-trace`). 정본은
 * [SOP 판단 추적 「조회 API」](CLE-SOP-EVAL-TRACE#조회-api)다.
 *
 * 저장은 실행기가 한다(`sop/trace`). 이 서비스는 읽기만 한다. 목록은 `sop_trace_event.id` 오름차순 keyset 이고
 * `(execution_id, id)` 인덱스가 받친다.
 */
@Injectable()
export class SopTraceService {
  constructor(
    @InjectRepository(SopTraceEventEntry)
    private readonly traceRepository: Repository<SopTraceEventEntry>,
    private readonly executionsService: ExecutionsService,
  ) {}

  async list(
    executionId: string,
    query: QuerySopTraceDto,
    userWorkspaceId: string,
  ): Promise<SopTracePageDto> {
    const limit = query.limit ?? SOP_TRACE_DEFAULT_LIMIT;
    // 커서는 실행 소유권 검사보다 먼저 푼다(근거는 `decodeKeysetCursor` JSDoc). `cursor` 가 오면 `afterId` 보다 앞선다.
    const afterId = decodeIdCursor(query.cursor) ?? query.afterId ?? null;

    // 권한은 실행 상세 조회와 같다. 없거나 다른 워크스페이스의 실행이면 404 `RESOURCE_NOT_FOUND` 다.
    await this.executionsService.verifyOwnership(executionId, userWorkspaceId);

    const qb = this.traceRepository
      .createQueryBuilder('t')
      .where('t.executionId = :executionId', { executionId });
    if (query.sessionId) {
      qb.andWhere('t.sessionId = :sessionId', { sessionId: query.sessionId });
    }
    if (query.nodeExecutionId) {
      qb.andWhere('t.nodeExecutionId = :nodeExecutionId', {
        nodeExecutionId: query.nodeExecutionId,
      });
    }
    if (afterId !== null) {
      qb.andWhere('t.id > :afterId', { afterId });
    }
    const rows = await qb
      .orderBy('t.id', 'ASC')
      .take(limit + 1)
      .getMany();

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      items: page.map(toResponseEvent),
      nextCursor: hasMore ? encodeIdCursor(page[page.length - 1].id) : null,
      hasMore,
    };
  }
}

/**
 * 저장 행을 응답 이벤트로 바꾸고 `data` 를 저장할 때와 같은 규칙으로 가린다(CLE-API-EGRESS-SURFACE §3.12). 이름으로
 * 가리는 규칙이 없을 때 저장한 행도 여기서 가려진다. 이미 가린 값은 다시 바뀌지 않는다.
 */
function toResponseEvent(entry: SopTraceEventEntry): SopTraceEventDto {
  const view = toSopTraceEventView(entry);
  const data = redactStoredDataForResponse(view.data) ?? {};
  return { ...view, data: redactSopTraceNames(view.type, data) };
}
