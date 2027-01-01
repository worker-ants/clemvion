import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
  MaxLength,
  MinLength,
  IsEmpty,
  Validate,
  ValidatorConstraint,
  ValidatorConstraintInterface,
  ValidationArguments,
  Matches,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES } from '../chat-channel-rejection-messages.const';
import {
  BOT_TOKEN_CHARSET_MESSAGE,
  BOT_TOKEN_CHARSET_PATTERN,
  BOT_TOKEN_MAX_LENGTH,
  BOT_TOKEN_OPENAPI_PATTERN,
} from './chat-channel-bot-token';
import { IsOptionalNonNull } from '../../../common/utils/optional-non-null';

// 근거:
//   - [채팅 채널 데이터와 흐름 「Trigger.config.chatChannel」](CLE-CHAT-DATA#triggerconfigchatchannel)
//   - [채팅 채널 어댑터 규약 「ChatChannelConfig」](CLE-CHAT-ADAPTER-TYPES#chatchannelconfig)
//   - [채팅 채널 「지원 프로바이더(v1)」](CLE-CHAT-CORE-LISTENER#지원-프로바이더v1)
//   - [Telegram 어댑터](CLE-CHAT-TELEGRAM)
//   - [Slack 어댑터](CLE-CHAT-SLACK)
//   - [Discord 어댑터](CLE-CHAT-DISCORD)
//   - [시크릿 저장소 「채팅 채널 inbound 서명 자료 초기화」](CLE-INT-SECRET-USAGE#채팅-채널-inbound-서명-자료-초기화) inboundSigningPlaintext 입력 분기
/**
 * Trigger.config.chatChannel — webhook 트리거에 외부 chat 플랫폼 어댑터를 부착하는 옵션.
 * v1 지원 provider 는 telegram / slack / discord 다.
 *
 * 본 DTO 는 입력 형식만 검증. provider 별 추가 검증 (Telegram bot token 형식, Slack signing
 * secret hex32, Discord ed25519 public key hex64) 과 inboundSigningPlaintext 의 provider별
 * 요구/금지 분기는 `chat-channel-input-rules` 의
 * `assertInboundSigningPlaintextByProvider` 가 수행한다 (`TriggersService` 가 호출).
 */
export const CHAT_CHANNEL_PROVIDERS = ['telegram', 'slack', 'discord'] as const;
export type ChatChannelProvider = (typeof CHAT_CHANNEL_PROVIDERS)[number];

export class ChatChannelUiMappingDto {
  // 근거:
  //   - [채팅 채널 어댑터 규약 「ChatChannelConfig」](CLE-CHAT-ADAPTER-TYPES#chatchannelconfig)
  //   - [채팅 채널 어댑터 규약 「네이티브 모달 경로」](CLE-CHAT-ADAPTER-FORM#네이티브-모달-경로)
  //   - [채팅 채널 어댑터 규약 「R-CCA-8」](CLE-CHAT-ADAPTER#r-cca-8-네이티브-폼-모달-예외-필드-5개-이하-모달-하나)
  @ApiPropertyOptional({
    description:
      'Form 노드의 채널 입력 표면. auto=지원 provider+전 필드 modal 수용+fields≤5 면 native modal, ' +
      '아니면 다단계. native_modal=modal 우선 (미충족 시 다단계 fallback). multi_step=강제 다단계 opt-out.',
    enum: ['multi_step', 'native_modal', 'auto'],
    default: 'auto',
  })
  @IsOptional()
  @IsIn(['multi_step', 'native_modal', 'auto'])
  formMode?: 'multi_step' | 'native_modal' | 'auto';

  // 근거: [채팅 채널 어댑터 규약 「ChatChannelConfig」](CLE-CHAT-ADAPTER-TYPES#chatchannelconfig)
  @ApiPropertyOptional({
    description:
      '시각형 노드 (Carousel/Chart/Table) 의 채널 표현 방식. ' +
      'text=텍스트 전용 (carousel imageUrl 무시), ' +
      'photo=v2 SSR PNG (v1 단계에서는 fallback to text + warning 로그), ' +
      'auto=노드별 자동 (chart/table→text, carousel imageUrl 있으면 sendPhoto). ' +
      'legacy "text_only" 입력은 read-time 에 "text" 로 normalize.',
    enum: ['text', 'photo', 'auto'],
    default: 'auto',
  })
  @IsOptional()
  // `TransformFnParams.value` 는 `any` — 구조분해 파라미터에 타입을 줘 좁힌다.
  @Transform(({ value }: { value: unknown }) =>
    value === 'text_only' ? 'text' : value,
  )
  @IsIn(['text', 'photo', 'auto'])
  visualNode?: 'text' | 'photo' | 'auto';

  @ApiPropertyOptional({
    description: 'Button 노드의 inline keyboard layout.',
    enum: ['auto', 'vertical', 'horizontal'],
    default: 'auto',
  })
  @IsOptional()
  @IsIn(['auto', 'vertical', 'horizontal'])
  buttonLayout?: 'auto' | 'vertical' | 'horizontal';
}

// ---------------------------------------------------------------------------
// CCH-ERR-03 placeholder whitelist validator
// (선언 순서 — Validator class 는 @Validate decorator 사용 전에 정의되어야 함, TDZ 회피)
// ---------------------------------------------------------------------------

/**
 * CCH-ERR-* 6 키 — Spec Chat Channel §4.1.1.
 * 본 validator 의 scope (다른 키들은 검증 면제 — 기존 키 영향 회피).
 */
const FAILURE_HINT_KEYS = [
  'executionFailedThirdParty4xx',
  'executionFailedThirdParty5xx',
  'executionFailedThirdParty',
  'executionFailedTimeout',
  'executionFailedRateLimit',
  'executionFailedInternal',
] as const;

const ALLOWED_PLACEHOLDER = '{statusCode}';
// 모든 {...} 토큰을 추출 — 허용 외 placeholder 검출용.
const PLACEHOLDER_REGEX = /\{[^}]+\}/g;

function findFirstUnknownPlaceholder(
  value: unknown,
): { field: string; placeholder: string } | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return null;
  for (const key of FAILURE_HINT_KEYS) {
    const template = (value as Record<string, unknown>)[key];
    if (typeof template !== 'string') continue;
    const matches = template.match(PLACEHOLDER_REGEX) ?? [];
    for (const ph of matches) {
      if (ph !== ALLOWED_PLACEHOLDER) {
        return { field: `languageHints.${key}`, placeholder: ph };
      }
    }
  }
  return null;
}

// 근거:
//   - [채팅 채널 「실행 실패 안내」](CLE-CHAT-CORE-RENDER#실행-실패-안내)
//   - [채팅 채널 「R-CC-15 실행 실패 안내의 입력과 자리표시자를 허용 목록으로 제한한다」](CLE-CHAT-CORE#r-cc-15-실행-실패-안내의-입력과-자리표시자를-허용-목록으로-제한한다)
/**
 * 실행 실패 안내 6 키(`FAILURE_HINT_KEYS`)의 `languageHints` template 안에서
 * 허용되는 placeholder 는 `{statusCode}` 1종. 다른 `{...}` 토큰 발견 시 reject.
 *
 * 기존 키 (`groupChatRefusal`, `executionStarted`, `executionRestarted`, `executionCompleted`, `executionStillRunning`,
 * `help`, `executionCancelled` 등) 는 본 validator scope 밖 — 기존 운영 데이터 영향 회피.
 */
@ValidatorConstraint({ name: 'languageHintsPlaceholder', async: false })
export class LanguageHintsPlaceholderValidator implements ValidatorConstraintInterface {
  // Stateless — instance fields 회피 (class-validator singleton 패턴에서의 race 회피).
  validate(value: unknown, _args: ValidationArguments): boolean {
    return findFirstUnknownPlaceholder(value) === null;
  }

  defaultMessage(args: ValidationArguments): string {
    // `CustomValidationPipe` 는 이 문자열을 `details[].message` 에 그대로 넣는다. `details[].code` 는 모든
    // 제약 위반에 `INVALID_FIELD` 로 고정이다. message 포맷: `UNKNOWN_PLACEHOLDER:<field>:<placeholder>`.
    const found = findFirstUnknownPlaceholder(args.value);
    if (found) {
      return `UNKNOWN_PLACEHOLDER:${found.field}:${found.placeholder}`;
    }
    return 'UNKNOWN_PLACEHOLDER';
  }
}

export class ChatChannelBotIdentityDto {
  @ApiPropertyOptional({ description: '봇의 외부 식별자 (텔레그램: bot_id).' })
  @IsOptional()
  @IsInt()
  botId?: number;

  @ApiPropertyOptional({
    description: '봇의 사용자 이름 (텔레그램: username).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  username?: string;
}

export class ChatChannelConfigDto {
  // 근거: [채팅 채널 「지원 프로바이더(v1)」](CLE-CHAT-CORE-LISTENER#지원-프로바이더v1)
  @ApiProperty({
    description: '어댑터 식별자. v1 supported: telegram / slack / discord.',
    enum: CHAT_CHANNEL_PROVIDERS,
    example: 'telegram',
  })
  @IsString()
  @IsIn(CHAT_CHANNEL_PROVIDERS)
  provider: ChatChannelProvider;

  // 근거: [시크릿 저장소 「규칙」](CLE-INT-SECRET#규칙)
  @ApiProperty({
    description:
      'Active bot token (provider 발급). telegram = BotFather 발급 `\\d+:[A-Za-z0-9_-]+` / ' +
      'slack = OAuth Install 시 발급 `xoxb-...` / discord = Developer Portal Bot 탭 발급. ' +
      '보이는 ASCII(U+0021~U+007E)만 받는다 — 공백 · 제어 문자 · ASCII 밖 문자가 있으면 400 VALIDATION_ERROR. ' +
      '입력 전용 — 서버가 secret store 에 저장 후 응답에는 포함하지 않음.',
    minLength: 1,
    maxLength: BOT_TOKEN_MAX_LENGTH,
    pattern: BOT_TOKEN_OPENAPI_PATTERN,
    example: '123456789:AAFakeTokenForExample',
    writeOnly: true,
  })
  @IsString()
  // `@ApiProperty` 가 `minLength: 1` 을 광고하는데 검증 체인에는 없었다 — **선언이
  // 구현보다 넓었다.** `''` 는 문자열이라 통과하고, 그 값이 `setupChatChannel` 의
  // `[쓰기 ①]` 에서 `SecretResolver.rotate(botTokenRef, ws, '')` 로 들어가 **빈 시크릿이
  // 먼저 저장된다** — provider 호출(그리고 401 → `BOT_TOKEN_INVALID`)은 그 뒤다.
  // 즉 요청은 실패하는데 시크릿 행은 남는다. 이제 `rotate` 자체도 빈 평문을 거부한다(NERV Task
  // `CLE-T-94Z6A5`). 여기서 먼저 막아야 400 이 되고, 저장소 가드는 그 뒤의 마지막 방어선이다.
  @MinLength(1)
  @MaxLength(BOT_TOKEN_MAX_LENGTH)
  // 공백 · 제어 문자 · ASCII 밖 문자는 `Authorization` 헤더에 실을 수 없어 fetch 가 요청을 만들지
  // 못했다(그 전에 `[쓰기 ①]` 이 시크릿을 저장하고 응답은 502 였다). 패턴은 빈 문자열을 거부하지
  // 않는다 — `''` 는 `@MinLength` 하나로만 걸려야 `details` 가 위반 하나에 항목 하나다.
  // 근거: [채팅 채널 「R-CC-32」](CLE-CHAT-CORE#r-cc-32-봇-토큰-입력은-보이는-ascii-만-받는다)
  @Matches(BOT_TOKEN_CHARSET_PATTERN, { message: BOT_TOKEN_CHARSET_MESSAGE })
  botToken: string;

  // 근거: [채팅 채널 「봇 토큰 변경 단일 경로」](CLE-CHAT-CORE#봇-토큰-변경-단일-경로)
  /**
   * 외부 입력 금지.
   * 토큰 변경은 항상 `POST /api/triggers/:id/chat-channel/rotate-bot-token` 로만 가능.
   * PATCH body 또는 POST body 에 본 필드가 포함되면 400 VALIDATION_ERROR
   * (`details.field='chatChannel.botTokenRef'` — 비어있지 않은 값일 때. `null`/`''` 는
   * `@IsEmpty()` 를 통과해 서비스 층에서 flat `'botTokenRef'` 로 거부된다).
   * 응답에는 strip — 사용자에게 노출되지 않고 `hasBotToken: boolean` derived 필드로만 존재 여부 알림.
   */
  @ApiPropertyOptional({
    description:
      '(내부 식별자 — 외부 입력 금지) Secret store reference. ' +
      '응답에서 strip 되며 hasBotToken derived 필드로 존재 여부만 노출. ' +
      '토큰 변경은 POST /api/triggers/:id/chat-channel/rotate-bot-token 한 경로로만 한다.',
    maxLength: 256,
    readOnly: true,
  })
  @IsOptional()
  @IsEmpty({
    message: CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES.botTokenRef,
  })
  botTokenRef?: string;

  /**
   * 외부 입력 금지 — setupChannel 결과 issuedInboundSigning 이 저장되면 채워진다.
   * 응답에서 strip — 사용자에게 노출 금지.
   */
  @ApiPropertyOptional({
    description:
      '(내부 식별자 — 외부 입력 금지) Webhook secret store reference. ' +
      '응답에서 strip.',
    maxLength: 256,
    readOnly: true,
  })
  @IsOptional()
  @IsEmpty({
    message: CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES.inboundSigningRef,
  })
  inboundSigningRef?: string;

  /**
   * 외부 입력 금지 — Telegram (server-issued) 의 issuedInboundSigning 만 저장하는 내부 필드.
   * 본 필드는 외부 입력 시 400. provider-issued (Slack signing secret / Discord public key) 입력은
   * 별 신규 필드 `inboundSigningPlaintext` 사용.
   */
  @ApiPropertyOptional({
    description:
      '(내부 발급 — 외부 입력 금지) Webhook 인증용 server-issued secret. ' +
      'provider-issued 입력은 inboundSigningPlaintext 사용.',
    maxLength: 128,
    readOnly: true,
  })
  @IsOptional()
  @IsEmpty({
    message: CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES.inboundSigning,
  })
  inboundSigning?: string;

  // 근거:
  //   - [시크릿 저장소 「채팅 채널 inbound 서명 자료 초기화」](CLE-INT-SECRET-USAGE#채팅-채널-inbound-서명-자료-초기화) provider-issued plaintext 흐름
  //   - [시크릿 저장소 「규칙」](CLE-INT-SECRET#규칙) 평문은 config 에 남기지 않는다
  //   - [채팅 채널 어댑터 규약 「ChatChannelConfig」](CLE-CHAT-ADAPTER-TYPES#chatchannelconfig) inboundSigningRef 단일 슬롯
  //   - [채팅 채널 데이터와 흐름 「Trigger.config.chatChannel」](CLE-CHAT-DATA#triggerconfigchatchannel) chatChannel 스키마
  //   - [Slack 어댑터 「R-S-1」](CLE-CHAT-SLACK#r-s-1-inboundsigningref-단일-슬롯을-함께-쓴다)
  //   - [Discord 어댑터 「보안」](CLE-CHAT-DISCORD-INBOUND#보안)
  /**
   * Provider-issued inbound webhook 인증 자료의 plaintext 입력 — Slack signing secret /
   * Discord ed25519 application public key. 사용자가 외부 portal 에서 발급된 값을 그대로 입력.
   *
   * 입력 후 service 가 `SecretResolver.rotate(inboundSigningRef, ws, plaintext)` (UPSERT) 로 옮긴 뒤
   * trigger.config 에는 절대 흘러가지 않음 — `inboundSigningRef` 만 보관.
   *
   * provider 별 분기:
   *   - telegram → 본 필드 입력 시 400 (server-issued 만, randomBytes 자동 발급).
   *   - slack → 필수. hex 32 chars (^[a-f0-9]{32}$).
   *   - discord → 필수. hex 64 chars (^[a-f0-9]{64}$, ed25519 public key 32 bytes).
   *
   * 형식 검증은 service 단에서 수행 (provider 정보가 있어야 분기 가능). DTO 는 String 타입과
   * 길이 상한만 검증.
   *
   * @see `@workflow/chat-channel-validation` — backend / frontend 가 공유하는 정규식 SoT (lowercase hex)
   */
  @ApiPropertyOptional({
    description:
      'Provider-issued inbound webhook 인증 자료 plaintext. ' +
      'slack = signing secret lowercase hex 32 / discord = ed25519 public key lowercase hex 64. ' +
      'telegram = 본 필드 미사용 (server-issued, randomBytes 자동 발급). ' +
      '응답에서 strip — config 에는 inboundSigningRef 만 보관. ' +
      'minLength 는 Slack 최소 (32). Discord (64) 와 형식 (lowercase hex) 는 ' +
      'chat-channel-input-rules 의 provider 별 분기 검증.',
    minLength: 32,
    maxLength: 128,
    example: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
    writeOnly: true,
  })
  @IsOptional()
  @IsString()
  @MinLength(32)
  @MaxLength(128)
  inboundSigningPlaintext?: string;

  @ApiPropertyOptional({
    description:
      'setupChannel 결과 캐시 (read-only). 입력으로 보내도 어댑터가 덮어쓴다.',
    type: () => ChatChannelBotIdentityDto,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ChatChannelBotIdentityDto)
  botIdentity?: ChatChannelBotIdentityDto;

  @ApiPropertyOptional({ type: () => ChatChannelUiMappingDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ChatChannelUiMappingDto)
  uiMapping?: ChatChannelUiMappingDto;

  @ApiPropertyOptional({
    description:
      '채널당 분당 최대 inbound update (default 60). 0 또는 음수 금지.',
    minimum: 1,
    maximum: 600,
    default: 60,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(600)
  rateLimitPerMinute?: number;

  // 근거:
  //   - [채팅 채널 데이터와 흐름 「Trigger.config.chatChannel」](CLE-CHAT-DATA#triggerconfigchatchannel)
  //   - [채팅 채널 데이터와 흐름 「안내 문구 기본값」](CLE-CHAT-DATA#안내-문구-기본값)
  @ApiPropertyOptional({
    description:
      "languageHints 미설정 키의 default 문구 locale. 'ko' (default) | 'en'.",
    enum: ['ko', 'en'],
    default: 'ko',
  })
  @IsOptional()
  @IsIn(['ko', 'en'])
  languageLocale?: 'ko' | 'en';

  // 근거:
  //   - [채팅 채널 데이터와 흐름 「안내 문구 기본값」](CLE-CHAT-DATA#안내-문구-기본값)
  //   - [채팅 채널 「실행 실패 안내」](CLE-CHAT-CORE-RENDER#실행-실패-안내)
  //   - [채팅 채널 어댑터 규약 「SOP 확인 카드와 선택지」](CLE-CHAT-ADAPTER#sop-확인-카드와-선택지)
  @ApiPropertyOptional({
    description:
      '봇이 보내는 자체 안내 메시지 i18n (groupChatRefusal / executionStarted / executionRestarted / executionCompleted / ' +
      '실행 실패 안내 6 키 [executionFailedThirdParty4xx / *5xx / ThirdParty / Timeout / RateLimit / Internal] / ' +
      'SOP 확인 카드 · 선택지 고정 문구 9 키 [sopConfirmLabel / sopCancelLabel / sopApprovalNotice / sopNoSummary / ' +
      'sopAiGeneratedMark / sopNeedsCheckMark / sopChoicePrompt / sopConfirmUnavailable / sopSelectedPrefix] 등). ' +
      '실행 실패 안내 키의 template 안에서 허용되는 placeholder 는 {statusCode} 1종. ' +
      '다른 {...} placeholder 발견 시 400 VALIDATION_ERROR (details[].code=INVALID_FIELD, ' +
      'details[].message=UNKNOWN_PLACEHOLDER:<field>:<placeholder>). ' +
      '문구는 평문으로 입력한다 — 발송 시 provider 별 escape 는 어댑터가 수행한다 ' +
      '(telegram MarkdownV2 / slack mrkdwn / discord 평문). ' +
      '생략하면 값을 유지하고 null 은 400 으로 거부한다.',
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  @IsOptionalNonNull()
  @IsObject()
  @Validate(LanguageHintsPlaceholderValidator)
  languageHints?: Record<string, string>;
}

// 근거:
//   - [채팅 채널 「봇 토큰 변경 단일 경로」](CLE-CHAT-CORE#봇-토큰-변경-단일-경로) bot token single-path
//   - [채팅 채널 「인바운드 서명 자료 변경」](CLE-CHAT-CORE#인바운드-서명-자료-변경) 회전 주체별 분기
//   - [채팅 채널 「R-CC-21 PATCH 는 비밀을 쓰지 않는다」](CLE-CHAT-CORE#r-cc-21-patch-는-비밀을-쓰지-않는다)
/**
 * PATCH 전용 `chatChannel` — **사용자가 보낸 비밀을 받지 않는다**.
 *
 * 생성용 {@link ChatChannelConfigDto} 와 딱 두 필드가 다르다:
 *
 * | 필드 | 생성 (POST) | 수정 (PATCH) |
 * |---|---|---|
 * | `botToken` | **필수** (`@IsString`) | **금지** (`@IsEmpty`) — 변경은 rotate 엔드포인트 |
 * | `inboundSigningPlaintext` | slack/discord **필수** (service 분기) | **금지** — 회전은 v1 미정의 |
 */
// 아래 세 단락은 **내부 서사**라 JSDoc 이 아니라 `//` 에 둔다 — 플러그인이
// `introspectComments` 로 JSDoc 을 공개 OpenAPI `description` 에 그대로 싣는다
// (`spec/conventions/swagger.md` 의 「JSDoc 은 공개 OpenAPI 로 나간다 — 내부 서사를 담지
// 않는다」 절, 2026-09-05 규약화. 선례: `schedule-response.dto.ts` ·
// `workspace-response.dto.ts`).
//
// **왜 `OmitType` 인가**: 상속만 하면 부모의 `@IsString()`(botToken 필수)이 그대로 따라와
// `@IsEmpty()` 와 충돌한다 — 값을 안 보내면 `@IsString()` 이, 보내면 `@IsEmpty()` 가 터져
// **어느 쪽으로도 통과할 수 없는 DTO** 가 된다. `OmitType` 은 그 두 필드의 상속 메타데이터를
// 떼어낸 뒤 새로 선언하게 해 준다.
//
// **왜 optional 로 두고 무시하지 않는가**: 사용자가 설정했다고 믿은 비밀을 말없이 버리게 된다 —
// R-CC-21 「기각한 대안」이 명시적으로 기각한 설계다. 거부가 아니라 침묵은 이 자원에 맞지 않는다.
//
// **왜 `Patch` 가 아니라 `Update` 인가**: 이 저장소에 `Patch` 접두 클래스는 0건이고 관례가
// `Create`/`Update` 축이다 (`UpdateTriggerDto` · `NotificationConfigDto`).
export class ChatChannelUpdateConfigDto extends OmitType(ChatChannelConfigDto, [
  'botToken',
  'inboundSigningPlaintext',
] as const) {
  // 근거:
  //   - [채팅 채널 「봇 토큰 변경 단일 경로」](CLE-CHAT-CORE#봇-토큰-변경-단일-경로)
  //   - [채팅 채널 「R-CC-21」](CLE-CHAT-CORE#r-cc-21-patch-는-비밀을-쓰지-않는다)
  @ApiPropertyOptional({
    description:
      '(PATCH 금지) Bot token 변경은 POST /api/triggers/:id/chat-channel/rotate-bot-token 만 사용한다. ' +
      'PATCH body 에 실리면 400 VALIDATION_ERROR — 24h grace 백업·전용 audit action·' +
      'chatChannelRotatedAt 갱신을 건너뛰기 때문이다.',
    writeOnly: true,
  })
  @IsOptional()
  @IsEmpty({
    message: CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES.botToken,
  })
  botToken?: string;

  // 근거: [채팅 채널 「인바운드 서명 자료 변경」](CLE-CHAT-CORE#인바운드-서명-자료-변경)
  @ApiPropertyOptional({
    description:
      '(PATCH 금지) provider-issued inbound signing 회전은 v1 미정의다. PATCH body 에 실리면 ' +
      '400 VALIDATION_ERROR — 필요하면 트리거를 삭제·재생성한다. ' +
      'telegram 의 server-issued 값은 본 필드와 무관하게 ' +
      'setupChannel() 이 자동 재발급한다.',
    writeOnly: true,
  })
  @IsOptional()
  @IsEmpty({
    message: CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES.inboundSigningPlaintext,
  })
  inboundSigningPlaintext?: string;
}
