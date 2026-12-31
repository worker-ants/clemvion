import {
  Cafe24McpToolProvider,
  buildToolDescription,
  buildCafe24ToolDefsForIntegration,
  constraintToSuffixLine,
} from './cafe24-mcp-tool-provider';
import { buildOperationJsonSchema } from './operation-tool-schema';
import type {
  Cafe24FieldConstraint,
  Cafe24OperationMetadata,
} from '../../../integration/cafe24/metadata/index';
import {
  Cafe24ApiClient,
  Cafe24AuthFailedError,
  Cafe24RateLimitedError,
  Cafe24TransportFailedError,
} from '../../../integration/cafe24/cafe24-api.client';
import {
  CAFE24_STATE_CHANGING_GET_OPERATION_IDS,
  listAllCafe24Operations,
  scopeForOperation,
} from '../../../integration/cafe24/metadata/index';
import type { Integration } from '../../../../modules/integrations/entities/integration.entity';
import { ExecutionLookupScope } from '../../../../modules/integrations/execution-lookup-scope';
import type { ToolCall } from '../../../../modules/llm/interfaces/llm-client.interface';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
  type IntegrationsServiceMock,
} from '../../../../modules/integrations/__test-utils__/integrations-service.mock';
import { IntegrationOps } from '../../../integration/_ops/integration-ops';

type Mock = jest.Mock;

// Union of every scope our metadata could possibly require. Default test
// integration starts with all-scopes so the legacy "emits one ToolDef per
// operation" assertions hold. Scope-filter tests override `credentials.scopes`
// explicitly.
const ALL_CAFE24_SCOPES: readonly string[] = Array.from(
  new Set(
    listAllCafe24Operations().map(({ resource, operation }) =>
      scopeForOperation(resource, operation),
    ),
  ),
);

function makeIntegration(overrides: Partial<Integration> = {}): Integration {
  return {
    id: 'abcdef1234567890',
    workspaceId: 'ws-1',
    serviceType: 'cafe24',
    name: 'My Cafe24',
    authType: 'oauth2',
    credentials: {
      mall_id: 'myshop',
      app_type: 'public',
      access_token: 't',
      refresh_token: 'r',
      scopes: [...ALL_CAFE24_SCOPES],
    },
    scope: 'personal',
    status: 'connected',
    statusReason: null,
    tokenExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    ...overrides,
  } as Integration;
}

function makeCall(name: string, args: Record<string, unknown> = {}): ToolCall {
  return {
    id: 'call-1',
    name,
    arguments: JSON.stringify(args),
  };
}

// INFO-6 — shared constant for api assertion across all logUsage test cases
// (label: cafe24.product.product_list, method: GET). Extracted to avoid
// repeating the same object literal in every failure-path test.
const PRODUCT_LIST_API = {
  label: 'cafe24.product.product_list',
  method: 'GET',
  path: expect.any(String),
} as const;

describe('Cafe24McpToolProvider', () => {
  let integrationsService: IntegrationsServiceMock;
  let apiClient: { call: Mock; refreshTokenViaQueue: Mock };
  let provider: Cafe24McpToolProvider;

  beforeEach(() => {
    integrationsService = makeIntegrationsServiceMock();
    apiClient = {
      call: jest.fn(),
      refreshTokenViaQueue: jest.fn().mockResolvedValue(undefined),
    };
    provider = new Cafe24McpToolProvider(
      asIntegrationsService(integrationsService),
      apiClient as unknown as Cafe24ApiClient,
      new IntegrationOps({
        integrationsService: asIntegrationsService(integrationsService),
        cafe24Client: apiClient as unknown as Cafe24ApiClient,
      }),
    );
  });

  // 도구 payload 예산 경고가 재사용하는 순수 추출 함수다. 실행할 때의 buildTools 와 같은 매핑을 내야
  // 경고가 실제로 보낼 도구를 기준으로 판정한다(CLE-NODE-AGENT-TOOLS 「도구 정의 크기 예산」).
  describe('buildCafe24ToolDefsForIntegration (config-time pure 재현)', () => {
    it('produces the exact same tools as buildTools for a connected integration', async () => {
      const integration = makeIntegration();
      integrationsService.getForExecution.mockResolvedValue(integration);
      const runtimeTools = await provider.buildTools({
        config: {
          mcpServers: [
            { integrationId: 'abcdef1234567890', enabledTools: ['*'] },
          ],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      const pure = buildCafe24ToolDefsForIntegration(integration, ['*']);
      expect(pure.tools).toEqual(runtimeTools);
      expect(pure.tools.length).toBeGreaterThan(0);
      // opMap keys ↔ tool operationId 정합.
      expect([...pure.opMap.keys()]).toContain('product_list');
    });

    it('honours the enabledTools allowlist (single op)', () => {
      const pure = buildCafe24ToolDefsForIntegration(makeIntegration(), [
        'product_list',
      ]);
      expect(pure.tools).toHaveLength(1);
      expect(pure.tools[0].name).toBe('mcp_abcdef1234567890__product_list');
    });

    it('filters by granted scope (records skippedByScope, yields 0 tools when none granted)', () => {
      const pure = buildCafe24ToolDefsForIntegration(
        makeIntegration({
          credentials: { scopes: [] } as unknown as Record<string, unknown>,
        }),
        ['*'],
      );
      expect(pure.tools).toHaveLength(0);
      expect(pure.skippedByScope.length).toBeGreaterThan(0);
    });
  });

  describe('buildTools', () => {
    it('emits one ToolDef per cafe24 operation with mcp_<sid>__<op_id> naming', async () => {
      const integration = makeIntegration();
      integrationsService.getForExecution.mockResolvedValue(integration);

      const tools = await provider.buildTools({
        config: {
          mcpServers: [{ integrationId: 'abcdef1234567890' }],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });

      // The first 16 chars of the integration id, sanitised, are the sid.
      const sid = 'abcdef1234567890';
      expect(tools.length).toBeGreaterThan(0);
      for (const t of tools) {
        expect(t.name.startsWith(`mcp_${sid}__`)).toBe(true);
      }
      // After buildTools, matches() recognises the sid.
      expect(provider.matches(`mcp_${sid}__product_list`)).toBe(true);
      // Foreign sids do not match.
      expect(provider.matches('mcp_xxxxxxxx__whatever')).toBe(false);
      // Non-mcp names do not match.
      expect(provider.matches('kb_anything')).toBe(false);
    });

    it('appends KST timezone suffix to every tool description (spec §5.3)', async () => {
      // 모든 cafe24 도구의 description 끝에 KST (UTC+9) 명시 한 줄이 자동
      // append 되어야 한다. spec/conventions/cafe24-api-metadata.md §5.3 의
      // CAFE24_TIMEZONE_SUFFIX 단일 정책. AI Agent 가 $now (UTC) 또는 KST/UTC
      // 모호한 시각 문자열을 도구 인자로 넘길 때 9시간 어긋난 결과를 받는
      // 회귀의 1차 방어선이다.
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      const tools = await provider.buildTools({
        config: {
          mcpServers: [{ integrationId: 'abcdef1234567890' }],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });

      const KST_SUFFIX =
        'All date/time parameters and response fields use KST (Asia/Seoul, UTC+9)';

      // (1) 대표 도구 (product_list — date filter 있는 케이스) 의 description 을
      // 직접 조회해 suffix 위치·내용을 검증. tools 배열이 비어있어도 find 가
      // undefined 를 반환하므로 가드 + 명시적 assertion 으로 false positive 차단.
      const productList = tools.find(
        (t) => t.name === 'mcp_abcdef1234567890__product_list',
      );
      expect(productList).toBeDefined();
      expect(productList!.description).toContain(KST_SUFFIX);
      // suffix 가 description 의 끝 부분에 위치하는지 (Cafe24 wire-format hint 뒤).
      expect(productList!.description.lastIndexOf(KST_SUFFIX)).toBeGreaterThan(
        productList!.description.indexOf('(Cafe24 '),
      );

      // (2) 모든 도구가 동일 suffix 포함. 길이 가드는 (1) 의 명시 검증으로 보완.
      expect(tools.length).toBeGreaterThan(0);
      for (const t of tools) {
        expect(t.description).toContain(KST_SUFFIX);
      }
    });

    // spec/conventions/cafe24-api-metadata.md §2 "constraints 의 의미" — operations
    // with `constraints: [{kind:'oneOf', ...}]` get a constraint suffix line
    // inserted before CAFE24_TIMEZONE_SUFFIX, and the JSON Schema gains
    // `allOf: [{required: ...}, {anyOf: [{required:[a]}, ...]}]`. customer_list
    // is the canonical example (oneOf: [cellphone, member_id]).
    it('emits constraint suffix in description and anyOf in JSON Schema for oneOf constraints (customer_list)', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      const tools = await provider.buildTools({
        config: {
          mcpServers: [{ integrationId: 'abcdef1234567890' }],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });

      const customerList = tools.find(
        (t) => t.name === 'mcp_abcdef1234567890__customer_list',
      );
      expect(customerList).toBeDefined();

      // (1) description suffix — exact wording from spec §2 table.
      expect(customerList!.description).toContain(
        'Constraint: at least one of cellphone, member_id must be provided.',
      );
      // suffix sits between the (Cafe24 ...) line and the timezone suffix.
      const desc = customerList!.description;
      const cafe24Pos = desc.indexOf('(Cafe24 ');
      const constraintPos = desc.indexOf('Constraint:');
      const tzPos = desc.indexOf('All date/time parameters');
      expect(cafe24Pos).toBeGreaterThanOrEqual(0);
      expect(constraintPos).toBeGreaterThan(cafe24Pos);
      expect(tzPos).toBeGreaterThan(constraintPos);

      // (2) JSON Schema — required + allOf(anyOf) combination. The plain
      // `required` is replaced by `allOf` whenever oneOf constraint exists.
      const schema = customerList!.parameters;
      expect(schema.required).toBeUndefined();
      expect(Array.isArray(schema.allOf)).toBe(true);
      const allOf = schema.allOf as Array<Record<string, unknown>>;
      expect(allOf).toEqual(
        expect.arrayContaining([
          { required: ['shop_no'] },
          {
            anyOf: [{ required: ['cellphone'] }, { required: ['member_id'] }],
          },
        ]),
      );
    });

    it('operations without constraints emit plain required (no allOf wrapping)', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      const tools = await provider.buildTools({
        config: {
          mcpServers: [{ integrationId: 'abcdef1234567890' }],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      // product_get has no `constraints` — a stable witness that
      // unconstrained operations skip the allOf wrapper and the Constraint:
      // suffix. (product_list now carries an `allOrNone [since, until]`
      // constraint per the G-1 audit, so it is no longer a constraint-free
      // operation.)
      const productGet = tools.find(
        (t) => t.name === 'mcp_abcdef1234567890__product_get',
      );
      expect(productGet).toBeDefined();
      const schema = productGet!.parameters;
      expect(schema.required).toEqual(['product_no']);
      expect(schema.allOf).toBeUndefined();
      // And no Constraint: suffix line.
      expect(productGet!.description).not.toContain('Constraint:');
    });

    it('applies enabledTools allowlist (bare operation ids)', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      const tools = await provider.buildTools({
        config: {
          mcpServers: [
            {
              integrationId: 'abcdef1234567890',
              enabledTools: ['product_list', 'product_get'],
            },
          ],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      const names = tools.map((t) => t.name);
      expect(names).toEqual(
        expect.arrayContaining([
          'mcp_abcdef1234567890__product_list',
          'mcp_abcdef1234567890__product_get',
        ]),
      );
      // No other operations exposed.
      expect(
        names.every(
          (n) => n.endsWith('__product_list') || n.endsWith('__product_get'),
        ),
      ).toBe(true);
    });

    it('skips non-cafe24 integrations (defers to McpToolProvider)', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({ serviceType: 'mcp' }),
      );
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(tools).toEqual([]);
      expect(provider.matches('mcp_abcdef1234567890__product_list')).toBe(
        false,
      );
    });

    it('skips integrations in error status (refresh-then-include 미적용)', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({ status: 'error', statusReason: 'auth_failed' }),
      );
      const summaries: import('./mcp-diagnostics').McpServerSummary[] = [];
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        mcpDiagnostics: summaries,
      });
      expect(tools).toEqual([]);
      // refresh-then-include 는 error 상태에 적용 안 됨 — 외부 명시 reauth 가 정식.
      expect(apiClient.refreshTokenViaQueue).not.toHaveBeenCalled();
      expect(summaries).toEqual([
        expect.objectContaining({
          status: 'skipped',
          skipReason: 'error',
        }),
      ]);
    });

    it('skips expired + install_timeout (refresh 불가)', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({
          status: 'expired',
          statusReason: 'install_timeout',
          credentials: {
            mall_id: 'myshop',
            app_type: 'private',
            // install_timeout 은 토큰 자체가 비어있을 수 있다.
            scopes: [...ALL_CAFE24_SCOPES],
          },
        }),
      );
      const summaries: import('./mcp-diagnostics').McpServerSummary[] = [];
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        mcpDiagnostics: summaries,
      });
      expect(tools).toEqual([]);
      expect(apiClient.refreshTokenViaQueue).not.toHaveBeenCalled();
      expect(summaries).toEqual([
        expect.objectContaining({
          status: 'skipped',
          skipReason: 'expired_install_timeout',
        }),
      ]);
    });

    it('skips expired + no refresh_token', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({
          status: 'expired',
          credentials: {
            mall_id: 'myshop',
            app_type: 'public',
            access_token: 't',
            // no refresh_token
            scopes: [...ALL_CAFE24_SCOPES],
          },
        }),
      );
      const summaries: import('./mcp-diagnostics').McpServerSummary[] = [];
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        mcpDiagnostics: summaries,
      });
      expect(tools).toEqual([]);
      expect(apiClient.refreshTokenViaQueue).not.toHaveBeenCalled();
      expect(summaries).toEqual([
        expect.objectContaining({
          status: 'skipped',
          skipReason: 'expired_no_refresh_token',
        }),
      ]);
    });

    // spec/4-nodes/4-integration/4-cafe24.md §8.6 — expired + refresh_token 보유
    // 행은 1회 큐 경유 refresh 시도 후 worker 가 status='connected' 로 전이시키면
    // fresh row 로 tool 등록 계속. 본 테스트는 정상 회복 경로.
    it('refreshes expired+refresh_token integration and includes tools when worker flips to connected', async () => {
      const expiredRow = makeIntegration({ status: 'expired' });
      const freshRow = makeIntegration({ status: 'connected' });
      integrationsService.getForExecution
        .mockResolvedValueOnce(expiredRow) // 첫 조회
        .mockResolvedValueOnce(freshRow); // refresh 후 재조회
      apiClient.refreshTokenViaQueue.mockResolvedValue(undefined);

      const summaries: import('./mcp-diagnostics').McpServerSummary[] = [];
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        mcpDiagnostics: summaries,
      });

      expect(apiClient.refreshTokenViaQueue).toHaveBeenCalledWith(
        expiredRow,
        'background',
      );
      expect(tools.length).toBeGreaterThan(0); // 모든 op 노출
      expect(summaries).toEqual([
        expect.objectContaining({
          status: 'connected',
          serviceType: 'cafe24',
        }),
      ]);
      // 정상 회복이라 skipReason 없음.
      expect(summaries[0].skipReason).toBeUndefined();
    });

    // CLE-INT-MCP 「통합 조회 기준」 — 토큰 갱신 뒤 다시 읽는 조회도 첫 조회와 같은 `use` 로 판정한다.
    it('첫 조회와 토큰 갱신 뒤 재조회에 같은 use(nodeId · fromExpression)와 같은 조회 범위를 넘긴다', async () => {
      const expiredRow = makeIntegration({ status: 'expired' });
      const freshRow = makeIntegration({ status: 'connected' });
      integrationsService.getForExecution
        .mockResolvedValueOnce(expiredRow)
        .mockResolvedValueOnce(freshRow);
      apiClient.refreshTokenViaQueue.mockResolvedValue(undefined);
      const scope = new ExecutionLookupScope();

      await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        nodeId: 'node-1',
        mcpServerFromExpression: [false],
        integrationLookupScope: scope,
      });

      const use = { nodeId: 'node-1', fromExpression: false };
      expect(integrationsService.getForExecution).toHaveBeenNthCalledWith(
        1,
        'abcdef1234567890',
        'ws-1',
        use,
        { scope },
      );
      // 범위에 기억한 행은 갱신 전 것이라 재조회는 행을 다시 읽게 한다(CLE-T-92RQWB).
      expect(integrationsService.getForExecution).toHaveBeenNthCalledWith(
        2,
        'abcdef1234567890',
        'ws-1',
        use,
        { scope, reread: true },
      );
    });

    // CLE-T-68XG50 — 표현식 여부는 평행 배열 `mcpServerFromExpression` 만 읽는다. 서버 항목의 키는 판정에 쓰지 않는다.
    it('서버 항목의 fromExpression: false 는 믿지 않고 배열이 없으면 표현식으로 조회한다', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({ status: 'connected' }),
      );
      await provider.buildTools({
        config: {
          mcpServers: [
            { integrationId: 'abcdef1234567890', fromExpression: false },
          ],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        nodeId: 'node-1',
      });
      expect(integrationsService.getForExecution).toHaveBeenCalledWith(
        'abcdef1234567890',
        'ws-1',
        { nodeId: 'node-1', fromExpression: true },
        { scope: undefined },
      );
    });

    it('skips expired+refresh_token when refresh fails with auth_failed', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({ status: 'expired' }),
      );
      apiClient.refreshTokenViaQueue.mockRejectedValue(
        new Cafe24AuthFailedError('invalid_grant', 401, undefined),
      );

      const summaries: import('./mcp-diagnostics').McpServerSummary[] = [];
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        mcpDiagnostics: summaries,
      });
      expect(tools).toEqual([]);
      expect(apiClient.refreshTokenViaQueue).toHaveBeenCalledTimes(1);
      expect(summaries).toEqual([
        expect.objectContaining({
          status: 'skipped',
          skipReason: 'expired_refresh_failed',
        }),
      ]);
    });

    it('skips expired+refresh_token when worker did not flip status to connected', async () => {
      const expiredRow = makeIntegration({ status: 'expired' });
      const stillErrorRow = makeIntegration({
        status: 'error',
        statusReason: 'auth_failed',
      });
      integrationsService.getForExecution
        .mockResolvedValueOnce(expiredRow)
        .mockResolvedValueOnce(stillErrorRow);
      apiClient.refreshTokenViaQueue.mockResolvedValue(undefined);

      const summaries: import('./mcp-diagnostics').McpServerSummary[] = [];
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        mcpDiagnostics: summaries,
      });
      expect(tools).toEqual([]);
      expect(summaries).toEqual([
        expect.objectContaining({
          status: 'skipped',
          skipReason: 'expired_refresh_failed',
        }),
      ]);
    });

    it('skips pending_install integrations with pending_install skipReason', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({ status: 'pending_install' }),
      );
      const summaries: import('./mcp-diagnostics').McpServerSummary[] = [];
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        mcpDiagnostics: summaries,
      });
      expect(tools).toEqual([]);
      expect(summaries).toEqual([
        expect.objectContaining({
          status: 'skipped',
          skipReason: 'pending_install',
        }),
      ]);
    });

    it('pushes connected summary for healthy integration', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      const summaries: import('./mcp-diagnostics').McpServerSummary[] = [];
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        mcpDiagnostics: summaries,
      });
      expect(summaries).toEqual([
        expect.objectContaining({
          integrationId: 'abcdef1234567890',
          serviceType: 'cafe24',
          status: 'connected',
        }),
      ]);
      expect(summaries[0].toolCount).toBeGreaterThan(0);
    });

    it('pushes lookup_failed when re-read after successful refresh fails', async () => {
      const expiredRow = makeIntegration({ status: 'expired' });
      integrationsService.getForExecution
        .mockResolvedValueOnce(expiredRow)
        .mockRejectedValueOnce(new Error('replica lag — row gone'));
      apiClient.refreshTokenViaQueue.mockResolvedValue(undefined);

      const summaries: import('./mcp-diagnostics').McpServerSummary[] = [];
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        mcpDiagnostics: summaries,
      });
      expect(tools).toEqual([]);
      expect(summaries).toEqual([
        expect.objectContaining({
          status: 'skipped',
          skipReason: 'lookup_failed',
        }),
      ]);
    });

    // spec §8.6 — transport / Redis / 기타 non-AuthFailed 오류도 같은 reason
    // 으로 묶는다 (사용자 입장에선 토큰 갱신 실패 = 동일). vocabulary 세분화
    // 는 spec follow-up.
    it('uses expired_refresh_failed for non-auth refresh errors (transport, etc.)', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({ status: 'expired' }),
      );
      apiClient.refreshTokenViaQueue.mockRejectedValue(new Error('ECONNRESET'));

      const summaries: import('./mcp-diagnostics').McpServerSummary[] = [];
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        mcpDiagnostics: summaries,
      });
      expect(tools).toEqual([]);
      expect(summaries).toEqual([
        expect.objectContaining({
          status: 'skipped',
          skipReason: 'expired_refresh_failed',
        }),
      ]);
    });

    it('works without mcpDiagnostics array (backward compat — undefined push 무시)', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        // mcpDiagnostics 미주입.
      });
      expect(tools.length).toBeGreaterThan(0);
    });

    it('pushes lookup_failed when integrations.getForExecution throws', async () => {
      integrationsService.getForExecution.mockRejectedValue(
        new Error('Integration vanished'),
      );
      const summaries: import('./mcp-diagnostics').McpServerSummary[] = [];
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        mcpDiagnostics: summaries,
      });
      expect(tools).toEqual([]);
      expect(summaries).toEqual([
        expect.objectContaining({
          integrationId: 'abcdef1234567890',
          status: 'skipped',
          skipReason: 'lookup_failed',
        }),
      ]);
    });

    /**
     * 회귀 보호 (2026-05-15) — 사용자 보고: AI 에이전트가
     * `shops_list` (mall.read_store) 를 호출 → 403 insufficient_scope.
     * 사용자 token 권한은 `mall.read_product/write_product/read_order` 만
     * 보유. operation 이 요구하는 scope 가 granted 에 없으면 tool 자체를
     * 노출하지 말아야 한다.
     */
    it('filters operations whose required scope is not in credentials.scopes', async () => {
      const integration = makeIntegration({
        credentials: {
          mall_id: 'myshop',
          app_type: 'public',
          access_token: 't',
          refresh_token: 'r',
          // Only product read — no store, no order, no write_product.
          scopes: ['mall.read_product'],
        },
      });
      integrationsService.getForExecution.mockResolvedValue(integration);

      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      const names = tools.map((t) => t.name);

      // product_list / product_get require mall.read_product — exposed.
      expect(names).toEqual(
        expect.arrayContaining([
          'mcp_abcdef1234567890__product_list',
          'mcp_abcdef1234567890__product_get',
        ]),
      );
      // shops_list requires mall.read_store — NOT in granted → must be
      // filtered out (this is the bug-fix invariant).
      expect(names).not.toContain('mcp_abcdef1234567890__shops_list');
      expect(names).not.toContain('mcp_abcdef1234567890__store_get');
      // product_create requires mall.write_product — NOT granted →
      // filtered.
      expect(names).not.toContain('mcp_abcdef1234567890__product_create');
      // No order ops either — mall.read_order not granted.
      expect(names.some((n) => n.includes('__orders_'))).toBe(false);
    });

    it('exposes zero tools when integration has empty scopes array', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({
          credentials: {
            mall_id: 'myshop',
            app_type: 'public',
            access_token: 't',
            refresh_token: 'r',
            scopes: [],
          },
        }),
      );
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(tools).toEqual([]);
    });

    it('exposes zero tools when integration has no scopes field (legacy / corrupted credentials)', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({
          credentials: {
            mall_id: 'myshop',
            app_type: 'public',
            access_token: 't',
            refresh_token: 'r',
            // scopes field missing entirely.
          },
        }),
      );
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(tools).toEqual([]);
    });
  });

  describe('execute', () => {
    async function setup(): Promise<{ sid: string; integration: Integration }> {
      const integration = makeIntegration();
      integrationsService.getForExecution.mockResolvedValue(integration);
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      return { sid: 'abcdef1234567890', integration };
    }

    it('dispatches to Cafe24ApiClient and returns success payload', async () => {
      const { sid } = await setup();
      apiClient.call.mockResolvedValue({
        status: 200,
        body: { products: [{ product_no: 1 }] },
        headers: {},
        retries: 0,
      });

      const res = await provider.execute(
        makeCall(`mcp_${sid}__product_list`, { shop_no: 1 }),
        {
          config: {},
          workspaceId: 'ws-1',
          executionId: 'exec-1',
          nodeExecutionId: 'ne-1',
          workflowId: 'wf-1',
        },
      );

      expect(res.status ?? 'success').toBe('success');
      const parsed = JSON.parse(res.content);
      expect(parsed.status).toBe(200);
      expect(parsed.response).toEqual({ products: [{ product_no: 1 }] });
      expect(integrationsService.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'abcdef1234567890' }),
        expect.objectContaining({
          status: 'success',
          // INT-US-05 — MCP bridge 경로도 활동 로그에 api 식별 정보 동반.
          // spec/conventions/cafe24-api-metadata.md §7.5 + spec/5-system/11-mcp-client.md §8.3.
          api: PRODUCT_LIST_API,
        }),
      );
    });

    it('API 4xx 는 mcpErrorDelta(phase=tools/call, CAFE24 코드)를 보고한다 — §8.1', async () => {
      const { sid, integration } = await setup();
      apiClient.call.mockResolvedValue({
        status: 401,
        body: { error: 'unauthorized' },
        headers: {},
        retries: 0,
      });
      const res = await provider.execute(
        makeCall(`mcp_${sid}__product_list`, { shop_no: 1 }),
        { config: {}, workspaceId: 'ws-1', executionId: 'exec-1' },
      );
      expect(res.status).toBe('error');
      expect(res.mcpErrorDelta).toEqual({
        integrationId: integration.id,
        phase: 'tools/call',
        code: 'CAFE24_AUTH_FAILED',
        message: 'Cafe24 API returned 401',
      });
    });

    // CLE-T-8SCV17 — 자동 추종 뒤에도 남은 3xx 는 성공이 아니다(CAFE24_4XX).
    it.each([301, 302, 304])(
      'API %i 는 실패로 기록하고 mcpErrorDelta(CAFE24_4XX)를 보고한다',
      async (status) => {
        const { sid, integration } = await setup();
        apiClient.call.mockResolvedValue({
          status,
          body: null,
          headers: {},
          retries: 0,
        });
        const res = await provider.execute(
          makeCall(`mcp_${sid}__product_list`, { shop_no: 1 }),
          {
            config: {},
            workspaceId: 'ws-1',
            executionId: 'exec-1',
            nodeExecutionId: 'ne-1',
            workflowId: 'wf-1',
          },
        );
        expect(res.status).toBe('error');
        expect(integrationsService.logUsage).toHaveBeenCalledWith(
          expect.objectContaining({ id: integration.id }),
          expect.objectContaining({
            status: 'failed',
            error: expect.objectContaining({ code: 'CAFE24_4XX' }),
          }),
        );
        expect(res.mcpErrorDelta).toEqual({
          integrationId: integration.id,
          phase: 'tools/call',
          code: 'CAFE24_4XX',
          message: `Cafe24 API returned ${status}`,
        });
      },
    );

    it('client-side CAFE24_MISSING_FIELDS 는 mcpErrorDelta 를 보고하지 않는다', async () => {
      const { sid } = await setup();
      const res = await provider.execute(
        makeCall(`mcp_${sid}__product_get`, {}),
        { config: {}, workspaceId: 'ws-1', executionId: 'exec-1' },
      );
      expect(res.status).toBe('error');
      expect(res.mcpErrorDelta).toBeUndefined();
    });

    it('mcpErrorDelta.message 는 secret 을 redact 한다 (외부 MCP 경로와 정책 통일)', async () => {
      const { sid } = await setup();
      apiClient.call.mockRejectedValue(
        new Error(
          'transport failed: token=SUPERSECRET123 at https://u:p@internal/x',
        ),
      );
      const res = await provider.execute(
        makeCall(`mcp_${sid}__product_list`, { shop_no: 1 }),
        { config: {}, workspaceId: 'ws-1', executionId: 'exec-1' },
      );
      expect(res.mcpErrorDelta?.message).not.toContain('SUPERSECRET123');
      expect(res.mcpErrorDelta?.message).not.toContain('u:p@');
      expect(res.mcpErrorDelta?.message).toContain('***');
    });

    it('returns CAFE24_MISSING_FIELDS error when required field absent', async () => {
      const { sid } = await setup();
      const res = await provider.execute(
        makeCall(`mcp_${sid}__product_get`, {}), // product_no missing
        {
          config: {},
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        },
      );
      expect(res.status).toBe('error');
      expect(JSON.parse(res.content)).toEqual(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'CAFE24_MISSING_FIELDS' }),
        }),
      );
      expect(apiClient.call).not.toHaveBeenCalled();
    });

    // spec §2 "constraints 의 의미" — handler + MCP both throw the same code
    // for OR-constraint violations so client/UI does not need a new branch.
    it('returns CAFE24_MISSING_FIELDS when oneOf constraint violated (customer_list)', async () => {
      const { sid } = await setup();
      const res = await provider.execute(
        makeCall(`mcp_${sid}__customer_list`, { shop_no: 1 }),
        // shop_no satisfies requiredFields but none of member_id/group_no/since
        // → oneOf constraint violation.
        {
          config: {},
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        },
      );
      expect(res.status).toBe('error');
      const body = JSON.parse(res.content) as {
        error: { code: string; message?: string };
      };
      expect(body.error.code).toBe('CAFE24_MISSING_FIELDS');
      expect(body.error.message ?? '').toContain('oneOf');
      expect(apiClient.call).not.toHaveBeenCalled();
    });

    it('passes constraint check when oneOf satisfied (customer_list)', async () => {
      const { sid } = await setup();
      apiClient.call.mockResolvedValue({
        status: 200,
        headers: {},
        body: { customers: [] },
      });
      const res = await provider.execute(
        makeCall(`mcp_${sid}__customer_list`, {
          shop_no: 1,
          member_id: 'alice',
        }),
        { config: {}, workspaceId: 'ws-1', executionId: 'exec-1' },
      );
      expect(res.status).toBe('success');
      expect(apiClient.call).toHaveBeenCalled();
    });

    it('translates Cafe24AuthFailedError into CAFE24_AUTH_FAILED', async () => {
      const { sid } = await setup();
      apiClient.call.mockRejectedValue(
        new Cafe24AuthFailedError(401, 'myshop', { error: 'Unauthorized' }),
      );
      const res = await provider.execute(
        makeCall(`mcp_${sid}__product_list`, { shop_no: 1 }),
        {
          config: {},
          workspaceId: 'ws-1',
          executionId: 'exec-1',
          nodeExecutionId: 'ne-1',
          workflowId: 'wf-1',
        },
      );
      expect(res.status).toBe('error');
      expect(JSON.parse(res.content).error.code).toBe('CAFE24_AUTH_FAILED');
      expect(integrationsService.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'abcdef1234567890' }),
        expect.objectContaining({
          status: 'failed',
          error: expect.objectContaining({ code: 'CAFE24_AUTH_FAILED' }),
          // 실패 경로에서도 api 식별 정보가 동반돼야 활동 탭에서 어떤 API 가
          // 실패했는지 식별 가능 (INT-US-05).
          api: PRODUCT_LIST_API,
        }),
      );
    });

    it('translates Cafe24RateLimitedError into CAFE24_RATE_LIMITED', async () => {
      const { sid } = await setup();
      apiClient.call.mockRejectedValue(
        new Cafe24RateLimitedError(2, 5, 'myshop'),
      );
      const res = await provider.execute(
        makeCall(`mcp_${sid}__product_list`, { shop_no: 1 }),
        {
          config: {},
          workspaceId: 'ws-1',
          executionId: 'exec-1',
          // W2/W3 — inject nodeExecutionId/workflowId so logUsage guard is
          // satisfied and the api assertion below can be verified (INT-US-05).
          nodeExecutionId: 'ne-1',
          workflowId: 'wf-1',
        },
      );
      expect(res.status).toBe('error');
      expect(JSON.parse(res.content).error.code).toBe('CAFE24_RATE_LIMITED');
      expect(integrationsService.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'abcdef1234567890' }),
        expect.objectContaining({
          status: 'failed',
          error: expect.objectContaining({ code: 'CAFE24_RATE_LIMITED' }),
          // 실패 경로에서도 api 식별 정보가 동반돼야 활동 탭에서 어떤 API 가
          // 실패했는지 식별 가능 (INT-US-05).
          api: PRODUCT_LIST_API,
        }),
      );
    });

    // B-5-5: Cafe24TransportFailedError envelope 변환 — 분류된 코드가
    // CAFE24_TRANSPORT_FAILED 가 되고, 노드 경로와 일관되게 logUsage 가
    // failed 로 기록되는지.
    it('translates Cafe24TransportFailedError into CAFE24_TRANSPORT_FAILED', async () => {
      const { sid } = await setup();
      apiClient.call.mockRejectedValue(
        new Cafe24TransportFailedError(
          new Error('ECONNRESET — connection reset by peer'),
        ),
      );
      const res = await provider.execute(
        makeCall(`mcp_${sid}__product_list`, { shop_no: 1 }),
        {
          config: {},
          workspaceId: 'ws-1',
          executionId: 'exec-1',
          nodeExecutionId: 'ne-1',
          workflowId: 'wf-1',
        },
      );
      expect(res.status).toBe('error');
      expect(JSON.parse(res.content).error.code).toBe(
        'CAFE24_TRANSPORT_FAILED',
      );
      expect(integrationsService.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'abcdef1234567890' }),
        expect.objectContaining({
          status: 'failed',
          error: expect.objectContaining({ code: 'CAFE24_TRANSPORT_FAILED' }),
          // W1 — transport 실패 경로도 auth-fail 과 동일하게 api 식별 정보가
          // 동반돼야 활동 탭에서 어떤 API 가 실패했는지 식별 가능 (INT-US-05).
          api: PRODUCT_LIST_API,
        }),
      );
    });

    // 실행 층 전환(CLE-NODE-INT-COMMON-OPS 「의도한 동작 변경」) — 도구 호출마다 연결 상태를 본다.
    // 앞선 호출의 인증 실패로 클라이언트가 같은 통합 객체를 error 로 바꾸면 뒤 호출은 보내지 않는다.
    it('통합이 연결 상태가 아니게 되면 보내지 않고 INTEGRATION_NOT_CONNECTED 를 한 줄 남긴다', async () => {
      const { sid, integration } = await setup();
      integration.status = 'error';
      const res = await provider.execute(
        makeCall(`mcp_${sid}__product_list`, { shop_no: 1 }),
        {
          config: {},
          workspaceId: 'ws-1',
          executionId: 'exec-1',
          nodeExecutionId: 'ne-1',
          workflowId: 'wf-1',
        },
      );
      expect(apiClient.call).not.toHaveBeenCalled();
      expect(res.status).toBe('error');
      expect(JSON.parse(res.content).error.code).toBe(
        'INTEGRATION_NOT_CONNECTED',
      );
      expect(res.mcpErrorDelta).toEqual(
        expect.objectContaining({
          integrationId: 'abcdef1234567890',
          phase: 'tools/call',
          code: 'INTEGRATION_NOT_CONNECTED',
        }),
      );
      expect(integrationsService.logUsage).toHaveBeenCalledTimes(1);
      expect(integrationsService.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'abcdef1234567890' }),
        expect.objectContaining({
          status: 'failed',
          error: expect.objectContaining({ code: 'INTEGRATION_NOT_CONNECTED' }),
          api: PRODUCT_LIST_API,
        }),
      );
    });

    it('returns CAFE24_MCP_NO_SESSION when buildTools was not called for this execution', async () => {
      const res = await provider.execute(
        makeCall('mcp_abcdef1234567890__product_list', { shop_no: 1 }),
        {
          config: {},
          workspaceId: 'ws-1',
          executionId: 'other-exec',
        },
      );
      expect(res.status).toBe('error');
      expect(JSON.parse(res.content).error.code).toBe('CAFE24_MCP_NO_SESSION');
    });

    // 재실행 「dry-run」 — GET 이 아닌 operation 은 Cafe24 API 를 부르지 않고 모의
    // 응답을 받는다. GET 은 실제로 호출한다(CLE-EXEC-RERUN 「부수효과 판정」).
    describe('dry-run re-run (ctx.dryRun)', () => {
      const dryCtx = {
        config: {},
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        nodeExecutionId: 'ne-1',
        workflowId: 'wf-1',
        dryRun: true,
      };

      it.each([
        [
          'write (POST)',
          'product_create',
          'POST',
          {
            product_name: 'P',
            price: '1000',
            supply_price: '800',
          },
        ],
        // scopeType 은 'read' 지만 PUT 이다. 판정은 OAuth scope 가 아니라
        // HTTP 메서드를 본다.
        ['read-scoped PUT', 'carts_setting_update', 'PUT', {}],
      ])(
        'mocks a %s operation without calling Cafe24ApiClient',
        async (_label, op, method, args) => {
          const { sid } = await setup();

          const res = await provider.execute(
            makeCall(`mcp_${sid}__${op}`, args),
            dryCtx,
          );

          expect(apiClient.call).not.toHaveBeenCalled();
          expect(integrationsService.logUsage).not.toHaveBeenCalled();
          expect(res.status).toBe('success');
          expect(res.mcpErrorDelta).toBeUndefined();
          const parsed = JSON.parse(res.content);
          expect(parsed).toMatchObject({
            _dryRun: true,
            executed: false,
            wouldHaveCalled: { kind: 'cafe24_tool', operation: op, method },
          });
          expect(parsed.message).toMatch(/dry-run/);
        },
      );

      it('calls Cafe24ApiClient for a GET operation and logs usage', async () => {
        const { sid } = await setup();
        apiClient.call.mockResolvedValue({
          status: 200,
          body: { products: [{ product_no: 1 }] },
          headers: {},
          retries: 0,
        });

        const res = await provider.execute(
          makeCall(`mcp_${sid}__product_list`, { shop_no: 1 }),
          dryCtx,
        );

        expect(apiClient.call).toHaveBeenCalledTimes(1);
        expect(apiClient.call).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'abcdef1234567890' }),
          expect.objectContaining({ method: 'GET', path: 'products' }),
        );
        const parsed = JSON.parse(res.content);
        expect(parsed._dryRun).toBeUndefined();
        expect(parsed.response).toEqual({ products: [{ product_no: 1 }] });
        expect(integrationsService.logUsage).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'abcdef1234567890' }),
          expect.objectContaining({ status: 'success', api: PRODUCT_LIST_API }),
        );
      });

      // 예외 목록은 지금 비어 있다. GET 하나를 테스트 안에서만 올려 두고 끝나면 뺀다.
      describe('GET listed as state-changing', () => {
        const exceptions =
          CAFE24_STATE_CHANGING_GET_OPERATION_IDS as Set<string>;
        let added = false;
        beforeEach(() => {
          added = !exceptions.has('product_list');
          exceptions.add('product_list');
        });
        afterEach(() => {
          if (added) exceptions.delete('product_list');
        });

        it('mocks it without calling Cafe24ApiClient', async () => {
          const { sid } = await setup();

          const res = await provider.execute(
            makeCall(`mcp_${sid}__product_list`, { shop_no: 1 }),
            dryCtx,
          );

          expect(apiClient.call).not.toHaveBeenCalled();
          expect(integrationsService.logUsage).not.toHaveBeenCalled();
          expect(res.status).toBe('success');
          expect(JSON.parse(res.content)).toMatchObject({
            _dryRun: true,
            executed: false,
            wouldHaveCalled: {
              kind: 'cafe24_tool',
              operation: 'product_list',
              method: 'GET',
            },
          });
        });
      });

      it('still reports CAFE24_MISSING_FIELDS before the dry-run skip', async () => {
        const { sid } = await setup();

        const res = await provider.execute(
          makeCall(`mcp_${sid}__product_create`, { product_name: 'P' }),
          dryCtx,
        );

        expect(apiClient.call).not.toHaveBeenCalled();
        expect(JSON.parse(res.content).error.code).toBe(
          'CAFE24_MISSING_FIELDS',
        );
      });
    });
  });

  describe('cleanup', () => {
    it('removes execution state and releases sids', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(provider.matches('mcp_abcdef1234567890__product_list')).toBe(true);

      await provider.cleanup({ executionId: 'exec-1' });
      expect(provider.matches('mcp_abcdef1234567890__product_list')).toBe(
        false,
      );
    });

    it('cleanup() without executionId is a no-op (other sessions stay alive)', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-A',
      });
      // No executionId — must NOT tear down exec-A.
      await provider.cleanup({});
      expect(provider.matches('mcp_abcdef1234567890__product_list')).toBe(true);
      // __resetForTesting drops everything (tests can use this).
      provider.__resetForTesting();
      expect(provider.matches('mcp_abcdef1234567890__product_list')).toBe(
        false,
      );
    });

    // Regression: B-2-3 from cafe24-followup-backlog. multi-turn AI Agent
    // can invoke buildTools twice on the same executionId before any
    // cleanup. Each retain must be matched by exactly one release —
    // ensuring sidCount never goes negative and stays positive while
    // the execution is alive. Without the `newForThisExecution` guard
    // (already in buildTools), the second buildTools would double-retain
    // and break the invariant.
    it('buildTools twice on same executionId then single cleanup releases sid to 0', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());

      await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-multi',
      });
      // Second buildTools — simulates multi-turn resume of the same agent.
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-multi',
      });
      expect(provider.matches('mcp_abcdef1234567890__product_list')).toBe(true);

      await provider.cleanup({ executionId: 'exec-multi' });

      // Single cleanup must take sidCount to 0 — matches() now false.
      // 옛 더블 retain 회귀 시 매치 유지로 새 execution 시 stale state 노출.
      expect(provider.matches('mcp_abcdef1234567890__product_list')).toBe(
        false,
      );
    });

    // Regression: two concurrent executions sharing the same Integration —
    // each retains once, each cleanup releases once. The middle state
    // (after first cleanup) must still see the sid alive for the other
    // execution.
    it('two executions on same Integration — first cleanup keeps sid alive for second', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());

      await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-A',
      });
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: 'abcdef1234567890' }] },
        workspaceId: 'ws-1',
        executionId: 'exec-B',
      });

      await provider.cleanup({ executionId: 'exec-A' });
      expect(provider.matches('mcp_abcdef1234567890__product_list')).toBe(true);

      await provider.cleanup({ executionId: 'exec-B' });
      expect(provider.matches('mcp_abcdef1234567890__product_list')).toBe(
        false,
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Direct unit tests for the exported description-builder helpers. These cover
// all three Cafe24FieldConstraint kinds (`oneOf` / `allOrNone` / `implies`),
// the section assembly order, and edge cases — independently from any
// integration / MCP scope plumbing.
// ---------------------------------------------------------------------------

describe('constraintToSuffixLine', () => {
  it('formats oneOf as "at least one of … must be provided."', () => {
    const c: Cafe24FieldConstraint = {
      kind: 'oneOf',
      fields: ['member_id', 'group_no', 'since'],
    };
    expect(constraintToSuffixLine(c)).toBe(
      'Constraint: at least one of member_id, group_no, since must be provided.',
    );
  });

  it('formats allOrNone as "… must be provided together (all or none)."', () => {
    const c: Cafe24FieldConstraint = {
      kind: 'allOrNone',
      fields: ['since', 'until'],
    };
    expect(constraintToSuffixLine(c)).toBe(
      'Constraint: since, until must be provided together (all or none).',
    );
  });

  it('formats implies as "when X is provided, [then] are also required."', () => {
    const c: Cafe24FieldConstraint = {
      kind: 'implies',
      if: 'coupon_code',
      then: ['customer_no'],
    };
    expect(constraintToSuffixLine(c)).toBe(
      'Constraint: when coupon_code is provided, customer_no are also required.',
    );
  });
});

describe('buildToolDescription', () => {
  function stubOp(
    constraints?: Cafe24OperationMetadata['constraints'],
  ): Cafe24OperationMetadata {
    return {
      id: 'test_op',
      label: 'Test',
      description: 'Stub description.',
      scopeType: 'read',
      method: 'GET',
      path: 'test/path',
      requiredFields: [],
      fields: {},
      constraints,
    };
  }

  it('assembles base → (Cafe24 ...) → timezone suffix when no constraints', () => {
    const desc = buildToolDescription(stubOp(), 'MyShop');
    const parts = desc.split('\n\n');
    expect(parts[0]).toBe('Stub description.');
    expect(parts[1]).toBe(
      '(Cafe24 GET test/path — via Internal Bridge: MyShop)',
    );
    expect(parts[parts.length - 1]).toMatch(
      /All date\/time parameters and response fields use KST/,
    );
    // No Constraint: line between path and timezone.
    expect(parts.length).toBe(3);
  });

  it('inserts one Constraint line per constraint between path and timezone', () => {
    const desc = buildToolDescription(
      stubOp([
        { kind: 'oneOf', fields: ['a', 'b'] },
        { kind: 'allOrNone', fields: ['c', 'd'] },
        { kind: 'implies', if: 'e', then: ['f'] },
      ]),
      'MyShop',
    );
    const parts = desc.split('\n\n');
    expect(parts).toHaveLength(6);
    expect(parts[0]).toBe('Stub description.');
    expect(parts[1]).toBe(
      '(Cafe24 GET test/path — via Internal Bridge: MyShop)',
    );
    expect(parts[2]).toBe('Constraint: at least one of a, b must be provided.');
    expect(parts[3]).toBe(
      'Constraint: c, d must be provided together (all or none).',
    );
    expect(parts[4]).toBe(
      'Constraint: when e is provided, f are also required.',
    );
    expect(parts[5]).toMatch(/All date\/time parameters/);
  });
});

// ---------------------------------------------------------------------------
// buildJsonSchema — `requiredFields: []` + `oneOf` branch coverage. The
// production-path branch (with requiredFields populated) is already covered
// by the customer_list test above; this confirms the empty-required path
// emits `allOf: [{anyOf: ...}]` without an extra `required` clause.
// ---------------------------------------------------------------------------

describe('Cafe24McpToolProvider.buildJsonSchema (oneOf + empty requiredFields)', () => {
  function stubOpWithOnlyOneOf(): Cafe24OperationMetadata {
    return {
      id: 'edge_op',
      label: 'Edge',
      description: 'edge case',
      scopeType: 'read',
      method: 'GET',
      path: 'edge',
      requiredFields: [],
      fields: {
        a: { type: 'string', location: 'query' },
        b: { type: 'string', location: 'query' },
      },
      constraints: [{ kind: 'oneOf', fields: ['a', 'b'] }],
    };
  }

  it('emits allOf with anyOf only — no required clause when requiredFields empty', () => {
    // Cafe24OperationMetadata 가 shared `buildOperationJsonSchema`(구
    // provider.buildJsonSchema 에서 통합, cafe24/makeshop 공유)에 구조적으로 대입돼
    // 올바른 스키마를 내는지 provider-측 통합 확인. 매핑 전수는 operation-tool-schema.spec.
    const schema = buildOperationJsonSchema(stubOpWithOnlyOneOf());
    expect(schema.required).toBeUndefined();
    expect(Array.isArray(schema.allOf)).toBe(true);
    const allOf = schema.allOf as Array<Record<string, unknown>>;
    expect(allOf).toEqual([
      { anyOf: [{ required: ['a'] }, { required: ['b'] }] },
    ]);
  });
});
