import { Logger } from '@nestjs/common';
import {
  ToolCall,
  ToolDef,
} from '../../../../modules/llm/interfaces/llm-client.interface.js';
import {
  AgentToolProvider,
  AgentToolResult,
  ProviderBuildCtx,
  ProviderCleanupCtx,
  ProviderExecCtx,
} from './agent-tool-provider.interface.js';
import { McpSkipReason, pushMcpServerSummary } from './mcp-diagnostics.js';
import { IntegrationsService } from '../../../../modules/integrations/integrations.service.js';
import type { IntegrationUse } from '../../../../modules/integrations/personal-integration-use.js';
import type { ExecutionLookupScope } from '../../../../modules/integrations/execution-lookup-scope.js';
import { mcpServerUseAt } from '../mcp-server-ref-use.js';
import { parseMcpToolName } from './mcp-tool-provider.js';
import { runOperationToolCall } from './integration-operation-tool-call.js';
import {
  buildOperationJsonSchema,
  makeEnabledToolsFilter,
} from './operation-tool-schema.js';
import {
  Cafe24ApiClient,
  Cafe24AuthFailedError,
} from '../../../integration/cafe24/cafe24-api.client.js';
import type { IntegrationOps } from '../../../integration/_ops/integration-ops.js';
import {
  grantedScopesOf,
  scopeStatusIn,
} from '../../../integration/_ops/scope-status.js';
import {
  CAFE24_TIMEZONE_SUFFIX,
  Cafe24FieldConstraint,
  Cafe24OperationMetadata,
  Cafe24Resource,
  listAllCafe24Operations,
  scopeForOperation,
} from '../../../integration/cafe24/metadata/index.js';
import { Integration } from '../../../../modules/integrations/entities/integration.entity.js';

/**
 * Cafe24 MCP Tool Provider — surfaces Cafe24 Admin API operations to the
 * AI Agent as MCP-style tools (`mcp_<sid>__<operation_id>`) via the
 * in-process Internal Bridge transport. spec/5-system/11-mcp-client.md §2.3
 * + spec/4-nodes/4-integration/4-cafe24.md §8.
 *
 * Coexists with the existing McpToolProvider (which handles external HTTP
 * MCP servers, `service_type='mcp'`):
 *  - This provider is registered BEFORE McpToolProvider so `matches()` can
 *    win for Cafe24-owned sids.
 *  - matches() returns true only for sids that buildTools has registered
 *    for cafe24 — other `mcp_*` names fall through to McpToolProvider.
 */
export class Cafe24McpToolProvider implements AgentToolProvider {
  readonly key = 'cafe24-mcp';
  private readonly logger = new Logger(Cafe24McpToolProvider.name);

  // Reference-counted set of sids belonging to cafe24 Integrations
  // registered via buildTools. Counted (not a plain Set) so two concurrent
  // AI Agent executions binding the same Integration both keep the sid
  // alive — one execution's cleanup() must not remove the sid while the
  // other still relies on matches() returning true. count drops to 0 ⇒
  // the entry is removed.
  private readonly ownedSidCounts = new Map<string, number>();

  // executionId -> per-execution lookup tables (integrations + operations).
  // sidToOpMap: sid -> operation id -> { resource, operation } pair so that
  // an integration can expose many (resource, operation) tuples under one sid.
  private readonly executionState = new Map<
    string,
    {
      sidToIntegration: Map<string, Integration>;
      sidToOpMap: Map<
        string,
        Map<
          string,
          { resource: Cafe24Resource; operation: Cafe24OperationMetadata }
        >
      >;
    }
  >();

  /**
   * `cafe24ApiClient` 는 `buildTools` 의 만료 토큰 회복(`refreshTokenViaQueue`)에만 쓴다. 도구 호출은
   * `integrationOps` 가 보낸다.
   */
  constructor(
    private readonly integrationsService: IntegrationsService,
    private readonly cafe24ApiClient: Cafe24ApiClient,
    private readonly integrationOps: IntegrationOps,
  ) {}

  matches(toolName: string): boolean {
    if (!toolName.startsWith('mcp_')) return false;
    const sid = this.extractSid(toolName);
    return sid !== null && (this.ownedSidCounts.get(sid) ?? 0) > 0;
  }

  private retainSid(sid: string): void {
    this.ownedSidCounts.set(sid, (this.ownedSidCounts.get(sid) ?? 0) + 1);
  }

  private releaseSid(sid: string): void {
    const cur = this.ownedSidCounts.get(sid) ?? 0;
    if (cur <= 1) {
      this.ownedSidCounts.delete(sid);
    } else {
      this.ownedSidCounts.set(sid, cur - 1);
    }
  }

  async buildTools(ctx: ProviderBuildCtx): Promise<ToolDef[]> {
    if (!ctx.executionId) {
      this.logger.warn(
        'Cafe24McpToolProvider.buildTools called without executionId — skipping',
      );
      return [];
    }
    const mcpServers = this.extractMcpServers(ctx.config);
    if (mcpServers.length === 0) return [];

    const tools: ToolDef[] = [];
    const state = this.ensureState(ctx.executionId);

    for (const [index, ref] of mcpServers.entries()) {
      if (!ref.integrationId) continue;

      // 표현식 여부는 서버 항목이 아니라 같은 위치의 평행 배열에서 읽는다(`mcp-server-ref-use.ts`).
      // 토큰 갱신 뒤 다시 읽는 조회도 같은 `use` 로 판정한다(CLE-INT-MCP 「통합 조회 기준」).
      const use = mcpServerUseAt(ctx, index, mcpServers.length);
      let integration: Integration;
      try {
        integration = await this.integrationsService.getForExecution(
          ref.integrationId,
          ctx.workspaceId,
          use,
          { scope: ctx.integrationLookupScope },
        );
      } catch (err) {
        this.logger.warn(
          `Cafe24 integration ${ref.integrationId} lookup failed: ${this.errMsg(err)}`,
        );
        pushMcpServerSummary(ctx.mcpDiagnostics, {
          integrationId: ref.integrationId,
          serviceType: 'cafe24',
          status: 'skipped',
          skipReason: 'lookup_failed',
          toolCount: 0,
        });
        continue;
      }

      // Only react to cafe24 — other service_types belong to McpToolProvider.
      // McpToolProvider 가 본 ref 를 처리하므로 본 provider 의 summary 에는
      // 포함하지 않는다 (다른 provider 가 자기 summary 를 push).
      if (integration.serviceType !== 'cafe24') continue;

      // spec/4-nodes/4-integration/4-cafe24.md §8.6 (2026-05-18) — `expired`
      // 상태 분기. install_timeout 은 install_token NULL 이라 refresh 불가;
      // refresh_token 보유 + 그 외 statusReason 은 큐 경유 refresh 1회 시도
      // 후 worker 가 status='connected' 로 전이시키면 fresh row 로 진행.
      // ensureFreshToken 직접 호출 금지 — BullMQ jobId dedup 우회 위험.
      if (integration.status === 'expired') {
        const recovered = await this.tryRecoverExpired(
          integration,
          use,
          ctx.integrationLookupScope,
        );
        if (recovered.kind === 'recovered') {
          integration = recovered.integration;
        } else {
          this.logger.warn(
            `Cafe24 integration ${integration.id} expired (reason=${recovered.skipReason}) — skipped`,
          );
          pushMcpServerSummary(ctx.mcpDiagnostics, {
            integrationId: integration.id,
            serviceType: 'cafe24',
            status: 'skipped',
            skipReason: recovered.skipReason,
            toolCount: 0,
          });
          continue;
        }
      } else if (integration.status === 'pending_install') {
        this.logger.warn(
          `Cafe24 integration ${integration.id} pending_install — skipped`,
        );
        pushMcpServerSummary(ctx.mcpDiagnostics, {
          integrationId: integration.id,
          serviceType: 'cafe24',
          status: 'skipped',
          skipReason: 'pending_install',
          toolCount: 0,
        });
        continue;
      } else if (integration.status !== 'connected') {
        // 'error' (auth_failed / insufficient_scope / network) — 외부 명시
        // reauth 가 정식 회복 경로 ([Spec MCP Client §8.4]).
        this.logger.warn(
          `Cafe24 integration ${integration.id} not connected (status=${integration.status}) — skipped`,
        );
        pushMcpServerSummary(ctx.mcpDiagnostics, {
          integrationId: integration.id,
          serviceType: 'cafe24',
          status: 'skipped',
          skipReason: 'error',
          toolCount: 0,
        });
        continue;
      }

      const sid = sanitizeSid(integration.id);

      // 도구 정의(스키마) 재현은 세션 state 없이 pure 하므로 module-level
      // `buildCafe24ToolDefsForIntegration` 로 추출했다 — 런타임(buildTools)과
      // 저장 시점 payload 예산 경고(WorkflowsService, tool-payload-save-warning.ts)
      // 가 같은 매핑을 공유한다 (drift 0). 여기(런타임)는 opMap 을 세션 state 에
      // 등록하고 skippedByScope 를 로깅하는 side-effect 만 담당한다.
      const {
        tools: builtTools,
        opMap,
        skippedByScope,
      } = buildCafe24ToolDefsForIntegration(integration, ref.enabledTools);
      tools.push(...builtTools);
      if (skippedByScope.length > 0) {
        // Log only a sample — the full list can run into hundreds for a
        // mall with a single scope granted. granted scope 는 추출 함수가
        // 반환하지 않으므로 이 진단 브랜치에서만 재계산 (skip 이 있을 때만).
        const grantedScopes = grantedScopesOf(integration) ?? [];
        this.logger.log(
          `Cafe24 integration ${integration.id} (${integration.name}) — ${skippedByScope.length} operation(s) skipped due to missing scope. granted=[${[...grantedScopes].join(',')}] sample=[${skippedByScope.slice(0, 5).join(',')}${skippedByScope.length > 5 ? ',...' : ''}]`,
        );
      }
      // Only retain the sid for THIS execution if buildTools hasn't seen
      // it on this execution before — buildTools may be invoked multiple
      // times per `executionId` (e.g. multi-turn AI Agent resume), and
      // we want one retain per (executionId, sid) pair so each cleanup()
      // releases exactly once.
      const newForThisExecution = !state.sidToIntegration.has(sid);
      state.sidToIntegration.set(sid, integration);
      state.sidToOpMap.set(sid, opMap);
      if (newForThisExecution) this.retainSid(sid);

      pushMcpServerSummary(ctx.mcpDiagnostics, {
        integrationId: integration.id,
        serviceType: 'cafe24',
        status: 'connected',
        toolCount: opMap.size,
      });
    }

    return tools;
  }

  /**
   * spec/4-nodes/4-integration/4-cafe24.md §8.6 — `status='expired'` 인
   * cafe24 통합의 buildTools 자가 회복 시도.
   *
   * **분기**:
   * - `status_reason === 'install_timeout'` → refresh 불가 (install_token
   *   자체 NULL). `skipReason='expired_install_timeout'`.
   * - `credentials.refresh_token` 누락 → refresh 불가, 사용자 reauth 필요.
   *   `skipReason='expired_no_refresh_token'`.
   * - 그 외 → `Cafe24ApiClient.refreshTokenViaQueue` 1회 시도. BullMQ
   *   `cafe24-token-refresh` 큐의 `jobId = integrationId` dedup 으로 클러스터
   *   전체 직렬화. 성공 시 worker 가 status='connected' 로 전이시키고 본
   *   메서드가 fresh row 를 다시 조회해 반환. 실패 (`Cafe24AuthFailedError`)
   *   시 worker 가 이미 `error(auth_failed)` 전이를 책임지므로 추가 status
   *   변경 없이 `skipReason='expired_refresh_failed'`.
   *
   * **재진입**: 본 메서드 자체는 buildTools 의 노드 실행 단위 호출 1회당 최대
   * 1회만 호출된다 — 동일 노드의 multi-turn resume 도 새 buildTools 호출이므로
   * 매 turn 마다 별도 회복 시도. 큐 dedup 으로 cross-pod / cross-turn 동시
   * refresh 가 직렬화되므로 thundering herd 없음.
   */
  private async tryRecoverExpired(
    integration: Integration,
    use: IntegrationUse,
    scope: ExecutionLookupScope | undefined,
  ): Promise<
    | { kind: 'recovered'; integration: Integration }
    | { kind: 'skipped'; skipReason: McpSkipReason }
  > {
    if (integration.statusReason === 'install_timeout') {
      return { kind: 'skipped', skipReason: 'expired_install_timeout' };
    }
    const creds = integration.credentials as
      Record<string, unknown> | null | undefined;
    const rt = creds?.refresh_token;
    if (typeof rt !== 'string' || rt.length === 0) {
      return { kind: 'skipped', skipReason: 'expired_no_refresh_token' };
    }
    try {
      await this.cafe24ApiClient.refreshTokenViaQueue(
        integration,
        'background',
      );
    } catch (err) {
      if (err instanceof Cafe24AuthFailedError) {
        return { kind: 'skipped', skipReason: 'expired_refresh_failed' };
      }
      // Transport / Redis / 기타 (Cafe24AuthFailedError 외) — 보수적으로 skip
      // + 같은 reason 사용 (사용자 입장에선 토큰 갱신이 안 된 상태는 동일).
      // 본 buildTools 패스 안에서는 자동 재시도하지 않음 — 다음 AI Agent 노드
      // 실행이 새 buildTools 를 발사할 때 자연 재시도된다. spec/5-system/
      // 11-mcp-client.md §6.2 의 `expired_refresh_failed` vocabulary 는
      // invalid_grant 와 transport 실패를 모두 포함하는 의미로 사용 (skipReason
      // 세분화는 spec follow-up).
      this.logger.warn(
        `Cafe24 integration ${integration.id} refresh attempt failed (non-auth): ${this.errMsg(err)}`,
      );
      return { kind: 'skipped', skipReason: 'expired_refresh_failed' };
    }
    // refresh 성공 — fresh row 재조회. worker 가 DB 갱신을 마쳤으므로 다음
    // SELECT 가 새 access_token / status='connected' 을 본다.
    let fresh: Integration;
    try {
      // 범위에 기억한 행은 갱신 전 것이라 다시 읽는다. 판정 사실은 범위의 것을 그대로 쓴다.
      fresh = await this.integrationsService.getForExecution(
        integration.id,
        integration.workspaceId,
        use,
        { scope, reread: true },
      );
    } catch (err) {
      this.logger.warn(
        `Cafe24 integration ${integration.id} re-read after refresh failed: ${this.errMsg(err)}`,
      );
      return { kind: 'skipped', skipReason: 'lookup_failed' };
    }
    if (fresh.status !== 'connected') {
      // Worker 가 refresh 를 끝냈는데도 status 가 connected 아니면 결과적으로
      // 회복 실패 — worker 의 status 전이 결과 (예: error(auth_failed)) 를
      // 그대로 reflect.
      return { kind: 'skipped', skipReason: 'expired_refresh_failed' };
    }
    return { kind: 'recovered', integration: fresh };
  }

  /**
   * Cafe24 MCP 도구 호출 하나를 내부 MCP 브리지로 실행한다. 도구 이름 · 세션 · 인자 JSON 검사(`CAFE24_MCP_*`)는
   * 여기서 하고 필수 필드 · 제약 검사, dry-run 판정, 연결 상태 확인, 호출, 활동 로그는 통합 operation 실행 층이
   * 도구 경로 규칙으로 맡는다([CLE-NODE-INT-COMMON-OPS] 「호출자별 순서」, `integration-operation-tool-call.ts`).
   */
  async execute(
    call: ToolCall,
    ctx: ProviderExecCtx,
  ): Promise<AgentToolResult> {
    const sid = this.extractSid(call.name);
    const operationId = this.extractOperationId(call.name);
    if (!sid || !operationId) {
      return {
        toolCallId: call.id,
        content: JSON.stringify({
          error: { code: 'CAFE24_MCP_TOOL_NAME_INVALID', name: call.name },
        }),
        status: 'error',
        error: `Invalid tool name: ${call.name}`,
      };
    }

    const state = ctx.executionId
      ? this.executionState.get(ctx.executionId)
      : undefined;
    if (!state) {
      return {
        toolCallId: call.id,
        content: JSON.stringify({
          error: {
            code: 'CAFE24_MCP_NO_SESSION',
            message: 'buildTools was not called for this execution',
          },
        }),
        status: 'error',
        error: 'No active cafe24 MCP session',
      };
    }
    const integration = state.sidToIntegration.get(sid);
    const opMap = state.sidToOpMap.get(sid);
    if (!integration || !opMap) {
      return {
        toolCallId: call.id,
        content: JSON.stringify({
          error: { code: 'CAFE24_MCP_INTEGRATION_UNKNOWN', sid },
        }),
        status: 'error',
        error: `Unknown sid ${sid}`,
      };
    }
    const opEntry = opMap.get(operationId);
    if (!opEntry) {
      return {
        toolCallId: call.id,
        content: JSON.stringify({
          error: {
            code: 'CAFE24_UNKNOWN_OPERATION',
            operation: operationId,
          },
        }),
        status: 'error',
        error: `Unknown cafe24 operation ${operationId}`,
      };
    }
    const { resource, operation } = opEntry;

    let args: Record<string, unknown>;
    try {
      args = call.arguments
        ? (JSON.parse(call.arguments) as Record<string, unknown>)
        : {};
    } catch {
      return {
        toolCallId: call.id,
        content: JSON.stringify({
          error: { code: 'CAFE24_MCP_TOOL_ARGS_INVALID' },
        }),
        status: 'error',
        error: 'Tool arguments are not valid JSON',
      };
    }

    return runOperationToolCall({
      ops: this.integrationOps,
      service: 'cafe24',
      mockKind: 'cafe24_tool',
      toolCallId: call.id,
      integration,
      resource,
      operationId: operation.id,
      args,
      ctx,
    });
  }

  cleanup(ctx: ProviderCleanupCtx): Promise<void> {
    this.cleanupInternal(ctx);
    return Promise.resolve();
  }

  /**
   * Test-only convenience — clears every per-execution state. Production
   * code MUST always pass an `executionId` to `cleanup()` so a stray
   * `cleanup({})` cannot tear down concurrent AI Agent sessions belonging
   * to other users (`CAFE24_MCP_NO_SESSION` would surface on their next
   * tool call).
   */
  __resetForTesting(): void {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        '__resetForTesting must not be called in production — use cleanup({ executionId })',
      );
    }
    this.ownedSidCounts.clear();
    this.executionState.clear();
  }

  private cleanupInternal(ctx: ProviderCleanupCtx): void {
    if (!ctx.executionId) {
      // Whole-provider wipe is a test-only path now — production callers
      // (AiAgentHandler) always supply the executionId of the AI Agent
      // node that is winding down. Silently ignoring a missing
      // executionId would erase other in-flight sessions and break their
      // tool calls, so we no-op instead. Tests that need a clean slate
      // should use __resetForTesting().
      this.logger.debug(
        'cleanup() called without executionId — no-op (use __resetForTesting in tests)',
      );
      return;
    }
    const state = this.executionState.get(ctx.executionId);
    if (!state) return;
    // Release one retain per (executionId, sid) — symmetric with the
    // single retain in buildTools. Other executions that hold the same
    // sid keep matches() returning true until their own cleanup runs.
    for (const sid of state.sidToIntegration.keys()) this.releaseSid(sid);
    this.executionState.delete(ctx.executionId);
  }

  // -------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------

  private ensureState(executionId: string): {
    sidToIntegration: Map<string, Integration>;
    sidToOpMap: Map<
      string,
      Map<
        string,
        { resource: Cafe24Resource; operation: Cafe24OperationMetadata }
      >
    >;
  } {
    let s = this.executionState.get(executionId);
    if (!s) {
      s = {
        sidToIntegration: new Map(),
        sidToOpMap: new Map(),
      };
      this.executionState.set(executionId, s);
    }
    return s;
  }

  private extractMcpServers(config: Record<string, unknown>): Array<{
    integrationId?: string;
    enabledTools?: string[];
  }> {
    const raw = config.mcpServers;
    if (!Array.isArray(raw)) return [];
    return raw as Array<{ integrationId?: string; enabledTools?: string[] }>;
  }

  // W-30 — `parseMcpToolName` (mcp-tool-provider.ts) 와 동일 분해 로직을 두
  // provider 에 별도로 작성해 PREFIX / SEP 변경 시 한쪽만 갱신되는 위험이 있었다.
  // 단일 source 로 위임.
  private extractSid(toolName: string): string | null {
    return parseMcpToolName(toolName)?.sid ?? null;
  }

  private extractOperationId(toolName: string): string | null {
    return parseMcpToolName(toolName)?.toolNameSanitized ?? null;
  }

  private errMsg(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }
}

/** connected cafe24 통합 하나의 config-time 도구 재현 결과. */
export interface Cafe24ConfigToolBuild {
  tools: ToolDef[];
  opMap: Map<
    string,
    { resource: Cafe24Resource; operation: Cafe24OperationMetadata }
  >;
  /** granted scope 부재로 제외된 operation 목록 (`id(needs scope)` 형식). */
  skippedByScope: string[];
}

/**
 * connected cafe24 통합 하나가 LLM 에 노출할 ToolDef 배열 + operation lookup map
 * 을 **세션 state 없이 순수 재현**한다. `Cafe24McpToolProvider.buildTools`(런타임)
 * 와 저장 시점 도구 payload 예산 경고(`WorkflowsService` → `tool-payload-save-warning.ts`)
 * 가 이 단일 매핑을 공유해 drift 를 0 으로 유지한다.
 *
 * side-effect 없음 — 세션 state mutation·MCP 진단 push·토큰 refresh·로깅은 모두
 * caller(런타임 buildTools) 책임이다. config-time 평가는 `tools` 만 사용한다.
 *
 * 호출 전제: `integration.serviceType === 'cafe24'` · `status === 'connected'`.
 * granted scope(`credentials.scopes`) 로 필터하므로 unreadable/미보유 credentials
 * 는 자연히 0 도구를 낸다 (unknown-permission 통합에 안전한 기본값).
 */
export function buildCafe24ToolDefsForIntegration(
  integration: Integration,
  enabledTools: string[] | undefined,
): Cafe24ConfigToolBuild {
  const sid = sanitizeSid(integration.id);
  const enabled = makeEnabledToolsFilter(enabledTools);
  // 권한 범위 판정은 실행 층과 같은 함수다([CLE-NODE-INT-COMMON-OPS-RESULT] 「권한 범위」). 목록이 없는
  // 통합(`unknown`)도 도구를 내놓지 않는다. 권한을 모르는 통합에 모든 operation 을 열면 호출마다 403 이 난다.
  const grantedScopes = grantedScopesOf(integration);
  const opMap = new Map<
    string,
    { resource: Cafe24Resource; operation: Cafe24OperationMetadata }
  >();
  const tools: ToolDef[] = [];
  const skippedByScope: string[] = [];
  for (const { resource, operation } of listAllCafe24Operations()) {
    if (!enabled(operation.id)) continue;
    // Filter operations by what scopes Cafe24 actually granted us
    // (`credentials.scopes`, echoed by /oauth/token). Exposing an operation
    // whose scope we don't hold makes the AI Agent 403 (`insufficient_scope`),
    // wasting a round-trip and flipping the integration to error(auth_failed).
    const required = scopeForOperation(resource, operation);
    if (scopeStatusIn(grantedScopes, required) !== 'granted') {
      skippedByScope.push(`${operation.id}(needs ${required})`);
      continue;
    }
    opMap.set(operation.id, { resource, operation });
    tools.push({
      name: `mcp_${sid}__${operation.id}`,
      description: buildToolDescription(operation, integration.name),
      parameters: buildOperationJsonSchema(operation),
    });
  }
  return { tools, opMap, skippedByScope };
}

/**
 * Build the LLM-readable MCP tool description for a cafe24 operation.
 * Order (spec §2 "MCP/JSON Schema 매핑" + §5.3):
 *   base description → "(Cafe24 METHOD path — via Internal Bridge: name)"
 *   → constraint suffix lines (0..N, one per Cafe24FieldConstraint)
 *   → CAFE24_TIMEZONE_SUFFIX (last line).
 * Sections separated by a blank line.
 */
export function buildToolDescription(
  op: Cafe24OperationMetadata,
  integrationName: string,
): string {
  const constraintLines = (op.constraints ?? []).map(constraintToSuffixLine);
  const parts = [
    op.description,
    `(Cafe24 ${op.method} ${op.path} — via Internal Bridge: ${integrationName})`,
    ...constraintLines,
    CAFE24_TIMEZONE_SUFFIX,
  ];
  return parts.join('\n\n');
}

/**
 * Format a single Cafe24FieldConstraint as a one-line LLM suffix per
 * spec §2 "MCP/JSON Schema 매핑" table.
 */
export function constraintToSuffixLine(c: Cafe24FieldConstraint): string {
  if (c.kind === 'oneOf') {
    return `Constraint: at least one of ${c.fields.join(', ')} must be provided.`;
  }
  if (c.kind === 'allOrNone') {
    return `Constraint: ${c.fields.join(', ')} must be provided together (all or none).`;
  }
  if (c.kind === 'implies') {
    return `Constraint: when ${c.if} is provided, ${c.then.join(', ')} are also required.`;
  }
  // impliesValue
  return `Constraint: when ${c.if}="${String(c.value)}", ${c.then.join(', ')} are also required.`;
}

/**
 * Compute the sid for a tool name from an Integration id. 16자 prefix +
 * non-alphanumeric → underscore. UUID v4 의 random 영역에서 16자를 가져오므로
 * 충돌 확률은 birthday paradox 기준 ~10^9 row 단위에서야 우려된다. 옛 8자
 * prefix 는 SaaS 규모 (~10^4 integration) 에서 비현실적으로 충돌이 가까웠다.
 * `McpToolProvider` 의 SID_LENGTHS 사다리 (8/12/32) 와는 별 namespace —
 * cafe24 사이드는 단일 사다리 끊고 16자로 고정 확장.
 */
export function sanitizeSid(integrationId: string): string {
  return integrationId.slice(0, 16).replace(/[^a-z0-9]/gi, '_');
}
