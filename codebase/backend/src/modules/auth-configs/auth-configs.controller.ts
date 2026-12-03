import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Req,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
} from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../../common/guards/roles.guard';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiNoContentResponse,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
} from '@nestjs/swagger';
import {
  ApiCreatedWrappedResponse,
  ApiOkPaginatedResponse,
  ApiOkWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
  forbiddenForRole,
} from '../../common/swagger';
import { AuthConfigsService } from './auth-configs.service';
import { WorkspaceId, CurrentUser } from '../../common/decorators';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { CreateAuthConfigDto } from './dto/create-auth-config.dto';
import { UpdateAuthConfigDto } from './dto/update-auth-config.dto';
import { RevealAuthConfigDto } from './dto/reveal-auth-config.dto';
import { RequirePasswordRecheck } from '../auth/decorators/require-password-recheck.decorator';
import {
  AuthConfigDto,
  AuthConfigUsageDto,
} from './dto/responses/auth-config-response.dto';
import { RevealAuthConfigResponseDto } from './dto/responses/reveal-auth-config-response.dto';

@ApiTags('Auth Configs')
@ApiBearerAuth('access-token')
@Controller('auth-configs')
export class AuthConfigsController {
  constructor(private readonly authConfigsService: AuthConfigsService) {}

  @Get()
  @ApiOperation({
    summary: '인증 설정 목록 조회',
    description:
      '하위 API(웹훅/트리거)에서 사용하는 커스텀 인증 설정 목록을 페이지네이션으로 반환합니다.',
  })
  @ApiQuery({
    name: 'sort',
    required: false,
    description:
      '정렬 컬럼. name · type · created_at · updated_at · last_used_at 중 하나다. 그 밖의 값은 created_at 으로 정렬하고 order 는 그대로 반영한다.',
    example: 'created_at',
  })
  @ApiOkPaginatedResponse(AuthConfigDto, {
    description: '인증 설정 목록 및 페이지네이션 메타',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  async findAll(
    @WorkspaceId() workspaceId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.authConfigsService.findAll(workspaceId, query);
  }

  @Get(':id')
  @ApiOperation({
    summary: '인증 설정 단건 조회',
    description: 'ID로 인증 설정 상세를 조회합니다.',
  })
  @ApiParam({ name: 'id', description: '인증 설정 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(AuthConfigDto, { description: '인증 설정 상세' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: '해당 인증 설정을 찾을 수 없음' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    // 응답은 secret 류 필드를 마스킹 (평문은 create/regenerate/reveal 만).
    return this.authConfigsService.findByIdForResponse(id, workspaceId);
  }

  @Post()
  @Roles('admin')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: '인증 설정 생성',
    description:
      '새 인증 설정을 생성합니다. type 이 api_key · bearer_token · hmac 이면 키 · 토큰 · secret 을 자동으로 발급합니다.',
  })
  @ApiCreatedWrappedResponse(AuthConfigDto, { description: '생성된 인증 설정' })
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패 (basic_auth 의 config.username · config.password 가 없거나 빈 값이거나 문자열이 아닌 경우, config.username 에 `:` 가 있는 경우, config 에 `__` 로 시작하는 키가 있는 경우 포함)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  async create(
    @WorkspaceId() workspaceId: string,
    @Body() body: CreateAuthConfigDto,
    @CurrentUser('sub') userId: string,
    @Req() req: Request,
  ) {
    // userId(@CurrentUser sub) + req.ip — CRUD 감사 로그(auth_config.*)의 주체·IP 기록용.
    // 4개 변경 핸들러(create/update/regenerate/remove) 공통 패턴.
    return this.authConfigsService.create(workspaceId, body, userId, req.ip);
  }

  @Patch(':id')
  @Roles('admin')
  @ApiOperation({
    summary: '인증 설정 수정',
    description:
      '이름, 타입, 상세 설정, IP 화이트리스트, 활성 여부 등을 부분 수정합니다. 복호화하지 못한 설정은 config 를 바꾸지 않고 이름 · IP 화이트리스트 · 활성 여부만 바꿉니다.',
  })
  @ApiParam({ name: 'id', description: '인증 설정 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(AuthConfigDto, { description: '수정된 인증 설정' })
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패 (basic_auth 에 보낸 config.username 이 빈 값이거나 문자열이 아니거나 `:` 를 포함한 경우, config 에 `__` 로 시작하는 키가 있는 경우 포함)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  @ApiNotFoundResponse({ description: '해당 인증 설정을 찾을 수 없음' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @Body() body: UpdateAuthConfigDto,
    @CurrentUser('sub') userId: string,
    @Req() req: Request,
  ) {
    return this.authConfigsService.update(
      id,
      workspaceId,
      body,
      userId,
      req.ip,
    );
  }

  @Get(':id/usage')
  @ApiOperation({
    summary: '인증 설정 사용 통계',
    description:
      '이 인증 설정을 사용한 총 호출 수, 마지막 사용 시각, 최근 호출 20건의 실행 메타를 반환합니다.',
  })
  @ApiParam({ name: 'id', description: '인증 설정 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(AuthConfigUsageDto, { description: '사용 통계' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: '해당 인증 설정을 찾을 수 없음' })
  async getUsage(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    return this.authConfigsService.getUsage(id, workspaceId);
  }

  @Post(':id/regenerate')
  // 키 교체는 기존 토큰을 즉시 무효화해 외부 호출자 중단을 유발하므로 Admin+ 으로 제한.
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '인증 키/토큰 재발급',
    description:
      'api_key · bearer_token · hmac 설정의 키 · 토큰 · secret 을 새 값으로 교체합니다. 기존 값은 즉시 무효화됩니다. ' +
      '헤더 이름과 알고리즘은 그대로 둡니다. 복호화하지 못한 설정은 생성 때와 같은 기본값(api_key 의 X-API-Key 헤더, ' +
      'hmac 의 X-Hub-Signature-256 헤더 · sha256)으로 새 설정을 만듭니다. basic_auth 는 재발급할 값이 없어 400 입니다.',
  })
  @ApiParam({ name: 'id', description: '인증 설정 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(AuthConfigDto, {
    description:
      '재발급 후 인증 설정. config 에 새 키 · 토큰 · secret 을 평문으로 싣습니다.',
  })
  @ApiBadRequestResponse({
    description:
      'basic_auth 설정은 재발급할 수 없음 (code: AUTH_CONFIG_REGENERATE_UNSUPPORTED). 저장 · 감사 기록 없음',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  @ApiNotFoundResponse({ description: '해당 인증 설정을 찾을 수 없음' })
  async regenerate(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Req() req: Request,
  ) {
    return this.authConfigsService.regenerate(id, workspaceId, userId, req.ip);
  }

  @Post(':id/reveal')
  // 평문 자격증명 노출은 민감 동작이다. Admin+ 로 제한하고 계정 비밀번호를 대조하고 audit 을 남긴다.
  // 민감 tier(분당 10회, 사용자 기준)와 사용자 단위 실패 한도가 걸린다(CLE-T-F7PY0T).
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @RequirePasswordRecheck()
  @ApiOperation({
    summary: '인증 설정 평문 노출 (Reveal)',
    description:
      '마스킹된 config 의 평문 값을 1회 반환합니다. 인증 설정을 읽기 전에 현재 로그인 사용자의 계정 비밀번호를 다시 확인하며, audit_log 에 auth_config.reveal 로 기록됩니다. ' +
      '복호화하지 못한 설정은 평문 대신 { "__unreadable": true } 만 반환합니다.',
  })
  @ApiParam({ name: 'id', description: '인증 설정 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(RevealAuthConfigResponseDto, {
    description:
      '평문 config (1회 노출). 복호화하지 못한 설정은 { "__unreadable": true }',
  })
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패 (password 가 없거나 문자열이 아니거나 8자 미만 · 128자 초과인 경우, 대조하기 전에 거부)',
  })
  @ApiUnauthorizedResponse({
    description:
      '토큰 만료, 계정에 비밀번호가 없음(PASSWORD_REQUIRED, OAuth 전용 계정), 비밀번호가 틀림(PASSWORD_INVALID)',
  })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  @ApiNotFoundResponse({ description: '해당 인증 설정을 찾을 수 없음' })
  async reveal(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Body() body: RevealAuthConfigDto,
    @Req() req: Request,
  ): Promise<RevealAuthConfigResponseDto> {
    return this.authConfigsService.reveal(
      id,
      workspaceId,
      userId,
      body.password,
      req.ip,
    );
  }

  @Delete(':id')
  @Roles('admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: '인증 설정 삭제',
    description:
      '인증 설정을 영구 삭제합니다. 이 설정을 참조 중인 트리거는 인증에 실패하므로 사전 확인이 필요합니다.',
  })
  @ApiParam({ name: 'id', description: '인증 설정 UUID', format: 'uuid' })
  @ApiNoContentResponse({ description: '삭제 성공' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  @ApiNotFoundResponse({ description: '해당 인증 설정을 찾을 수 없음' })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Req() req: Request,
  ) {
    await this.authConfigsService.remove(id, workspaceId, userId, req.ip);
  }
}
