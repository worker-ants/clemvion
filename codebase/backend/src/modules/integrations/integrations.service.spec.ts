import {
  HttpException,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import type { Brackets } from 'typeorm';
import {
  IntegrationsService,
  IntegrationCredentialsUnreadableError,
  buildIntegrationMeta,
  type PublicIntegration,
} from './integrations.service';
import {
  assertMatchesContract,
  contractForDto,
} from '../../shared/testing/response-contract';
import {
  PreviewTestResultDto,
  TestConnectionResultDto,
} from './dto/responses/integration-response.dto';
import { Integration } from './entities/integration.entity';
import { CONNECTION_REF_KEYS } from './node-integration-refs';
import { ExecutionLookupScope } from './execution-lookup-scope';
import {
  INTEGRATION_USER_PARAM,
  integrationVisibilityClause,
} from './integration-visibility';
import { AUDIT_ACTIONS } from '../audit-logs/audit-action.const';
import { Workspace } from '../workspaces/entities/workspace.entity';
import { WorkspaceMember } from '../workspaces/entities/workspace-member.entity';
import {
  UNREADABLE_KEY,
  UNREADABLE_ORIGINAL_KEY,
} from './services/credentials-transformer';
import { SERVICE_REGISTRY } from './services/service-registry';
import { createTransport } from 'nodemailer';
import {
  EMAIL_HOST_BLOCKED_MESSAGE,
  checkSmtpHost,
} from '../../nodes/integration/send-email/smtp-host-guard';
import {
  SSRF_GUARD_FAILED_CLIENT_MESSAGE,
  SsrfBlockedError,
} from '../../common/utils/ssrf/outbound-guard';
import {
  CONNECTION_TEST_MAX_CONCURRENCY,
  CONNECTION_TEST_MAX_PER_USER,
} from './connection-test-queue';
import { testDatabaseConnection } from './database-connection-tester';
import { MCP_ERROR_MESSAGE_MAX_LEN } from '../mcp/mcp-error-codes';
import { testHttpConnection } from './http-connection-tester';
import {
  type FakeWebhookServer,
  startFakeWebhookServer,
} from '../../nodes/integration/_ops/__test-utils__/fake-webhook-server';
import { setEnvForEach, withEnv } from '../../shared/testing/env';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));
// SSRF 가드는 별도 unit spec(smtp-host-guard.spec.ts)이 검증한다. 여기서는
// 실제 DNS 조회를 피하기 위해 모킹하고, 호출 여부·분기만 제어한다.
jest.mock('../../nodes/integration/send-email/smtp-host-guard', () => ({
  ...jest.requireActual('../../nodes/integration/send-email/smtp-host-guard'),
  checkSmtpHost: jest.fn().mockResolvedValue(null),
}));
// Database · HTTP 테스터 자체는 각자의 unit spec 이 검증한다. 여기서는 dispatchTest 배선만 본다 —
// 실제 DB 접속 · fetch 를 피하려고 모킹한다(기본값은 성공).
jest.mock('./database-connection-tester', () => ({
  testDatabaseConnection: jest
    .fn()
    .mockResolvedValue({ success: true, message: 'Connection successful' }),
}));
jest.mock('./http-connection-tester', () => ({
  testHttpConnection: jest
    .fn()
    .mockResolvedValue({ success: true, message: 'Connection successful' }),
}));

type Mock = jest.Mock;

const NODE_ID = '22222222-2222-4222-8222-222222222222';
const LITERAL_USE = { nodeId: NODE_ID, fromExpression: false };

function makeIntegration(overrides: Partial<Integration> = {}): Integration {
  const base: Integration = {
    id: 'int-1',
    workspaceId: 'ws-1',
    serviceType: 'google',
    name: 'My Google',
    authType: 'oauth2',
    credentials: {
      access_token: 'ya29-secret',
      refresh_token: 'refresh-secret',
      account_email: 'user@example.com',
      scopes: ['https://www.googleapis.com/auth/drive'],
    },
    scope: 'personal',
    status: 'connected',
    statusReason: null,
    tokenExpiresAt: null,
    lastUsedAt: null,
    lastRotatedAt: null,
    lastError: null,
    createdBy: 'user-1',
    createdAt: new Date(),
    updatedAt: new Date(),
  } as Integration;
  return { ...base, ...overrides };
}

function makeQueryBuilder(result: {
  count?: number;
  many?: unknown[];
  raw?: unknown[];
}): Record<string, Mock> {
  const qb: Record<string, Mock> = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    groupBy: jest.fn().mockReturnThis(),
    innerJoin: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getCount: jest.fn().mockResolvedValue(result.count ?? 0),
    getMany: jest.fn().mockResolvedValue(result.many ?? []),
    getRawMany: jest.fn().mockResolvedValue(result.raw ?? []),
  };
  return qb;
}

function isBrackets(value: unknown): value is Brackets {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { whereFactory?: unknown }).whereFactory === 'function'
  );
}

/**
 * QueryBuilder mock 이 받은 `Brackets` 를 펼쳐 조건 SQL 과 파라미터로 돌려준다. SQL 을 실행하지 않고 조건의 모양만 본다.
 * 실제 PostgreSQL 에서 맞는 행은 `integration-usage-mcp.e2e-spec.ts` 가 본다.
 */
function expandBrackets(brackets: Brackets): {
  sql: string;
  params: Record<string, unknown>;
} {
  const parts: string[] = [];
  const params: Record<string, unknown> = {};
  const builder: Record<string, unknown> = {};
  const add =
    (glue: string) =>
    (condition: string | Brackets, values?: Record<string, unknown>) => {
      let piece: string;
      if (typeof condition === 'string') {
        piece = condition;
      } else {
        const inner = expandBrackets(condition);
        piece = `(${inner.sql})`;
        Object.assign(params, inner.params);
      }
      parts.push(parts.length > 0 ? `${glue} ${piece}` : piece);
      Object.assign(params, values);
      return builder;
    };
  builder.where = add('');
  builder.orWhere = add('OR');
  builder.andWhere = add('AND');
  brackets.whereFactory(builder as never);
  return { sql: parts.join(' '), params };
}

describe('IntegrationsService', () => {
  let service: IntegrationsService;
  let integrationRepo: Record<string, Mock>;
  let usageLogRepo: Record<string, Mock>;
  let nodeRepo: Record<string, Mock>;
  let workspacesService: { getMemberRole: Mock };
  let oauthServiceMock: {
    begin: Mock;
    consumePreviewToken: Mock;
  };
  let auditLogsService: { record: Mock };
  let mcpTestConnection: { test: Mock };
  let mcpToolList: { list: Mock };
  let integrationCacheBus: { publish: Mock };
  let dataSource: { transaction: Mock; query: Mock };
  let actionRequiredNotifier: { notify: Mock };
  /**
   * `dataSource.transaction` 이 콜백에 넘기는 매니저. `findOne` 은 쓰기 잠금 도우미(`lockForIntegrationWrite`)의
   * 워크스페이스 · 멤버십 읽기다. 기본은 둘 다 있다.
   */
  let txManager: { getRepository: Mock; findOne: Mock; save: Mock };
  let integration: Integration;

  beforeEach(() => {
    integration = makeIntegration();

    integrationRepo = {
      findOne: jest.fn().mockResolvedValue(integration),
      create: jest
        .fn()
        .mockImplementation((data) => ({ ...integration, ...data })),
      save: jest
        .fn()
        .mockImplementation((entity) => Promise.resolve(entity as Integration)),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      // 삭제는 `delete` 로 한다 — 그 `affected` 가 «내가 지웠는가» 의 판별자다(동시 DELETE 의 진 쪽은
      // 0행이라 404 로 끝나야 한다).
      delete: jest.fn().mockResolvedValue({ affected: 1, raw: [] }),
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(makeQueryBuilder({ count: 0, many: [] })),
    };

    usageLogRepo = {
      create: jest.fn().mockImplementation((data: unknown) => data),
      save: jest.fn().mockResolvedValue(undefined),
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(makeQueryBuilder({ many: [], raw: [] })),
    };

    nodeRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValue(makeQueryBuilder({ raw: [] })),
    };

    workspacesService = {
      getMemberRole: jest.fn().mockResolvedValue('member'),
    };

    oauthServiceMock = {
      begin: jest
        .fn()
        .mockResolvedValue({ authUrl: 'https://example.com', state: 'abc' }),
      consumePreviewToken: jest.fn(),
    };
    auditLogsService = { record: jest.fn().mockResolvedValue(undefined) };
    mcpTestConnection = {
      test: jest
        .fn()
        .mockResolvedValue({ success: true, message: 'Connection successful' }),
    };
    mcpToolList = {
      list: jest
        .fn()
        .mockResolvedValue({ ok: true, items: [], truncated: false }),
    };
    integrationCacheBus = { publish: jest.fn().mockResolvedValue(undefined) };
    // `rotate()` 의 임계 구간은 `dataSource.transaction` 안에서 돈다 — 그 안의
    // `manager.getRepository()` 는 같은 mock repo 를 돌려준다(모듈 형제
    // `integration-oauth.service.spec.ts` 와 같은 패턴).
    txManager = {
      getRepository: jest.fn().mockReturnValue(integrationRepo),
      findOne: jest.fn().mockResolvedValue({ id: 'locked-row' }),
      // 생성은 `manager.save(Integration, entity)` 로 저장한다. 저장소 mock 으로 넘겨 기존 단언을 그대로 쓴다.
      save: jest.fn((_target: unknown, entity: unknown) =>
        integrationRepo.save(entity),
      ),
    };
    dataSource = {
      transaction: jest
        .fn()
        .mockImplementation(
          async (cb: (manager: typeof txManager) => unknown) => cb(txManager),
        ),
      // 개인 통합의 실행 시점 판정 사실(`loadExecutionUseFacts`). 기본은 작성자 = 소유자(`user-1`) · 소유자가 멤버다.
      query: jest
        .fn()
        .mockResolvedValue([
          { workflow_author_id: 'user-1', owner_is_member: true },
        ]),
    };

    actionRequiredNotifier = { notify: jest.fn().mockResolvedValue(undefined) };

    service = new IntegrationsService(
      integrationRepo as never,
      usageLogRepo as never,
      nodeRepo as never,
      workspacesService as never,
      oauthServiceMock as never,
      auditLogsService as never,
      mcpTestConnection as never,
      integrationCacheBus as never,
      dataSource as never,
      actionRequiredNotifier as never,
      mcpToolList as never,
    );
  });

  // -----------------------------------------------------------------
  // findById / masking
  // -----------------------------------------------------------------
  describe('findById', () => {
    it('masks secret credential fields', async () => {
      const result = await service.findById('int-1', 'ws-1', 'user-1');
      expect(result.credentials.access_token).toBe('********');
      expect(result.credentials.account_email).toBe('user@example.com');
    });

    it('throws NotFoundException when missing', async () => {
      integrationRepo.findOne.mockResolvedValue(null);
      await expect(
        service.findById('missing', 'ws-1', 'user-1'),
      ).rejects.toThrow(NotFoundException);
    });

    // -----------------------------------------------------------------
    // meta.appType — safe-to-expose hints derived from credentials.
    // FE uses this to decide Reauthorize button visibility for Cafe24
    // Private apps without ever touching the encrypted credentials blob.
    // -----------------------------------------------------------------
    describe('meta.appType', () => {
      it('returns "private" for Cafe24 Private rows', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            credentials: {
              mall_id: 'myshop',
              app_type: 'private',
              client_id: 'cid',
              client_secret: 'csec',
            },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.meta).toEqual({ appType: 'private' });
      });

      it('returns "public" for Cafe24 Public rows', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            credentials: {
              mall_id: 'myshop',
              app_type: 'public',
              access_token: 'tok',
            },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.meta).toEqual({ appType: 'public' });
      });

      it('returns null for non-cafe24 service types', async () => {
        // Default makeIntegration uses serviceType='google'.
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.meta).toEqual({ appType: null });
      });

      it('returns null when cafe24 credentials have unexpected app_type', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            credentials: { mall_id: 'shop', app_type: 'bogus' },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.meta).toEqual({ appType: null });
      });

      it('returns null when credentials are unreadable (no decrypt → no peek)', async () => {
        // Unreadable credentials sentinel — toPublic short-circuits to a
        // reconnect-required row and meta must not leak any peek either.
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            credentials: { __unreadable: true } as unknown as Record<
              string,
              unknown
            >,
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.meta).toEqual({ appType: null });
        // Sanity: status flips to error/needs_reauth on unreadable.
        expect(result.credentialsStatus).toBe('needs_reauth');
      });

      it('returns null for makeshop (no app_type — confidential single form)', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'makeshop',
            authType: 'oauth2',
            credentials: {
              shop_uid: 'myshop',
              client_id: 'cid',
              client_secret: 'csec',
              access_token: 'tok',
              refresh_token: 'rtok',
              scopes: ['store.read'],
              expires_at: '2026-06-04T00:00:00Z',
            },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.meta).toEqual({ appType: null });
      });
    });

    // -----------------------------------------------------------------
    // appUrl — Cafe24 Private 통합 한정. 상세 페이지의 Cafe24 App URL 카드가
    // Cafe24 Developers 의 "앱 URL" 갱신 안내에 노출하는 actionable URL.
    // spec/2-navigation/4-integration.md §4.2 + §9.1 + Rationale "Cafe24
    // App URL 상세 페이지 표시".
    // -----------------------------------------------------------------
    describe('appUrl', () => {
      const ORIGINAL_APP_URL = process.env.APP_URL;
      beforeEach(() => {
        process.env.APP_URL = 'https://app.example.com';
      });
      afterAll(() => {
        if (ORIGINAL_APP_URL === undefined) {
          delete process.env.APP_URL;
        } else {
          process.env.APP_URL = ORIGINAL_APP_URL;
        }
      });

      it('returns full App URL for Cafe24 Private with installToken', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            installToken: 'AbCdEfGhIjKlMnOpQrStUv',
            credentials: {
              mall_id: 'myshop',
              app_type: 'private',
              client_id: 'cid',
              client_secret: 'csec',
            },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.appUrl).toBe(
          'https://app.example.com/api/3rd-party/cafe24/install/AbCdEfGhIjKlMnOpQrStUv',
        );
      });

      it('returns null for Cafe24 Private when installToken is null (TTL 만료)', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            installToken: null,
            credentials: {
              mall_id: 'myshop',
              app_type: 'private',
              client_id: 'cid',
              client_secret: 'csec',
            },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.appUrl).toBeNull();
      });

      it('returns null for Cafe24 Public (App URL 흐름 미사용)', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            installToken: null,
            credentials: {
              mall_id: 'myshop',
              app_type: 'public',
              access_token: 'tok',
            },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.appUrl).toBeNull();
      });

      it('returns null for non-cafe24 service types', async () => {
        // Default makeIntegration uses serviceType='google'.
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.appUrl).toBeNull();
      });

      it('does NOT expose installToken as a top-level field (식별자 분산 방지)', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            installToken: 'AbCdEfGhIjKlMnOpQrStUv',
            credentials: {
              mall_id: 'myshop',
              app_type: 'private',
              client_id: 'cid',
              client_secret: 'csec',
            },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(
          (result as unknown as Record<string, unknown>).installToken,
        ).toBeUndefined();
      });

      it('trims trailing slash from APP_URL when building App URL', async () => {
        process.env.APP_URL = 'https://app.example.com/';
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            installToken: 'AbCdEfGhIjKlMnOpQrStUv',
            credentials: {
              mall_id: 'myshop',
              app_type: 'private',
              client_id: 'cid',
              client_secret: 'csec',
            },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.appUrl).toBe(
          'https://app.example.com/api/3rd-party/cafe24/install/AbCdEfGhIjKlMnOpQrStUv',
        );
      });

      it('returns null when credentials are unreadable even for cafe24 private', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            installToken: 'AbCdEfGhIjKlMnOpQrStUv',
            credentials: { __unreadable: true } as unknown as Record<
              string,
              unknown
            >,
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.appUrl).toBeNull();
      });

      it('builds the makeshop ShopStore install App URL when installToken is present (Phase 3)', async () => {
        process.env.APP_URL = 'https://app.example.com';
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'makeshop',
            authType: 'oauth2',
            installToken: 'AbCdEfGhIjKlMnOpQrStUv',
            credentials: {
              shop_uid: 'myshop',
              client_id: 'cid',
              client_secret: 'csec',
              access_token: 'tok',
              refresh_token: 'rtok',
              scopes: ['store.read'],
              expires_at: '2026-06-04T00:00:00Z',
            },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.appUrl).toBe(
          'https://app.example.com/api/3rd-party/makeshop/install/AbCdEfGhIjKlMnOpQrStUv',
        );
      });

      it('returns null appUrl for makeshop without an installToken', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'makeshop',
            authType: 'oauth2',
            installToken: null,
            credentials: {
              shop_uid: 'myshop',
              client_id: 'cid',
              client_secret: 'csec',
              access_token: 'tok',
              refresh_token: 'rtok',
              scopes: ['store.read'],
            },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.appUrl).toBeNull();
      });
    });

    // -----------------------------------------------------------------
    // autoRefresh — derived field for UI 분기 (attention 술어·헤더 보조 라벨).
    // spec/2-navigation/4-integration.md §9.1 + Rationale "자동 갱신 통합을
    // attention 술어에서 제외 (2026-05-17)" + spec/1-data-model.md §2.10
    // 응답 DTO 전용 derived 필드. `ServiceDefinition.supportsTokenAutoRefresh`
    // 에서 매 응답 시점에 계산되며 DB 컬럼이 아니다.
    // -----------------------------------------------------------------
    // CLE-T-M2FG35 — `consecutiveNetworkFailures` 는 health 판정의 내부 카운터라 응답에 싣지 않는다.
    // 프런트 참조가 0곳이었고 `installToken` 처럼 entity spread 뒤에 뺀다.
    describe('consecutiveNetworkFailures', () => {
      it.each([
        ['읽을 수 있는 행', { access_token: 'tok' }],
        ['복호화하지 못한 행', { [UNREADABLE_KEY]: true }],
      ])('%s의 응답에 싣지 않는다', async (_label, credentials) => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            credentials: credentials as Record<string, unknown>,
            consecutiveNetworkFailures: 3,
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result).not.toHaveProperty('consecutiveNetworkFailures');
      });
    });

    // CLE-T-NNENG8 — 재설치 대기 표시는 24시간 동안만 유효하다(`isReinstallRequestActive`). 응답은 유효할 때만 값을 싣고
    // 만료됐으면 `null` 이다 — 상세 화면의 안내 배너는 이 값만 보므로 판정을 서버 한곳에서 한다.
    describe('reinstallRequestedAt', () => {
      const HOUR = 60 * 60 * 1000;
      const MINUTE = 60 * 1000;
      const cafe24Private = (reinstallRequestedAt: Date | null) =>
        makeIntegration({
          serviceType: 'cafe24',
          authType: 'oauth2',
          credentials: {
            mall_id: 'myshop',
            app_type: 'private',
            client_id: 'cid',
            client_secret: 'csec',
          },
          reinstallRequestedAt,
        });

      it('표시가 없으면 null 이다', async () => {
        integrationRepo.findOne.mockResolvedValue(cafe24Private(null));
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.reinstallRequestedAt).toBeNull();
      });

      it('표시가 23시간 59분 지났으면 그 시각을 싣는다', async () => {
        const at = new Date(Date.now() - (24 * HOUR - MINUTE));
        integrationRepo.findOne.mockResolvedValue(cafe24Private(at));
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.reinstallRequestedAt).toBe(at);
      });

      it('표시가 24시간을 넘었으면 값이 남아 있어도 null 이다', async () => {
        integrationRepo.findOne.mockResolvedValue(
          cafe24Private(new Date(Date.now() - (24 * HOUR + MINUTE))),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.reinstallRequestedAt).toBeNull();
      });

      it('복호화하지 못한 행(credentials_unreadable)도 같은 규칙을 따른다', async () => {
        const fresh = new Date(Date.now() - HOUR);
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            credentials: { __unreadable: true } as never,
            reinstallRequestedAt: fresh,
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        // 읽을 수 없는 행이어도 표시 자체는 평문 컬럼이다.
        expect(result.credentialsStatus).toBe('needs_reauth');
        expect(result.reinstallRequestedAt).toBe(fresh);
      });
    });

    describe('autoRefresh', () => {
      it('returns true for cafe24 (refresh_token + auto-refresh worker)', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            credentials: { mall_id: 'myshop', app_type: 'public' },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.autoRefresh).toBe(true);
      });

      it('returns false for google (갱신 경로가 없어 만료를 주의 필요에 드러낸다 — CLE-T-81270P)', async () => {
        // Default makeIntegration uses serviceType='google'.
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.autoRefresh).toBe(false);
      });

      it('returns true for makeshop (auth-code + refresh rotation — spec §5.9)', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'makeshop',
            authType: 'oauth2',
            credentials: {
              shop_uid: 'myshop',
              client_id: 'cid',
              client_secret: 'csec',
              access_token: 'tok',
              refresh_token: 'rtok',
              scopes: ['store.read'],
              expires_at: '2026-06-04T00:00:00Z',
            },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.autoRefresh).toBe(true);
      });

      it('returns false for github (Refresh ✗ — spec §10.3 long-lived token)', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({ serviceType: 'github', authType: 'oauth2' }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.autoRefresh).toBe(false);
      });

      it('returns false for non-OAuth service types (http/api_key 등)', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({ serviceType: 'http', authType: 'api_key' }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.autoRefresh).toBe(false);
      });

      it('returns true for cafe24 Private 도 동일 (mall-aware refresh 가 동작 — autoRefresh=true 유지)', async () => {
        // Private/Public 무관하게 cafe24 는 refresh_token + Cafe24ApiClient
        // 자동 갱신 메커니즘을 동일하게 사용한다.
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            credentials: { mall_id: 'myshop', app_type: 'private' },
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.autoRefresh).toBe(true);
      });

      it('returns false for unknown service_type (service registry 미등록)', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'unknown-provider',
            authType: 'api_key',
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.autoRefresh).toBe(false);
      });

      it('returns false for unreadable credentials (status=error 분기에서도 일관되게 false 가 아닌 service 정의 기반)', async () => {
        // credsUnreadable 분기는 status='error', credentialsStatus='needs_reauth'
        // 로 전이하지만, autoRefresh 는 service 정의에만 의존하므로 cafe24 면
        // 여전히 true 가 자연스럽다 (UI 는 어차피 error 상태로 분기하여
        // Reauthorize/재인증 흐름을 우선시).
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            credentials: { __unreadable: true } as unknown as Record<
              string,
              unknown
            >,
          }),
        );
        const result = await service.findById('int-1', 'ws-1', 'user-1');
        expect(result.autoRefresh).toBe(true);
      });
    });
  });

  // -----------------------------------------------------------------
  // testConnection
  // -----------------------------------------------------------------
  describe('testConnection', () => {
    it('returns success for valid credentials', async () => {
      const result = await service.testConnection('int-1', 'ws-1', 'user-1');
      expect(result.success).toBe(true);
    });

    it('throws NotFoundException for missing integration', async () => {
      integrationRepo.findOne.mockResolvedValue(null);
      await expect(
        service.testConnection('missing', 'ws-1', 'user-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('자격증명을 복호화하지 못하면 테스터를 부르지 않고 INTEGRATION_CREDENTIALS_UNREADABLE', async () => {
      const entityProbe = jest.fn();
      service.registerEntityTester('cafe24', entityProbe);
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'cafe24',
          credentials: { __unreadable: true } as unknown as Record<
            string,
            unknown
          >,
        }),
      );

      const result = await service.testConnection('int-1', 'ws-1', 'user-1');

      expect(result).toMatchObject({
        success: false,
        code: 'INTEGRATION_CREDENTIALS_UNREADABLE',
      });
      expect(entityProbe).not.toHaveBeenCalled();
    });

    it.each([
      ['login failed: token=fake-value', 'login failed: ***'],
      ['access_token is missing', 'access_token is missing'],
      // 먼저 자르면 닫는 `@` 가 없어져 값을 알아보지 못하는 길이다.
      [
        `${'x'.repeat(MCP_ERROR_MESSAGE_MAX_LEN - 30)} https://fake:${'f'.repeat(40)}@example.com`,
        `${'x'.repeat(MCP_ERROR_MESSAGE_MAX_LEN - 30)} https://***@example.com`,
      ],
    ])(
      'entity tester 의 실패 문구에서 자격 증명을 가린다 (%#)',
      async (message, expected) => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({ serviceType: 'cafe24' }),
        );
        service.registerEntityTester(
          'cafe24',
          jest.fn().mockResolvedValue({
            success: false,
            message,
            code: 'CAFE24_API_ERROR',
          }),
        );

        await expect(
          service.testConnection('int-1', 'ws-1', 'user-1'),
        ).resolves.toEqual({
          success: false,
          message: expected,
          code: 'CAFE24_API_ERROR',
        });
      },
    );

    it('uses registered entity-aware tester for matching service_type — wins over dispatchTest', async () => {
      const cafe24Integration = makeIntegration({
        serviceType: 'cafe24',
        authType: 'oauth2',
        credentials: {
          mall_id: 'myshop',
          app_type: 'public',
          access_token: 't',
          refresh_token: 'r',
          scopes: ['mall.read_product'],
          expires_at: new Date(Date.now() + 1e7).toISOString(),
          cafe24_operator_id: 'op-1',
        },
      });
      integrationRepo.findOne.mockResolvedValue(cafe24Integration);

      const probe = jest.fn().mockResolvedValue({
        success: false,
        message: 'expired',
        code: 'CAFE24_AUTH_FAILED',
      });
      service.registerEntityTester('cafe24', probe);

      const result = await service.testConnection('int-1', 'ws-1', 'user-1');

      expect(probe).toHaveBeenCalledWith(cafe24Integration);
      expect(result).toEqual({
        success: false,
        message: 'expired',
        code: 'CAFE24_AUTH_FAILED',
      });
    });

    it('warns when registerEntityTester overwrites an existing registration (drift detection)', async () => {
      const warnSpy = jest
        .spyOn(
          (service as unknown as { logger: { warn: Mock } }).logger,
          'warn',
        )
        .mockImplementation(() => undefined);

      const first = jest
        .fn()
        .mockResolvedValue({ success: true, message: 'first' });
      const second = jest
        .fn()
        .mockResolvedValue({ success: true, message: 'second' });

      service.registerEntityTester('cafe24', first);
      expect(warnSpy).not.toHaveBeenCalled();

      service.registerEntityTester('cafe24', second);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("service_type='cafe24'"),
      );

      warnSpy.mockRestore();
    });

    it('falls through to dispatchTest when no entity tester is registered for the service_type', async () => {
      const cafe24Integration = makeIntegration({
        serviceType: 'cafe24',
        authType: 'oauth2',
        credentials: {
          mall_id: 'myshop',
          app_type: 'public',
          access_token: 't',
          refresh_token: 'r',
          scopes: ['mall.read_product'],
          expires_at: new Date(Date.now() + 1e7).toISOString(),
          cafe24_operator_id: 'op-1',
        },
      });
      integrationRepo.findOne.mockResolvedValue(cafe24Integration);

      // No entity tester registered — fallback path returns structural success.
      const result = await service.testConnection('int-1', 'ws-1', 'user-1');
      expect(result.success).toBe(true);
    });

    it('rejects pending_install integration with INTEGRATION_INCOMPLETE — no entity tester or dispatch call', async () => {
      // spec/2-navigation/4-integration.md §9.1 + Rationale "연결 테스트 endpoint
      // 의 `pending_install` 가드 — 응답 형식 (2026-05-18)". Token is not yet
      // issued, so an external probe is meaningless; the guard runs before the
      // entity tester / dispatchTest path.
      const pendingCafe24 = makeIntegration({
        serviceType: 'cafe24',
        authType: 'oauth2',
        status: 'pending_install',
        credentials: {
          mall_id: 'myshop',
          app_type: 'private',
          client_id: 'cid',
          client_secret: 'csecret',
          // No access_token / refresh_token — typical pending_install shape.
        },
      });
      integrationRepo.findOne.mockResolvedValue(pendingCafe24);

      const probe = jest.fn();
      service.registerEntityTester('cafe24', probe);

      const result = await service.testConnection('int-1', 'ws-1', 'user-1');

      expect(probe).not.toHaveBeenCalled();
      expect(result).toEqual({
        success: false,
        code: 'INTEGRATION_INCOMPLETE',
        message: expect.stringContaining('pending_install'),
      });
      // 값 vs 선언 — `code` 는 여기서 실제로 나가는데 `TestConnectionResultDto` 가 오랫동안
      // **선언하지 않고** 있었다(`spec/2-navigation/4-integration.md §9.1` 은 이미 문서화 중).
      // 자매 `/api/model-configs/:id/test` 가 정확히 이 배선이 없어서 3층 필드명 불일치를
      // 놓쳤으므로, 같은 배치에서 형제 엔드포인트도 같은 그물에 넣는다.
      //
      // 성공 경로는 아래 «mcp 성공 응답은 …» 케이스가 같은 그물에 넣는다 — MCP 성공 응답이 싣는
      // `capabilities`·`serverInfo`·`preview` 가 선언되기 전에는 걸면 그 자리에서 RED 였다.
      assertMatchesContract(
        result,
        await contractForDto(TestConnectionResultDto),
      );
    });

    it('mcp 성공 응답은 capability 미리보기 필드 셋까지 선언과 일치한다', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'mcp',
          authType: 'bearer_token',
          credentials: { url: 'https://mcp.example.com', token: 'abc' },
        }),
      );
      mcpTestConnection.test.mockResolvedValueOnce({
        success: true,
        message: 'Connection successful',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 's', version: '1' },
        preview: {
          toolCount: 3,
          resourceSupported: true,
          promptSupported: false,
        },
      });

      const result = await service.testConnection('int-1', 'ws-1', 'user-1');

      expect(result).toMatchObject({
        success: true,
        preview: { toolCount: 3 },
      });
      // 테스터를 mock 하므로 `preview` 안쪽 키 이름은 여기서 내가 적은 것이다 — 그 이름을 실제
      // 생산자(`McpTestConnectionService`)에게서 받는 대조는 `integrations.controller.wire.spec.ts` 가 한다.
      assertMatchesContract(
        result,
        await contractForDto(TestConnectionResultDto),
      );
    });

    it('[형제 대조] MCP 필드 셋의 선언이 PreviewTestResultDto 와 같다', async () => {
      // 두 엔드포인트는 같은 `dispatchTest` 결과를 돌려준다. 한쪽 선언만 약해져도(예: `preview` 를 열린 맵으로) 값 대조는
      // 전부 통과한다 — 검증자는 열린 맵 안을 보지 않는다(뮤턴트로 확인). 두 선언의 갈림을 잡는 자리가 여기다.
      const [ours, sibling] = await Promise.all([
        contractForDto(TestConnectionResultDto),
        contractForDto(PreviewTestResultDto),
      ]);
      for (const key of ['capabilities', 'serverInfo', 'preview']) {
        // 양쪽에서 함께 사라져도 아래 대조는 통과한다 — 존재를 먼저 본다.
        expect(ours.schema.properties?.[key]).toBeDefined();
        expect(ours.schema.properties?.[key]).toStrictEqual(
          sibling.schema.properties?.[key],
        );
        expect((ours.schema.required ?? []).includes(key)).toBe(
          (sibling.schema.required ?? []).includes(key),
        );
      }
    });

    it('pending_install guard is service_type-agnostic — same response for non-cafe24 row', async () => {
      // The guard checks status only; future providers adopting pending_install
      // inherit the protection automatically.
      const pendingHttp = makeIntegration({
        serviceType: 'http',
        authType: 'api_key',
        status: 'pending_install',
        credentials: { api_key: 'k' },
      });
      integrationRepo.findOne.mockResolvedValue(pendingHttp);

      const result = await service.testConnection('int-1', 'ws-1', 'user-1');

      expect(result).toEqual({
        success: false,
        code: 'INTEGRATION_INCOMPLETE',
        message: expect.stringContaining('pending_install'),
      });
    });
  });

  // -----------------------------------------------------------------
  // listMcpTools
  // -----------------------------------------------------------------
  describe('listMcpTools', () => {
    const mcpIntegration = (overrides: Partial<Integration> = {}) =>
      makeIntegration({
        serviceType: 'mcp',
        authType: 'bearer_token',
        credentials: { url: 'https://mcp.example.com', token: 'secret-token' },
        status: 'connected',
        ...overrides,
      });
    const list = () => service.listMcpTools('int-1', 'ws-1', 'user-1');
    const failure = async () => {
      const err = await list().then(
        () => undefined,
        (err_: unknown) => err_,
      );
      if (!(err instanceof HttpException)) throw new Error('not rejected');
      return { status: err.getStatus(), body: err.getResponse() };
    };

    it('저장된 자격 증명으로 읽은 목록을 돌려주고 활동 로그와 통합 상태를 건드리지 않는다', async () => {
      const items = [{ name: 'find', inputSchema: { type: 'object' } }];
      mcpToolList.list.mockResolvedValue({ ok: true, items, truncated: true });
      integrationRepo.findOne.mockResolvedValue(mcpIntegration());

      expect(await list()).toEqual({ items, truncated: true });
      expect(mcpToolList.list).toHaveBeenCalledWith('bearer_token', {
        url: 'https://mcp.example.com',
        token: 'secret-token',
      });
      expect(usageLogRepo.save).not.toHaveBeenCalled();
      expect(integrationRepo.update).not.toHaveBeenCalled();
      expect(integrationRepo.save).not.toHaveBeenCalled();
    });

    it.each([
      ['MCP 가 아니다', { serviceType: 'http' }, 'INTEGRATION_TYPE_MISMATCH'],
      [
        '연결됨이 아니다',
        { status: 'error', statusReason: 'auth_failed' },
        'INTEGRATION_NOT_CONNECTED',
      ],
      [
        '자격 증명을 복호화하지 못했다',
        { credentials: { __unreadable: true } },
        'INTEGRATION_CREDENTIALS_UNREADABLE',
      ],
    ] as Array<[string, Partial<Integration>, string]>)(
      '%s 이면 접속하지 않고 400',
      async (_name, overrides, code) => {
        integrationRepo.findOne.mockResolvedValue(mcpIntegration(overrides));
        expect(await failure()).toMatchObject({ status: 400, body: { code } });
        expect(mcpToolList.list).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['MCP_HTTPS_REQUIRED', 400],
      ['MCP_HOST_BLOCKED', 400],
      ['MCP_AUTH_FAILED', 400],
      ['MCP_CONNECT_FAILED', 502],
      ['MCP_LIST_FAILED', 502],
      ['MCP_TIMEOUT', 502],
    ])('%s 는 %i 다', async (code, status) => {
      integrationRepo.findOne.mockResolvedValue(mcpIntegration());
      mcpToolList.list.mockResolvedValue({ ok: false, code, message: 'fixed' });
      expect(await failure()).toEqual({
        status,
        body: { code, message: 'fixed' },
      });
      // 인증이 거절돼도 통합 상태를 바꾸지 않는다. 상태는 실행 중 호출만 바꾼다.
      expect(integrationRepo.update).not.toHaveBeenCalled();
      expect(usageLogRepo.save).not.toHaveBeenCalled();
    });

    it('연결 테스트와 동시 실행 상한을 나눠 쓴다', async () => {
      const settle = () => new Promise((resolve) => setImmediate(resolve));
      const releases: Array<() => void> = [];
      const held = (value: unknown) => () =>
        new Promise((resolve) => releases.push(() => resolve(value)));
      integrationRepo.findOne.mockResolvedValue(mcpIntegration());
      mcpToolList.list.mockImplementation(
        held({ ok: true, items: [], truncated: false }),
      );
      mcpTestConnection.test.mockImplementation(
        held({ success: true, message: 'Connection successful' }),
      );
      const all = [
        list(),
        service.testConnection('int-1', 'ws-1', 'user-1'),
        list(),
      ];
      await settle();
      expect(releases).toHaveLength(CONNECTION_TEST_MAX_CONCURRENCY);
      expect(mcpToolList.list).toHaveBeenCalledTimes(1);
      releases.shift()?.();
      await settle();
      expect(mcpToolList.list).toHaveBeenCalledTimes(2);
      for (const release of releases) release();
      await Promise.all(all);
    });
  });

  // -----------------------------------------------------------------
  // testConnection — email(SMTP) transport tester (Fix 2)
  // 종전엔 email 에 transport tester 가 없어 구조 검증만 통과하면 무조건
  // 성공으로 표시됐다. 이제 nodemailer verify() 로 실제 접속+인증을 검증한다.
  // -----------------------------------------------------------------
  describe('testConnection — email(SMTP)', () => {
    const mockedCreateTransport = createTransport as unknown as Mock;

    function makeEmailIntegration(): Integration {
      return makeIntegration({
        serviceType: 'email',
        authType: 'smtp',
        credentials: {
          host: 'smtp.example.com',
          port: 587,
          secure: 'starttls',
          username: 'user@example.com',
          password: 'app-password',
          default_from: 'user@example.com',
        },
      });
    }

    const mockedCheckSmtpHost = checkSmtpHost as unknown as Mock;

    beforeEach(() => {
      mockedCreateTransport.mockReset();
      mockedCheckSmtpHost.mockReset();
      mockedCheckSmtpHost.mockResolvedValue(null);
    });

    it('returns success when nodemailer verify() resolves', async () => {
      integrationRepo.findOne.mockResolvedValue(makeEmailIntegration());
      const verify = jest.fn().mockResolvedValue(true);
      const close = jest.fn();
      mockedCreateTransport.mockReturnValue({ verify, close });

      const result = await service.testConnection('int-1', 'ws-1', 'user-1');

      expect(result).toEqual({
        success: true,
        message: 'Connection successful',
      });
      // 실제 SMTP 검증이 수행됐는지 — verify 호출 + STARTTLS 매핑 확인.
      expect(verify).toHaveBeenCalledTimes(1);
      expect(mockedCreateTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'smtp.example.com',
          port: 587,
          secure: false,
          requireTLS: true,
          auth: { user: 'user@example.com', pass: 'app-password' },
        }),
      );
      expect(close).toHaveBeenCalled();
    });

    it('returns failure with EMAIL_CONNECT_FAILED when verify() rejects (auth failure)', async () => {
      integrationRepo.findOne.mockResolvedValue(makeEmailIntegration());
      const verify = jest
        .fn()
        .mockRejectedValue(
          new Error('Invalid login: 535 Authentication failed password=pw1'),
        );
      const close = jest.fn();
      mockedCreateTransport.mockReturnValue({ verify, close });

      const result = await service.testConnection('int-1', 'ws-1', 'user-1');

      expect(result.success).toBe(false);
      expect(result.code).toBe('EMAIL_CONNECT_FAILED');
      // 결과에는 자격 증명 꼴의 값을 가린 문구만 싣는다.
      expect(result.message).toBe(
        'Invalid login: 535 Authentication failed ***',
      );
      // 실패해도 transporter 는 닫아야 한다 (소켓 누수 방지).
      expect(close).toHaveBeenCalled();
    });

    it('does not attempt SMTP connection when a required field is missing (structural validation first)', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'email',
          authType: 'smtp',
          credentials: {
            host: 'smtp.example.com',
            port: 587,
            secure: 'starttls',
            username: 'user@example.com',
            // password 누락
            default_from: 'user@example.com',
          },
        }),
      );

      const result = await service.testConnection('int-1', 'ws-1', 'user-1');

      expect(result.success).toBe(false);
      expect(mockedCreateTransport).not.toHaveBeenCalled();
    });

    it('maps secure:"tls" to implicit TLS (secure:true, requireTLS:false)', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'email',
          authType: 'smtp',
          credentials: {
            host: 'smtp.example.com',
            port: 465,
            secure: 'tls',
            username: 'user@example.com',
            password: 'app-password',
            default_from: 'user@example.com',
          },
        }),
      );
      const verify = jest.fn().mockResolvedValue(true);
      mockedCreateTransport.mockReturnValue({ verify, close: jest.fn() });

      await service.testConnection('int-1', 'ws-1', 'user-1');

      expect(mockedCreateTransport).toHaveBeenCalledWith(
        expect.objectContaining({ secure: true, requireTLS: false }),
      );
    });

    it('previewTest (pre-save) also runs the real SMTP verify for email', async () => {
      const verify = jest.fn().mockResolvedValue(true);
      const close = jest.fn();
      mockedCreateTransport.mockReturnValue({ verify, close });

      const result = await service.previewTest('user-1', {
        serviceType: 'email',
        authType: 'smtp',
        credentials: {
          host: 'smtp.example.com',
          port: 587,
          secure: 'starttls',
          username: 'user@example.com',
          password: 'app-password',
          default_from: 'user@example.com',
        },
      });

      expect(result).toEqual({
        success: true,
        message: 'Connection successful',
      });
      expect(verify).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalled();
    });

    // CLE-T-FWSAJ4 — 차단 원문(host · IP)은 서버 경고 로그에만 남고 연결 테스트 응답에는 고정 문구만 간다.
    it('blocks a private/loopback host (no SMTP attempt) — guard on by default', async () => {
      mockedCheckSmtpHost.mockResolvedValue(
        new SsrfBlockedError(
          'hostname "169.254.169.254" resolves to a restricted network range',
        ),
      );
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'email',
          authType: 'smtp',
          credentials: {
            host: '169.254.169.254',
            port: 587,
            secure: 'starttls',
            username: 'user@example.com',
            password: 'app-password',
            default_from: 'user@example.com',
          },
        }),
      );

      try {
        const result = await service.testConnection('int-1', 'ws-1', 'user-1');

        expect(result).toEqual({
          success: false,
          code: 'EMAIL_HOST_BLOCKED',
          message: EMAIL_HOST_BLOCKED_MESSAGE,
        });
        // 차단 시 실제 SMTP 연결을 시도하지 않아야 한다.
        expect(mockedCreateTransport).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
          'SSRF block (email connection test): SSRF_BLOCKED: hostname "169.254.169.254" resolves to a restricted network range',
        );
      } finally {
        warn.mockRestore();
      }
    });

    // CLE-T-PTCRM4 — 연결할 때 푼 주소의 판정(getSocket)과 가드 고장 처리.
    it('transport 에 연결 시점 판정 getSocket 을 싣는다', async () => {
      integrationRepo.findOne.mockResolvedValue(makeEmailIntegration());
      const verify = jest.fn().mockResolvedValue(true);
      mockedCreateTransport.mockReturnValue({ verify, close: jest.fn() });

      await service.testConnection('int-1', 'ws-1', 'user-1');

      expect(mockedCreateTransport).toHaveBeenCalledWith(
        expect.objectContaining({ getSocket: expect.any(Function) }),
      );
    });

    it('연결할 때 막히면 EMAIL_HOST_BLOCKED 와 고정 문구를 내고 차단된 주소를 싣지 않는다', async () => {
      integrationRepo.findOne.mockResolvedValue(makeEmailIntegration());
      const blocked = new SsrfBlockedError(
        'hostname "smtp.example.com" resolved to restricted IP "10.0.0.7" at connect time',
      );
      const verify = jest.fn().mockRejectedValue(blocked);
      const close = jest.fn();
      mockedCreateTransport.mockReturnValue({ verify, close });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      try {
        const result = await service.testConnection('int-1', 'ws-1', 'user-1');

        expect(result).toEqual({
          success: false,
          code: 'EMAIL_HOST_BLOCKED',
          message: EMAIL_HOST_BLOCKED_MESSAGE,
        });
        expect(JSON.stringify(result)).not.toContain('10.0.0.7');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('10.0.0.7'));
        expect(close).toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });

    it('가드가 판정이 아닌 오류로 실패하면 EMAIL_CONNECT_FAILED 와 고정 문구를 내고 연결하지 않는다', async () => {
      integrationRepo.findOne.mockResolvedValue(makeEmailIntegration());
      mockedCheckSmtpHost.mockRejectedValueOnce(
        new Error('resolver exploded at 10.9.8.7'),
      );
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      try {
        const result = await service.testConnection('int-1', 'ws-1', 'user-1');

        expect(result).toEqual({
          success: false,
          code: 'EMAIL_CONNECT_FAILED',
          message: SSRF_GUARD_FAILED_CLIENT_MESSAGE,
        });
        expect(mockedCreateTransport).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('resolver exploded'),
        );
      } finally {
        warn.mockRestore();
      }
    });
  });

  // -----------------------------------------------------------------
  // reauthorize
  // -----------------------------------------------------------------
  describe('reauthorize', () => {
    it('delegates to OAuth service for OAuth integrations', async () => {
      const result = await service.reauthorize(
        'int-1',
        'ws-1',
        'user-1',
        'editor',
      );
      expect(result.authUrl).toBe('https://example.com');
      expect(oauthServiceMock.begin).toHaveBeenCalledWith(
        expect.objectContaining({
          service: 'google',
          mode: 'reauthorize',
          integrationId: 'int-1',
        }),
      );
      // OAuth 경로는 begin() 으로 위임만 하고 audit 를 남기지 않는다 — 실제 재인증
      // 완료(콜백)에서 기록되며, integration.reauthorized 는 non-OAuth reset 전용.
      expect(auditLogsService.record).not.toHaveBeenCalled();
      // Cafe24 가 아닌 서비스에는 서비스 정보를 싣지 않는다.
      expect(oauthServiceMock.begin.mock.calls[0][0]).not.toHaveProperty(
        'providerMeta',
      );
    });

    /**
     * CLE-T-WB7JPC — begin 의 cafe24 분기는 providerMeta.mall_id 를 먼저 검사한다. 옛 코드는 재인증에서 providerMeta 를
     * 넘기지 않아 Cafe24 Public 재인증이 `CAFE24_INVALID_MALL_ID` 로 거절됐다(추가 권한 요청은 2026-05-15 에 고침).
     */
    it('Cafe24 Public — credentials 의 mall_id · app_type 을 providerMeta 로 begin 에 넘긴다', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'cafe24',
          authType: 'oauth2',
          status: 'error',
          statusReason: 'auth_failed',
          credentials: {
            mall_id: 'gehrig0301',
            app_type: 'public',
            access_token: 't',
            refresh_token: 'r',
            scopes: ['mall.read_product', 'mall.read_order'],
          },
        }),
      );
      await service.reauthorize('int-1', 'ws-1', 'user-1', 'editor');
      expect(oauthServiceMock.begin).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        userId: 'user-1',
        service: 'cafe24',
        scopes: ['mall.read_product', 'mall.read_order'],
        mode: 'reauthorize',
        integrationId: 'int-1',
        providerMeta: { mall_id: 'gehrig0301', app_type: 'public' },
      });
      expect(integrationRepo.update).not.toHaveBeenCalled();
    });

    it('resets status for non-OAuth integrations', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'http',
          authType: 'api_key',
          status: 'error',
          statusReason: 'auth_failed',
        }),
      );
      const result = await service.reauthorize(
        'int-1',
        'ws-1',
        'user-1',
        'editor',
      );
      expect(result).toEqual({ authUrl: '', state: '' });
      expect(integrationRepo.save).not.toHaveBeenCalled();
      expect(integrationRepo.update).toHaveBeenCalledWith(
        { id: 'int-1', workspaceId: 'ws-1', scope: 'personal' },
        expect.objectContaining({ status: 'connected', statusReason: null }),
      );
    });

    /**
     * CLE-T-NNENG8 — Cafe24 Private 은 우리 서버가 OAuth 를 시작하지 못한다. 재인증은 재설치 대기 표시를 남기고
     * App URL 을 돌려준다. 사용자가 Cafe24 에서 「테스트 실행」을 누르면 App URL 이 표시를 보고 OAuth 로 보낸다.
     */
    describe('Cafe24 Private', () => {
      const privateCreds = {
        mall_id: 'gehrig0301',
        app_type: 'private',
        client_id: 'cid',
        client_secret: 'csec',
        access_token: 't',
        refresh_token: 'r',
        scopes: ['mall.read_product'],
      };
      let originalAppUrl: string | undefined;
      beforeEach(() => {
        originalAppUrl = process.env.APP_URL;
        process.env.APP_URL = 'https://app.example.com';
      });
      afterEach(() => {
        if (originalAppUrl === undefined) delete process.env.APP_URL;
        else process.env.APP_URL = originalAppUrl;
      });

      it.each([
        ['connected', null],
        ['error', 'auth_failed'],
        ['expired', 'token_expired'],
      ] as const)(
        'status=%s — begin 을 부르지 않고 재설치 대기 표시를 남긴 뒤 cafe24_private_pending 을 돌려준다',
        async (status, statusReason) => {
          integrationRepo.findOne.mockResolvedValue(
            makeIntegration({
              serviceType: 'cafe24',
              authType: 'oauth2',
              credentials: privateCreds,
              installToken: 'PreservedToken123456__',
              status,
              statusReason,
            }),
          );
          const before = Date.now();
          const result = await service.reauthorize(
            'int-1',
            'ws-1',
            'user-1',
            'editor',
          );
          expect(oauthServiceMock.begin).not.toHaveBeenCalled();
          expect(result).toEqual({
            mode: 'cafe24_private_pending',
            integrationId: 'int-1',
            appUrl:
              'https://app.example.com/api/3rd-party/cafe24/install/PreservedToken123456__',
            callbackUrl:
              'https://app.example.com/api/3rd-party/cafe24/callback',
          });
          // 판정한 행에만 · 바꾸는 컬럼만 쓴다. 상태와 사유는 건드리지 않는다.
          expect(integrationRepo.save).not.toHaveBeenCalled();
          expect(integrationRepo.update).toHaveBeenCalledTimes(1);
          const [where, changes] = integrationRepo.update.mock.calls[0] as [
            Record<string, unknown>,
            Record<string, unknown>,
          ];
          expect(where).toEqual({
            id: 'int-1',
            workspaceId: 'ws-1',
            scope: 'personal',
          });
          expect(Object.keys(changes)).toEqual(['reinstallRequestedAt']);
          expect(changes.reinstallRequestedAt).toBeInstanceOf(Date);
          expect(
            (changes.reinstallRequestedAt as Date).getTime(),
          ).toBeGreaterThanOrEqual(before);
        },
      );

      it('판정한 행이 그 사이 바뀌어 아무 행도 쓰지 못하면 404', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            credentials: privateCreds,
            installToken: 'PreservedToken123456__',
          }),
        );
        integrationRepo.update.mockResolvedValueOnce({ affected: 0 });
        await expect(
          service.reauthorize('int-1', 'ws-1', 'user-1', 'editor'),
        ).rejects.toMatchObject({ response: { code: 'RESOURCE_NOT_FOUND' } });
      });

      // 재설치 대기 표시를 남길 수 없는 Private 행은 begin 을 부르지 않고 서비스가 거절한다. begin 으로 넘기면
      // 원인과 상관없는 코드(`CAFE24_INVALID_MALL_ID` · `CAFE24_PRIVATE_APP_CREDENTIALS_REQUIRED`)가 났다(Task CLE-T-WB7JPC).
      it('설치 대기 행은 begin 을 부르지 않고 CAFE24_PRIVATE_APP_USE_TEST_RUN 으로 거절한다', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            credentials: privateCreds,
            installToken: 'PreservedToken123456__',
            status: 'pending_install',
          }),
        );
        const error = await service
          .reauthorize('int-1', 'ws-1', 'user-1', 'editor')
          .catch((err: Error) => err);
        expect(error).toBeInstanceOf(BadRequestException);
        expect(error).toMatchObject({
          response: { code: 'CAFE24_PRIVATE_APP_USE_TEST_RUN' },
        });
        expect(oauthServiceMock.begin).not.toHaveBeenCalled();
        expect(integrationRepo.update).not.toHaveBeenCalled();
        expect(integrationRepo.save).not.toHaveBeenCalled();
      });

      it.each([
        ['expired', 'install_timeout'],
        ['connected', null],
        ['pending_install', null],
      ] as const)(
        'install_token 이 없는 행(status=%s)은 begin 을 부르지 않고 CAFE24_PRIVATE_APP_INSTALL_TOKEN_MISSING 으로 거절한다',
        async (status, statusReason) => {
          integrationRepo.findOne.mockResolvedValue(
            makeIntegration({
              serviceType: 'cafe24',
              authType: 'oauth2',
              credentials: privateCreds,
              installToken: null,
              status,
              statusReason,
            }),
          );
          const error = await service
            .reauthorize('int-1', 'ws-1', 'user-1', 'editor')
            .catch((err: Error) => err);
          expect(error).toBeInstanceOf(BadRequestException);
          expect(error).toMatchObject({
            response: { code: 'CAFE24_PRIVATE_APP_INSTALL_TOKEN_MISSING' },
          });
          expect(oauthServiceMock.begin).not.toHaveBeenCalled();
          expect(integrationRepo.update).not.toHaveBeenCalled();
          expect(integrationRepo.save).not.toHaveBeenCalled();
        },
      );
    });

    it('records integration.reauthorized audit on non-OAuth reset', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'http',
          authType: 'api_key',
          status: 'error',
          statusReason: 'auth_failed',
        }),
      );
      await service.reauthorize('int-1', 'ws-1', 'user-1', 'editor');
      expect(auditLogsService.record).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'ws-1',
          userId: 'user-1',
          action: AUDIT_ACTIONS.INTEGRATION_REAUTHORIZED,
          resourceType: 'integration',
          resourceId: 'int-1',
          details: { mode: 'reset' },
        }),
      );
    });
  });

  // -----------------------------------------------------------------
  // update — name 변경 + audit
  // -----------------------------------------------------------------
  describe('update', () => {
    it('records integration.updated with name diff when the name changes', async () => {
      integrationRepo.findOne
        .mockResolvedValueOnce(makeIntegration({ name: 'My Google' })) // 판정
        .mockResolvedValueOnce(makeIntegration({ name: 'Renamed' })); // 쓰기 뒤 응답용
      const result = await service.update('int-1', 'ws-1', 'user-1', 'editor', {
        name: 'Renamed',
      });
      expect(result.name).toBe('Renamed');
      // 판정한 행에만 · 바꾸는 컬럼만 쓴다(엔티티 save 는 그 사이 바뀐 scope 를 되돌린다).
      expect(integrationRepo.update).toHaveBeenCalledWith(
        { id: 'int-1', workspaceId: 'ws-1', scope: 'personal' },
        {
          name: 'Renamed',
        },
      );
      expect(integrationRepo.save).not.toHaveBeenCalled();
      expect(auditLogsService.record).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'ws-1',
          userId: 'user-1',
          action: AUDIT_ACTIONS.INTEGRATION_UPDATED,
          resourceType: 'integration',
          resourceId: 'int-1',
          details: { name: { from: 'My Google', to: 'Renamed' } },
        }),
      );
    });

    it('does not record audit when nothing changes', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({ name: 'My Google' }),
      );
      await service.update('int-1', 'ws-1', 'user-1', 'editor', {});
      expect(auditLogsService.record).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when integration is absent', async () => {
      integrationRepo.findOne.mockResolvedValue(null);
      await expect(
        service.update('missing', 'ws-1', 'user-1', 'editor', { name: 'X' }),
      ).rejects.toThrow(NotFoundException);
      expect(auditLogsService.record).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------
  // remove / usage-block
  // -----------------------------------------------------------------
  describe('remove', () => {
    it('deletes when no usages exist', async () => {
      await service.remove('int-1', 'ws-1', 'user-1', 'editor');
      // 조건에 판정 근거인 scope 가 실린다 — 판정 뒤 scope 가 바뀌었으면 0행이다.
      expect(integrationRepo.delete).toHaveBeenCalledWith({
        id: 'int-1',
        workspaceId: 'ws-1',
        scope: 'personal',
      });
      expect(auditLogsService.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AUDIT_ACTIONS.INTEGRATION_DELETED,
        }),
      );
    });

    /**
     * 동시 DELETE 두 건 — 이 경로엔 락이 없어 둘 다 무락 조회·사용처 검사를 통과한다. 먼저 커밋한
     * 쪽이 행을 지우면 두 번째의 `DELETE` 는 0행이고, 그대로 진행하면 `integration.deleted` 감사가
     * 두 번 남는다(e2e 로 재현: 둘 다 204 · 감사 2건).
     */
    it('동시 삭제의 진 쪽(0행)은 404 이고 감사·broadcast 를 남기지 않는다', async () => {
      integrationRepo.delete.mockResolvedValueOnce({ affected: 0, raw: [] });

      await expect(
        service.remove('int-1', 'ws-1', 'user-1', 'editor'),
      ).rejects.toMatchObject({ response: { code: 'RESOURCE_NOT_FOUND' } });

      expect(auditLogsService.record).not.toHaveBeenCalled();
      expect(integrationCacheBus.publish).not.toHaveBeenCalled();
    });

    /**
     * 위 테스트의 **대조군**. `affected` 가 `null`·`undefined` 인 것은 드라이버가 «보고하지 않았다» 는
     * 뜻이지 «지우지 못했다» 가 아니다 — 그것을 0 과 같이 읽으면 정상 삭제를 404 로 뒤집는다.
     * 자매 함수 `rewriteTriggerConfigLocked` 가 같은 형태의 대조군을 갖는다.
     *
     * 이 대조군이 없으면 `affected === 0` 을 `!affected` 로 되돌리는 편집이 스위트를 그대로 통과한다 —
     * 형제 PR(#1371)에서 실제로 32건 전건 GREEN 으로 살아남았다.
     */
    it('affected 를 보고하지 않는 드라이버에서는 404 로 뒤집지 않는다', async () => {
      for (const affected of [undefined, null]) {
        auditLogsService.record.mockClear();
        integrationCacheBus.publish.mockClear();
        integrationRepo.delete.mockResolvedValueOnce({ affected, raw: [] });

        await expect(
          service.remove('int-1', 'ws-1', 'user-1', 'editor'),
        ).resolves.toBeUndefined();
        expect(auditLogsService.record).toHaveBeenCalled();
        expect(integrationCacheBus.publish).toHaveBeenCalled();
      }
    });

    it('broadcasts cache invalidation with the integration id', async () => {
      await service.remove('int-1', 'ws-1', 'user-1', 'editor');
      expect(integrationCacheBus.publish).toHaveBeenCalledWith('int-1');
    });

    it('일반 삭제의 감사 details 에는 나가기 · 제거의 키(mode · memberUserId)가 없다', async () => {
      await service.remove('int-1', 'ws-1', 'user-1', 'editor');
      expect(auditLogsService.record).toHaveBeenCalledWith(
        expect.objectContaining({
          details: { serviceType: 'google', name: 'My Google' },
        }),
      );
    });

    it('throws NotFoundException when the integration is absent', async () => {
      integrationRepo.findOne.mockResolvedValue(null);
      await expect(
        service.remove('missing', 'ws-1', 'user-1', 'editor'),
      ).rejects.toThrow(NotFoundException);
      // NotFound short-circuits before the usage-node query runs (post-⑦ the
      // remove()-local findOne is the sole existence gate).
      expect(nodeRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('reads the integration row only once (no duplicate findById — PR #633 후속 ⑦)', async () => {
      await service.remove('int-1', 'ws-1', 'user-1', 'editor');
      // remove() validates via findOne and calls queryUsageNodes directly,
      // so it must NOT re-read the integration row through getUsages→findById.
      expect(integrationRepo.findOne).toHaveBeenCalledTimes(1);
      // The usage-node query still runs.
      expect(nodeRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    it('does not broadcast when removal is blocked by usages', async () => {
      nodeRepo.createQueryBuilder.mockReturnValue(
        makeQueryBuilder({
          raw: [
            {
              node_id: 'n1',
              node_label: 'Send HTTP',
              node_type: 'http-request',
              workflow_id: 'w1',
              workflow_name: 'Workflow A',
              is_active: true,
              usage_kind: 'direct',
            },
          ],
        }),
      );
      await expect(
        service.remove('int-1', 'ws-1', 'user-1', 'editor'),
      ).rejects.toThrow(ConflictException);
      expect(integrationCacheBus.publish).not.toHaveBeenCalled();
    });

    it('throws ConflictException when usages exist', async () => {
      nodeRepo.createQueryBuilder.mockReturnValue(
        makeQueryBuilder({
          raw: [
            {
              node_id: 'n1',
              node_label: 'Send HTTP',
              node_type: 'http-request',
              workflow_id: 'w1',
              workflow_name: 'Workflow A',
              is_active: true,
              usage_kind: 'direct',
            },
          ],
        }),
      );
      await expect(
        service.remove('int-1', 'ws-1', 'user-1', 'editor'),
      ).rejects.toThrow(ConflictException);
      expect(integrationRepo.delete).not.toHaveBeenCalled();
    });

    it('blocks deletion when only an MCP reference exists', async () => {
      nodeRepo.createQueryBuilder.mockReturnValue(
        makeQueryBuilder({
          raw: [
            {
              node_id: 'n9',
              node_label: 'AI Agent',
              node_type: 'ai-agent',
              workflow_id: 'w1',
              workflow_name: 'Workflow A',
              is_active: true,
              usage_kind: 'mcp',
            },
          ],
        }),
      );
      await expect(
        service.remove('int-1', 'ws-1', 'user-1', 'editor'),
      ).rejects.toThrow(ConflictException);
      expect(integrationRepo.delete).not.toHaveBeenCalled();
    });
  });

  /** 일반 삭제와 나가기 · 제거의 삭제가 함께 쓰는 커밋 뒤 후처리(CLE-INT-DATA 「멤버가 나가거나 제거될 때」). */
  describe('finishIntegrationDeletion', () => {
    const deleted = { id: 'int-9', serviceType: 'cafe24', name: 'my-mall' };

    it('나가기 · 제거면 감사 details 에 member.removed 와 같은 mode · memberUserId 를 싣는다', async () => {
      await service.finishIntegrationDeletion(
        deleted,
        { workspaceId: 'ws-1', userId: 'admin-1' },
        { mode: 'removed', memberUserId: 'user-7' },
      );

      expect(auditLogsService.record).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        userId: 'admin-1',
        action: AUDIT_ACTIONS.INTEGRATION_DELETED,
        resourceType: 'integration',
        resourceId: 'int-9',
        details: {
          serviceType: 'cafe24',
          name: 'my-mall',
          mode: 'removed',
          memberUserId: 'user-7',
        },
      });
      expect(integrationCacheBus.publish).toHaveBeenCalledWith('int-9');
    });

    it('맥락이 없으면 일반 삭제와 같은 details 다', async () => {
      await service.finishIntegrationDeletion(deleted, {
        workspaceId: 'ws-1',
        userId: 'user-1',
      });
      expect(auditLogsService.record).toHaveBeenCalledWith(
        expect.objectContaining({
          details: { serviceType: 'cafe24', name: 'my-mall' },
        }),
      );
    });
  });

  // -----------------------------------------------------------------
  // getUsages
  // -----------------------------------------------------------------
  describe('getUsages', () => {
    it('throws NotFoundException when the integration is absent (cross-workspace leak defense)', async () => {
      integrationRepo.findOne.mockResolvedValue(null);
      await expect(
        service.getUsages('missing', 'ws-1', 'user-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('groups rows by workflow', async () => {
      nodeRepo.createQueryBuilder.mockReturnValue(
        makeQueryBuilder({
          raw: [
            {
              node_id: 'n1',
              node_label: 'Send',
              node_type: 'http-send',
              workflow_id: 'w1',
              workflow_name: 'Workflow A',
              is_active: true,
              usage_kind: 'direct',
            },
            {
              node_id: 'n2',
              node_label: 'Lookup',
              node_type: 'http-user',
              workflow_id: 'w1',
              workflow_name: 'Workflow A',
              is_active: true,
              usage_kind: 'direct',
            },
            {
              node_id: 'n3',
              node_label: 'Notify',
              node_type: 'http-send',
              workflow_id: 'w2',
              workflow_name: 'Workflow B',
              is_active: false,
              usage_kind: 'mcp',
            },
          ],
        }),
      );
      const usages = await service.getUsages('int-1', 'ws-1', 'user-1');
      expect(usages).toHaveLength(2);
      expect(usages[0].nodes).toHaveLength(2);
      expect(usages[1].isActive).toBe(false);
      // 회귀 차단: 그루핑 시 usageKind 필드가 노드별로 보존되어야 한다.
      expect(usages[0].nodes.map((n) => n.usageKind)).toEqual([
        'direct',
        'direct',
      ]);
      expect(usages[1].nodes[0].usageKind).toBe('mcp');
    });

    it('authorIsIntegrationOwner 는 워크플로우 작성자가 통합 소유자인지이고 작성자 id 는 싣지 않는다 (REQ-INTMGMT-057)', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({ createdBy: 'user-1' }),
      );
      const row = (workflowId: string, author: string | null) => ({
        node_id: `n-${workflowId}`,
        node_label: 'Send',
        node_type: 'send_email',
        workflow_id: workflowId,
        workflow_name: workflowId,
        is_active: true,
        workflow_author_id: author,
        usage_kind: 'direct',
      });
      const qb = makeQueryBuilder({
        raw: [row('w1', 'user-1'), row('w2', 'user-2'), row('w3', null)],
      });
      nodeRepo.createQueryBuilder.mockReturnValue(qb);

      const usages = await service.getUsages('int-1', 'ws-1', 'user-1');

      expect(
        usages.map((u) => [u.workflowId, u.authorIsIntegrationOwner]),
      ).toEqual([
        ['w1', true],
        ['w2', false],
        ['w3', false],
      ]);
      expect(qb.addSelect).toHaveBeenCalledWith(
        'w.created_by',
        'workflow_author_id',
      );
      expect(JSON.stringify(usages)).not.toContain('user-2');
    });

    it('exposes usageKind=direct for direct config.integrationId references', async () => {
      nodeRepo.createQueryBuilder.mockReturnValue(
        makeQueryBuilder({
          raw: [
            {
              node_id: 'n1',
              node_label: 'Send',
              node_type: 'http-send',
              workflow_id: 'w1',
              workflow_name: 'Workflow A',
              is_active: true,
              usage_kind: 'direct',
            },
          ],
        }),
      );
      const usages = await service.getUsages('int-1', 'ws-1', 'user-1');
      expect(usages).toHaveLength(1);
      expect(usages[0].nodes[0].usageKind).toBe('direct');
    });

    it('exposes usageKind=mcp for AI Agent config.mcpServers[].integrationId references', async () => {
      nodeRepo.createQueryBuilder.mockReturnValue(
        makeQueryBuilder({
          raw: [
            {
              node_id: 'n9',
              node_label: 'AI Agent',
              node_type: 'ai-agent',
              workflow_id: 'w1',
              workflow_name: 'Workflow A',
              is_active: true,
              usage_kind: 'mcp',
            },
          ],
        }),
      );
      const usages = await service.getUsages('int-1', 'ws-1', 'user-1');
      expect(usages).toHaveLength(1);
      expect(usages[0].nodes[0].usageKind).toBe('mcp');
    });

    it('keeps direct precedence when a node matches both direct and MCP (spec §7.1)', async () => {
      // spec §7.1: 한 노드가 직접 참조와 MCP 참조 양쪽에 해당하면 'direct' 우선.
      // 이는 SQL CASE 식이 결정한다 (CASE WHEN ->>'integrationId' = id THEN 'direct'
      // ELSE 'mcp'). mock 은 SQL 을 실행하지 않으므로 여기서는 "양쪽 매칭 시 SQL 이
      // 단일 raw row 를 usage_kind='direct' 로 반환한다" 는 상황을 시뮬레이션하고,
      // 매핑이 단일 'direct' 노드로 나오는지만 검증한다. CASE 식 자체의 실 DB 검증은
      // integration-usage-mcp.e2e-spec.ts (실 PostgreSQL @>/CASE) 가 담당한다.
      nodeRepo.createQueryBuilder.mockReturnValue(
        makeQueryBuilder({
          raw: [
            {
              node_id: 'nBoth',
              node_label: 'AI Agent (also direct)',
              node_type: 'ai-agent',
              workflow_id: 'w1',
              workflow_name: 'Workflow A',
              is_active: true,
              usage_kind: 'direct',
            },
          ],
        }),
      );
      const usages = await service.getUsages('int-1', 'ws-1', 'user-1');
      expect(usages).toHaveLength(1);
      expect(usages[0].nodes).toHaveLength(1);
      expect(usages[0].nodes[0].usageKind).toBe('direct');
    });

    it('matches SOP agent connection refs per service-type key on sop_agent nodes only (REQ-INTMGMT-017)', async () => {
      const qb = makeQueryBuilder({ raw: [] });
      nodeRepo.createQueryBuilder.mockReturnValue(qb);

      await service.getUsages('int-1', 'ws-1', 'user-1');

      const refCondition = qb.andWhere.mock.calls
        .map((c) => c[0] as unknown)
        .find(isBrackets);
      expect(refCondition).toBeDefined();
      const { sql, params } = expandBrackets(refCondition as Brackets);

      // 세 경로의 합집합이다. 연결 참조는 sop_agent 노드에서만, 서비스 유형 키마다 containment 로 찾는다.
      const probeParams = Object.keys(params).filter((name) =>
        sql.includes(`n.config @> :${name}::jsonb`),
      );
      expect(sql).toContain("n.config ->> 'integrationId' = :integrationId");
      expect(sql).toContain("n.config -> 'mcpServers' @> :mcpProbe::jsonb");
      // 키별 containment 는 연결 참조 노드 유형 조건 안에서만 OR 로 묶인다.
      expect(sql).toContain(
        ' OR (n.type IN (:...connectionNodeTypes) AND (' +
          probeParams
            .map((name) => `n.config @> :${name}::jsonb`)
            .join(' OR ') +
          '))',
      );
      expect(params.connectionNodeTypes).toEqual(['sop_agent']);
      // 키 목록의 정본은 CONNECTION_REF_KEYS 다. 키가 늘면 이 기대값도 따라간다(e2e 키별 케이스는 따로 갱신한다).
      expect(
        probeParams.map((name) => JSON.parse(params[name] as string)),
      ).toEqual(
        CONNECTION_REF_KEYS.map((key) => ({
          connections: { [key]: 'int-1' },
        })),
      );
    });

    it('orders usageKind precedence as direct, mcp, connection (REQ-INTMGMT-018)', async () => {
      const qb = makeQueryBuilder({ raw: [] });
      nodeRepo.createQueryBuilder.mockReturnValue(qb);

      await service.getUsages('int-1', 'ws-1', 'user-1');

      expect(qb.addSelect).toHaveBeenCalledWith(
        "CASE WHEN n.config ->> 'integrationId' = :integrationId THEN 'direct'" +
          " WHEN n.config -> 'mcpServers' @> :mcpProbe::jsonb THEN 'mcp'" +
          " ELSE 'connection' END",
        'usage_kind',
      );
    });
  });

  // -----------------------------------------------------------------
  // rotate
  // -----------------------------------------------------------------
  describe('rotate', () => {
    beforeEach(() => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'http',
          authType: 'api_key',
          credentials: {
            location: 'header',
            key_name: 'X-Api-Key',
            value: 'old-secret',
          },
        }),
      );
    });

    it('rejects OAuth rotation', async () => {
      integrationRepo.findOne.mockResolvedValue(makeIntegration());
      await expect(
        service.rotate('int-1', 'ws-1', 'user-1', 'member', {
          credentials: { access_token: 'new' },
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('merges credentials and marks rotated on success', async () => {
      const result = await service.rotate('int-1', 'ws-1', 'user-1', 'member', {
        credentials: { value: 'new-secret' },
      });
      expect(result.credentials.value).toBe('********');
      expect(integrationRepo.update).toHaveBeenCalledWith(
        { id: 'int-1' },
        expect.objectContaining({
          lastRotatedAt: expect.any(Date),
          status: 'connected',
          statusReason: null,
        }),
      );
      expect(integrationRepo.save).not.toHaveBeenCalled();
      expect(auditLogsService.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: AUDIT_ACTIONS.INTEGRATION_ROTATED }),
      );
    });

    it('확인하지 못한 연결 테스트(`verified: false`)도 교체를 막지 않는다', async () => {
      (testHttpConnection as unknown as Mock).mockResolvedValueOnce({
        success: true,
        verified: false,
        unverifiedReason: 'HTTP_BASE_URL_MISSING',
        message: 'not checked',
      });
      await service.rotate('int-1', 'ws-1', 'user-1', 'member', {
        credentials: { value: 'new-secret' },
      });
      expect(integrationRepo.update).toHaveBeenCalledWith(
        { id: 'int-1' },
        expect.objectContaining({ lastRotatedAt: expect.any(Date) }),
      );
    });

    /** 생성과 같은 검사다(CLE-T-WANRPY). 연결 테스트로 외부에 접속하기 전에 거부한다. */
    describe('`__` 로 시작하는 자격 증명 키', () => {
      const rotateWith = (credentials: Record<string, unknown>) =>
        service.rotate('int-1', 'ws-1', 'user-1', 'member', { credentials });

      it.each([
        ['읽을 수 있는 행', undefined],
        ['복호화하지 못한 행', { [UNREADABLE_KEY]: true }],
      ])(
        '%s — 400 으로 거부하고 접속 · 저장하지 않는다',
        async (_l, stored) => {
          if (stored) {
            integrationRepo.findOne.mockResolvedValue(
              makeIntegration({
                serviceType: 'http',
                authType: 'api_key',
                credentials: stored,
              }),
            );
          }
          const dispatch = jest.spyOn(
            service as unknown as { dispatchTest: () => Promise<unknown> },
            'dispatchTest',
          );
          await expect(
            rotateWith({
              location: 'header',
              key_name: 'X-Api-Key',
              value: 'new-secret',
              [UNREADABLE_KEY]: true,
            }),
          ).rejects.toMatchObject({
            status: 400,
            response: {
              code: 'VALIDATION_ERROR',
              details: [
                { field: 'credentials.__unreadable', code: 'INVALID_FIELD' },
              ],
            },
          });
          expect(dispatch).not.toHaveBeenCalled();
          expect(integrationRepo.update).not.toHaveBeenCalled();
        },
      );

      // 검사 순서는 404 → 403 → OAuth2 거부 → 예약 키다.
      it('역할 거부(403)를 먼저 본다', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({ scope: 'organization' }),
        );
        await expect(
          rotateWith({ [UNREADABLE_KEY]: true }),
        ).rejects.toMatchObject({ status: 403 });
      });

      it('OAuth2 통합의 교체 거부를 먼저 본다', async () => {
        integrationRepo.findOne.mockResolvedValue(makeIntegration());
        await expect(
          rotateWith({ [UNREADABLE_KEY]: true }),
        ).rejects.toMatchObject({
          response: { code: 'INTEGRATION_ROTATE_UNSUPPORTED' },
        });
      });
    });

    describe('HTTP 기본 헤더', () => {
      const storedWith = (default_headers: Record<string, unknown>) =>
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'http',
            authType: 'bearer_token',
            credentials: { token: 'old', default_headers },
          }),
        );

      it('보낼 수 없는 값으로 바꾸면 400 으로 거부하고 저장하지 않는다', async () => {
        storedWith({});
        await expect(
          service.rotate('int-1', 'ws-1', 'user-1', 'member', {
            credentials: { default_headers: { 'X-Count': 1 } },
          }),
        ).rejects.toMatchObject({
          status: 400,
          response: { code: 'INTEGRATION_INVALID_CREDENTIALS' },
        });
        expect(integrationRepo.update).not.toHaveBeenCalled();
      });

      it('이미 저장된 값은 보지 않아 토큰만 교체할 수 있다', async () => {
        storedWith({ 'X-Count': 1 });
        await expect(
          service.rotate('int-1', 'ws-1', 'user-1', 'member', {
            credentials: { token: 'new' },
          }),
        ).resolves.toBeDefined();
        expect(integrationRepo.update).toHaveBeenCalledWith(
          { id: 'int-1' },
          expect.objectContaining({
            credentials: { token: 'new', default_headers: { 'X-Count': 1 } },
          }),
        );
      });
    });

    // -----------------------------------------------------------------
    // 동시 rotate — 읽은 스냅샷이 아니라 **락 안에서 다시 읽은 행** 위에 머지한다.
    // 같은 모듈의 재인증 콜백(CONC H-3)과 같은 형태: 외부 호출(연결 테스트)은
    // 트랜잭션 밖, 쓰기만 `pessimistic_write` 안.
    // -----------------------------------------------------------------
    describe('동시 rotate (lost update)', () => {
      /** 요청 시작 시점의 행 — 이 스냅샷 위에 머지하면 동시 교체가 사라진다. */
      const stale = () =>
        makeIntegration({
          serviceType: 'http',
          authType: 'api_key',
          credentials: {
            location: 'header',
            key_name: 'X-Api-Key',
            value: 'old-secret',
          },
        });
      /** 연결 테스트가 도는 동안 **다른 rotate 가 커밋한** 행. */
      const committedByOther = () =>
        makeIntegration({
          serviceType: 'http',
          authType: 'api_key',
          credentials: {
            location: 'header',
            key_name: 'X-Other-Key', // ← 동시 요청이 바꾼 필드
            value: 'old-secret',
          },
        });

      it('연결 테스트 동안 다른 요청이 커밋한 필드를 되돌리지 않는다 — 락 안에서 다시 읽은 행 위에 머지', async () => {
        integrationRepo.findOne
          .mockResolvedValueOnce(stale()) // requireEntity
          .mockResolvedValueOnce(committedByOther()) // 락 안 재읽기
          .mockResolvedValueOnce(committedByOther()); // 저장 뒤 응답용

        await service.rotate('int-1', 'ws-1', 'user-1', 'member', {
          credentials: { value: 'new-secret' },
        });

        const [, changes] = integrationRepo.update.mock.calls[0] as [
          unknown,
          { credentials: Record<string, unknown> },
        ];
        // 이 요청이 바꾼 필드는 새 값이고,
        expect(changes.credentials.value).toBe('new-secret');
        // 동시 요청이 바꾼 필드는 **옛 스냅샷의 값으로 되돌아가지 않는다**.
        expect(changes.credentials.key_name).toBe('X-Other-Key');
      });

      it('임계 구간은 트랜잭션 + pessimistic_write 락이고, 연결 테스트는 그 밖에서 끝난다', async () => {
        const order: string[] = [];
        const httpTester = testHttpConnection as unknown as Mock;
        httpTester.mockImplementationOnce(async () => {
          order.push('test');
          return { success: true, message: 'ok' };
        });
        dataSource.transaction.mockImplementationOnce(
          async (cb: (m: { getRepository: Mock }) => unknown) => {
            order.push('tx');
            return cb({
              getRepository: jest.fn().mockReturnValue(integrationRepo),
            });
          },
        );

        await service.rotate('int-1', 'ws-1', 'user-1', 'member', {
          credentials: { value: 'new-secret' },
        });

        expect(order).toEqual(['test', 'tx']);
        const lockedRead = integrationRepo.findOne.mock.calls[1]?.[0] as {
          where?: { id?: string; workspaceId?: string };
          lock?: { mode?: string };
        };
        expect(lockedRead?.lock).toEqual({ mode: 'pessimistic_write' });
        // 락 안 재읽기도 workspaceId 로 스코핑된다 — 빠지면 다른 워크스페이스의
        // 동일 id 행까지 잠글 수 있다(테넌트 격리 붕괴). PK 단독 where 로
        // 완화해도 위 세 단언은 그대로 GREEN 이라 이 단언이 없으면 뮤테이션이
        // 탐지되지 않는다.
        expect(lockedRead?.where).toEqual({ id: 'int-1', workspaceId: 'ws-1' });
      });

      it('락 안에서 권한을 다시 본다 — 테스트 동안 organization 으로 바뀌었으면 비-admin 은 거부', async () => {
        integrationRepo.findOne
          .mockResolvedValueOnce(stale()) // 요청 시작: personal
          .mockResolvedValueOnce(
            makeIntegration({ ...committedByOther(), scope: 'organization' }),
          );

        await expect(
          service.rotate('int-1', 'ws-1', 'user-1', 'member', {
            credentials: { value: 'new-secret' },
          }),
        ).rejects.toMatchObject({ response: { code: 'ADMIN_REQUIRED' } });
        expect(integrationRepo.update).not.toHaveBeenCalled();
      });

      it('락 안 재검증이 실패하면 커밋하지 않는다 — 동시 요청이 필수 필드를 지운 행 위에 병합했을 때', async () => {
        // 요청 시작 시점(stale)은 구조적으로 유효하다 — 락 전 merge+validate 는 통과한다.
        // 그런데 연결 테스트가 도는 동안 다른 rotate 가 커밋한 행(락 안 재읽기 결과)은
        // 'location' 이 빠져 있다 — 병합해도 무효하다. `freshErrors` 재검증이 실제로
        // 이 행 위에서 도는지가 이 테스트의 판별점: 락 전 스냅샷만 검증하고 넘어가는
        // 코드라면(뮤테이션) 통과해 `update` 까지 호출된다.
        integrationRepo.findOne
          .mockResolvedValueOnce(stale()) // requireEntity
          .mockResolvedValueOnce(
            makeIntegration({
              serviceType: 'http',
              authType: 'api_key',
              credentials: {
                key_name: 'X-Other-Key',
                value: 'old-secret',
              },
            }),
          ); // 락 안 재읽기 — location 없음

        await expect(
          service.rotate('int-1', 'ws-1', 'user-1', 'member', {
            credentials: { value: 'new-secret' },
          }),
        ).rejects.toMatchObject({
          response: { code: 'INTEGRATION_INVALID_CREDENTIALS' },
        });
        expect(integrationRepo.update).not.toHaveBeenCalled();
      });
    });

    it('테스트 동안 행이 지워졌으면(update 0행) 404 — INSERT 로 되살리지 않고 감사 · broadcast 도 남기지 않는다', async () => {
      integrationRepo.update.mockResolvedValueOnce({ affected: 0 });

      await expect(
        service.rotate('int-1', 'ws-1', 'user-1', 'member', {
          credentials: { value: 'new-secret' },
        }),
      ).rejects.toMatchObject({
        response: { code: 'RESOURCE_NOT_FOUND' },
      });
      expect(integrationRepo.save).not.toHaveBeenCalled();
      expect(auditLogsService.record).not.toHaveBeenCalled();
      expect(integrationCacheBus.publish).not.toHaveBeenCalled();
    });

    it('update 는 1행을 바꿨는데 다시 읽기 전에 지워졌으면 404 — 감사 · broadcast 를 남기지 않는다', async () => {
      // requireEntity 와 락 안 재읽기는 행을 보고, **저장 뒤 다시 읽을 때만** 사라진다.
      const current = await integrationRepo.findOne({ where: { id: 'int-1' } });
      integrationRepo.findOne.mockReset();
      integrationRepo.findOne
        .mockResolvedValueOnce(current)
        .mockResolvedValueOnce(current)
        .mockResolvedValueOnce(null);

      await expect(
        service.rotate('int-1', 'ws-1', 'user-1', 'member', {
          credentials: { value: 'new-secret' },
        }),
      ).rejects.toMatchObject({
        response: { code: 'RESOURCE_NOT_FOUND' },
      });
      expect(integrationRepo.update).toHaveBeenCalledTimes(1);
      // 셋: requireEntity · 락 안 재읽기 · 저장 뒤 응답용.
      expect(integrationRepo.findOne).toHaveBeenCalledTimes(3);
      expect(auditLogsService.record).not.toHaveBeenCalled();
      expect(integrationCacheBus.publish).not.toHaveBeenCalled();
    });

    it('broadcasts cache invalidation after a successful rotation', async () => {
      const result = await service.rotate('int-1', 'ws-1', 'user-1', 'member', {
        credentials: { value: 'new-secret' },
      });
      expect(integrationCacheBus.publish).toHaveBeenCalledWith(result.id);
    });

    it('rejects org-scope rotation for non-admin', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'http',
          authType: 'api_key',
          scope: 'organization',
          credentials: {
            location: 'header',
            key_name: 'X-Api-Key',
            value: 'v',
          },
        }),
      );
      await expect(
        service.rotate('int-1', 'ws-1', 'user-1', 'member', {
          credentials: { value: 'v2' },
        }),
      ).rejects.toMatchObject({ response: { code: 'ADMIN_REQUIRED' } });
    });
  });

  // -----------------------------------------------------------------
  // requestScopes
  // -----------------------------------------------------------------
  describe('requestScopes', () => {
    it('merges existing + new scopes and delegates to OAuth service', async () => {
      await service.requestScopes('int-1', 'ws-1', 'user-1', 'member', {
        scopes: ['https://www.googleapis.com/auth/gmail.send'],
      });
      expect(oauthServiceMock.begin).toHaveBeenCalledWith(
        expect.objectContaining({
          service: 'google',
          mode: 'request_scopes',
          integrationId: 'int-1',
          scopes: expect.arrayContaining([
            'https://www.googleapis.com/auth/drive',
            'https://www.googleapis.com/auth/gmail.send',
          ]),
        }),
      );
    });

    it('rejects non-OAuth services', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'http',
          authType: 'api_key',
          credentials: { location: 'header', key_name: 'X', value: 'v' },
        }),
      );
      await expect(
        service.requestScopes('int-1', 'ws-1', 'user-1', 'member', {
          scopes: ['x'],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    /**
     * 회귀 보호 (2026-05-15) — 옛 코드는 cafe24 통합에서 begin 호출 시
     * providerMeta 누락으로 `CAFE24_INVALID_MALL_ID` 가 발생. cafe24 의
     * begin 검증부는 mall_id 를 providerMeta 에서 읽으므로 requestScopes 가
     * entity.credentials.mall_id 를 거쳐 전달해야 한다.
     */
    it('passes cafe24 mall_id/app_type as providerMeta for Public app', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'cafe24',
          authType: 'oauth2',
          credentials: {
            mall_id: 'gehrig0301',
            app_type: 'public',
            access_token: 't',
            refresh_token: 'r',
            scopes: ['mall.read_product'],
          },
        }),
      );
      await service.requestScopes('int-1', 'ws-1', 'user-1', 'member', {
        scopes: ['mall.read_store'],
      });
      expect(oauthServiceMock.begin).toHaveBeenCalledWith(
        expect.objectContaining({
          service: 'cafe24',
          mode: 'request_scopes',
          providerMeta: { mall_id: 'gehrig0301', app_type: 'public' },
        }),
      );
    });

    // 설치 토큰이 없는 Private 행(설치 시간 초과 등)은 재설치 대기 표시를 남길 곳도 begin 으로 갈 길도 없다.
    // begin 을 부르지 않고 서비스가 거절한다(Task CLE-T-WB7JPC).
    it('cafe24 Private 에 install_token 이 없으면 begin 을 부르지 않고 CAFE24_PRIVATE_APP_INSTALL_TOKEN_MISSING 으로 거절한다', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'cafe24',
          authType: 'oauth2',
          status: 'expired',
          statusReason: 'install_timeout',
          credentials: {
            mall_id: 'gehrig0301',
            app_type: 'private',
            client_id: 'cid',
            client_secret: 'csec',
            scopes: ['mall.read_product'],
          },
          installToken: null,
        }),
      );
      const error = await service
        .requestScopes('int-1', 'ws-1', 'user-1', 'member', {
          scopes: ['mall.read_store'],
        })
        .catch((err: Error) => err);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error).toMatchObject({
        response: { code: 'CAFE24_PRIVATE_APP_INSTALL_TOKEN_MISSING' },
      });
      expect(oauthServiceMock.begin).not.toHaveBeenCalled();
      expect(integrationRepo.update).not.toHaveBeenCalled();
      expect(integrationRepo.save).not.toHaveBeenCalled();
    });

    /**
     * 회귀 보호 (2026-05-15) — Cafe24 Private 은 우리 서버가 OAuth 를
     * 시작할 수 없으므로 begin 호출이 `CAFE24_PRIVATE_APP_USE_TEST_RUN`
     * 으로 거부됨. requestScopes 는 이 경로를 우회하고 기존 install_token
     * 을 재사용하는 `cafe24_private_pending` 응답을 반환한다.
     */
    it('cafe24 Private — bypasses begin and returns cafe24_private_pending with merged scopes written', async () => {
      const original = process.env.APP_URL;
      process.env.APP_URL = 'https://app.example.com';
      const integration = makeIntegration({
        serviceType: 'cafe24',
        authType: 'oauth2',
        credentials: {
          mall_id: 'gehrig0301',
          app_type: 'private',
          client_id: 'cid',
          client_secret: 'csec',
          access_token: 't',
          refresh_token: 'r',
          scopes: ['mall.read_product'],
        },
        installToken: 'PreservedToken123456__',
      });
      integrationRepo.findOne.mockResolvedValue(integration);
      try {
        const before = Date.now();
        const result = await service.requestScopes(
          'int-1',
          'ws-1',
          'user-1',
          'member',
          { scopes: ['mall.read_store', 'mall.read_product'] },
        );
        // Must NOT call begin — Private bypasses OAuth.
        expect(oauthServiceMock.begin).not.toHaveBeenCalled();
        // Returns the cafe24_private_pending shape with appUrl reusing
        // the existing installToken (so the URL stays registered in
        // Cafe24 Developers).
        expect(result).toMatchObject({
          mode: 'cafe24_private_pending',
          integrationId: 'int-1',
          appUrl:
            'https://app.example.com/api/3rd-party/cafe24/install/PreservedToken123456__',
          callbackUrl: 'https://app.example.com/api/3rd-party/cafe24/callback',
          scopesAdded: ['mall.read_store'],
        });
        // credentials.scopes 는 합쳐서 쓰되, 판정한 행에만 · 바꾸는 컬럼만 `update` 한다 — 엔티티 전체 `save()` 는 그
        // 사이 회전된 토큰(`credentials`)이나 `logUsage` 의 `lastUsedAt` 을 옛 값으로 되돌린다(lost update).
        expect(integrationRepo.save).not.toHaveBeenCalled();
        expect(integrationRepo.update).toHaveBeenCalledTimes(1);
        const [where, changes] = integrationRepo.update.mock.calls[0] as [
          Record<string, unknown>,
          Record<string, unknown>,
        ];
        expect(where).toEqual({
          id: 'int-1',
          workspaceId: 'ws-1',
          scope: 'personal',
        });
        expect(Object.keys(changes).sort()).toEqual([
          'credentials',
          'reinstallRequestedAt',
        ]);
        const creds = changes.credentials as Record<string, unknown>;
        expect(creds.scopes).toEqual(['mall.read_product', 'mall.read_store']);
        // 합치지 않는 자격 증명 필드는 그대로 싣는다.
        expect(creds.refresh_token).toBe('r');
        // CLE-T-NNENG8 — 재설치 대기 표시를 함께 남겨 App URL 이 OAuth 로 보내게 한다. 상태 · 사유는 건드리지 않는다.
        expect(changes.reinstallRequestedAt).toBeInstanceOf(Date);
        expect(
          (changes.reinstallRequestedAt as Date).getTime(),
        ).toBeGreaterThanOrEqual(before);
        expect(changes).not.toHaveProperty('status');
      } finally {
        if (original === undefined) delete process.env.APP_URL;
        else process.env.APP_URL = original;
      }
    });

    it('cafe24 Private — 판정한 행이 그 사이 바뀌어 아무 행도 쓰지 못하면 404', async () => {
      const original = process.env.APP_URL;
      process.env.APP_URL = 'https://app.example.com';
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'cafe24',
          authType: 'oauth2',
          credentials: {
            mall_id: 'gehrig0301',
            app_type: 'private',
            client_id: 'cid',
            client_secret: 'csec',
            scopes: ['mall.read_product'],
          },
          installToken: 'PreservedToken123456__',
        }),
      );
      integrationRepo.update.mockResolvedValueOnce({ affected: 0 });
      try {
        await expect(
          service.requestScopes('int-1', 'ws-1', 'user-1', 'member', {
            scopes: ['mall.read_store'],
          }),
        ).rejects.toMatchObject({ response: { code: 'RESOURCE_NOT_FOUND' } });
        // 행이 지워졌을 때 `save` 가 INSERT 를 시도하지 않는다.
        expect(integrationRepo.save).not.toHaveBeenCalled();
      } finally {
        if (original === undefined) delete process.env.APP_URL;
        else process.env.APP_URL = original;
      }
    });

    it('cafe24 Private 설치 대기 행 — scope 만 합치고 재설치 대기 표시는 남기지 않는다(App URL 이 이미 OAuth 로 보낸다)', async () => {
      const original = process.env.APP_URL;
      process.env.APP_URL = 'https://app.example.com';
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'cafe24',
          authType: 'oauth2',
          status: 'pending_install',
          credentials: {
            mall_id: 'gehrig0301',
            app_type: 'private',
            client_id: 'cid',
            client_secret: 'csec',
            scopes: ['mall.read_product'],
          },
          installToken: 'PreservedToken123456__',
        }),
      );
      try {
        const result = await service.requestScopes(
          'int-1',
          'ws-1',
          'user-1',
          'member',
          { scopes: ['mall.read_store'] },
        );
        expect(result).toMatchObject({ mode: 'cafe24_private_pending' });
        expect(integrationRepo.save).not.toHaveBeenCalled();
        expect(integrationRepo.update).toHaveBeenCalledTimes(1);
        const changes = integrationRepo.update.mock.calls[0][1] as Record<
          string,
          unknown
        >;
        expect(Object.keys(changes)).toEqual(['credentials']);
        expect((changes.credentials as Record<string, unknown>).scopes).toEqual(
          ['mall.read_product', 'mall.read_store'],
        );
      } finally {
        if (original === undefined) delete process.env.APP_URL;
        else process.env.APP_URL = original;
      }
    });
  });

  // -----------------------------------------------------------------
  // updateScope
  // -----------------------------------------------------------------
  describe('updateScope', () => {
    it('requires admin role', async () => {
      await expect(
        service.updateScope('int-1', 'ws-1', 'user-1', 'member', {
          scope: 'organization',
        }),
      ).rejects.toMatchObject({ response: { code: 'ADMIN_REQUIRED' } });
    });

    it('allows admin to change scope', async () => {
      integrationRepo.findOne
        .mockResolvedValueOnce(integration) // 판정
        .mockResolvedValueOnce({ ...integration, scope: 'organization' }); // 쓰기 뒤 응답용
      const result = await service.updateScope(
        'int-1',
        'ws-1',
        'user-1',
        'owner',
        { scope: 'organization' },
      );
      expect(result.scope).toBe('organization');
      expect(auditLogsService.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AUDIT_ACTIONS.INTEGRATION_SCOPE_CHANGED,
        }),
      );
    });

    /**
     * 조직 → 개인 전환(REQ-INTMGMT-067). `created_by` 가 통합 소유자가 되므로 그 사람의 멤버십을 생성과 같은 순서
     * (워크스페이스 → 멤버십)로 잠가 다시 읽는다.
     */
    describe('조직 → 개인', () => {
      const orgRow = () =>
        makeIntegration({ scope: 'organization', createdBy: 'creator-1' });

      it('워크스페이스 · 만든 사람의 멤버십을 잠근 뒤 조직 행에만 쓴다', async () => {
        integrationRepo.findOne
          .mockResolvedValueOnce(orgRow())
          .mockResolvedValueOnce({ ...orgRow(), scope: 'personal' });

        const result = await service.updateScope(
          'int-1',
          'ws-1',
          'admin-1',
          'admin',
          { scope: 'personal' },
        );

        expect(result.scope).toBe('personal');
        expect(dataSource.transaction).toHaveBeenCalledTimes(1);
        expect(txManager.findOne).toHaveBeenNthCalledWith(
          1,
          Workspace,
          expect.objectContaining({ lock: { mode: 'for_key_share' } }),
        );
        // 요청자(admin-1)가 아니라 통합을 만든 사람이다.
        expect(txManager.findOne).toHaveBeenNthCalledWith(
          2,
          WorkspaceMember,
          expect.objectContaining({
            where: { workspaceId: 'ws-1', userId: 'creator-1' },
            lock: { mode: 'pessimistic_read' },
          }),
        );
        expect(integrationRepo.update).toHaveBeenCalledWith(
          { id: 'int-1', workspaceId: 'ws-1', scope: 'organization' },
          { scope: 'personal' },
        );
        expect(auditLogsService.record).toHaveBeenCalledWith(
          expect.objectContaining({
            action: AUDIT_ACTIONS.INTEGRATION_SCOPE_CHANGED,
            details: { from: 'organization', to: 'personal' },
          }),
        );
      });

      it('만든 사람이 멤버가 아니면 409 INTEGRATION_OWNER_NOT_MEMBER 이고 통합 · 감사가 그대로다', async () => {
        integrationRepo.findOne.mockResolvedValueOnce(orgRow());
        txManager.findOne
          .mockResolvedValueOnce({ id: 'ws-1' })
          .mockResolvedValueOnce(null);

        const err = await service
          .updateScope('int-1', 'ws-1', 'admin-1', 'admin', {
            scope: 'personal',
          })
          .then(
            () => {
              throw new Error('expected rejection');
            },
            (err_: ConflictException) => err_,
          );

        expect(err).toBeInstanceOf(ConflictException);
        const body = err.getResponse() as Record<string, unknown>;
        expect(body.code).toBe('INTEGRATION_OWNER_NOT_MEMBER');
        // 새 409 는 details 를 싣지 않고 message 에 사용자 식별자를 넣지 않는다.
        expect(Object.keys(body).sort()).toEqual(['code', 'message']);
        expect(String(body.message)).not.toContain('creator-1');
        expect(integrationRepo.update).not.toHaveBeenCalled();
        expect(auditLogsService.record).not.toHaveBeenCalled();
      });

      it('워크스페이스 행이 없으면 404 다', async () => {
        integrationRepo.findOne.mockResolvedValueOnce(orgRow());
        txManager.findOne.mockResolvedValueOnce(null);

        await expect(
          service.updateScope('int-1', 'ws-1', 'admin-1', 'admin', {
            scope: 'personal',
          }),
        ).rejects.toMatchObject({ response: { code: 'RESOURCE_NOT_FOUND' } });
        expect(integrationRepo.update).not.toHaveBeenCalled();
      });

      it('판정 순서: 같은 공개 범위면 잠그지 않고 그대로 돌려준다', async () => {
        integrationRepo.findOne.mockResolvedValueOnce(
          makeIntegration({ scope: 'personal', createdBy: 'user-1' }),
        );
        txManager.findOne.mockResolvedValue(null);

        const result = await service.updateScope(
          'int-1',
          'ws-1',
          'user-1',
          'admin',
          { scope: 'personal' },
        );
        expect(result.scope).toBe('personal');
        expect(dataSource.transaction).not.toHaveBeenCalled();
      });

      it('개인 → 조직은 멤버십을 잠그지 않는다', async () => {
        integrationRepo.findOne
          .mockResolvedValueOnce(integration)
          .mockResolvedValueOnce({ ...integration, scope: 'organization' });
        txManager.findOne.mockResolvedValue(null);

        await service.updateScope('int-1', 'ws-1', 'user-1', 'admin', {
          scope: 'organization',
        });
        expect(txManager.findOne).not.toHaveBeenCalledWith(
          WorkspaceMember,
          expect.anything(),
        );
      });
    });
  });

  // -----------------------------------------------------------------
  // 소유자 강제 — spec/2-navigation/4-integration.md §8 판정 규칙
  // -----------------------------------------------------------------
  describe('소유자 강제 (§8 판정 규칙)', () => {
    /** 기본 픽스처(`makeIntegration`)의 생성자는 user-1 이다 — 여기서 요청자는 다른 멤버다. */
    const OTHER = 'user-2';
    const ROLES = ['owner', 'admin', 'editor', 'viewer'] as const;

    const httpCreds = {
      location: 'header',
      key_name: 'X-Api-Key',
      value: 'old-secret',
    };
    /** 비-OAuth(rotate 가능) · OAuth(request-scopes · 재인증 위임) 두 형태 — 경로마다 받는 형태가 다르다. */
    const httpOf = (scope: string) =>
      makeIntegration({
        scope,
        createdBy: 'user-1',
        serviceType: 'http',
        authType: 'api_key',
        credentials: { ...httpCreds },
      });
    const googleOf = (scope: string) =>
      makeIntegration({ scope, createdBy: 'user-1' });

    type HttpError = {
      getStatus?: () => number;
      getResponse?: () => unknown;
    };
    const errorOf = (p: Promise<unknown>): Promise<HttpError> =>
      p.then(
        () => {
          throw new Error('resolved — expected a rejection');
        },
        (err: unknown) => err as HttpError,
      );

    const expectNoSideEffects = () => {
      expect(integrationRepo.save).not.toHaveBeenCalled();
      expect(integrationRepo.update).not.toHaveBeenCalled();
      expect(integrationRepo.delete).not.toHaveBeenCalled();
      expect(oauthServiceMock.begin).not.toHaveBeenCalled();
      expect(auditLogsService.record).not.toHaveBeenCalled();
      expect(integrationCacheBus.publish).not.toHaveBeenCalled();
    };

    /**
     * 남의 personal 에 닿는 `:id` 경로 전부. `updateScope` 는 역할 검사가 먼저라(비-Admin 은 존재와 무관하게 403)
     * 아래에서 따로 본다.
     */
    const byId: Array<[string, (role: string) => Promise<unknown>]> = [
      ['findById', () => service.findById('int-1', 'ws-1', OTHER)],
      ['getUsages', () => service.getUsages('int-1', 'ws-1', OTHER)],
      ['getActivity', () => service.getActivity('int-1', 'ws-1', OTHER, 20, 7)],
      ['testConnection', () => service.testConnection('int-1', 'ws-1', OTHER)],
      ['listMcpTools', () => service.listMcpTools('int-1', 'ws-1', OTHER)],
      [
        'update',
        (role) => service.update('int-1', 'ws-1', OTHER, role, { name: 'X' }),
      ],
      ['remove', (role) => service.remove('int-1', 'ws-1', OTHER, role)],
      [
        'rotate',
        (role) =>
          service.rotate('int-1', 'ws-1', OTHER, role, {
            credentials: { value: 'n' },
          }),
      ],
      [
        'reauthorize',
        (role) => service.reauthorize('int-1', 'ws-1', OTHER, role),
      ],
      [
        'requestScopes',
        (role) =>
          service.requestScopes('int-1', 'ws-1', OTHER, role, {
            scopes: ['s'],
          }),
      ],
      [
        'requireModifiable',
        (role) =>
          service.requireModifiable(
            'int-1',
            'ws-1',
            OTHER,
            role,
            'reauthorize',
          ),
      ],
    ];

    it.each(
      byId.flatMap(([name, call]) =>
        ROLES.map((role) => [name, role, call] as const),
      ),
    )(
      '%s — 남의 personal 은 %s 에게도 없는 통합과 같은 응답이다 · 부수효과 없음',
      async (_name, role, call) => {
        integrationRepo.findOne.mockResolvedValue(null);
        const absent = await errorOf(call(role));
        // rotate 가 받을 수 있는 비-OAuth 로 둔다 — OAuth 면 400(`INTEGRATION_ROTATE_UNSUPPORTED`)이 먼저일 수 있다.
        integrationRepo.findOne.mockResolvedValue(httpOf('personal'));
        const hidden = await errorOf(call(role));

        expect(hidden.getStatus?.()).toBe(404);
        expect(hidden.getResponse?.()).toEqual(absent.getResponse?.());
        expectNoSideEffects();
      },
    );

    it.each(['owner', 'admin'])(
      'updateScope — 남의 personal 은 %s 에게도 404 (Admin 은 볼 수 있는 통합만 전환한다)',
      async (role) => {
        integrationRepo.findOne.mockResolvedValue(httpOf('personal'));
        await expect(
          service.updateScope('int-1', 'ws-1', OTHER, role, {
            scope: 'organization',
          }),
        ).rejects.toMatchObject({ response: { code: 'RESOURCE_NOT_FOUND' } });
        expectNoSideEffects();
      },
    );

    it('Organization 통합은 생성자가 아닌 멤버에게도 보인다', async () => {
      integrationRepo.findOne.mockResolvedValue(httpOf('organization'));
      const row = await service.findById('int-1', 'ws-1', OTHER);
      expect(row.id).toBe('int-1');
    });

    /** Organization 통합의 변경 경로 — 각자 받는 형태와 «통과했다» 의 증거가 다르다. */
    const orgMutations: Array<
      [
        string,
        () => Integration,
        (role: string) => Promise<unknown>,
        () => void,
      ]
    > = [
      [
        'update',
        () => httpOf('organization'),
        (r) => service.update('int-1', 'ws-1', OTHER, r, { name: 'Renamed' }),
        () =>
          expect(integrationRepo.update).toHaveBeenCalledWith(
            { id: 'int-1', workspaceId: 'ws-1', scope: 'organization' },
            {
              name: 'Renamed',
            },
          ),
      ],
      [
        'remove',
        () => httpOf('organization'),
        (r) => service.remove('int-1', 'ws-1', OTHER, r),
        () =>
          expect(integrationRepo.delete).toHaveBeenCalledWith({
            id: 'int-1',
            workspaceId: 'ws-1',
            scope: 'organization',
          }),
      ],
      [
        'rotate',
        () => httpOf('organization'),
        (r) =>
          service.rotate('int-1', 'ws-1', OTHER, r, {
            credentials: { value: 'new-secret' },
          }),
        () => expect(integrationRepo.update).toHaveBeenCalledTimes(1),
      ],
      [
        'reauthorize — OAuth(재인증 위임)',
        () => googleOf('organization'),
        (r) => service.reauthorize('int-1', 'ws-1', OTHER, r),
        () => expect(oauthServiceMock.begin).toHaveBeenCalledTimes(1),
      ],
      [
        'reauthorize — 비-OAuth(상태 reset)',
        () => httpOf('organization'),
        (r) => service.reauthorize('int-1', 'ws-1', OTHER, r),
        () =>
          expect(integrationRepo.update).toHaveBeenCalledWith(
            { id: 'int-1', workspaceId: 'ws-1', scope: 'organization' },
            expect.objectContaining({ status: 'connected' }),
          ),
      ],
      [
        'requestScopes',
        () => googleOf('organization'),
        (r) =>
          service.requestScopes('int-1', 'ws-1', OTHER, r, { scopes: ['s'] }),
        () => expect(oauthServiceMock.begin).toHaveBeenCalledTimes(1),
      ],
      [
        'updateScope',
        () => httpOf('organization'),
        (r) =>
          service.updateScope('int-1', 'ws-1', OTHER, r, { scope: 'personal' }),
        () =>
          expect(integrationRepo.update).toHaveBeenCalledWith(
            { id: 'int-1', workspaceId: 'ws-1', scope: 'organization' },
            {
              scope: 'personal',
            },
          ),
      ],
    ];

    it.each(
      orgMutations.flatMap(([name, fixture, call]) =>
        (['editor', 'viewer'] as const).map(
          (role) => [name, role, fixture, call] as const,
        ),
      ),
    )(
      '%s — Organization 통합은 %s 에게 403 ADMIN_REQUIRED · 부수효과 없음',
      async (_name, role, fixture, call) => {
        integrationRepo.findOne.mockResolvedValue(fixture());
        const err = await errorOf(call(role));
        expect(err).toBeInstanceOf(ForbiddenException);
        // 코드와 함께 동작을 말하는 영문 문구를 싣는다. 한국어 화면은 프런트엔드가 코드로 문구를 고른다.
        expect(err.getResponse?.()).toMatchObject({
          code: 'ADMIN_REQUIRED',
          message: expect.stringContaining('Admin role or higher is required'),
        });
        expectNoSideEffects();
      },
    );

    it.each(
      orgMutations.flatMap(([name, fixture, call, passed]) =>
        (['owner', 'admin'] as const).map(
          (role) => [name, role, fixture, call, passed] as const,
        ),
      ),
    )(
      '%s — Organization 통합은 %s 가 바꾼다(생성자가 아니어도)',
      async (_name, role, fixture, call, passed) => {
        integrationRepo.findOne.mockResolvedValue(fixture());
        // rotate 는 락 안에서 역할을 다시 읽는다 — 그 시점에도 같은 역할이다.
        workspacesService.getMemberRole.mockResolvedValue(role);
        await call(role);
        passed();
      },
    );

    it.each(['editor', 'viewer'])(
      'requireModifiable — Organization 통합은 %s 에게 403 ADMIN_REQUIRED',
      async (role) => {
        integrationRepo.findOne.mockResolvedValue(googleOf('organization'));
        await expect(
          service.requireModifiable(
            'int-1',
            'ws-1',
            OTHER,
            role,
            'reauthorize',
          ),
        ).rejects.toMatchObject({ response: { code: 'ADMIN_REQUIRED' } });
      },
    );

    it.each(['owner', 'admin'])(
      'requireModifiable — Organization 통합은 %s 에게 그 행을 돌려준다',
      async (role) => {
        const row = googleOf('organization');
        integrationRepo.findOne.mockResolvedValue(row);
        await expect(
          service.requireModifiable(
            'int-1',
            'ws-1',
            OTHER,
            role,
            'reauthorize',
          ),
        ).resolves.toBe(row);
      },
    );

    /**
     * CLE-T-RW69WZ · REQ-INTMGMT-031 — 추가 권한 요청은 가시성(404) → 역할(403) → 인증 유형(400) 순서로 판정한다.
     * OAuth2 가 아닌 조직 통합에도 관리자 미만은 역할 거부를 받는다. 남의 개인 통합의 404 는 위 `byId` 표가 본다.
     */
    describe('requestScopes 판정 순서 (404 → 403 → 400)', () => {
      const requestScopesAs = (requester: string, role: string) =>
        errorOf(
          service.requestScopes('int-1', 'ws-1', requester, role, {
            scopes: ['s'],
          }),
        );

      it.each(['editor', 'viewer'])(
        'OAuth2 가 아닌 조직 통합도 %s 에게는 403 ADMIN_REQUIRED 다',
        async (role) => {
          integrationRepo.findOne.mockResolvedValue(httpOf('organization'));
          const err = await requestScopesAs(OTHER, role);
          expect(err).toBeInstanceOf(ForbiddenException);
          expect(err.getResponse?.()).toMatchObject({ code: 'ADMIN_REQUIRED' });
          expectNoSideEffects();
        },
      );

      it.each(['owner', 'admin'])(
        '역할을 통과한 %s 는 OAuth2 가 아닌 조직 통합에 400 INTEGRATION_SCOPE_UNSUPPORTED 를 받는다',
        async (role) => {
          integrationRepo.findOne.mockResolvedValue(httpOf('organization'));
          const err = await requestScopesAs(OTHER, role);
          expect(err).toBeInstanceOf(BadRequestException);
          expect(err.getResponse?.()).toMatchObject({
            code: 'INTEGRATION_SCOPE_UNSUPPORTED',
          });
          expectNoSideEffects();
        },
      );

      it.each(ROLES)(
        'OAuth2 가 아닌 본인 개인 통합은 %s 에게 400 INTEGRATION_SCOPE_UNSUPPORTED 다',
        async (role) => {
          integrationRepo.findOne.mockResolvedValue(httpOf('personal'));
          const err = await requestScopesAs('user-1', role);
          expect(err).toBeInstanceOf(BadRequestException);
          expect(err.getResponse?.()).toMatchObject({
            code: 'INTEGRATION_SCOPE_UNSUPPORTED',
          });
          expectNoSideEffects();
        },
      );
    });

    /**
     * CLE-T-4F33EZ · REQ-INTMGMT-031 — 자격 증명 교체도 가시성(404) → 역할(403) → 인증 유형(400) 순서로 판정한다.
     * OAuth2 조직 통합에도 관리자 미만은 역할 거부를 받는다. 남의 개인 통합의 404 는 위 `byId` 표가 본다.
     */
    describe('rotate 판정 순서 (404 → 403 → 400)', () => {
      const rotateAs = (requester: string, role: string) =>
        errorOf(
          service.rotate('int-1', 'ws-1', requester, role, {
            credentials: { access_token: 'new' },
          }),
        );

      it.each(['editor', 'viewer'])(
        'OAuth2 조직 통합도 %s 에게는 403 ADMIN_REQUIRED 다',
        async (role) => {
          integrationRepo.findOne.mockResolvedValue(googleOf('organization'));
          const err = await rotateAs(OTHER, role);
          expect(err).toBeInstanceOf(ForbiddenException);
          expect(err.getResponse?.()).toMatchObject({ code: 'ADMIN_REQUIRED' });
          expectNoSideEffects();
        },
      );

      it.each(['owner', 'admin'])(
        '역할을 통과한 %s 는 OAuth2 조직 통합에 400 INTEGRATION_ROTATE_UNSUPPORTED 를 받는다',
        async (role) => {
          integrationRepo.findOne.mockResolvedValue(googleOf('organization'));
          const err = await rotateAs(OTHER, role);
          expect(err).toBeInstanceOf(BadRequestException);
          expect(err.getResponse?.()).toMatchObject({
            code: 'INTEGRATION_ROTATE_UNSUPPORTED',
          });
          expectNoSideEffects();
        },
      );

      it.each(ROLES)(
        'OAuth2 본인 개인 통합은 %s 에게 400 INTEGRATION_ROTATE_UNSUPPORTED 다',
        async (role) => {
          integrationRepo.findOne.mockResolvedValue(googleOf('personal'));
          const err = await rotateAs('user-1', role);
          expect(err).toBeInstanceOf(BadRequestException);
          expect(err.getResponse?.()).toMatchObject({
            code: 'INTEGRATION_ROTATE_UNSUPPORTED',
          });
          expectNoSideEffects();
        },
      );
    });

    /** 본인 personal — 역할과 무관하게 바꾼다(Admin 불요 — 라우트 가드 floor 는 컨트롤러의 몫이다). */
    const ownMutations: Array<
      [
        string,
        () => Integration,
        (role: string) => Promise<unknown>,
        () => void,
      ]
    > = [
      [
        'update',
        () => httpOf('personal'),
        (r) => service.update('int-1', 'ws-1', 'user-1', r, { name: 'Mine' }),
        () =>
          expect(integrationRepo.update).toHaveBeenCalledWith(
            { id: 'int-1', workspaceId: 'ws-1', scope: 'personal' },
            {
              name: 'Mine',
            },
          ),
      ],
      [
        'remove',
        () => httpOf('personal'),
        (r) => service.remove('int-1', 'ws-1', 'user-1', r),
        () =>
          expect(integrationRepo.delete).toHaveBeenCalledWith({
            id: 'int-1',
            workspaceId: 'ws-1',
            scope: 'personal',
          }),
      ],
      [
        'rotate',
        () => httpOf('personal'),
        (r) =>
          service.rotate('int-1', 'ws-1', 'user-1', r, {
            credentials: { value: 'new-secret' },
          }),
        () => expect(integrationRepo.update).toHaveBeenCalledTimes(1),
      ],
      [
        'reauthorize',
        () => googleOf('personal'),
        (r) => service.reauthorize('int-1', 'ws-1', 'user-1', r),
        () => expect(oauthServiceMock.begin).toHaveBeenCalledTimes(1),
      ],
      [
        'requestScopes',
        () => googleOf('personal'),
        (r) =>
          service.requestScopes('int-1', 'ws-1', 'user-1', r, {
            scopes: ['s'],
          }),
        () => expect(oauthServiceMock.begin).toHaveBeenCalledTimes(1),
      ],
    ];

    it.each(
      ownMutations.flatMap(([name, fixture, call, passed]) =>
        ROLES.map((role) => [name, role, fixture, call, passed] as const),
      ),
    )(
      '%s — 본인 personal 은 %s 도 바꾼다',
      async (_name, role, fixture, call, passed) => {
        integrationRepo.findOne.mockResolvedValue(fixture());
        await call(role);
        passed();
      },
    );

    /**
     * 판정과 쓰기 사이에 다른 요청이 scope 를 바꾸면(예: 본인 personal → organization) 조건부 쓰기가 0행이다 — Editor 의
     * 이름 변경 · 삭제가 그 Organization 통합에 닿으면 안 된다. 404 로 끝나고 감사 · broadcast 를 남기지 않는다.
     */
    it.each([
      [
        'update',
        () =>
          service.update('int-1', 'ws-1', 'user-1', 'editor', { name: 'X' }),
        'update',
      ],
      [
        'remove',
        () => service.remove('int-1', 'ws-1', 'user-1', 'editor'),
        'delete',
      ],
      [
        'reauthorize — 비-OAuth(상태 reset)',
        () => service.reauthorize('int-1', 'ws-1', 'user-1', 'editor'),
        'update',
      ],
      [
        'updateScope',
        () =>
          service.updateScope('int-1', 'ws-1', 'user-1', 'admin', {
            scope: 'organization',
          }),
        'update',
      ],
    ] as const)(
      '%s — 판정 뒤 scope 가 바뀌었으면(조건부 쓰기 0행) 404 · 감사 없음',
      async (_name, call, writer) => {
        integrationRepo.findOne.mockResolvedValue(httpOf('personal'));
        integrationRepo[writer].mockResolvedValueOnce({ affected: 0, raw: [] });
        await expect(call()).rejects.toMatchObject({
          response: { code: 'RESOURCE_NOT_FOUND' },
        });
        expect(auditLogsService.record).not.toHaveBeenCalled();
        expect(integrationCacheBus.publish).not.toHaveBeenCalled();
      },
    );

    it('rotate — 연결 테스트 동안 요청자가 강등됐으면 락 안에서 403 ADMIN_REQUIRED · 커밋하지 않는다', async () => {
      integrationRepo.findOne.mockResolvedValue(httpOf('organization'));
      // 요청 시작엔 admin(선판정 통과) — 락을 잡고 다시 읽으니 editor.
      workspacesService.getMemberRole.mockResolvedValue('editor');

      await expect(
        service.rotate('int-1', 'ws-1', OTHER, 'admin', {
          credentials: { value: 'new-secret' },
        }),
      ).rejects.toMatchObject({ response: { code: 'ADMIN_REQUIRED' } });
      // 락을 쥔 트랜잭션의 커넥션(매니저)으로 읽었다.
      expect(workspacesService.getMemberRole).toHaveBeenCalledWith(
        'ws-1',
        OTHER,
        expect.objectContaining({ getRepository: expect.any(Function) }),
      );
      expect(integrationRepo.update).not.toHaveBeenCalled();
      expect(auditLogsService.record).not.toHaveBeenCalled();
    });

    it('rotate — 본인 personal 은 락 안에서 역할을 다시 읽지 않는다', async () => {
      integrationRepo.findOne.mockResolvedValue(httpOf('personal'));
      await service.rotate('int-1', 'ws-1', 'user-1', 'viewer', {
        credentials: { value: 'new-secret' },
      });
      expect(workspacesService.getMemberRole).not.toHaveBeenCalled();
      expect(integrationRepo.update).toHaveBeenCalledTimes(1);
    });

    it('rotate — 락 안 재읽기에서 남의 personal 로 바뀌었으면 404 · 커밋하지 않는다', async () => {
      integrationRepo.findOne
        .mockResolvedValueOnce(httpOf('organization')) // 요청 시작 — Admin 이라 통과
        .mockResolvedValueOnce(httpOf('personal')); // 연결 테스트 동안 생성자(user-1)의 personal 로 전환됨

      await expect(
        service.rotate('int-1', 'ws-1', OTHER, 'admin', {
          credentials: { value: 'new-secret' },
        }),
      ).rejects.toMatchObject({ response: { code: 'RESOURCE_NOT_FOUND' } });
      expect(integrationRepo.update).not.toHaveBeenCalled();
      expect(auditLogsService.record).not.toHaveBeenCalled();
    });

    it('findAll — 남의 personal 을 SQL 에서 거른다 (페이지네이션 total 이 세지 않도록)', async () => {
      const qb = makeQueryBuilder({ count: 0, many: [] });
      integrationRepo.createQueryBuilder.mockReturnValue(qb);
      await service.findAll('ws-1', OTHER, {});
      expect(qb.andWhere).toHaveBeenCalledWith(
        integrationVisibilityClause('i'),
        { [INTEGRATION_USER_PARAM]: OTHER },
      );
    });
  });

  // -----------------------------------------------------------------
  // create
  // -----------------------------------------------------------------
  describe('create', () => {
    it('rejects organization scope for non-admin', async () => {
      await expect(
        service.create('ws-1', 'user-1', 'member', {
          serviceType: 'http',
          authType: 'api_key',
          name: 'My API',
          scope: 'organization',
          credentials: { location: 'header', key_name: 'X', value: 'v' },
        }),
      ).rejects.toMatchObject({ response: { code: 'ADMIN_REQUIRED' } });
    });

    it('validates credentials against schema', async () => {
      await expect(
        service.create('ws-1', 'user-1', 'member', {
          serviceType: 'http',
          authType: 'api_key',
          name: 'My API',
          credentials: { location: 'header' },
        }),
      ).rejects.toThrow(BadRequestException);
    });

    // m-1: create() 도 previewTest 와 동일 guard(validateServiceAuthType)를 공유한다.
    it('rejects an unsupported service/auth combination (INTEGRATION_INVALID_SERVICE)', async () => {
      await expect(
        service.create('ws-1', 'user-1', 'member', {
          serviceType: 'nonexistent_service',
          authType: 'api_key',
          name: 'X',
          credentials: {},
        } as never),
      ).rejects.toMatchObject({
        response: { code: 'INTEGRATION_INVALID_SERVICE' },
      });
    });

    it('persists valid integration', async () => {
      const result = await service.create('ws-1', 'user-1', 'member', {
        serviceType: 'http',
        authType: 'api_key',
        name: 'My API',
        credentials: {
          location: 'header',
          key_name: 'X-Api-Key',
          value: 'secret',
        },
      });
      expect(result.name).toBe('My API');
      expect(result.credentials.value).toBe('********');
      expect(auditLogsService.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: AUDIT_ACTIONS.INTEGRATION_CREATED }),
      );
    });

    /**
     * `__` 로 시작하는 이름은 복호화하지 못한 자격 증명의 표식(`credentials-transformer`)이 쓴다. 표식을 저장하면
     * `__original_ciphertext` 에 적힌 값이 암호화되지 않은 채 남는다(CLE-T-WANRPY).
     */
    describe('`__` 로 시작하는 자격 증명 키', () => {
      const createWith = (
        credentials: Record<string, unknown>,
        extra: Record<string, unknown> = {},
      ) =>
        service.create('ws-1', 'user-1', 'member', {
          serviceType: 'http',
          authType: 'api_key',
          name: 'My API',
          credentials: {
            location: 'header',
            key_name: 'X-Api-Key',
            value: 'secret',
            ...credentials,
          },
          ...extra,
        });

      it('최상위에 있으면 걸린 키를 모두 적어 400 으로 거부하고 저장하지 않는다', async () => {
        await expect(
          createWith({
            [UNREADABLE_KEY]: true,
            [UNREADABLE_ORIGINAL_KEY]: 'not-encrypted',
          }),
        ).rejects.toMatchObject({
          status: 400,
          response: {
            code: 'VALIDATION_ERROR',
            details: [
              { field: 'credentials.__unreadable', code: 'INVALID_FIELD' },
              {
                field: 'credentials.__original_ciphertext',
                code: 'INVALID_FIELD',
              },
            ],
          },
        });
        expect(integrationRepo.create).not.toHaveBeenCalled();
        expect(integrationRepo.save).not.toHaveBeenCalled();
      });

      it('역할 거부(403)를 먼저 본다', async () => {
        await expect(
          createWith({ __custom: 1 }, { scope: 'organization' }),
        ).rejects.toMatchObject({ status: 403 });
      });

      it('미리보기 토큰을 쓰기 전에 거부한다', async () => {
        await expect(
          createWith({ __custom: 1 }, { previewToken: 'preview-1' }),
        ).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
        expect(oauthServiceMock.consumePreviewToken).not.toHaveBeenCalled();
      });

      it('값 안쪽의 키와 밑줄 하나로 시작하는 키는 받는다', async () => {
        await expect(
          createWith({ _note: 'n', default_headers: { __trace: '1' } }),
        ).resolves.toMatchObject({ name: 'My API' });
      });
    });

    it('헤더로 보낼 수 없는 HTTP 기본 헤더는 400 으로 거부하고 저장하지 않는다', async () => {
      await expect(
        service.create('ws-1', 'user-1', 'member', {
          serviceType: 'http',
          authType: 'none',
          name: 'Public API',
          credentials: { default_headers: { 'X-Tenant': 'a\r\nX-Evil: 1' } },
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: {
          code: 'INTEGRATION_INVALID_CREDENTIALS',
          message:
            'default_headers."X-Tenant" must be a string that can be sent as a header',
        },
      });
      expect(integrationRepo.save).not.toHaveBeenCalled();
    });

    /** REQ-INTMGMT-066 — 통합 행을 다루기 전에 워크스페이스 → 통합 소유자의 멤버십 순으로 잠가 다시 읽는다. */
    describe('쓰기 잠금', () => {
      const httpBody = (scope?: 'personal' | 'organization') => ({
        serviceType: 'http' as const,
        authType: 'api_key' as const,
        name: 'My API',
        ...(scope ? { scope } : {}),
        credentials: { location: 'header', key_name: 'X', value: 'v' },
      });

      it('개인 통합은 트랜잭션 안에서 잠근 뒤 저장한다', async () => {
        const order: string[] = [];
        txManager.findOne.mockImplementation((entity: unknown) => {
          order.push(entity === Workspace ? 'workspace' : 'member');
          return Promise.resolve({ id: 'row' });
        });
        integrationRepo.save.mockImplementation((entity: Integration) => {
          order.push('save');
          return Promise.resolve(entity);
        });

        await service.create('ws-1', 'user-1', 'editor', httpBody());

        expect(order).toEqual(['workspace', 'member', 'save']);
        // 저장도 잠근 트랜잭션의 매니저로 한다.
        expect(txManager.save).toHaveBeenCalledWith(
          Integration,
          expect.objectContaining({ workspaceId: 'ws-1', createdBy: 'user-1' }),
        );
        expect(txManager.findOne).toHaveBeenCalledWith(
          WorkspaceMember,
          expect.objectContaining({
            where: { workspaceId: 'ws-1', userId: 'user-1' },
          }),
        );
      });

      it('조직 통합은 워크스페이스만 잠근다', async () => {
        await service.create(
          'ws-1',
          'admin-1',
          'admin',
          httpBody('organization'),
        );

        expect(txManager.findOne).toHaveBeenCalledTimes(1);
        expect(txManager.findOne).toHaveBeenCalledWith(
          Workspace,
          expect.objectContaining({ lock: { mode: 'for_key_share' } }),
        );
      });

      it('멤버십이 없으면 403 NOT_A_MEMBER 이고 저장 · 감사를 하지 않는다', async () => {
        txManager.findOne
          .mockResolvedValueOnce({ id: 'ws-1' })
          .mockResolvedValueOnce(null);

        await expect(
          service.create('ws-1', 'user-1', 'editor', httpBody()),
        ).rejects.toMatchObject({ response: { code: 'NOT_A_MEMBER' } });
        expect(integrationRepo.save).not.toHaveBeenCalled();
        expect(auditLogsService.record).not.toHaveBeenCalled();
      });

      it('잠금 안의 이름 UNIQUE 위반은 그대로 409 INTEGRATION_NAME_TAKEN 이다', async () => {
        integrationRepo.save.mockRejectedValueOnce(
          Object.assign(new Error('dup'), {
            code: '23505',
            constraint: 'integration_workspace_name_unique',
          }),
        );

        await expect(
          service.create('ws-1', 'user-1', 'editor', httpBody()),
        ).rejects.toMatchObject({
          response: { code: 'INTEGRATION_NAME_TAKEN' },
        });
      });
    });

    // 회귀 — 신규 통합 생성 시 lastRotatedAt 이 명시 초기화되어야 한다.
    // 없으면 NULL 로 저장되어 `enqueueCafe24BackgroundRefresh` 의 cutoff
    // 비교 (`LessThan(now - 10d)`) 에서 PostgreSQL 의 `NULL < value = FALSE`
    // 시맨틱으로 영원히 제외 → 신규 Cafe24 통합 14일 idle 시 refresh_token
    // 만료. PR #56 의 idle 보호 무력화 회귀를 차단.
    it('initializes lastRotatedAt on create so background refresh covers fresh integrations', async () => {
      await service.create('ws-1', 'user-1', 'member', {
        serviceType: 'http',
        authType: 'api_key',
        name: 'My API',
        credentials: {
          location: 'header',
          key_name: 'X-Api-Key',
          value: 'secret',
        },
      });
      const createArg = integrationRepo.create.mock.calls[0][0] as {
        lastRotatedAt?: Date;
      };
      expect(createArg.lastRotatedAt).toBeInstanceOf(Date);
    });

    // 통일 store-identifier UNIQUE `idx_integration_workspace_service_mall`
    // (V072 — `(workspace_id, service_type, mall_id)`) race backstop. Cafe24
    // Public 흐름은 begin 단계에서 row 를 만들지 않으므로 finalize
    // (`POST /api/integrations`) 의 INSERT 가 동시 진입 시 통일 UNIQUE 위반을
    // 일으킬 수 있다. `throwIfUniqueViolation` 은 통일 constraint 를 serviceType
    // 으로 분기해 service 별 409 코드로 변환 (옛 per-service 인덱스 분기 대체).
    // 두 race 경로 (public finalize + private begin 동시 신청) 모두 동일 코드.
    //
    // service 별 매핑은 `throwIfUniqueViolation` 을 직접 호출해 검증한다 —
    // credential validation 형태에 결합되지 않도록 (실제 INSERT race 에서는
    // 본 메서드가 catch 분기에서 동일 인자로 호출된다).
    const callThrowIfUniqueViolation = (
      err: unknown,
      serviceType?: string,
    ): { response?: { code?: string } } | undefined => {
      const throwFn = (
        service as unknown as {
          throwIfUniqueViolation: (e: unknown, s?: string) => void;
        }
      ).throwIfUniqueViolation.bind(service);
      try {
        throwFn(err, serviceType);
      } catch (err_) {
        return err_ as { response?: { code?: string } };
      }
      return undefined;
    };

    const unifiedDupError = () =>
      Object.assign(
        new Error('duplicate key value violates unique constraint'),
        {
          code: '23505',
          constraint: 'idx_integration_workspace_service_mall',
        },
      );

    it('translates unified store-identifier unique violation to CAFE24_PRIVATE_APP_ALREADY_CONNECTED (409) for cafe24', () => {
      const captured = callThrowIfUniqueViolation(unifiedDupError(), 'cafe24');
      expect(captured?.response?.code).toBe(
        'CAFE24_PRIVATE_APP_ALREADY_CONNECTED',
      );
    });

    it('translates unified store-identifier unique violation to MAKESHOP_ALREADY_CONNECTED (409) for makeshop', () => {
      const captured = callThrowIfUniqueViolation(
        unifiedDupError(),
        'makeshop',
      );
      expect(captured?.response?.code).toBe('MAKESHOP_ALREADY_CONNECTED');
    });

    // 미등록 service_type 의 통일 UNIQUE 위반은 generic 409 로 graceful
    // degrade — 신규 통합이 레지스트리 엔트리/코드 변경 없이도 중복을 409 로
    // 반환.
    it('falls back to generic INTEGRATION_ALREADY_CONNECTED (409) for an unmapped service', () => {
      const captured = callThrowIfUniqueViolation(unifiedDupError(), 'shopify');
      expect(captured?.response?.code).toBe('INTEGRATION_ALREADY_CONNECTED');
    });

    // INFO #2 — serviceType=undefined 시 generic fallback 동작 명시 검증.
    // throwIfUniqueViolation 의 serviceType 은 optional 이며, 미전달 시
    // GENERIC_ALREADY_CONNECTED 로 degrade 해야 한다 (silent fallback 의도 명시).
    it('falls back to generic INTEGRATION_ALREADY_CONNECTED (409) when serviceType is undefined', () => {
      const captured = callThrowIfUniqueViolation(unifiedDupError(), undefined);
      expect(captured?.response?.code).toBe('INTEGRATION_ALREADY_CONNECTED');
    });

    it('translates integration name unique violation to INTEGRATION_NAME_TAKEN (409)', async () => {
      integrationRepo.save = jest.fn().mockRejectedValueOnce(
        Object.assign(
          new Error('duplicate key value violates unique constraint'),
          {
            code: '23505',
            constraint: 'integration_workspace_name_unique',
          },
        ),
      );
      const error = await service
        .create('ws-1', 'user-1', 'member', {
          serviceType: 'http',
          authType: 'api_key',
          name: 'My API',
          credentials: {
            location: 'header',
            key_name: 'X-Api-Key',
            value: 'secret',
          },
        })
        .catch((err: Error) => err);
      const response = (error as { response?: { code?: string } }).response;
      expect(response?.code).toBe('INTEGRATION_NAME_TAKEN');
    });

    // 트랜잭션 미적용 결정 (W23 검토 결과) 의 회귀 안전망 — ai-review INFO 10
    // (2026-05-16). `auditLogsService.record` 가 내부 try/catch 로 모든
    // exception 을 swallow 하므로 audit 기록 실패는 user-visible 흐름에
    // 영향을 주지 않는다. 향후 audit log 가 throw 하도록 변경되면 본 테스트가
    // 회귀를 감지 — Integration row 는 commit 되었으므로 사용자에게 결과를
    // 정상 반환해야 한다 (audit 누락은 best-effort 정책).
    it('returns integration even when audit log record throws internally (best-effort audit)', async () => {
      // record() 가 내부 try/catch 를 통과하지 못하고 throw 한다고 가정.
      // (실제 record() 구현은 내부에서 swallow 하므로 본 시나리오는 회귀 시
      // 만 발생.)
      auditLogsService.record = jest
        .fn()
        .mockRejectedValueOnce(new Error('audit DB unreachable'));

      // save() 는 정상 — row 가 commit 된 상태.
      const result = await service
        .create('ws-1', 'user-1', 'member', {
          serviceType: 'http',
          authType: 'api_key',
          name: 'My API (audit fail)',
          credentials: {
            location: 'header',
            key_name: 'X-Api-Key',
            value: 'secret',
          },
        })
        .catch((err: Error) => err);

      // 호출자에게는 row 가 정상 반환되어야 한다 (audit 실패는 swallow).
      // 만약 audit 실패가 user-visible 500 으로 빠지면 본 단언이 실패해
      // 회귀를 감지.
      expect(result).not.toBeInstanceOf(Error);
      expect((result as PublicIntegration).name).toBe('My API (audit fail)');
      // audit 시도는 반드시 일어났어야 한다 (best-effort 의무).
      expect(auditLogsService.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: AUDIT_ACTIONS.INTEGRATION_CREATED }),
      );
    });
  });

  // -----------------------------------------------------------------
  // findAll — filter translation
  // -----------------------------------------------------------------
  describe('findAll', () => {
    it('applies q/scope/serviceType/status filters to query builder', async () => {
      const qb = makeQueryBuilder({ count: 0, many: [] });
      integrationRepo.createQueryBuilder.mockReturnValue(qb);
      await service.findAll('ws-1', 'user-1', {
        q: 'google',
        scope: 'organization',
        serviceType: ['google', 'github'],
        status: 'expiring',
      });
      const sql = qb.andWhere.mock.calls.map((c) => c[0]).join(' | ');
      expect(sql).toContain('i.name ILIKE');
      expect(sql).toContain('i.scope');
      expect(sql).toContain('service_type IN');
      expect(sql).toContain('status');
    });

    // CONV-URL §4.1 규칙 2: 허용 목록의 sort 는 반영하고 밖의 값은 created_at 으로 폴백한다.
    it('sort · order 가 없으면 created_at DESC 다', async () => {
      const qb = makeQueryBuilder({ count: 0, many: [] });
      integrationRepo.createQueryBuilder.mockReturnValue(qb);
      await service.findAll('ws-1', 'user-1', {});
      expect(qb.orderBy).toHaveBeenCalledWith('i.created_at', 'DESC');
      expect(qb.addOrderBy).toHaveBeenCalledWith('i.id', 'DESC');
    });

    it.each([
      ['name', 'i.name'],
      ['service_type', 'i.service_type'],
      ['status', 'i.status'],
      ['created_at', 'i.created_at'],
      ['updated_at', 'i.updated_at'],
      ['last_used_at', 'i.last_used_at'],
      ['token_expires_at', 'i.token_expires_at'],
    ])(
      '허용 sort=%s 는 %s 로 정렬하고 order 를 반영한다',
      async (sort, col) => {
        const qb = makeQueryBuilder({ count: 0, many: [] });
        integrationRepo.createQueryBuilder.mockReturnValue(qb);
        await service.findAll('ws-1', 'user-1', { sort, order: 'asc' });
        expect(qb.orderBy).toHaveBeenCalledWith(col, 'ASC');
        expect(qb.addOrderBy).toHaveBeenCalledWith('i.id', 'ASC');
      },
    );

    it.each(['credentials', 'workspace_id', 'createdAt', 'unknown'])(
      '허용 밖 sort=%s 는 created_at 으로 폴백하고 order 는 반영한다',
      async (sort) => {
        const qb = makeQueryBuilder({ count: 0, many: [] });
        integrationRepo.createQueryBuilder.mockReturnValue(qb);
        await service.findAll('ws-1', 'user-1', { sort, order: 'asc' });
        expect(qb.orderBy).toHaveBeenCalledWith('i.created_at', 'ASC');
      },
    );

    it('ignores empty serviceType array', async () => {
      const qb = makeQueryBuilder({ count: 0, many: [] });
      integrationRepo.createQueryBuilder.mockReturnValue(qb);
      await service.findAll('ws-1', 'user-1', { serviceType: [] });
      const sql = qb.andWhere.mock.calls.map((c) => c[0]).join(' | ');
      expect(sql).not.toContain('service_type IN');
    });

    // attention is a virtual filter value (spec/2-navigation/4-integration.md
    // §2.4 + §9.1 Rationale "Attention 가상 필터값"). It compiles to the
    // union of expired ∪ error ∪ (connected within 7d AND NOT autoRefresh),
    // and never matches pending_install rows — those are an explicit
    // external-flow state.
    it('status=attention emits union WHERE covering expired, error, and connected within 7d', async () => {
      const qb = makeQueryBuilder({ count: 0, many: [] });
      integrationRepo.createQueryBuilder.mockReturnValue(qb);
      await service.findAll('ws-1', 'user-1', { status: 'attention' });
      const sql = qb.andWhere.mock.calls.map((c) => c[0]).join(' | ');
      expect(sql).toContain("'expired'");
      expect(sql).toContain("'error'");
      expect(sql).toContain("'connected'");
      expect(sql).toContain('token_expires_at IS NOT NULL');
      expect(sql).toContain('token_expires_at > NOW()');
      expect(sql).toContain('7 days');
    });

    // spec §2.3·§2.4·§9.1·§11.4 + Rationale "자동 갱신 통합을 attention
    // 술어에서 제외": expiring/attention 가상 필터의 connected 분기는 자동
    // 갱신 통합(supportsTokenAutoRefresh)을 service_type NOT IN 으로 제외한다.
    // service_type 리터럴이 아니라 registry 동적 조회 결과를 파라미터 바인딩
    // (Rationale "왜 derived 필드인가" — SQL 하드코딩 금지).
    it.each(['expiring', 'attention'] as const)(
      'status=%s excludes auto-refresh service types via registry-derived NOT IN',
      async (status) => {
        const qb = makeQueryBuilder({ count: 0, many: [] });
        integrationRepo.createQueryBuilder.mockReturnValue(qb);
        await service.findAll('ws-1', 'user-1', { status });
        const notInCall = qb.andWhere.mock.calls.find((c) =>
          String(c[0]).includes(
            'i.service_type NOT IN (:...autoRefreshServiceTypes)',
          ),
        );
        expect(notInCall).toBeDefined();
        const expected = SERVICE_REGISTRY.filter(
          (s) => s.supportsTokenAutoRefresh === true,
        ).map((s) => s.type);
        // 파라미터는 registry 에서 파생 — 현재 cafe24/makeshop. google 은 갱신 경로가 없어 빠진다(CLE-T-81270P).
        expect(expected.length).toBeGreaterThan(0);
        expect(notInCall?.[1]).toEqual({ autoRefreshServiceTypes: expected });
        expect(expected).toEqual(
          expect.arrayContaining(['cafe24', 'makeshop']),
        );
        expect(expected).not.toContain('google');
      },
    );

    it('status=attention does not include pending_install rows', async () => {
      const qb = makeQueryBuilder({ count: 0, many: [] });
      integrationRepo.createQueryBuilder.mockReturnValue(qb);
      await service.findAll('ws-1', 'user-1', { status: 'attention' });
      const sql = qb.andWhere.mock.calls.map((c) => c[0]).join(' | ');
      expect(sql).not.toContain("'pending_install'");
    });

    it('status=attention does not also pin status to a single value', async () => {
      const qb = makeQueryBuilder({ count: 0, many: [] });
      integrationRepo.createQueryBuilder.mockReturnValue(qb);
      await service.findAll('ws-1', 'user-1', { status: 'attention' });
      const sqls = qb.andWhere.mock.calls.map((c) => c[0]) as string[];
      // The single-value branch (used for expired/error/connected filters)
      // would emit `i.status = :s`. Attention's union must not also pin it.
      expect(sqls.some((s) => /i\.status\s*=\s*:s\b/.test(s))).toBe(false);
    });
  });

  // -----------------------------------------------------------------
  // previewTest
  // -----------------------------------------------------------------
  // 저장 전 테스트 · 저장된 통합의 테스트 · 자격 증명 교체가 같은 테스터를 쓴다. 테스터는 진짜이고 서버는 loopback 에 뜬다.
  describe('웹훅 연결 테스트의 세 경로', () => {
    setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: 'true' });
    const SECRET_PATH = '/services/s3cr3t';
    const servers: FakeWebhookServer[] = [];

    afterEach(async () => {
      for (const server of servers.splice(0)) await server.close();
    });

    async function start(status = 200): Promise<FakeWebhookServer> {
      const server = await startFakeWebhookServer((res) =>
        res.writeHead(status).end(),
      );
      servers.push(server);
      return server;
    }

    const credentialsOf = (url: string) => ({ url, method: 'POST' });

    const preview = (url: string) =>
      service.previewTest('user-1', {
        serviceType: 'webhook',
        authType: 'webhook_outbound',
        credentials: credentialsOf(url),
      });

    const saved = (url: string) => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'webhook',
          authType: 'webhook_outbound',
          credentials: credentialsOf(url),
        }),
      );
      return service.testConnection('int-1', 'ws-1', 'user-1');
    };

    const rotate = (url: string) => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          serviceType: 'webhook',
          authType: 'webhook_outbound',
          credentials: credentialsOf('https://hooks.example.com/old'),
        }),
      );
      return service.rotate('int-1', 'ws-1', 'user-1', 'member', {
        credentials: { url },
      });
    };

    it.each([404, 405, 500])(
      'HTTP %i 를 받으면 셋 다 접속 성공이다',
      async (status) => {
        const server = await start(status);
        const url = `${server.origin}${SECRET_PATH}`;
        for (const [result, dto] of [
          [await preview(url), PreviewTestResultDto],
          [await saved(url), TestConnectionResultDto],
        ] as const) {
          expect(result).toMatchObject({ success: true, statusCode: status });
          assertMatchesContract(result, await contractForDto(dto));
        }
        await rotate(url);
        expect(integrationRepo.update).toHaveBeenCalledTimes(1);
        expect(server.requests().map(({ method }) => method)).toEqual([
          'HEAD',
          'HEAD',
          'HEAD',
        ]);
      },
    );

    it.each<[string, (origin: string) => string, string]>([
      // 포트를 닫은 뒤에 부른다.
      ['닿지 않는 주소', (origin) => origin, 'HTTP_CONNECT_FAILED'],
      [
        'TLS 실패',
        (origin) => origin.replace('http:', 'https:'),
        'HTTP_CONNECT_FAILED',
      ],
      ['사설망 주소', (origin) => origin, 'HTTP_BLOCKED'],
      [
        '보낼 수 없는 URL',
        (origin) => origin.replace('http:', 'ftp:'),
        'INTEGRATION_INCOMPLETE',
      ],
    ])(
      '%s 면 셋 다 실패이고 교체한 값을 저장하지 않는다',
      async (name, urlOf, code) => {
        const server = await start();
        const url = `${urlOf(server.origin)}${SECRET_PATH}`;
        if (name === '닿지 않는 주소') await servers.pop()?.close();
        const allowed = name === '사설망 주소' ? undefined : 'true';
        await withEnv({ ALLOW_PRIVATE_HOST_TARGETS: allowed }, async () => {
          for (const result of [await preview(url), await saved(url)]) {
            expect(result).toEqual({
              success: false,
              code,
              message: expect.not.stringContaining('s3cr3t') as string,
            });
          }
          await expect(rotate(url)).rejects.toMatchObject({
            response: {
              code: 'INTEGRATION_TEST_FAILED',
              message: expect.not.stringContaining('s3cr3t') as string,
              details: { testCode: code },
            },
          });
        });
        expect(integrationRepo.update).not.toHaveBeenCalled();
        expect(server.requests()).toEqual([]);
      },
    );
  });

  describe('previewTest', () => {
    it('헤더로 보낼 수 없는 HTTP 기본 헤더는 접속하지 않고 실패로 돌려준다', async () => {
      (testHttpConnection as Mock).mockClear();
      await expect(
        service.previewTest('user-1', {
          serviceType: 'http',
          authType: 'none',
          credentials: { default_headers: { 'X-Version': 2 } },
        }),
      ).resolves.toEqual({
        success: false,
        message:
          'default_headers."X-Version" must be a string that can be sent as a header',
      });
      expect(testHttpConnection).not.toHaveBeenCalled();
    });

    it('returns success for valid credentials', async () => {
      const result = await service.previewTest('user-1', {
        serviceType: 'http',
        authType: 'api_key',
        credentials: {
          location: 'header',
          key_name: 'X',
          value: 'v',
        },
      });
      expect(result.success).toBe(true);
    });

    // m-1: serviceType/authType 조합 검증을 controller → service 로 이관(레이어 정렬,
    // create()/previewTest() 가 공유하는 private guard). 미지원 조합은
    // INTEGRATION_INVALID_SERVICE 400 (code·message 불변).
    it('rejects an unknown serviceType with INTEGRATION_INVALID_SERVICE (400)', async () => {
      await expect(
        service.previewTest('user-1', {
          serviceType: 'nonexistent_service',
          authType: 'api_key',
          credentials: {},
        } as never),
      ).rejects.toMatchObject({
        response: {
          code: 'INTEGRATION_INVALID_SERVICE',
          message:
            'Unsupported service/auth combination: nonexistent_service/api_key',
        },
      });
    });

    it('rejects a valid serviceType with an unsupported authType (boundary)', async () => {
      await expect(
        service.previewTest('user-1', {
          serviceType: 'http',
          authType: 'no_such_auth',
          credentials: {},
        } as never),
      ).rejects.toMatchObject({
        response: { code: 'INTEGRATION_INVALID_SERVICE' },
      });
    });

    it('returns failure for invalid credentials', async () => {
      const result = await service.previewTest('user-1', {
        serviceType: 'http',
        authType: 'api_key',
        credentials: { location: 'header' },
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain('required');
    });

    it('delegates mcp service to McpTestConnectionService and exposes capability preview', async () => {
      mcpTestConnection.test.mockResolvedValueOnce({
        success: true,
        message: 'Connection successful',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 's', version: '1' },
        preview: {
          toolCount: 3,
          resourceSupported: true,
          promptSupported: false,
        },
      });
      const result = await service.previewTest('user-1', {
        serviceType: 'mcp',
        authType: 'bearer_token',
        credentials: {
          url: 'https://mcp.example.com',
          token: 'abc',
        },
      });
      expect(result.success).toBe(true);
      // Critical-2 fix: capability data must be exposed to the registration
      // UI rather than discarded.
      expect(result.capabilities).toEqual({ tools: {}, resources: {} });
      expect(result.serverInfo).toEqual({ name: 's', version: '1' });
      expect(result.preview).toEqual({
        toolCount: 3,
        resourceSupported: true,
        promptSupported: false,
      });
      expect(mcpTestConnection.test).toHaveBeenCalledWith({
        authType: 'bearer_token',
        url: 'https://mcp.example.com',
        token: 'abc',
        defaultHeaders: undefined,
      });
      // 형제 `:id/test` 와 같은 생산자다 — 선언은 있었는데 성공 경로를 선언과 대조하는 자리가 없었다.
      assertMatchesContract(result, await contractForDto(PreviewTestResultDto));
    });

    it('mcp transport failure surfaces MCP_* code in result.code (not message)', async () => {
      mcpTestConnection.test.mockResolvedValueOnce({
        success: false,
        code: 'MCP_AUTH_FAILED',
        message: 'invalid credentials',
      });
      const result = await service.previewTest('user-1', {
        serviceType: 'mcp',
        authType: 'bearer_token',
        credentials: { url: 'https://mcp.example.com', token: 't' },
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe('MCP_AUTH_FAILED');
      // Message no longer carries an inline `[CODE]` prefix — clients use
      // result.code for branching and result.message for display.
      expect(result.message).toBe('invalid credentials');
    });

    it('falls back to MCP_CONNECT_FAILED when test result omits code', async () => {
      // Defensive fallback — if the MCP layer ever returns a failure without
      // a vocabulary code, the dispatch must still surface a stable code so
      // the UI can branch deterministically.
      mcpTestConnection.test.mockResolvedValueOnce({
        success: false,
        message: 'unspecified failure',
      });
      const result = await service.previewTest('user-1', {
        serviceType: 'mcp',
        authType: 'none',
        credentials: { url: 'https://mcp.example.com' },
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe('MCP_CONNECT_FAILED');
    });

    it.each<[string, string, Record<string, unknown>, (raw: string) => void]>([
      [
        'database',
        'connection_string',
        {
          driver: 'postgres',
          host: 'db.example.com',
          port: 5432,
          database: 'app',
          username: 'reader',
          password: 'pw',
          ssl: 'require',
        },
        (raw) =>
          (testDatabaseConnection as Mock).mockResolvedValueOnce({
            success: false,
            message: raw,
          }),
      ],
      [
        'http',
        'bearer_token',
        { token: 'fake' },
        (raw) =>
          (testHttpConnection as Mock).mockResolvedValueOnce({
            success: false,
            message: raw,
          }),
      ],
      [
        'mcp',
        'none',
        { url: 'https://mcp.example.com' },
        (raw) =>
          mcpTestConnection.test.mockResolvedValueOnce({
            success: false,
            message: raw,
          }),
      ],
      [
        'email',
        'smtp',
        {
          host: 'smtp.example.com',
          port: 587,
          secure: 'starttls',
          username: 'user@example.com',
          password: 'pw',
          default_from: 'user@example.com',
        },
        (raw) =>
          (createTransport as unknown as Mock).mockReturnValueOnce({
            verify: jest.fn().mockRejectedValue(new Error(raw)),
            close: jest.fn(),
          }),
      ],
    ])(
      '%s 테스터의 실패 문구는 자격 증명을 가린 뒤에 자른다',
      async (serviceType, authType, credentials, failWith) => {
        // 먼저 자르면 닫는 `@` 가 없어져 값을 알아보지 못하는 길이다.
        const head = `${'x'.repeat(MCP_ERROR_MESSAGE_MAX_LEN - 30)} `;
        failWith(`${head}https://fake:${'f'.repeat(40)}@example.com`);

        const result = await service.previewTest('user-1', {
          serviceType,
          authType,
          credentials,
        });

        expect(result.success).toBe(false);
        expect(result.message.startsWith(head)).toBe(true);
        expect(result.message.length).toBeLessThanOrEqual(
          MCP_ERROR_MESSAGE_MAX_LEN,
        );
        expect(result.message).not.toMatch(/fake|fff/);
      },
    );

    describe('database · http — 실제 연결 테스터로 위임 (spec §5.3 · §5.4)', () => {
      const mockedDbTester = testDatabaseConnection as unknown as Mock;
      const mockedHttpTester = testHttpConnection as unknown as Mock;
      const dbCredentials = {
        driver: 'postgres',
        host: 'db.example.com',
        port: 5432,
        database: 'app',
        username: 'reader',
        password: 'pw',
        ssl: 'require',
      };

      beforeEach(() => {
        mockedDbTester.mockClear();
        mockedHttpTester.mockClear();
      });

      it('database 는 testDatabaseConnection 결과를 그대로 돌려준다 — 실패 code 는 선언된 필드다', async () => {
        mockedDbTester.mockResolvedValueOnce({
          success: false,
          code: 'DB_AUTH_FAILED',
          message: 'password authentication failed for user "reader"',
        });

        const result = await service.previewTest('user-1', {
          serviceType: 'database',
          authType: 'connection_string',
          credentials: dbCredentials,
        });

        expect(mockedDbTester).toHaveBeenCalledWith(dbCredentials);
        expect(result).toEqual({
          success: false,
          code: 'DB_AUTH_FAILED',
          message: 'password authentication failed for user "reader"',
        });
        // 값 vs 선언 — `code` 는 preview 응답에도 실리는데 `PreviewTestResultDto` 가 오랫동안 선언하지 않았다.
        assertMatchesContract(
          result,
          await contractForDto(PreviewTestResultDto),
        );
      });

      it('http 는 인증 방식과 자격증명을 함께 넘긴다', async () => {
        mockedHttpTester.mockResolvedValueOnce({
          success: false,
          code: 'HTTP_BLOCKED',
          message: 'Request blocked by SSRF policy.',
        });
        const credentials = {
          base_url: 'https://api.example.com',
          token: 'tok',
        };

        const result = await service.previewTest('user-1', {
          serviceType: 'http',
          authType: 'bearer_token',
          credentials,
        });

        expect(mockedHttpTester).toHaveBeenCalledWith(
          'bearer_token',
          credentials,
        );
        expect(result).toMatchObject({ success: false, code: 'HTTP_BLOCKED' });
        assertMatchesContract(
          result,
          await contractForDto(PreviewTestResultDto),
        );
      });

      it('구조 검증이 먼저다 — 필수 필드가 없으면 테스터를 부르지 않는다', async () => {
        const { host: _omit, ...noHost } = dbCredentials;
        const result = await service.previewTest('user-1', {
          serviceType: 'database',
          authType: 'connection_string',
          credentials: noHost,
        });
        expect(result.success).toBe(false);
        expect(mockedDbTester).not.toHaveBeenCalled();
      });

      it('저장된 통합의 :id/test 도 같은 테스터를 탄다', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'database',
            authType: 'connection_string',
            credentials: dbCredentials,
          }),
        );
        mockedDbTester.mockResolvedValueOnce({
          success: false,
          code: 'DB_CONNECT_FAILED',
          message: 'connect ECONNREFUSED',
        });

        const result = await service.testConnection('int-1', 'ws-1', 'user-1');

        expect(mockedDbTester).toHaveBeenCalledWith(dbCredentials);
        expect(result).toMatchObject({
          success: false,
          code: 'DB_CONNECT_FAILED',
        });
      });

      it(`동시에 도는 연결 테스트는 ${CONNECTION_TEST_MAX_CONCURRENCY}개까지 — 나머지는 줄을 섰다가 차례로 돈다`, async () => {
        const settle = () => new Promise((r) => setImmediate(r));
        const releases: Array<() => void> = [];
        let inFlight = 0;
        let peak = 0;
        mockedDbTester.mockImplementation(
          () =>
            new Promise((resolve) => {
              inFlight++;
              peak = Math.max(peak, inFlight);
              releases.push(() => {
                inFlight--;
                resolve({ success: true, message: 'Connection successful' });
              });
            }),
        );
        try {
          const all = Array.from({ length: 5 }, (_, i) =>
            service.previewTest(`user-${i}`, {
              serviceType: 'database',
              authType: 'connection_string',
              credentials: dbCredentials,
            }),
          );
          await settle();
          expect(CONNECTION_TEST_MAX_CONCURRENCY).toBe(2);
          expect(mockedDbTester).toHaveBeenCalledTimes(2);

          // 하나가 끝나면 줄 선 다음 것이 들어온다 — 동시 실행 수는 상한을 넘지 않는다.
          for (let started = 2; started < 5; started++) {
            releases.shift()?.();
            await settle();
            expect(mockedDbTester).toHaveBeenCalledTimes(started + 1);
          }
          while (releases.length) {
            releases.shift()?.();
            await settle();
          }
          await expect(Promise.all(all)).resolves.toHaveLength(5);
          expect(peak).toBe(CONNECTION_TEST_MAX_CONCURRENCY);
        } finally {
          mockedDbTester.mockReset();
          mockedDbTester.mockResolvedValue({
            success: true,
            message: 'Connection successful',
          });
        }
      });

      it('한 사용자의 몫이 차면 연결 테스트를 부르는 경로가 모두 429 로 거절한다', async () => {
        const releases: Array<() => void> = [];
        mockedDbTester.mockImplementation(
          () =>
            new Promise((resolve) => {
              releases.push(() =>
                resolve({ success: true, message: 'Connection successful' }),
              );
            }),
        );
        const preview = (userId: string) =>
          service.previewTest(userId, {
            serviceType: 'database',
            authType: 'connection_string',
            credentials: dbCredentials,
          });
        const saved = (overrides: Partial<Integration>) =>
          integrationRepo.findOne.mockResolvedValue(
            makeIntegration({ status: 'connected', ...overrides }),
          );
        const database = {
          serviceType: 'database',
          authType: 'connection_string',
          credentials: dbCredentials,
        };
        const entityProbe = jest.fn();
        service.registerEntityTester('cafe24', entityProbe);
        const paths: Array<() => Promise<unknown>> = [
          () => preview('user-1'),
          () => {
            saved(database);
            return service.testConnection('int-1', 'ws-1', 'user-1');
          },
          () => {
            saved({ serviceType: 'cafe24', authType: 'oauth2' });
            return service.testConnection('int-1', 'ws-1', 'user-1');
          },
          () => {
            saved(database);
            return service.rotate('int-1', 'ws-1', 'user-1', 'admin', {
              credentials: dbCredentials,
            });
          },
          () => {
            saved({
              serviceType: 'mcp',
              authType: 'none',
              credentials: { url: 'https://mcp.example.com' },
            });
            return service.listMcpTools('int-1', 'ws-1', 'user-1');
          },
        ];
        const held = Array.from({ length: CONNECTION_TEST_MAX_PER_USER }, () =>
          preview('user-1'),
        );
        let outcomes: PromiseSettledResult<unknown>[];
        try {
          for (const path of paths) {
            await expect(path()).rejects.toMatchObject({
              status: 429,
              response: { code: 'RATE_LIMITED' },
            });
          }
          expect(entityProbe).not.toHaveBeenCalled();
          expect(integrationRepo.update).not.toHaveBeenCalled();
          // 다른 사용자는 거절하지 않고 줄에 세운다.
          held.push(preview('user-2'));
        } finally {
          const settle = () => new Promise((r) => setImmediate(r));
          for (let i = 0; i < held.length; i++) {
            await settle();
            releases.shift()?.();
          }
          outcomes = await Promise.allSettled(held);
          mockedDbTester.mockReset();
          mockedDbTester.mockResolvedValue({
            success: true,
            message: 'Connection successful',
          });
        }
        expect(outcomes.map(({ status }) => status)).toEqual(
          held.map(() => 'fulfilled'),
        );
      });

      it('rotate 는 바꾸는 컬럼만 저장한다 — 테스트 동안 logUsage 가 쓴 lastUsedAt 을 옛 값으로 되돌리지 않는다', async () => {
        const stale = makeIntegration({
          serviceType: 'http',
          authType: 'bearer_token',
          credentials: { token: 'old' },
          lastUsedAt: new Date('2026-01-01T00:00:00Z'),
          // 회전 전과 후가 달라야 «응답이 갱신한 엔티티인가» 를 가를 수 있다.
          status: 'error',
          statusReason: 'auth_failed',
        });
        // 저장 뒤 다시 읽은 행 — DB 가 정한 updatedAt 과, 테스트 동안 logUsage 가 쓴 lastUsedAt 이 들어 있다.
        const reread = makeIntegration({
          ...stale,
          credentials: { token: 'new' },
          status: 'connected',
          statusReason: null,
          lastUsedAt: new Date('2026-09-19T05:00:00Z'),
          updatedAt: new Date('2026-09-19T05:00:01Z'),
        });
        integrationRepo.findOne
          .mockResolvedValueOnce(stale) // requireEntity
          .mockResolvedValueOnce(stale) // 락 안 재읽기 — 이 시나리오엔 동시 교체가 없다
          .mockResolvedValueOnce(reread); // 저장 뒤 응답용

        const result = await service.rotate(
          'int-1',
          'ws-1',
          'user-1',
          'member',
          {
            credentials: { token: 'new' },
          },
        );

        expect(integrationRepo.save).not.toHaveBeenCalled();
        expect(integrationRepo.update).toHaveBeenCalledTimes(1);
        const [criteria, saved] = integrationRepo.update.mock.calls[0] as [
          unknown,
          Record<string, unknown>,
        ];
        expect(criteria).toEqual({ id: 'int-1' });
        expect(Object.keys(saved).sort()).toEqual([
          'credentials',
          'lastError',
          'lastRotatedAt',
          'status',
          'statusReason',
        ]);
        expect(saved).toMatchObject({
          credentials: { token: 'new' },
          status: 'connected',
          statusReason: null,
          lastError: null,
        });
        // 응답은 저장 뒤 다시 읽은 행이다 — 메모리의 엔티티가 아니다.
        expect(integrationRepo.findOne).toHaveBeenLastCalledWith({
          where: { id: 'int-1' },
        });
        expect(result.status).toBe('connected');
        expect(result.updatedAt).toEqual(reread.updatedAt);
        expect(result.lastUsedAt).toEqual(reread.lastUsedAt);
      });

      it('연결 테스트는 종류를 가리지 않고 한 줄을 공유한다 — database · http · 저장된 통합의 entity tester', async () => {
        const settle = () => new Promise((r) => setImmediate(r));
        const releases: Array<() => void> = [];
        let inFlight = 0;
        let peak = 0;
        const deferred = () =>
          new Promise<{ success: boolean; message: string }>((resolve) => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            releases.push(() => {
              inFlight--;
              resolve({ success: true, message: 'Connection successful' });
            });
          });
        mockedDbTester.mockImplementation(deferred);
        mockedHttpTester.mockImplementation(deferred);
        const entityProbe = jest.fn().mockImplementation(deferred);
        service.registerEntityTester('cafe24', entityProbe);
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'cafe24',
            authType: 'oauth2',
            credentials: { mall_id: 'myshop' },
          }),
        );
        try {
          const all = [
            service.previewTest('user-1', {
              serviceType: 'database',
              authType: 'connection_string',
              credentials: dbCredentials,
            }),
            service.previewTest('user-1', {
              serviceType: 'http',
              authType: 'bearer_token',
              credentials: { token: 't' },
            }),
            service.testConnection('int-1', 'ws-1', 'user-1'),
          ];
          await settle();
          // 서로 다른 종류 둘이 슬롯 둘을 차지하면 셋째(entity tester)는 기다린다.
          expect(mockedDbTester).toHaveBeenCalledTimes(1);
          expect(mockedHttpTester).toHaveBeenCalledTimes(1);
          expect(entityProbe).not.toHaveBeenCalled();

          releases.shift()?.();
          await settle();
          expect(entityProbe).toHaveBeenCalledTimes(1);
          while (releases.length) {
            releases.shift()?.();
            await settle();
          }
          await expect(Promise.all(all)).resolves.toHaveLength(3);
          expect(peak).toBe(CONNECTION_TEST_MAX_CONCURRENCY);
        } finally {
          for (const m of [mockedDbTester, mockedHttpTester]) {
            m.mockReset();
            m.mockResolvedValue({
              success: true,
              message: 'Connection successful',
            });
          }
        }
      });

      it('rotate 도 같은 테스터를 타고, 실패하면 저장하지 않는다', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'http',
            authType: 'bearer_token',
            credentials: { base_url: 'https://api.example.com', token: 'old' },
          }),
        );
        mockedHttpTester.mockResolvedValueOnce({
          success: false,
          code: 'HTTP_AUTH_FAILED',
          message: 'The server rejected the credentials (HTTP 401).',
        });

        const err: unknown = await service
          .rotate('int-1', 'ws-1', 'user-1', 'member', {
            credentials: { token: 'new' },
          })
          .catch((err_: unknown) => err_);

        // 테스트 결과의 `code` 는 최상위 `code` 가 아니라 `details.testCode` 에 싣는다(CLE-INT-MANAGE 「에러 코드」).
        expect(err).toBeInstanceOf(BadRequestException);
        expect((err as BadRequestException).getResponse()).toStrictEqual({
          code: 'INTEGRATION_TEST_FAILED',
          message: 'The server rejected the credentials (HTTP 401).',
          details: { testCode: 'HTTP_AUTH_FAILED' },
        });
        expect(mockedHttpTester).toHaveBeenCalledWith('bearer_token', {
          base_url: 'https://api.example.com',
          token: 'new',
        });
        expect(integrationRepo.update).not.toHaveBeenCalled();
        expect(integrationRepo.save).not.toHaveBeenCalled();
      });

      it('rotate 실패 결과에 code 가 없으면 details 를 싣지 않는다', async () => {
        integrationRepo.findOne.mockResolvedValue(
          makeIntegration({
            serviceType: 'http',
            authType: 'bearer_token',
            credentials: { base_url: 'https://api.example.com', token: 'old' },
          }),
        );
        mockedHttpTester.mockResolvedValueOnce({
          success: false,
          message: 'Connection test failed.',
        });

        const err: unknown = await service
          .rotate('int-1', 'ws-1', 'user-1', 'member', {
            credentials: { token: 'new' },
          })
          .catch((err_: unknown) => err_);

        expect(err).toBeInstanceOf(BadRequestException);
        expect((err as BadRequestException).getResponse()).toStrictEqual({
          code: 'INTEGRATION_TEST_FAILED',
          message: 'Connection test failed.',
        });
        expect(integrationRepo.update).not.toHaveBeenCalled();
        expect(integrationRepo.save).not.toHaveBeenCalled();
      });
    });

    it('mcp structural validation runs before transport probe', async () => {
      const result = await service.previewTest('user-1', {
        serviceType: 'mcp',
        authType: 'bearer_token',
        credentials: { token: 't' }, // missing url
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain('url is required');
      expect(mcpTestConnection.test).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------
  // getActivity — clamping & summary
  // -----------------------------------------------------------------
  describe('getActivity', () => {
    it('clamps limit to [1,100] and days to [1,30]', async () => {
      const itemsQb = makeQueryBuilder({ many: [], raw: [] });
      const summaryQb = makeQueryBuilder({ many: [], raw: [] });
      let call = 0;
      usageLogRepo.createQueryBuilder.mockImplementation(() =>
        call++ === 0 ? itemsQb : summaryQb,
      );
      const result = await service.getActivity(
        'int-1',
        'ws-1',
        'user-1',
        9999,
        9999,
      );
      expect(itemsQb.limit).toHaveBeenCalledWith(100);
      expect(result.summary.successRate).toBe(1);
    });

    it('computes summary from raw rows', async () => {
      const itemsQb = makeQueryBuilder({ many: [] });
      const summaryQb = makeQueryBuilder({
        raw: [
          { day: '2026-04-10', total: '10', failed: '2' },
          { day: '2026-04-11', total: '5', failed: '0' },
        ],
      });
      let call = 0;
      usageLogRepo.createQueryBuilder.mockImplementation(() =>
        call++ === 0 ? itemsQb : summaryQb,
      );
      const result = await service.getActivity(
        'int-1',
        'ws-1',
        'user-1',
        20,
        7,
      );
      expect(result.summary.totalCalls).toBe(15);
      expect(result.summary.successRate).toBeCloseTo(13 / 15);
      expect(result.summary.dailyCounts).toHaveLength(2);
    });
  });

  // -----------------------------------------------------------------
  // unreadable credentials (graceful degradation)
  // -----------------------------------------------------------------
  describe('unreadable credentials', () => {
    const sentinel = { [UNREADABLE_KEY]: true } as unknown as Record<
      string,
      unknown
    >;

    it('findById surfaces the row with needs_reauth instead of throwing', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({ credentials: sentinel }),
      );
      const result = await service.findById('int-1', 'ws-1', 'user-1');
      expect(result.credentialsStatus).toBe('needs_reauth');
      expect(result.status).toBe('error');
      expect(result.statusReason).toBe('credentials_unreadable');
      expect(result.credentials).toEqual({});
      // Sentinel internals must never leak to the DTO.
      expect(result.credentials[UNREADABLE_KEY]).toBeUndefined();
    });

    it('findAll returns both healthy and broken rows with correct statuses', async () => {
      const healthy = makeIntegration({ id: 'int-ok' });
      const broken = makeIntegration({
        id: 'int-broken',
        credentials: sentinel,
      });
      const qb = makeQueryBuilder({ count: 2, many: [healthy, broken] });
      integrationRepo.createQueryBuilder.mockReturnValue(qb);

      const page = await service.findAll('ws-1', 'user-1', {});
      expect(page.data).toHaveLength(2);
      const ok = page.data.find((d) => d.id === 'int-ok')!;
      const bad = page.data.find((d) => d.id === 'int-broken')!;
      expect(ok.credentialsStatus).toBe('ok');
      expect(bad.credentialsStatus).toBe('needs_reauth');
      expect(bad.status).toBe('error');
      expect(bad.statusReason).toBe('credentials_unreadable');
    });

    it('treats unreadable lastError as null in the DTO', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          lastError: sentinel as unknown as Record<string, unknown>,
        }),
      );
      const result = await service.findById('int-1', 'ws-1', 'user-1');
      expect(result.lastError).toBeNull();
    });

    it('getForExecution throws IntegrationCredentialsUnreadableError', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({ credentials: sentinel }),
      );
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE),
      ).rejects.toThrow(IntegrationCredentialsUnreadableError);
    });

    it('healthy rows expose credentialsStatus: ok', async () => {
      const result = await service.findById('int-1', 'ws-1', 'user-1');
      expect(result.credentialsStatus).toBe('ok');
    });
  });

  // -----------------------------------------------------------------
  // getForExecution — 개인 통합 사용 판정 (CLE-INT-MANAGE 「개인 통합 사용 판정」)
  // -----------------------------------------------------------------
  describe('getForExecution — 개인 통합 사용 판정', () => {
    const facts = (
      workflowAuthorId: string | null,
      ownerIsMember: boolean,
    ): Array<Record<string, unknown>> => [
      { workflow_author_id: workflowAuthorId, owner_is_member: ownerIsMember },
    ];

    async function notFoundResponse(): Promise<unknown> {
      integrationRepo.findOne.mockResolvedValueOnce(null);
      const err: unknown = await service
        .getForExecution('missing', 'ws-1', LITERAL_USE)
        .catch((err_: unknown) => err_);
      expect(err).toBeInstanceOf(NotFoundException);
      return (err as NotFoundException).getResponse();
    }

    it('조직 통합은 노드를 읽지 않고 표현식 · 작성자 불명이어도 돌려준다', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({ scope: 'organization' }),
      );
      await expect(
        service.getForExecution('int-1', 'ws-1', {
          nodeId: null,
          fromExpression: true,
        }),
      ).resolves.toMatchObject({ id: 'int-1' });
      expect(dataSource.query).not.toHaveBeenCalled();
    });

    it('작성자 = 소유자 · 소유자가 멤버 · 리터럴이면 돌려준다', async () => {
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE),
      ).resolves.toMatchObject({ id: 'int-1' });
      expect(dataSource.query).toHaveBeenCalledWith(expect.any(String), [
        NODE_ID,
        'ws-1',
        'user-1',
      ]);
    });

    it.each<[string, Array<Record<string, unknown>>, boolean, string]>([
      [
        '작성자 ≠ 소유자',
        facts('user-2', true),
        false,
        'workflow_author_not_owner',
      ],
      [
        '노드 행 없음 · 다른 워크스페이스 → 작성자 불명',
        facts(null, true),
        false,
        'workflow_author_unknown',
      ],
      ['결과 행 없음 → 작성자 불명', [], false, 'workflow_author_unknown'],
      [
        '소유자가 멤버가 아님',
        facts('user-1', false),
        false,
        'owner_not_member',
      ],
      ['표현식 참조', facts('user-1', true), true, 'expression_ref'],
    ])(
      '%s → 없는 통합과 같은 404, 이유는 WARN 로그에만',
      async (_label, rows, fromExpression, reason) => {
        const expected = await notFoundResponse();
        dataSource.query.mockResolvedValueOnce(rows);
        const warn = jest
          .spyOn(
            (service as unknown as { logger: { warn: () => void } }).logger,
            'warn',
          )
          .mockImplementation(() => undefined);

        const err: unknown = await service
          .getForExecution('int-1', 'ws-1', { nodeId: NODE_ID, fromExpression })
          .catch((err_: unknown) => err_);

        expect(err).toBeInstanceOf(NotFoundException);
        expect((err as NotFoundException).getResponse()).toEqual(expected);
        expect(JSON.stringify(expected)).not.toContain(reason);
        expect(warn).toHaveBeenCalledWith({
          message: 'Personal integration use rejected',
          workspaceId: 'ws-1',
          context: {
            path: 'execution',
            nodeId: NODE_ID,
            integrationId: 'int-1',
            reason,
          },
        });
        warn.mockRestore();
      },
    );

    it('nodeId 가 null 이면 작성자 불명으로 거절한다', async () => {
      dataSource.query.mockResolvedValueOnce(facts(null, true));
      await expect(
        service.getForExecution('int-1', 'ws-1', {
          nodeId: null,
          fromExpression: false,
        }),
      ).rejects.toThrow(NotFoundException);
      expect(dataSource.query).toHaveBeenCalledWith(expect.any(String), [
        null,
        'ws-1',
        'user-1',
      ]);
    });

    it('UUID 모양이 아닌 nodeId 는 쿼리에 넣지 않는다(22P02 방지)', async () => {
      dataSource.query.mockResolvedValueOnce(facts(null, true));
      await expect(
        service.getForExecution('int-1', 'ws-1', {
          nodeId: 'not-a-uuid',
          fromExpression: false,
        }),
      ).rejects.toThrow(NotFoundException);
      expect(dataSource.query).toHaveBeenCalledWith(expect.any(String), [
        null,
        'ws-1',
        'user-1',
      ]);
    });

    it('거절이 자격 증명 판정보다 먼저다 — 거절된 통합은 읽지 못하는 자격 증명을 드러내지 않는다', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          credentials: { [UNREADABLE_KEY]: true } as unknown as Record<
            string,
            unknown
          >,
        }),
      );
      dataSource.query.mockResolvedValueOnce(facts('user-2', true));
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // -----------------------------------------------------------------
  // getForExecution — 조회 범위(한 노드 실행 · 한 에이전트 턴, NERV Task CLE-T-92RQWB)
  // -----------------------------------------------------------------
  describe('getForExecution — 조회 범위', () => {
    const EXPRESSION_USE = { nodeId: NODE_ID, fromExpression: true };
    const facts = (
      workflowAuthorId: string | null,
      ownerIsMember: boolean,
    ): Array<Record<string, unknown>> => [
      { workflow_author_id: workflowAuthorId, owner_is_member: ownerIsMember },
    ];

    function spyWarn(): jest.SpyInstance {
      return jest
        .spyOn(
          (service as unknown as { logger: { warn: () => void } }).logger,
          'warn',
        )
        .mockImplementation(() => undefined);
    }

    function rejectionWarns(warn: jest.SpyInstance): unknown[] {
      return warn.mock.calls.filter(
        ([entry]) =>
          (entry as { message?: string }).message ===
          'Personal integration use rejected',
      );
    }

    it('같은 범위에서 같은 항목을 세 프로바이더가 조회하면 통합 행 · 판정 사실을 한 번만 읽고 같은 통합을 돌려준다', async () => {
      const scope = new ExecutionLookupScope();
      const results = await Promise.all(
        [1, 2, 3].map(() =>
          service.getForExecution('int-1', 'ws-1', LITERAL_USE, { scope }),
        ),
      );
      expect(integrationRepo.findOne).toHaveBeenCalledTimes(1);
      expect(dataSource.query).toHaveBeenCalledTimes(1);
      expect(results[1]).toBe(results[0]);
      expect(results[2]).toBe(results[0]);
    });

    it('범위 없이 부르면 조회마다 새로 읽는다', async () => {
      await service.getForExecution('int-1', 'ws-1', LITERAL_USE);
      await service.getForExecution('int-1', 'ws-1', LITERAL_USE);
      expect(integrationRepo.findOne).toHaveBeenCalledTimes(2);
      expect(dataSource.query).toHaveBeenCalledTimes(2);
    });

    it('다음 턴(새 범위)은 다시 읽어 그 사이 멤버십 변경이 바로 반영된다', async () => {
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE, {
          scope: new ExecutionLookupScope(),
        }),
      ).resolves.toMatchObject({ id: 'int-1' });
      dataSource.query.mockResolvedValueOnce(facts('user-1', false));
      const warn = spyWarn();
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE, {
          scope: new ExecutionLookupScope(),
        }),
      ).rejects.toThrow(NotFoundException);
      expect(integrationRepo.findOne).toHaveBeenCalledTimes(2);
      expect(dataSource.query).toHaveBeenCalledTimes(2);
      expect(rejectionWarns(warn)).toHaveLength(1);
      warn.mockRestore();
    });

    it('같은 소유자의 개인 통합 둘은 통합 행을 따로 읽고 판정 사실은 한 번만 읽는다', async () => {
      integrationRepo.findOne.mockImplementation(
        async ({ where }: { where: { id: string } }) =>
          makeIntegration({ id: where.id }),
      );
      const scope = new ExecutionLookupScope();
      await service.getForExecution('int-1', 'ws-1', LITERAL_USE, { scope });
      await service.getForExecution('int-2', 'ws-1', LITERAL_USE, { scope });
      expect(integrationRepo.findOne).toHaveBeenCalledTimes(2);
      expect(dataSource.query).toHaveBeenCalledTimes(1);
    });

    it('거절된 항목을 세 번 조회해도 응답은 같고 거절 WARN 은 한 번만 남는다', async () => {
      dataSource.query.mockResolvedValue(facts('user-1', false));
      const warn = spyWarn();
      const scope = new ExecutionLookupScope();
      const errors = await Promise.all(
        [1, 2, 3].map(() =>
          service
            .getForExecution('int-1', 'ws-1', LITERAL_USE, { scope })
            .catch((err: unknown) => err),
        ),
      );
      for (const err of errors) expect(err).toBeInstanceOf(NotFoundException);
      expect(integrationRepo.findOne).toHaveBeenCalledTimes(1);
      expect(rejectionWarns(warn)).toEqual([
        [
          {
            message: 'Personal integration use rejected',
            workspaceId: 'ws-1',
            context: {
              path: 'execution',
              nodeId: NODE_ID,
              integrationId: 'int-1',
              reason: 'owner_not_member',
            },
          },
        ],
      ]);
      warn.mockRestore();
    });

    it('use 가 달라 결과를 같이 쓰지 못해도 같은 통합 · 같은 이유의 거절 WARN 은 한 번이다', async () => {
      dataSource.query.mockResolvedValue(facts('user-1', false));
      const warn = spyWarn();
      const scope = new ExecutionLookupScope();
      for (const use of [LITERAL_USE, EXPRESSION_USE]) {
        await expect(
          service.getForExecution('int-1', 'ws-1', use, { scope }),
        ).rejects.toThrow(NotFoundException);
      }
      expect(integrationRepo.findOne).toHaveBeenCalledTimes(2);
      expect(dataSource.query).toHaveBeenCalledTimes(1);
      expect(rejectionWarns(warn)).toHaveLength(1);
      warn.mockRestore();
    });

    it('이유가 다르면 각각 남긴다(리터럴 통과 · 표현식 거절)', async () => {
      const warn = spyWarn();
      const scope = new ExecutionLookupScope();
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE, { scope }),
      ).resolves.toMatchObject({ id: 'int-1' });
      await expect(
        service.getForExecution('int-1', 'ws-1', EXPRESSION_USE, { scope }),
      ).rejects.toThrow(NotFoundException);
      expect(rejectionWarns(warn)).toEqual([
        [
          expect.objectContaining({
            context: expect.objectContaining({ reason: 'expression_ref' }),
          }),
        ],
      ]);
      warn.mockRestore();
    });

    it('없는 통합도 범위 안에서는 한 번만 읽는다', async () => {
      integrationRepo.findOne.mockResolvedValue(null);
      const scope = new ExecutionLookupScope();
      for (const _ of [1, 2]) {
        await expect(
          service.getForExecution('missing', 'ws-1', LITERAL_USE, { scope }),
        ).rejects.toThrow(NotFoundException);
      }
      expect(integrationRepo.findOne).toHaveBeenCalledTimes(1);
    });

    it('reread 는 통합 행을 다시 읽고 판정 사실은 다시 읽지 않으며, 다시 읽은 통합이 이후 조회의 결과다', async () => {
      const expired = makeIntegration({ status: 'expired' });
      const fresh = makeIntegration({ status: 'connected' });
      integrationRepo.findOne
        .mockResolvedValueOnce(expired)
        .mockResolvedValueOnce(fresh);
      const scope = new ExecutionLookupScope();
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE, { scope }),
      ).resolves.toBe(expired);
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE, {
          scope,
          reread: true,
        }),
      ).resolves.toBe(fresh);
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE, { scope }),
      ).resolves.toBe(fresh);
      expect(integrationRepo.findOne).toHaveBeenCalledTimes(2);
      expect(dataSource.query).toHaveBeenCalledTimes(1);
    });

    it('일시 오류로 실패한 통합 행 조회는 기억하지 않고 다음 조회가 다시 읽는다', async () => {
      integrationRepo.findOne.mockRejectedValueOnce(
        new Error('connection terminated'),
      );
      const scope = new ExecutionLookupScope();
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE, { scope }),
      ).rejects.toThrow('connection terminated');
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE, { scope }),
      ).resolves.toMatchObject({ id: 'int-1' });
      expect(integrationRepo.findOne).toHaveBeenCalledTimes(2);
    });

    it('일시 오류로 실패한 판정 사실 조회는 기억하지 않고 다음 조회가 다시 읽는다', async () => {
      dataSource.query.mockRejectedValueOnce(
        new Error('connection terminated'),
      );
      const scope = new ExecutionLookupScope();
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE, { scope }),
      ).rejects.toThrow('connection terminated');
      await expect(
        service.getForExecution('int-1', 'ws-1', LITERAL_USE, { scope }),
      ).resolves.toMatchObject({ id: 'int-1' });
      expect(dataSource.query).toHaveBeenCalledTimes(2);
    });

    it('자격 증명을 읽지 못한 통합은 범위 안에서 같은 예외로 기억한다', async () => {
      integrationRepo.findOne.mockResolvedValue(
        makeIntegration({
          credentials: { [UNREADABLE_KEY]: true } as unknown as Record<
            string,
            unknown
          >,
        }),
      );
      const scope = new ExecutionLookupScope();
      for (const _ of [1, 2]) {
        await expect(
          service.getForExecution('int-1', 'ws-1', LITERAL_USE, { scope }),
        ).rejects.toThrow(IntegrationCredentialsUnreadableError);
      }
      expect(integrationRepo.findOne).toHaveBeenCalledTimes(1);
    });

    it.each<[string, Array<Record<string, unknown>>, boolean]>([
      ['통과', facts('user-1', true), false],
      ['작성자 ≠ 소유자', facts('user-2', true), false],
      ['작성자 불명', facts(null, true), false],
      ['소유자가 멤버가 아님', facts('user-1', false), false],
      ['표현식 참조', facts('user-1', true), true],
    ])(
      '판정 결과는 범위가 있든 없든 같다: %s',
      async (_label, rows, fromExpression) => {
        const use = { nodeId: NODE_ID, fromExpression };
        const settle = (p: Promise<Integration>) =>
          p.then(
            (i) => ({ ok: true, id: i.id }),
            (err: unknown) => ({
              ok: false,
              response: (err as NotFoundException).getResponse(),
            }),
          );
        dataSource.query.mockResolvedValue(rows);
        const warn = spyWarn();
        const unscoped = await settle(
          service.getForExecution('int-1', 'ws-1', use),
        );
        const scoped = await settle(
          service.getForExecution('int-1', 'ws-1', use, {
            scope: new ExecutionLookupScope(),
          }),
        );
        expect(scoped).toEqual(unscoped);
        const [first, second] = rejectionWarns(warn);
        expect(second).toEqual(first);
        warn.mockRestore();
      },
    );
  });

  // -----------------------------------------------------------------
  // logUsage
  // -----------------------------------------------------------------
  describe('logUsage', () => {
    // getForExecution 이 돌려준 통합. 자격 증명 평문까지 든 엔티티라 서비스가 이것을 저장하면 안 된다.
    const usedIntegration = {
      id: 'int-1',
      name: 'Shop',
      serviceType: 'cafe24',
      status: 'connected',
      credentials: { access_token: 'plain-secret' },
    } as unknown as Integration;

    // MCP 인증 실패 전이는 조건부 UPDATE 쿼리 빌더로 한다. 그 밖의 기록은 `integrationRepository.update` 다.
    let transitionQb: Record<string, Mock>;
    beforeEach(() => {
      transitionQb = {
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue({ affected: 1, raw: [] }),
      };
      integrationRepo.createQueryBuilder.mockReturnValue(transitionQb);
    });

    /** 전이 UPDATE 의 `andWhere(new Brackets(...))` 를 풀어 괄호 안 조건 · 바인딩 값을 순서대로 돌려준다. */
    function transitionGuard(): Array<[string, string, unknown]> {
      const brackets = transitionQb.andWhere.mock.calls[0][0] as Brackets;
      const clauses: Array<[string, string, unknown]> = [];
      const inner = {
        where: jest.fn((sql: string, params: unknown) => {
          clauses.push(['where', sql, params]);
          return inner;
        }),
        orWhere: jest.fn((sql: string, params: unknown) => {
          clauses.push(['orWhere', sql, params]);
          return inner;
        }),
      };
      brackets.whereFactory(inner as never);
      return clauses;
    }

    it('얻은 통합의 id 로 기록하고 필요한 컬럼만 UPDATE 한다 — 받은 엔티티를 저장하지 않는다 (REQ-INTMGMT-062)', async () => {
      await service.logUsage(usedIntegration, {
        nodeExecutionId: 'nex-1',
        workflowId: 'wf-1',
        status: 'failed',
        durationMs: 5,
        error: { code: 'MCP_AUTH_FAILED', message: '401' },
      });
      expect(usageLogRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ integrationId: 'int-1' }),
      );
      expect(integrationRepo.save).not.toHaveBeenCalled();
      expect(integrationRepo.update).not.toHaveBeenCalled();
      expect(transitionQb.execute).toHaveBeenCalledTimes(1);
      expect(transitionQb.where).toHaveBeenCalledWith('id = :id', {
        id: 'int-1',
      });
      const patch = transitionQb.set.mock.calls[0][0] as Record<
        string,
        unknown
      >;
      expect(Object.keys(patch).sort()).toEqual(
        ['lastError', 'lastUsedAt', 'status', 'statusReason'].sort(),
      );
    });

    it('records success row and updates lastUsedAt', async () => {
      await service.logUsage(usedIntegration, {
        nodeExecutionId: 'nex-1',
        workflowId: 'wf-1',
        status: 'success',
        durationMs: 120,
      });
      expect(usageLogRepo.save).toHaveBeenCalled();
      expect(integrationRepo.update).toHaveBeenCalledWith(
        { id: 'int-1' },
        expect.objectContaining({ lastUsedAt: expect.any(Date) }),
      );
    });

    it('records lastError on failure', async () => {
      await service.logUsage(usedIntegration, {
        nodeExecutionId: 'nex-1',
        workflowId: 'wf-1',
        status: 'failed',
        durationMs: 800,
        error: { code: 'auth_failed', message: '401' },
      });
      expect(integrationRepo.update).toHaveBeenCalledWith(
        { id: 'int-1' },
        expect.objectContaining({
          lastError: expect.objectContaining({ code: 'auth_failed' }),
        }),
      );
    });

    it('swallows DB failure (non-blocking)', async () => {
      usageLogRepo.save.mockRejectedValue(new Error('boom'));
      await expect(
        service.logUsage(usedIntegration, {
          nodeExecutionId: 'nex-1',
          workflowId: 'wf-1',
          status: 'success',
          durationMs: 1,
        }),
      ).resolves.toBeUndefined();
    });

    it('flips status to error(auth_failed) on MCP_AUTH_FAILED', async () => {
      await service.logUsage(usedIntegration, {
        nodeExecutionId: 'nex-1',
        workflowId: 'wf-1',
        status: 'failed',
        durationMs: 50,
        error: { code: 'MCP_AUTH_FAILED', message: '401' },
      });
      expect(transitionQb.set).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'error',
          statusReason: 'auth_failed',
        }),
      );
    });

    // REQ-INTSTAT-011 — MCP 인증 실패는 다른 사유의 `error` 도 `auth_failed` 로 바꾼다. 조건에서 빠지는 것은 이미
    // `error(auth_failed)` 인 행뿐이다(Cafe24 · MakeShop `markAuthFailed` 와 같은 기준). 실제 행 판정은 e2e 가 본다.
    it('전이 조건은 이미 error(auth_failed) 인 행만 뺀다', async () => {
      await service.logUsage(usedIntegration, {
        nodeExecutionId: 'nex-1',
        workflowId: 'wf-1',
        status: 'failed',
        durationMs: 50,
        error: { code: 'MCP_AUTH_FAILED', message: '401' },
      });
      expect(transitionQb.andWhere).toHaveBeenCalledTimes(1);
      expect(transitionGuard()).toEqual([
        ['where', 'status <> :errorStatus', { errorStatus: 'error' }],
        [
          'orWhere',
          'status_reason IS DISTINCT FROM :authFailed',
          { authFailed: 'auth_failed' },
        ],
      ]);
    });

    it('does NOT flip status for non-auth failures', async () => {
      await service.logUsage(usedIntegration, {
        nodeExecutionId: 'nex-1',
        workflowId: 'wf-1',
        status: 'failed',
        durationMs: 50,
        error: { code: 'MCP_CALL_FAILED', message: 'transport hiccup' },
      });
      // The patch must NOT touch status / statusReason for non-auth failures.
      const patch = (
        integrationRepo.update.mock.calls[0] as unknown[]
      )[1] as Record<string, unknown>;
      expect(patch.status).toBeUndefined();
      expect(patch.statusReason).toBeUndefined();
      expect(transitionQb.execute).not.toHaveBeenCalled();
      expect(actionRequiredNotifier.notify).not.toHaveBeenCalled();
    });

    // CLE-T-184JJD — MCP 인증 실패로 통합이 실제로 `error(auth_failed)` 로 바뀐 경우에만 조치 필요 알림을 보낸다. 실제 전이는
    // 조건부 UPDATE(이미 `error(auth_failed)` 인 행 제외)의 영향 행 수로 판정한다. 동시에 들어온 두 호출이 같은 통합을 바꿔도
    // 한 번만 보낸다.
    describe('MCP 인증 실패 조치 필요 알림 (CLE-T-184JJD)', () => {
      const authFailed = {
        nodeExecutionId: 'nex-1',
        workflowId: 'wf-1',
        status: 'failed' as const,
        durationMs: 50,
        error: { code: 'MCP_AUTH_FAILED', message: '401' },
      };

      it('통합이 error(auth_failed) 로 바뀌면 mcp_call 계기로 auth_failed 알림을 보낸다', async () => {
        await service.logUsage(usedIntegration, authFailed);
        expect(integrationRepo.update).not.toHaveBeenCalled();
        expect(actionRequiredNotifier.notify).toHaveBeenCalledTimes(1);
        expect(actionRequiredNotifier.notify).toHaveBeenCalledWith(
          usedIntegration,
          'auth_failed',
          'mcp_call',
        );
      });

      it('이미 error(auth_failed) 인 통합은 상태 · 사유를 다시 쓰지 않고 알림도 보내지 않는다', async () => {
        transitionQb.execute.mockResolvedValueOnce({ affected: 0, raw: [] });
        await service.logUsage(usedIntegration, authFailed);
        expect(actionRequiredNotifier.notify).not.toHaveBeenCalled();
        // 조건에 걸리지 않은 행은 사용 시각 · 마지막 오류만 고친다.
        expect(integrationRepo.update).toHaveBeenCalledTimes(1);
        const [criteria, patch] = integrationRepo.update.mock.calls[0] as [
          unknown,
          Record<string, unknown>,
        ];
        expect(criteria).toEqual({ id: 'int-1' });
        expect(Object.keys(patch).sort()).toEqual(['lastError', 'lastUsedAt']);
        expect(patch.lastError).toEqual(
          expect.objectContaining({ code: 'MCP_AUTH_FAILED' }),
        );
      });

      it('알림이 실패해도 logUsage 는 던지지 않는다', async () => {
        actionRequiredNotifier.notify.mockRejectedValueOnce(new Error('boom'));
        await expect(
          service.logUsage(usedIntegration, authFailed),
        ).resolves.toBeUndefined();
        expect(actionRequiredNotifier.notify).toHaveBeenCalledTimes(1);
      });

      it('성공 호출은 알림을 보내지 않는다', async () => {
        await service.logUsage(usedIntegration, {
          nodeExecutionId: 'nex-1',
          workflowId: 'wf-1',
          status: 'success',
          durationMs: 5,
        });
        expect(actionRequiredNotifier.notify).not.toHaveBeenCalled();
      });
    });

    it('clamps very long error messages before persisting', async () => {
      const huge = 'x'.repeat(10_000);
      await service.logUsage(usedIntegration, {
        nodeExecutionId: 'nex-1',
        workflowId: 'wf-1',
        status: 'failed',
        durationMs: 1,
        error: { code: 'MCP_CALL_FAILED', message: huge },
      });
      const updateCall = integrationRepo.update.mock.calls[0] as unknown[];
      const patch = updateCall[1] as { lastError?: { message?: string } };
      expect(patch.lastError?.message?.length).toBeLessThanOrEqual(2048);
    });

    // -----------------------------------------------------------------
    // INT-US-05 — api identification columns
    // -----------------------------------------------------------------

    it('persists api identification fields when provided', async () => {
      await service.logUsage(usedIntegration, {
        nodeExecutionId: 'nex-1',
        workflowId: 'wf-1',
        status: 'success',
        durationMs: 1,
        api: {
          label: 'cafe24.orders.order_list',
          method: 'GET',
          path: '/admin/orders',
        },
      });
      expect(usageLogRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          apiLabel: 'cafe24.orders.order_list',
          apiMethod: 'GET',
          apiPath: '/admin/orders',
        }),
      );
    });

    it('stores null api fields when api param is omitted', async () => {
      await service.logUsage(usedIntegration, {
        nodeExecutionId: 'nex-1',
        workflowId: 'wf-1',
        status: 'success',
        durationMs: 1,
      });
      expect(usageLogRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          apiLabel: null,
          apiMethod: null,
          apiPath: null,
        }),
      );
    });

    it('truncates over-length api fields with ellipsis suffix', async () => {
      const longLabel = 'cafe24.' + 'x'.repeat(200);
      const longPath = '/' + 'p'.repeat(400);
      await service.logUsage(usedIntegration, {
        nodeExecutionId: 'nex-1',
        workflowId: 'wf-1',
        status: 'success',
        durationMs: 1,
        api: { label: longLabel, method: 'OPTIONSXX', path: longPath },
      });
      const created = (usageLogRepo.create.mock.calls[0] as unknown[])[0] as {
        apiLabel: string;
        apiMethod: string;
        apiPath: string;
      };
      expect(created.apiLabel.length).toBe(128);
      expect(created.apiLabel.endsWith('…')).toBe(true);
      expect(created.apiMethod.length).toBe(8);
      expect(created.apiMethod.endsWith('…')).toBe(true);
      expect(created.apiPath.length).toBe(256);
      expect(created.apiPath.endsWith('…')).toBe(true);
    });

    it('coerces empty-string api fields to null', async () => {
      await service.logUsage(usedIntegration, {
        nodeExecutionId: 'nex-1',
        workflowId: 'wf-1',
        status: 'success',
        durationMs: 1,
        api: { label: '', method: '', path: '' },
      });
      expect(usageLogRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          apiLabel: null,
          apiMethod: null,
          apiPath: null,
        }),
      );
    });
  });

  // -----------------------------------------------------------------
  // getServiceCatalog (INT-US-05 / spec/conventions/cafe24-api-metadata.md §7.5)
  // -----------------------------------------------------------------

  describe('getServiceCatalog', () => {
    it('returns cafe24 operations as `cafe24.<resource>.<operation>` keys', () => {
      const result = service.getServiceCatalog('cafe24');
      expect(result.operations.length).toBeGreaterThan(0);
      const sample = result.operations[0];
      expect(sample.key).toMatch(/^cafe24\.[a-z0-9_]+\.[a-z0-9_]+$/i);
      expect(sample.labelKey).toBe(sample.key);
      expect(sample.descriptionKey).toBe(`${sample.key}.description`);
      expect(typeof sample.method).toBe('string');
      expect(typeof sample.path).toBe('string');
    });

    it('returns makeshop operations as `makeshop.<resource>.<operation>` keys', () => {
      const result = service.getServiceCatalog('makeshop');
      expect(result.operations.length).toBeGreaterThan(0);
      const sample = result.operations[0];
      // makeshop catalog key/labelKey = `makeshop.<resource>.<operation.id>`
      // (= frontend makeshopCatalog dict lookup 키). spec §9.3 초기 응답 정책.
      expect(sample.key).toMatch(/^makeshop\.[a-z0-9_]+\.[a-z0-9_-]+$/i);
      expect(sample.labelKey).toBe(sample.key);
      expect(sample.descriptionKey).toBe(`${sample.key}.description`);
      expect(['GET', 'POST']).toContain(sample.method);
      expect(typeof sample.path).toBe('string');
    });

    it('returns empty operations[] for known non-catalog service types', () => {
      // spec §9.3: http/database/email/webhook/mcp/google/github 은 빈 배열
      // (apiLabel 이 NULL 이라 catalog 매핑 무의미). 완전 미등록 `:type` 의
      // 404 반환(§9.3 마지막 문장)은 별도 미구현 — pre-existing 백로그.
      for (const type of [
        'http',
        'database',
        'email',
        'webhook',
        'mcp',
        'google',
        'github',
      ]) {
        const result = service.getServiceCatalog(type);
        expect(result).toEqual({ operations: [] });
      }
    });
  });
});

// E-1: 순수 derive 함수 단독 단위 테스트. findById 경로의 시나리오는 위쪽
// `meta.appType` describe 가 cover 하나, 본 블록은 DB / repo / mask 경로를
// 떼고 cafe24 외 serviceType · unreadable credentials 경계 · 잘못된 app_type
// 타입(숫자/빈문자/undefined) 등 부수 입력을 cover 한다.
describe('buildIntegrationMeta (standalone)', () => {
  const cafe24Entity = (
    creds: Record<string, unknown>,
  ): Pick<Integration, 'serviceType' | 'credentials'> => ({
    serviceType: 'cafe24',
    credentials: creds,
  });

  describe('cafe24 + readable credentials', () => {
    it('returns appType=private', () => {
      expect(
        buildIntegrationMeta(
          cafe24Entity({ app_type: 'private', mall_id: 'shop' }),
        ),
      ).toEqual({ appType: 'private' });
    });

    it('returns appType=public', () => {
      expect(
        buildIntegrationMeta(
          cafe24Entity({ app_type: 'public', mall_id: 'shop' }),
        ),
      ).toEqual({ appType: 'public' });
    });
  });

  describe('cafe24 + unexpected credentials', () => {
    it('returns appType=null when app_type is a typo string', () => {
      expect(
        buildIntegrationMeta(cafe24Entity({ app_type: 'PRIVATE' })),
      ).toEqual({ appType: null });
    });

    it('returns appType=null when app_type is an empty string', () => {
      expect(buildIntegrationMeta(cafe24Entity({ app_type: '' }))).toEqual({
        appType: null,
      });
    });

    it('returns appType=null when app_type is missing', () => {
      expect(buildIntegrationMeta(cafe24Entity({ mall_id: 'shop' }))).toEqual({
        appType: null,
      });
    });

    it('returns appType=null when app_type is a number', () => {
      expect(buildIntegrationMeta(cafe24Entity({ app_type: 1 }))).toEqual({
        appType: null,
      });
    });

    it('returns appType=null when app_type is null', () => {
      expect(buildIntegrationMeta(cafe24Entity({ app_type: null }))).toEqual({
        appType: null,
      });
    });
  });

  describe('makeshop — no app_type (confidential single form)', () => {
    it('returns appType=null even when credentials are present', () => {
      expect(
        buildIntegrationMeta({
          serviceType: 'makeshop',
          credentials: {
            shop_uid: 'myshop',
            client_id: 'cid',
            client_secret: 'csec',
            access_token: 'tok',
            refresh_token: 'rtok',
            scopes: ['store.read'],
            expires_at: '2026-06-04T00:00:00Z',
          },
        } as Pick<Integration, 'serviceType' | 'credentials'>),
      ).toEqual({ appType: null });
    });
  });

  describe('non-cafe24 serviceType — never leaks app_type', () => {
    it.each([['google'], ['slack'], ['notion'], ['unknown_future_service']])(
      'returns appType=null for %s even if credentials happen to have app_type',
      (serviceType) => {
        expect(
          buildIntegrationMeta({
            serviceType,
            credentials: { app_type: 'private' },
          } as Pick<Integration, 'serviceType' | 'credentials'>),
        ).toEqual({ appType: null });
      },
    );
  });

  describe('credsUnreadable boundary', () => {
    it('returns appType=null when caller signals credsUnreadable=true even with cafe24+private', () => {
      // Caller-supplied override wins — the encrypted blob may decrypt to
      // something later, but right now we cannot peek so meta must not leak.
      expect(
        buildIntegrationMeta(
          cafe24Entity({ app_type: 'private', mall_id: 'shop' }),
          true,
        ),
      ).toEqual({ appType: null });
    });

    it('auto-detects unreadable credentials via sentinel marker', () => {
      expect(
        buildIntegrationMeta(
          cafe24Entity({
            [UNREADABLE_KEY]: true,
          } as unknown as Record<string, unknown>),
        ),
      ).toEqual({ appType: null });
    });

    it('does not over-treat readable creds as unreadable when override is false', () => {
      expect(
        buildIntegrationMeta(
          cafe24Entity({ app_type: 'public', mall_id: 'shop' }),
          false,
        ),
      ).toEqual({ appType: 'public' });
    });
  });
});
