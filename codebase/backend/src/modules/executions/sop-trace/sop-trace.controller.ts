import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { WorkspaceId } from '../../../common/decorators/workspace.decorator';
import {
  ApiOkWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
} from '../../../common/swagger';
import { QuerySopTraceDto } from './dto/query-sop-trace.dto';
import { SopTracePageDto } from './dto/sop-trace-response.dto';
import { SopTraceService } from './sop-trace.service';

// 근거: [SOP 판단 추적 「조회 API」](CLE-SOP-EVAL-TRACE#조회-api)
@ApiTags('Executions')
@ApiBearerAuth('access-token')
@Controller('executions/:executionId/sop-trace')
export class SopTraceController {
  constructor(private readonly sopTraceService: SopTraceService) {}

  @Get()
  @ApiOperation({
    summary: 'SOP 절차 추적 조회',
    description:
      'SOP 에이전트 노드가 남긴 절차 추적 이벤트를 id 순서로 커서 페이지네이션해 반환합니다. 실행 상세 조회와 같은 권한이며 `data` 의 자격 증명은 가려서 반환합니다.',
  })
  @ApiParam({ name: 'executionId', description: '실행 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(SopTracePageDto, {
    description: 'SOP 절차 추적 이벤트 페이지',
  })
  @ApiBadRequestResponse({
    description:
      '쿼리 형식 오류(VALIDATION_ERROR) 또는 해석할 수 없는 cursor(INVALID_CURSOR)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({
    description: '실행을 찾을 수 없음(다른 워크스페이스의 실행 포함)',
  })
  async list(
    @Param('executionId', ParseUUIDPipe) executionId: string,
    @Query() query: QuerySopTraceDto,
    @WorkspaceId() workspaceId: string,
  ): Promise<SopTracePageDto> {
    return this.sopTraceService.list(executionId, query, workspaceId);
  }
}
