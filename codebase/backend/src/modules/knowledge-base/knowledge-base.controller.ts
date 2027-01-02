import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  UseInterceptors,
  UploadedFile,
  Logger,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Roles } from '../../common/guards/roles.guard';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiConsumes,
  ApiBody,
  ApiNoContentResponse,
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiPayloadTooLargeResponse,
} from '@nestjs/swagger';
import {
  ApiAcceptedWrappedResponse,
  ApiCreatedWrappedResponse,
  ApiOkPaginatedResponse,
  ApiOkWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
  forbiddenForRole,
} from '../../common/swagger';
import { KnowledgeBaseService } from './knowledge-base.service';
import { RagSearchService } from './search/rag-search.service';
import { CreateKnowledgeBaseDto } from './dto/create-knowledge-base.dto';
import { UpdateKnowledgeBaseDto } from './dto/update-knowledge-base.dto';
import { RagSearchDto } from './dto/rag-search.dto';
import {
  EmbeddingProbeDto,
  EmbeddingProbeResultDto,
} from './dto/embedding-probe.dto';
import { RetryFailedBodyDto } from './dto/retry-failed.dto';
import {
  DocumentDto,
  KbEmbeddingStatsDto,
  KbReEmbedAcceptedDto,
  KbRetryFailedAcceptedDto,
  KnowledgeBaseDto,
  RagSearchResultDto,
  ReEmbedAcceptedDto,
} from './dto/responses/knowledge-base-response.dto';
import { WorkspaceId } from '../../common/decorators';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';

@ApiTags('Knowledge Base')
@ApiBearerAuth('access-token')
@Controller('knowledge-bases')
export class KnowledgeBaseController {
  private readonly logger = new Logger(KnowledgeBaseController.name);

  constructor(
    private readonly kbService: KnowledgeBaseService,
    private readonly ragSearchService: RagSearchService,
  ) {}

  // ── Knowledge Base CRUD ──

  @Get()
  @ApiOperation({
    summary: '지식 베이스 목록 조회',
    description:
      '워크스페이스에 속한 지식 베이스 목록을 페이지네이션으로 조회합니다.',
  })
  @ApiQuery({
    name: 'sort',
    required: false,
    description:
      '정렬 컬럼. name · document_count · created_at · updated_at 중 하나다. 그 밖의 값은 created_at 으로 정렬하고 order 는 그대로 반영한다.',
    example: 'created_at',
  })
  @ApiOkPaginatedResponse(KnowledgeBaseDto, {
    description: '지식 베이스 목록 및 페이지네이션 메타',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  async findAll(
    @WorkspaceId() workspaceId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.kbService.findAll(workspaceId, query);
  }

  @Get(':id')
  @ApiOperation({
    summary: '지식 베이스 단건 조회',
    description: 'ID로 지식 베이스 상세를 조회합니다.',
  })
  @ApiParam({ name: 'id', description: '지식 베이스 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(KnowledgeBaseDto, { description: '지식 베이스 상세' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: '해당 지식 베이스를 찾을 수 없음' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    return this.kbService.findById(id, workspaceId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles('editor')
  @ApiOperation({
    summary: '지식 베이스 생성',
    description:
      '새 지식 베이스를 생성합니다. 이후 문서 업로드 시 자동으로 청킹·임베딩이 수행됩니다.',
  })
  @ApiCreatedWrappedResponse(KnowledgeBaseDto, {
    description: '생성된 지식 베이스',
  })
  @ApiBadRequestResponse({ description: '입력값 검증 실패' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  async create(
    @WorkspaceId() workspaceId: string,
    @Body() dto: CreateKnowledgeBaseDto,
  ) {
    return this.kbService.create(workspaceId, dto);
  }

  @Post('embedding-probe')
  @HttpCode(HttpStatus.OK)
  @Roles('editor')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: '임베딩 모델/LLMConfig 라이브 probe',
    description:
      'KB 생성/설정 화면의 "임베딩 테스트" 버튼이 호출. 지정한 LLMConfig + 모델로 ' +
      '1회 embed("probe") 호출을 수행해 실제 vector 차원과 provider 를 반환한다. ' +
      '자기호스팅/Azure 처럼 모델명이 같아도 차원이 다른 endpoint 를 KB 저장 전에 ' +
      '시각적으로 알리기 위함. 호출 실패는 400 EMBEDDING_PROBE_FAILED + sanitize 메시지.',
  })
  @ApiOkWrappedResponse(EmbeddingProbeResultDto, {
    description: '실제 측정된 임베딩 차원과 provider',
  })
  @ApiBadRequestResponse({ description: '입력값 검증 실패 또는 probe 실패' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  async probeEmbedding(
    @WorkspaceId() workspaceId: string,
    @Body() dto: EmbeddingProbeDto,
  ): Promise<EmbeddingProbeResultDto> {
    return this.kbService.probeEmbedding(workspaceId, dto);
  }

  @Patch(':id')
  @Roles('editor')
  @ApiOperation({
    summary: '지식 베이스 수정',
    description:
      '지식 베이스를 부분 수정합니다. chunkSize/chunkOverlap 변경 시 재임베딩이 필요합니다.',
  })
  @ApiParam({ name: 'id', description: '지식 베이스 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(KnowledgeBaseDto, { description: '수정된 지식 베이스' })
  @ApiBadRequestResponse({ description: '입력값 검증 실패' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 지식 베이스를 찾을 수 없음' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @Body() dto: UpdateKnowledgeBaseDto,
  ) {
    return this.kbService.update(id, workspaceId, dto);
  }

  // graph 도메인 라우트(re-extract / entities / relations / graph/stats / graph/visualization)는
  // GraphController 로 분리됨 (review/2026-05-02_16-11-51 W15). URL prefix 는 동일하게 유지.

  @Post(':id/re-embed')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles('editor')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({
    summary: '지식 베이스 전체 재임베딩',
    description:
      '지식 베이스의 모든 문서 청크·임베딩을 삭제하고 처음부터 다시 처리합니다. ' +
      '먼저 embedding_dimension 을 NULL 로 초기화한 뒤 문서별 재임베딩을 fire-and-forget 으로 큐잉하고 ' +
      '큐잉된 문서 개수와 함께 즉시 202 를 반환합니다. ' +
      '재임베딩이 완료되기 전까지 해당 KB 는 RAG 검색 대상에서 일시적으로 제외됩니다 ' +
      '(차원 NULL → searchGroup 에서 skip). 동일 KB 에 동시 호출이 들어오면 409 가 반환됩니다.',
  })
  @ApiParam({ name: 'id', description: '지식 베이스 UUID', format: 'uuid' })
  @ApiAcceptedWrappedResponse(KbReEmbedAcceptedDto, {
    description: 'KB 전체 재임베딩 작업이 큐잉됨',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 지식 베이스를 찾을 수 없음' })
  async reEmbedAll(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ): Promise<KbReEmbedAcceptedDto> {
    const { documentCount, chainedGraphExtraction } =
      await this.kbService.reEmbedAll(id, workspaceId);
    return {
      message: 'KB re-embedding started',
      documentCount,
      chainedGraphExtraction,
    } satisfies KbReEmbedAcceptedDto;
  }

  @Get(':id/embedding-stats')
  @ApiOperation({
    summary: '지식 베이스 임베딩 진행 통계',
    description:
      'KB 의 문서를 embedding_status 별로 집계해 완료/실패/진행 카운트를 반환합니다. ' +
      'vector / graph 모드 무관하게 사용 가능합니다.',
  })
  @ApiParam({ name: 'id', description: '지식 베이스 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(KbEmbeddingStatsDto, {
    description: '임베딩 진행 통계',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: '해당 지식 베이스를 찾을 수 없음' })
  async embeddingStats(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ): Promise<KbEmbeddingStatsDto> {
    return this.kbService.getEmbeddingStats(id, workspaceId);
  }

  @Post(':id/retry-failed')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles('editor')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({
    summary: '실패한 문서 일괄 재시도',
    description:
      '임베딩 또는 그래프 추출이 `failed` 상태로 끝난 문서들을 한 번에 재큐잉합니다. ' +
      'scope=embedding 은 embedding_status=failed, scope=graph 는 graph_extraction_status=failed, ' +
      'scope=all 은 둘 다 처리합니다. 재시도 카운터와 마지막 오류 메시지는 큐잉 직전 리셋됩니다. ' +
      'KB 전체 잠금(reembed_status / reextract_status)에는 영향이 없습니다.',
  })
  @ApiParam({ name: 'id', description: '지식 베이스 UUID', format: 'uuid' })
  @ApiBody({ type: RetryFailedBodyDto })
  @ApiAcceptedWrappedResponse(KbRetryFailedAcceptedDto, {
    description: '실패 문서 재시도 큐잉 완료',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 지식 베이스를 찾을 수 없음' })
  async retryFailed(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @Body() body: RetryFailedBodyDto,
  ): Promise<KbRetryFailedAcceptedDto> {
    const scope = body?.scope ?? 'all';
    const { embeddingRequeued, graphRequeued } =
      await this.kbService.retryFailedDocuments(id, workspaceId, scope);
    return {
      message: 'Retry of failed documents started',
      embeddingRequeued,
      graphRequeued,
    } satisfies KbRetryFailedAcceptedDto;
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles('editor')
  @ApiOperation({
    summary: '지식 베이스 삭제',
    description: '지식 베이스와 소속 문서·임베딩을 모두 영구 삭제합니다.',
  })
  @ApiParam({ name: 'id', description: '지식 베이스 UUID', format: 'uuid' })
  @ApiNoContentResponse({ description: '삭제 성공' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 지식 베이스를 찾을 수 없음' })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    await this.kbService.remove(id, workspaceId);
  }

  // ── Document endpoints ──

  @Get(':id/documents')
  @ApiOperation({
    summary: '문서 목록 조회',
    description: '지식 베이스에 속한 문서 목록을 페이지네이션으로 반환합니다.',
  })
  @ApiQuery({
    name: 'sort',
    required: false,
    description:
      '정렬 컬럼. name · file_type · file_size · embedding_status · created_at · updated_at 중 하나다. 그 밖의 값은 created_at 으로 정렬하고 order 는 그대로 반영한다.',
    example: 'created_at',
  })
  @ApiParam({ name: 'id', description: '지식 베이스 UUID', format: 'uuid' })
  @ApiOkPaginatedResponse(DocumentDto, {
    description: '문서 목록 및 페이지네이션 메타',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: '해당 지식 베이스를 찾을 수 없음' })
  async findDocuments(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.kbService.findDocuments(id, workspaceId, query);
  }

  @Get(':id/documents/:docId')
  @ApiOperation({
    summary: '문서 단건 조회',
    description: 'ID로 문서 상세를 조회합니다.',
  })
  @ApiParam({ name: 'id', description: '지식 베이스 UUID', format: 'uuid' })
  @ApiParam({ name: 'docId', description: '문서 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(DocumentDto, {
    description: '문서 상세 (청크/임베딩 상태 포함)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: '해당 문서를 찾을 수 없음' })
  async findDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('docId', ParseUUIDPipe) docId: string,
    @WorkspaceId() workspaceId: string,
  ) {
    return this.kbService.findDocument(docId, id, workspaceId);
  }

  @Post(':id/documents')
  @HttpCode(HttpStatus.CREATED)
  @Roles('editor')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
    }),
  )
  @ApiOperation({
    summary: '문서 업로드',
    description:
      '파일(최대 50MB)을 업로드해 지식 베이스에 추가합니다. 업로드 직후 비동기로 청킹·임베딩이 수행됩니다. 지원 포맷: PDF, Markdown, 일반 텍스트 등.',
  })
  @ApiParam({ name: 'id', description: '지식 베이스 UUID', format: 'uuid' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: '업로드할 파일',
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: '업로드 파일 (최대 50MB)',
        },
      },
      required: ['file'],
    },
  })
  @ApiCreatedWrappedResponse(DocumentDto, {
    description: '생성된 문서 메타 (임베딩은 비동기 진행)',
  })
  @ApiBadRequestResponse({ description: '파일 누락 또는 지원하지 않는 포맷' })
  @ApiPayloadTooLargeResponse({ description: '파일 크기 초과 (50MB)' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 지식 베이스를 찾을 수 없음' })
  async uploadDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const doc = await this.kbService.uploadDocument(id, workspaceId, file);
    // BullMQ 큐로 라우팅 — 다중 인스턴스 / 프로세스 재시작 환경에서도 작업 유실 없음.
    await this.kbService.enqueueEmbedding(doc.id);
    return doc;
  }

  @Delete(':id/documents/:docId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles('editor')
  @ApiOperation({
    summary: '문서 삭제',
    description: '문서와 해당 문서의 임베딩 청크를 모두 영구 삭제합니다.',
  })
  @ApiParam({ name: 'id', description: '지식 베이스 UUID', format: 'uuid' })
  @ApiParam({ name: 'docId', description: '문서 UUID', format: 'uuid' })
  @ApiNoContentResponse({ description: '삭제 성공' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 문서를 찾을 수 없음' })
  async removeDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('docId', ParseUUIDPipe) docId: string,
    @WorkspaceId() workspaceId: string,
  ) {
    await this.kbService.removeDocument(docId, id, workspaceId);
  }

  @Post(':id/documents/:docId/re-embed')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles('editor')
  @ApiOperation({
    summary: '문서 재임베딩',
    description:
      '기존 청크·임베딩을 삭제하고 문서를 처음부터 다시 처리합니다. 비동기로 수행되므로 즉시 202를 반환합니다.',
  })
  @ApiParam({ name: 'id', description: '지식 베이스 UUID', format: 'uuid' })
  @ApiParam({ name: 'docId', description: '문서 UUID', format: 'uuid' })
  @ApiAcceptedWrappedResponse(ReEmbedAcceptedDto, {
    description: '재임베딩 작업이 큐잉됨',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 문서를 찾을 수 없음' })
  async reEmbed(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('docId', ParseUUIDPipe) docId: string,
    @WorkspaceId() workspaceId: string,
  ) {
    await this.kbService.findDocument(docId, id, workspaceId);
    await this.kbService.enqueueEmbedding(docId, { reEmbed: true });
    return { message: 'Re-embedding started' };
  }

  // ── RAG Search (debug endpoint) ──

  // POST 지만 의미는 조회다(본문에 query 를 담기 위한 POST) — §3.2 `Knowledge Base` 행의
  // Viewer=`R` 를 적용한다. editor 로 올리면 정당한 viewer 의 검색을 막는다.
  @Post('search')
  @Roles('viewer')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'RAG 검색 (디버그)',
    description:
      '지정한 지식 저장소에서 벡터 유사도로 검색합니다. 한 곳이라도 임베딩 호출이나 조회에 실패하면 오류로 답합니다. 임베딩하지 않았거나 벡터 길이가 맞지 않는 지식 저장소는 오류 없이 빠집니다. 찾을 수 있는 지식 저장소의 리랭킹 설정이 모두 같으면 리랭킹한 점수로 정렬하고, 하나라도 다르면 유사도로 정렬합니다. 디버깅용이고 워크플로우 실행에서는 쓰지 않습니다.',
  })
  @ApiOkWrappedResponse(RagSearchResultDto, {
    description: '검색 결과 (유사 청크 목록)',
  })
  @ApiBadRequestResponse({ description: '입력값 검증 실패' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('viewer') })
  @ApiNotFoundResponse({ description: '쓸 수 있는 임베딩 모델 설정이 없음' })
  @ApiBadGatewayResponse({
    description: '검색어 임베딩 호출 실패(`KB_SEARCH_EMBEDDING_FAILED`)',
  })
  async search(@WorkspaceId() workspaceId: string, @Body() body: RagSearchDto) {
    return this.ragSearchService.search(
      body.query,
      body.knowledgeBaseIds,
      workspaceId,
      { topK: body.topK, threshold: body.threshold },
    );
  }
}
