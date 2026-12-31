import { Controller, Get } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Roles } from '../../../common/guards/roles.guard';
import {
  ApiOkWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
} from '../../../common/swagger';
import { listProcedureBookTemplates } from '../templates/procedure-book-templates';
import { ProcedureBookTemplateListDto } from './dto/responses/procedure-book-template-response.dto';

// 근거: NERV `CLE-SOP-BOOK-UI` 「템플릿」 · 「API」, `CLE-SOP-BOOK` 「템플릿」.
/**
 * 절차집 템플릿 목록 API.
 *
 * 템플릿은 서버 코드에 고정된 목록이라 워크스페이스마다 같다. 그래도 읽기 권한은 다른 절차집 읽기와 같이 워크스페이스
 * 멤버다(`@Roles('viewer')`). 템플릿으로 만들기는 `POST /api/procedure-books` 의 `templateKey` 다.
 */
@ApiTags('Procedure Books')
@ApiBearerAuth('access-token')
@Controller('procedure-book-templates')
export class ProcedureBookTemplatesController {
  @Get()
  @Roles('viewer')
  @ApiOperation({
    summary: '절차집 템플릿 목록',
    description:
      '템플릿의 키 · 이름 · 서비스 유형이다. 정의는 싣지 않는다. 템플릿으로 만들려면 절차집 만들기에 templateKey 를 준다.',
  })
  @ApiOkWrappedResponse(ProcedureBookTemplateListDto, {
    description: '템플릿 목록',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  findAll(): ProcedureBookTemplateListDto {
    return { items: listProcedureBookTemplates() };
  }
}
