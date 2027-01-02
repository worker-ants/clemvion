// OpenTelemetry는 다른 모듈을 import하기 전에 부트스트랩되어야 자동 계측이 정확하다.
import './instrumentation';
// undici dispatcher 의 autoSelectFamily 설정 — Node 22 + undici 의 IPv6 broken route
// ETIMEDOUT 회귀 fix. 모든 outbound fetch (TelegramClient / SlackClient / DiscordClient
// / LLM / HTTP node / cafe24 등) 가 자동 영향. instrumentation 직후 + AppModule import
// 전에 적용해야 NestJS module 의 fetch-using DI 가 새 dispatcher 사용.
import './bootstrap/undici-dispatcher';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Logger, type INestApplication } from '@nestjs/common';

// DeprecationWarning 의 발생 위치를 추적하려면 stack 이 필요한데, 기본
// process warning emitter 는 stack 을 한 줄로만 출력한다. 노드 옵션
// `--trace-deprecation` 없이도 항상 전체 stack 을 남기도록 핸들러를 설치.
process.on('warning', (warning: Error) => {
  if (warning.name === 'DeprecationWarning') {
    process.stderr.write(
      `[DeprecationWarning] ${warning.message}\n${warning.stack ?? ''}\n`,
    );
  }
});
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const cookieParser = require('cookie-parser') as () => (
  req: unknown,
  res: unknown,
  next: (err?: unknown) => void,
) => void;
import { AppModule } from './app.module';
import {
  createHooksBodyParsers,
  createGlobalBodyParsers,
  HOOKS_ROUTE_PREFIX,
} from './bootstrap/hooks-body-parser';
import {
  createProcedureBookBodyParser,
  PROCEDURE_BOOK_ROUTE_PREFIX,
} from './bootstrap/procedure-book-body-parser';
import {
  assertCorsOriginsConfigured,
  corsOriginCallback,
} from './common/utils/cors-origins';
import {
  buildDefaultCorsOptions,
  createWebChatCorsDelegate,
  parseWidgetOrigins,
  type CorsRequestLike,
} from './common/cors/web-chat-cors';
import { WebChatCorsOriginResolver } from './modules/web-chat-cors/web-chat-cors-origin.resolver';
import {
  assertProductionConfig,
  isFlagOn,
  isSwaggerEnabled,
} from './common/config/production-guards';
import { assertWorkspaceIdReflectionWorks } from './common/decorators/workspace-reflection-canary';
import {
  resolvePublicBaseUrl,
  shouldWarnPublicBaseIsPrivate,
} from './common/config/s3.config';
import { AppLogger, resolveLogFormat } from './common/logging/app-logger';
import { requestContextMiddleware } from './common/logging/request-context';
import { mailConfig, shouldWarnPlainSmtp } from './common/config/mail.config';
import { shouldWarnNotificationDnsGuardOff } from './common/utils/ssrf-safe-url.util';

/**
 * Swagger UI(`/docs`) 문서를 앱에 마운트한다 (CLE-API-SWAGGER). 호출 자체가 게이팅 대상 —
 * production 에서는 `isSwaggerEnabled` 가 false 이면 호출되지 않는다.
 */
function setupSwagger(app: INestApplication): void {
  const swaggerConfig = new DocumentBuilder()
    .setTitle('Clemvion API')
    .setDescription(
      [
        '워크플로우 자동화 플랫폼 Clemvion의 REST API 문서입니다.',
        '',
        '### 인증',
        '- 대부분의 엔드포인트는 JWT Bearer 토큰 인증이 필요합니다.',
        '- `/auth/login`, `/auth/register` 등 `@Public`으로 표시된 엔드포인트는 인증 없이 접근 가능합니다.',
        '- Refresh Token은 httpOnly 쿠키로 발급·관리됩니다.',
        '',
        '### 응답 포맷',
        '- 모든 성공 응답은 `{ data: ... }` 래퍼 형태로 전달됩니다.',
        '- 에러 응답은 `{ error: { code, message, requestId, details? } }` 형태를 따릅니다. `code`는 `VALIDATION_ERROR`, `AUTH_REQUIRED`, `FORBIDDEN`, `RESOURCE_NOT_FOUND`, `RESOURCE_CONFLICT`, `PAYLOAD_TOO_LARGE`, `INVALID_STATE`, `RATE_LIMITED`, `INTERNAL_ERROR` 등의 문자열 상수이며, `requestId`는 요청 추적용 UUID입니다.',
      ].join('\n'),
    )
    .setVersion('1.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'JWT access token (로그인 시 발급)',
      },
      'access-token',
    )
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        description:
          'External Interaction API 전용 토큰 — `iext_<JWT>` (per_execution) 또는 `itk_<opaque>` (per_trigger). [Spec EIA §3.3 / §8.3].',
      },
      'interaction-token',
    )
    .addTag('Auth', '회원가입, 로그인, 토큰 갱신 등 인증 관련 API')
    .addTag('Sessions', '활성 세션 조회·강제 종료, 로그인 이력 조회')
    .addTag('Users', '사용자 프로필')
    .addTag('Workspaces', '팀 워크스페이스, 멤버 및 초대 관리')
    .addTag('Workflows', '워크플로우 CRUD 및 실행/복제/내보내기/가져오기')
    .addTag('Nodes', '워크플로우 노드 관리')
    .addTag('Edges', '워크플로우 엣지(연결선) 관리')
    .addTag('Workflow Versions', '워크플로우 버전 이력')
    .addTag('Folders', '워크플로우 폴더 관리')
    .addTag('Executions', '워크플로우 실행 조회 및 제어')
    .addTag('Schedules', '워크플로우 스케줄(크론) 관리')
    .addTag('Triggers', '웹훅/외부 트리거 관리')
    .addTag('Notifications', '알림 조회 및 읽음 처리')
    .addTag('Alerts', '실행 실패율·지속시간·LLM 비용 기반 알림 규칙')
    .addTag('Audit Logs', '감사 로그')
    .addTag('Integrations', '외부 서비스 통합(OAuth/API Key) 관리')
    .addTag('Auth Configs', '하위 API용 커스텀 인증 설정')
    .addTag('LLM Config', 'LLM Provider 설정 관리')
    .addTag('Knowledge Base', '지식 베이스 및 문서 임베딩 관리')
    .addTag('Dashboard', '대시보드 요약/요약 리스트')
    .addTag('Statistics', '통계 및 리포트')
    .addTag('Hooks', '웹훅 수신 엔드포인트')
    .addTag('Health', '서비스 헬스 체크')
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('docs', app, document, {
    swaggerOptions: {
      persistAuthorization: true,
      tagsSorter: 'alpha',
      operationsSorter: 'alpha',
      docExpansion: 'none',
    },
  });
}

async function bootstrap() {
  // 부팅 판정의 로그부터 같은 형식으로 남도록 가장 먼저 바꾼다(CLE-OBS-LOGGING 「로그 형식」).
  const appLogger = new AppLogger({
    format: resolveLogFormat(process.env),
    service: process.env.OTEL_SERVICE_NAME || 'clemvion-backend',
  });
  Logger.overrideLogger(appLogger);
  const logger = new Logger('Bootstrap');
  // CLE-API-SWAGGER — 게이팅 판정을 부팅당 1회만 평가해 마운트·로그 두 곳이 동일 결정을 공유한다.
  const swaggerEnabled = isSwaggerEnabled(process.env);
  // Fail-closed (서명 비밀 · 암호화 키 · 보안 우회 플래그 + 기존 OAUTH/LLM stub): NODE_ENV=production
  // 에서 비보안 stub·미설정/예시 secret·위험 플래그가 켜진 채 기동하면 즉시 throw 한다.
  // 전 분기는 production-guards.ts 단위 테스트로 검증. (비-production 은 no-op.)
  assertProductionConfig(process.env);

  // ALLOW_PRIVATE_HOST_TARGETS 는 정당한 self-host 용도(VPC 내부 DB/SMTP 등,
  // 스펙 `CLE-NODE-INT-COMMON` 사설망 차단)가 있어 throw 가 아닌 warn 으로 분리한다 — 운영자가 의도적으로
  // 켰을 수 있으나 SSRF 표면을 넓히므로 가시화한다.
  if (
    process.env.NODE_ENV === 'production' &&
    isFlagOn(process.env.ALLOW_PRIVATE_HOST_TARGETS)
  ) {
    logger.warn(
      '[SECURITY] ALLOW_PRIVATE_HOST_TARGETS 활성 (production) — 사설/loopback 호스트 ' +
        '대상 outbound 가 허용됩니다. self-host 의도가 아니면 SSRF 위험이니 비활성화하고, ' +
        '의도적이라면 egress 방화벽/IP allowlist 를 반드시 병행하세요.',
    );
  }

  // 아바타 공개 URL 의 base 가 production 에서 loopback 을 가리키면, 업로드는 200 으로
  // **성공하고** 브라우저에서 이미지만 깨진다 — 증상이 원인에서 멀어 배포 뒤 한참 뒤에
  // 발견된다. 실제로 이 변수를 도입하면서 k8s prod/staging overlay 에 patch 를 빠뜨려
  // base 의 localhost 기본값이 실릴 뻔했다(리뷰 3라운드).
  //
  // `throw` 가 아니라 `warn` 인 이유는 위 ALLOW_PRIVATE_HOST_TARGETS 와 같다 — 단일 호스트
  // self-host 배포는 사설 주소가 정답일 수 있다. 판정은 운영자에게 남기고 가시화만 한다.
  //
  // 판정(`NODE_ENV` + 폴백 규칙 + 사설 주소 여부)은 `s3.config.ts` 의 순수 함수에 있다 —
  // 여기 인라인으로 두었더니 조합 전체를 어떤 테스트도 물지 못했다(리뷰 6라운드 실측:
  // `if (false && …)` 뮤턴트가 85건 GREEN 으로 생존). 부트스트랩 본문에는 판정을 두지 않는다.
  if (shouldWarnPublicBaseIsPrivate(process.env)) {
    logger.warn(
      `[CONFIG] S3_PUBLIC_BASE_URL 이 사설/loopback 주소입니다 ` +
        `(${resolvePublicBaseUrl(process.env)}) — 아바타 업로드는 성공하지만 브라우저가 ` +
        '이미지를 가져오지 못합니다. 공개 도메인/CDN 주소로 설정하세요. ' +
        '단일 호스트·사내망 self-host 라면 무시해도 됩니다.',
    );
  }

  // 시스템 메일의 STARTTLS 강제를 끈 운영 배포를 가시화한다. STARTTLS 를 지원하지 않는 사내
  // 릴레이처럼 정당한 용도가 있어 throw 하지 않는다(위 두 경고와 같은 기준). 판정은
  // `mail.config.ts` 의 순수 함수에 있다.
  if (shouldWarnPlainSmtp(process.env.NODE_ENV, mailConfig())) {
    logger.warn(
      '[SECURITY] MAIL_REQUIRE_TLS=false (production) — 시스템 메일이 STARTTLS 없이 평문 SMTP 로 ' +
        '나갈 수 있습니다. 인증 · 비밀번호 재설정 · 초대 링크와 SMTP 자격 증명이 노출될 수 있으니 ' +
        'STARTTLS 를 지원하지 않는 서버를 쓰는 경우에만 끄세요.',
    );
  }

  // 알림 웹훅 발송 직전 DNS 결과 검사를 끈 운영 배포를 가시화한다(CLE-T-M1P83C). 사설 IP 로 풀리는 내부 수신기에
  // 알림을 보내는 자체 설치 배포라는 정당한 용도가 있어 throw 하지 않는다(위 경고들과 같은 기준). 판정은
  // `ssrf-safe-url.util.ts` 의 순수 함수에 있다.
  if (shouldWarnNotificationDnsGuardOff(process.env)) {
    logger.warn(
      '[SECURITY] NOTIFICATION_ENFORCE_DNS_REBIND_GUARD=0 (production) — 알림 웹훅 발송 직전 DNS 결과 검사가 ' +
        '꺼졌습니다. 사설 IP 로 풀리는 호스트 이름에도 알림을 보냅니다. 내부 수신기에 보내는 자체 설치 배포가 ' +
        '아니면 이 값을 지우세요.',
    );
  }

  // 본문 파서를 직접 제어한다 (`bodyParser: false`). 이유: 라우트별 크기 한도 분리 —
  // `/api/hooks/*` 인증 webhook 은 1MB(WH-NF-02 옵션 C), 그 외 라우트는 100KB 기본 방어선.
  // Nest 기본 파서를 켜둔 채 `app.use(json())` 같은 수동 파서를 추가하면, Nest 가 이를 감지해
  // **자기 전역 파서 등록을 건너뛰어** non-hooks 라우트 본문이 미파싱(req.body=undefined)되는
  // 함정이 있다 — 그래서 전역 파서까지 명시 등록한다. 두 파서 모두 rawBody 를 보존한다.
  //
  // rawBody 비고: `rawBody: true` 옵션 대신 `captureRawBody`(verify) 가 `req.rawBody` 를 채운다.
  // NestJS `RawBodyRequest<T>` 타입 소비처(`AuthConfigsService.verifyWebhookRequest`,
  // Slack/Discord inbound)는 그대로 `req.rawBody` 를 읽어 정상 동작한다(json/form 파서가 채우므로
  // — 기존 Nest 기본 파서와 동일 content-type 커버리지). e2e J(HMAC 512KB)가 이 경로 회귀 검증.
  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
    logger: appLogger,
  });
  const configService = app.get(ConfigService);

  // `RolesGuard` 의 멤버십 검증 대상 판별이 의존하는 reflection 이 아직 동작하는지
  // 확인한다. 깨지면 검증이 **조용히** 건너뛰어져 cross-tenant 결함이 되살아나므로,
  // 조용히 새는 대신 기동을 멈춘다(fail-closed). `assertProductionConfig` 와 별도
  // 단계인 이유·근거 전문은 `common/decorators/workspace-reflection-canary.ts`.
  assertWorkspaceIdReflectionWorks(app);

  // 요청 ID 를 만드는 미들웨어. 본문 파서가 낸 오류의 로그와 응답도 같은 ID 를 쓰도록 파서보다 먼저 등록한다.
  app.use(requestContextMiddleware);

  // hooks(1MB)를 먼저 등록해 `/api/hooks/*` 를 1MB 로 파싱(req._body 세팅) → 후행 전역 파서는
  // body-parser 의 idempotency 가드로 hooks 재파싱을 skip. 그 외 라우트는 전역 100KB 적용.
  // 공개 webhook 의 32KB 추가 제한은 PublicWebhookThrottleGuard 가 파싱 후 별도 적용.
  // (Spec 12-webhook §6·§8.)
  app.use(HOOKS_ROUTE_PREFIX, ...createHooksBodyParsers());
  // 절차집 만들기 · 초안 저장 · 가져오기 · 검증만 1MB 로 읽는다(NERV CLE-SOP-BOOK REQ-SOPBOOK-035). 나머지 절차집 요청은
  // 그대로 넘겨 아래 전역 파서가 100KB 로 읽는다.
  app.use(PROCEDURE_BOOK_ROUTE_PREFIX, createProcedureBookBodyParser());
  app.use(...createGlobalBodyParsers());

  // Cloudflare(또는 단일 reverse proxy) 한 단계 뒤에서 동작하므로 hop 1 만
  // 신뢰한다. `true` 로 두면 임의의 X-Forwarded-For 헤더가 그대로 받아들여져
  // ThrottlerGuard 등 req.ip 기반 로직이 우회된다. CF-Connecting-IP 는 별도
  // 헬퍼(auth/utils/client-ip) 에서 1순위로 추출하며, origin 단에서
  // Cloudflare IP 대역 외 직접 접근을 차단하는 게 본 설정의 전제 조건이다.
  const expressInstance = app.getHttpAdapter().getInstance() as {
    disable: (header: string) => void;
    set: (key: string, value: unknown) => void;
  };
  expressInstance.set('trust proxy', 1);
  expressInstance.disable('x-powered-by');

  // Cookie parser
  app.use(cookieParser());

  // Global prefix
  app.setGlobalPrefix('api');

  // Swagger (CLE-API-SWAGGER) — non-production 전용. production 에서는 무인증 API 표면
  // 정찰(엔드포인트·DTO 구조 노출)을 막기 위해 기본 미노출하며,
  // ENABLE_SWAGGER_IN_PROD=true opt-in 으로만 켠다. 게이팅 판정(isSwaggerEnabled)은
  // production-guards 단위 테스트로 검증한다.
  if (swaggerEnabled) {
    setupSwagger(app);
  }

  // CORS (W-1: 다중 도메인 allowlist + production fail-closed).
  // 우선순위: CORS_ORIGINS (콤마 구분) → FRONTEND_URL → wildcard (dev/test 만).
  // 경로-스코프 delegate (단일 레이어): /api/hooks/* 무제한, /api/external/* 워크스페이스 allowlist,
  // 그 외 기존 동작(frontend allowlist + credentials). SoT: spec/7-channel-web-chat/4-security §2.
  assertCorsOriginsConfigured();
  const webChatCorsResolver = app.get(WebChatCorsOriginResolver);
  const webChatCorsDelegate = createWebChatCorsDelegate({
    widgetOrigins: parseWidgetOrigins(process.env.WEB_CHAT_WIDGET_ORIGINS),
    resolveAllowlist: (executionId) =>
      webChatCorsResolver.resolveAllowlist(executionId),
    // 비-웹채팅 경로 옵션은 순수 팩토리로 추출(W3) — exposedHeaders(X-Deleted-Count)
    // 회귀가 web-chat-cors.spec 단위 테스트로 실제 보호된다.
    defaultOptions: () => buildDefaultCorsOptions(corsOriginCallback),
  });
  app.enableCors(
    (
      req: CorsRequestLike,
      cb: (err: Error | null, options?: unknown) => void,
    ) => webChatCorsDelegate(req, cb),
  );

  // workflow-resumable-execution Phase 1.2 — Graceful Shutdown.
  // Nest lifecycle 훅 (`onModuleDestroy` / `onApplicationShutdown`) 이
  // SIGTERM 시 호출되도록 활성. SoT: spec/5-system/4-execution-engine.md §11.
  // 본 호출이 없으면 `ShutdownStateService.onApplicationShutdown` 이 SIGTERM
  // 도착해도 트리거되지 않아 in-flight node execution 이 SERVER_INTERRUPTED
  // 로 마킹되지 못한다.
  app.enableShutdownHooks();

  const port = configService.get<number>('app.port') || 3011;
  await app.listen(port);
  logger.log(`Application running on port ${port}`);
  if (swaggerEnabled) {
    logger.log(`Swagger docs available at http://localhost:${port}/docs`);
  }
}
void bootstrap();
