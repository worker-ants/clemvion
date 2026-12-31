import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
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
import { WorkspaceId } from '../../../common/decorators';
import {
  ApiOkWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
} from '../../../common/swagger';
import { ModelConfigUsageListDto } from './dto/responses/model-config-usage-response.dto';
import { ModelConfigUsagesService } from './model-config-usages.service';

// 경로는 `model-configs` 아래지만 핸들러는 절차집 모듈에 둔다. 승인 버전을 읽어야 하는데 절차집 모듈이 이미
// `ModelConfigModule` 을 쓰므로 반대로 두면 두 모듈이 서로를 import 한다. `LlmModelConfigController` 와 같은 이유다.
//
// 근거: [모델 설정 「API」](CLE-AI-MODELS#api)
/** 모델 설정을 쓰는 SOP 절차집 조회. */
@ApiTags('Model Config')
@ApiBearerAuth('access-token')
@Controller('model-configs')
export class ModelConfigUsagesController {
  constructor(private readonly usagesService: ModelConfigUsagesService) {}

  @Get(':id/usages')
  @ApiOperation({
    summary: '모델 설정을 쓰는 절차집 조회',
    description:
      '최신 승인 버전을 이 설정으로 임베딩한 SOP 절차집을 이름 순으로 돌려준다. 쓰는 절차집이 없으면 빈 목록이다. ' +
      '이 설정을 지우거나 프로바이더 · Base URL · 기본 모델을 바꾸기 전에 영향받는 절차집을 확인할 때 쓴다. ' +
      '설정의 변경과 삭제는 쓰는 절차집이 있어도 거절하지 않는다.',
  })
  @ApiParam({ name: 'id', description: '모델 설정 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(ModelConfigUsageListDto, {
    description: '이 설정을 쓰는 절차집 목록(페이지를 나누지 않는다)',
  })
  @ApiBadRequestResponse({ description: 'ID 가 UUID 형식이 아님' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: '해당 모델 설정을 찾을 수 없음' })
  findUsages(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ): Promise<ModelConfigUsageListDto> {
    return this.usagesService.findUsages(id, workspaceId);
  }
}
