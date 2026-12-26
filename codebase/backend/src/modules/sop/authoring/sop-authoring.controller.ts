import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { CurrentUser, WorkspaceId } from '../../../common/decorators';
import { Roles } from '../../../common/guards/roles.guard';
import {
  ApiAcceptedWrappedResponse,
  ApiOkWrappedResponse,
  forbiddenForRole,
} from '../../../common/swagger';
import {
  SopAuthoringRunDto,
  SopAuthoringRunListDto,
} from './dto/responses/sop-authoring-run-response.dto';
import { StartSopAuthoringRunDto } from './dto/start-sop-authoring-run.dto';
import { SopAuthoringRunService } from './sop-authoring-run.service';
import {
  SOP_AUTHORING_DEFAULT_LIMITS,
  SOP_AUTHORING_KEEP_COMPLETED,
  SOP_AUTHORING_QUEUED_SECONDS,
  SOP_AUTHORING_MAX_FILE_BYTES,
  SOP_AUTHORING_PDF_LIMITS,
} from './sop-authoring.config';

const UNAUTHORIZED = '인증 실패 또는 토큰 만료';
const BOOK_NOT_FOUND =
  '절차집이 없음(RESOURCE_NOT_FOUND). 다른 워크스페이스의 절차집도 404 다';
const RUN_NOT_FOUND =
  '절차집이나 작성 실행이 없음(RESOURCE_NOT_FOUND). 다른 절차집의 작성 실행도 404 다';
const FILE_MB = SOP_AUTHORING_MAX_FILE_BYTES / 1024 / 1024;

// 근거: NERV `CLE-SOP-AUTHOR` 「API」 · 「권한과 워크스페이스 경계」.
/**
 * 문서에서 절차집 초안의 제안을 만드는 API.
 *
 * 모두 Editor 이상만 부른다. 제안을 초안에 더하는 API 는 없다. 화면이 편집 중인 초안에 더하고 절차집 저장으로 남긴다.
 */
@ApiTags('Procedure Books')
@ApiBearerAuth('access-token')
@Roles('editor')
@Controller('procedure-books')
export class SopAuthoringController {
  constructor(private readonly runs: SopAuthoringRunService) {}

  @Post(':id/authoring-runs')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: SOP_AUTHORING_MAX_FILE_BYTES,
        fieldSize: SOP_AUTHORING_MAX_FILE_BYTES,
        files: 1,
        // `text` 와 `modelConfigId`, 그리고 파일
        fields: 2,
        parts: 3,
      },
    }),
  )
  @ApiOperation({
    summary: '문서에서 초안 제안 만들기',
    description:
      '붙여 넣은 글이나 파일 하나로 저장된 초안에 더할 절차 · 개념 · 안내 문서를 제안한다. 큐에 넣고 바로 답하므로 진행은 작성 실행 조회로 읽는다. 모델을 실제로 부른다. 원문은 저장하지 않고 인용한 문장만 남긴다.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: '글이나 파일 가운데 하나만 보낸다',
    schema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '붙여 넣은 문서' },
        file: {
          type: 'string',
          format: 'binary',
          description: `md, txt, pdf 파일. ${FILE_MB}MB, PDF 는 ${SOP_AUTHORING_PDF_LIMITS.pages}쪽까지 받는다`,
        },
        modelConfigId: {
          type: 'string',
          format: 'uuid',
          description: '쓸 채팅 모델 설정. 빼면 워크스페이스 기본 설정을 쓴다',
        },
      },
    },
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiAcceptedWrappedResponse(SopAuthoringRunDto, {
    description: '큐에 넣은 작성 실행',
  })
  @ApiBadRequestResponse({
    description: `글과 파일이 둘 다 있거나 둘 다 없음 · 붙여 넣은 글이 ${FILE_MB}MB 를 넘음 · 정하지 않은 필드가 있음(VALIDATION_ERROR), 받지 않는 파일 형식(INVALID_FILE_TYPE), 기본 채팅 모델 설정이 없음(MODEL_CONFIG_DEFAULT_MISSING)`,
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({
    description:
      '절차집이 없음(RESOURCE_NOT_FOUND), 채팅 모델 설정이 없음(MODEL_CONFIG_NOT_FOUND)',
  })
  @ApiConflictResponse({
    description:
      '이 절차집에 끝나지 않은 작성 실행이 있음(SOP_AUTHORING_RUN_IN_PROGRESS, details.runId)',
  })
  @ApiPayloadTooLargeResponse({
    description: `파일이 ${FILE_MB}MB 를 넘음(PAYLOAD_TOO_LARGE)`,
  })
  @ApiUnprocessableEntityResponse({
    description: `읽은 글이 없음(SOP_AUTHORING_SOURCE_EMPTY), 글자 수(기본 ${SOP_AUTHORING_DEFAULT_LIMITS.sourceChars}자)나 PDF 쪽수가 상한을 넘음(SOP_AUTHORING_SOURCE_TOO_LONG, details.unit · details.limit), 파일을 읽지 못함(SOP_AUTHORING_FILE_UNREADABLE, details.reason)`,
  })
  @ApiServiceUnavailableResponse({
    description:
      '큐에 넣지 못했거나 읽기를 기다리는 PDF 가 많거나 서버가 내려가 PDF 를 읽지 못함(SERVICE_UNAVAILABLE). 만든 것은 없고 다시 보낼 수 있다',
  })
  async start(
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
    @Body() dto: StartSopAuthoringRunDto,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<SopAuthoringRunDto> {
    return this.runs.start({ workspaceId, bookId }, userId, { ...dto, file });
  }

  @Get(':id/authoring-runs')
  @ApiOperation({
    summary: '작성 실행 목록 조회',
    description: `끝나지 않은 것, 완료한 최근 ${SOP_AUTHORING_KEEP_COMPLETED}개, 실패하거나 취소한 마지막 하나를 새것부터 돌려준다. 제안은 싣지 않는다. 진행이 멈췄거나 ${SOP_AUTHORING_QUEUED_SECONDS / 60}분 넘게 시작하지 못한 것은 조회할 때 failed 로 바꾼다.`,
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(SopAuthoringRunListDto, {
    description: '작성 실행 목록',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: BOOK_NOT_FOUND })
  async list(
    @WorkspaceId() workspaceId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
  ): Promise<SopAuthoringRunListDto> {
    return this.runs.list({ workspaceId, bookId });
  }

  @Get(':id/authoring-runs/:runId')
  @ApiOperation({
    summary: '작성 실행 하나 조회',
    description: `상태와 진행, 지금까지 쓴 토큰, 제안을 돌려준다. 진행이 멈췄거나 ${SOP_AUTHORING_QUEUED_SECONDS / 60}분 넘게 시작하지 못한 것은 조회할 때 failed 로 바꾼다.`,
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiParam({ name: 'runId', description: '작성 실행 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(SopAuthoringRunDto, { description: '작성 실행' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: RUN_NOT_FOUND })
  async get(
    @WorkspaceId() workspaceId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
  ): Promise<SopAuthoringRunDto> {
    return this.runs.get({ workspaceId, bookId }, runId);
  }

  @Post(':id/authoring-runs/:runId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '작성 실행 취소 요청',
    description:
      '시작하지 않았으면 바로 취소하고 도는 중이면 취소를 요청한다(cancelRequested). 끝난 작성 실행은 그대로 돌려준다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiParam({ name: 'runId', description: '작성 실행 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(SopAuthoringRunDto, { description: '작성 실행' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: RUN_NOT_FOUND })
  async cancel(
    @WorkspaceId() workspaceId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
  ): Promise<SopAuthoringRunDto> {
    return this.runs.cancel({ workspaceId, bookId }, runId);
  }
}
