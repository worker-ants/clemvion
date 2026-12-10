import { HttpException, Injectable, Logger } from '@nestjs/common';
import { isAbortErrorLike } from '../../../nodes/core/abort-error.util';
import { IntegrationError } from '../../../nodes/integration/_base/integration-error';
import { checkIntegrationUsable } from '../../../nodes/integration/_ops/integration-usage';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import {
  isOpFailure,
  type HttpOpTarget,
  type OpContext,
  type OpFailure,
} from '../../../nodes/integration/_ops/integration-ops.types';
import { isDeadlineSignal } from '../../../nodes/integration/_ops/op-deadline';
import type { Integration } from '../../integrations/entities/integration.entity';
import { IntegrationsService } from '../../integrations/integrations.service';
import type { ProcedureBookTool } from '../book';
import { classifyOpFailure, ledgerStateForFailure } from './classify';
import {
  checkToolInput,
  mapToolOutput,
  mockToolOutput,
  referenceFieldNames,
} from './field-spec';
import {
  buildHttpRequest,
  httpOperationLabel,
  readHttpResponseBody,
  SopHttpPlaceholderError,
  type HttpBinding,
} from './http-binding';
import { sopToolFailure } from './sop-tool-codes';
import { SopToolContracts } from './sop-tool-contracts';
import { actionKeyString, targetKeyString } from './sop-tool-keys';
import { SopToolLedger } from './sop-tool-ledger';
import type {
  SopToolCall,
  SopToolCallRecord,
  SopToolEffect,
  SopToolFailure,
  SopToolOwner,
  SopToolResult,
  SopToolSuccess,
} from './sop-tool.types';
import {
  bindingUsesPrincipal,
  SopBindingInvalidError,
  type ValueExpressionContext,
} from './value-expression';

/** 주 호출 하나를 보내는 데 필요한 값. 3단계까지 정한 것을 5 · 6단계와 연결 얻기가 함께 쓴다. */
interface MainCallPlan {
  tool: ProcedureBookTool;
  binding: HttpBinding;
  target: HttpOpTarget;
  ctx: OpContext;
  operation: string;
  write: boolean;
  ledgerId: string | null;
  integrationId: string;
  fromExpression: boolean;
}

/**
 * SOP 도구 실행기. 절차집 승인 버전의 도구 계약 하나를 실행 층(`IntegrationOps.run`)으로 부른다.
 * 정본은 NERV `CLE-SOP-TOOL` 「실행 7단계」와 하위 문서(`-STEPS` · `-OWNER` · `-CALL` · `-SERVICE`)다.
 *
 * 0단계(CLE-T-M8YBBM) 범위는 HTTP 바인딩의 계약 찾기 · principal 필요 판정 · 역할 · 입력 매핑 · dry-run 값 전달 ·
 * 실행 층 호출 · 호출 기록 · 응답 매핑이다. 아래는 뒤 Task 가 채운다.
 *
 * - 소유권 확인(`owner.path` · `owner.check`)과 쓸 수 없는 조합: CLE-T-TZSGP3. 그 전까지 소유자 확인이 필요한 계약은
 *   보내지 않고 `auth`(`SOP_TOOL_BINDING_INVALID`)로 막는다. 확인 없이 남의 데이터가 나가지 않게 하려는 것이다.
 * - Cafe24 · MakeShop 바인딩 실행: CLE-T-FKZKNT. 그 전까지 `auth`(`SOP_TOOL_BINDING_INVALID`)다.
 * - 회원 ID 출처 확인: CLE-T-YY1VMH. 대상 잠금: CLE-T-VXAXDN. 클레임 상태 확인: CLE-T-R9X1TJ.
 * - 안내 문서 검색(`returns: guides`): CLE-T-WDW5KH. 그 전까지 `auth`(`SOP_TOOL_SEARCH_NOT_CONFIGURED`)다.
 *
 * 신호가 시한이 아닌 이유로 끊기면 받은 예외를 다시 던진다. 그 밖의 실패는 모두 결과로 돌려준다.
 */
@Injectable()
export class SopToolExecutor {
  private readonly logger = new Logger(SopToolExecutor.name);

  constructor(
    private readonly contracts: SopToolContracts,
    private readonly ops: IntegrationOps,
    private readonly integrations: IntegrationsService,
    private readonly ledger: SopToolLedger,
  ) {}

  /**
   * 도구 계약 하나를 부른다.
   *
   * @returns 성공 또는 분류된 실패. 계약 · 연결 · 호출 기록의 문제와 시한 초과도 실패 결과로 돌려준다.
   * @throws 신호가 시한이 아닌 이유로 끊기면 그 중단 이유. 주 호출을 실행 층에 넘긴 뒤라면 호출 기록은 `started` 로 남는다.
   */
  async call(call: SopToolCall): Promise<SopToolResult> {
    const run = new ToolRun(call);
    try {
      return await this.execute(call, run);
    } catch (err) {
      if (err instanceof DeadlineReached) {
        return run.fail(sopToolFailure('SOP_TOOL_TIMEOUT'));
      }
      throw err;
    }
  }

  private async execute(
    call: SopToolCall,
    run: ToolRun,
  ): Promise<SopToolResult> {
    // ── 1단계 계약과 연결 찾기 ──
    let tool: ProcedureBookTool | undefined;
    let referenceFields: Set<string>;
    try {
      const compiled = await this.contracts.find(
        call.workspaceId,
        call.bookVersionId,
      );
      tool = compiled?.tools.find((t) => t.id === call.contractId);
      referenceFields = referenceFieldNames(compiled?.ontology);
    } catch (err) {
      this.logger.error(
        `procedure book version read failed: ${errorMessage(err)}`,
      );
      return run.fail(sopToolFailure('SOP_TOOL_UNAVAILABLE'));
    }
    run.checkSignal();
    if (!tool) return run.fail(sopToolFailure('SOP_TOOL_CONTRACT_NOT_FOUND'));
    run.effect = tool.type;

    const write = tool.type !== 'read';
    if (write && !call.actionKey) {
      return run.fail(sopToolFailure('SOP_TOOL_CALL_INVALID'));
    }
    if (tool.returns === 'guides') {
      return run.fail(sopToolFailure('SOP_TOOL_SEARCH_NOT_CONFIGURED'));
    }
    const binding = tool.binding;
    if (!binding) return run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID'));
    const connection = call.connections[binding.service];
    if (!connection) return run.fail(sopToolFailure('SOP_TOOL_NO_CONNECTION'));

    // ── 2단계 역할 · 소유권 ──
    run.owner.required = tool.access === 'owner';
    if (
      (tool.access === 'owner' || bindingUsesPrincipal(binding)) &&
      call.principal === null
    ) {
      run.owner.result = 'no_principal';
      return run.fail(sopToolFailure('SOP_TOOL_NOT_FOUND'));
    }
    if (tool.requiredRoles.length > 0) {
      // 1단계 범위의 역할은 customer 하나다. principal 이 있으면 붙고 없으면 역할이 없다.
      const roles = call.principal ? ['customer'] : [];
      if (!tool.requiredRoles.some((role) => roles.includes(role))) {
        return run.fail(sopToolFailure('SOP_TOOL_ROLE_DENIED'));
      }
    }
    if (tool.access === 'owner' || binding.owner !== undefined) {
      // 소유권 확인은 CLE-T-TZSGP3 이 만든다. 그 전까지 확인 없이 보내지 않는다.
      return run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID'));
    }
    if (binding.service !== 'http') {
      // Cafe24 · MakeShop 바인딩 실행은 CLE-T-FKZKNT 가 만든다.
      return run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID'));
    }

    // ── 3단계 입력 매핑과 규격 검사 ──
    const checked = checkToolInput(tool, call.args, referenceFields);
    if (!checked.ok) {
      this.logger.warn(
        `sop tool input rejected: contract=${tool.id} field=${checked.field} reason=${checked.reason}`,
      );
      return run.fail(sopToolFailure('SOP_TOOL_INVALID_INPUT'));
    }
    const valueCtx: ValueExpressionContext = {
      inputFields: new Set(Object.keys(tool.input)),
      input: checked.input,
      principalUserId: call.principal?.userId ?? null,
    };
    let target: HttpOpTarget;
    try {
      target = {
        service: 'http',
        request: buildHttpRequest(binding, valueCtx, {
          write,
          actionKey: call.actionKey,
        }),
        baseUrlOnly: true,
        ...(write ? { declaredEffect: 'write' as const } : {}),
      };
    } catch (err) {
      return run.fail(this.assemblyFailure(tool.id, err));
    }
    run.checkSignal();

    // ── 4 · 5단계 dry-run 값 전달 · 호출 기록 · 실행 층 호출 ──
    const operation = httpOperationLabel(binding);
    const ctx: OpContext = {
      nodeExecutionId: call.nodeExecutionId,
      workflowId: call.workflowId,
      nodeId: call.nodeId,
      dryRun: call.dryRun ? 'writes' : 'off',
      signal: call.signal,
    };

    let ledgerId: string | null = null;
    if (write && !call.dryRun && call.actionKey) {
      const started = await this.ledger.start({
        workspaceId: call.workspaceId,
        executionId: call.actionKey.executionId,
        actionKey: actionKeyString(call.actionKey),
        targetKey: targetKeyString(
          connection.integrationId,
          operation,
          call.targetKey,
        ),
        contractId: tool.id,
        service: binding.service,
        operation,
        integrationId: connection.integrationId,
      });
      switch (started.kind) {
        case 'unavailable':
          return run.fail(sopToolFailure('SOP_TOOL_LEDGER_UNAVAILABLE'));
        case 'already_started':
          return run.fail(sopToolFailure('SOP_TOOL_ALREADY_STARTED'));
        case 'replay':
          return run.succeed(started.output, true);
        case 'started':
          ledgerId = started.id;
      }
    }

    const result = await this.callMain(call, run, {
      tool,
      binding,
      target,
      ctx,
      operation,
      write,
      ledgerId,
      integrationId: connection.integrationId,
      fromExpression: connection.fromExpression,
    });
    if (ledgerId !== null) {
      await (result.ok
        ? this.ledger.finish(ledgerId, 'succeeded', { output: result.output })
        : this.ledger.finish(
            ledgerId,
            ledgerStateForFailure(result, run.mainAnswered()),
            { errorCode: result.code },
          ));
    }
    return result;
  }

  /** 주 호출과 6단계. 신호의 중단은 호출 기록을 정리하고 다시 던진다. */
  private async callMain(
    call: SopToolCall,
    run: ToolRun,
    main: MainCallPlan,
  ): Promise<SopToolResult> {
    const { tool, binding, target, ctx, operation, write, ledgerId } = main;
    // 실행 층에 넘기기 전의 중단은 보내지 않은 것이 확실하다.
    if (call.signal.aborted) {
      if (ledgerId !== null) {
        await this.ledger.finish(
          ledgerId,
          'not_executed',
          isDeadlineSignal(call.signal)
            ? { errorCode: 'SOP_TOOL_TIMEOUT' }
            : {},
        );
      }
      run.checkSignal();
    }

    let acquireFailed = false;
    const acquire = async (): Promise<Integration | OpFailure> => {
      const outcome = await this.acquire(call, main);
      if (isOpFailure(outcome)) acquireFailed = true;
      return outcome;
    };

    const record: Omit<SopToolCallRecord, 'outcome' | 'durationMs'> = {
      purpose: 'main',
      contractId: tool.id,
      service: binding.service,
      operation,
    };
    const sentAt = Date.now();
    // 실행 층이 던지는 것은 시한이 아닌 중단뿐이다. 주 호출을 넘긴 뒤라 기록은 started 로 둔 채 다시 던진다
    // (`CLE-SOP-TOOL-CALL` 「보낸 뒤」).
    const opResult = await this.ops.run(target, ctx, acquire);
    const durationMs = Date.now() - sentAt;

    if (opResult.kind === 'mocked') {
      run.calls.push({ ...record, outcome: 'mocked', durationMs });
      return run.succeed(mockToolOutput(tool), false);
    }
    if (opResult.kind === 'failed') {
      run.calls.push({
        ...record,
        outcome: 'failed',
        ...(opResult.status !== undefined ? { status: opResult.status } : {}),
        code: opResult.code,
        durationMs,
      });
      return run.fail(classifyOpFailure(opResult, { write, acquireFailed }));
    }

    run.calls.push({
      ...record,
      outcome: 'response',
      status: opResult.status,
      durationMs,
    });
    const body = readHttpResponseBody(binding.method, opResult.body);
    if (!body.ok) {
      this.logger.warn(
        `sop tool output mismatch: contract=${tool.id} field=(body) reason=not_json`,
      );
      return run.fail(sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH'));
    }
    let mapped: ReturnType<typeof mapToolOutput>;
    try {
      mapped = mapToolOutput(tool, binding, body.body);
    } catch (err) {
      if (err instanceof SopBindingInvalidError) {
        return run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID'));
      }
      throw err;
    }
    if (!mapped.ok) {
      this.logger.warn(
        `sop tool output mismatch: contract=${tool.id} field=${mapped.field} reason=${mapped.reason}`,
      );
      return run.fail(sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH'));
    }
    return run.succeed(mapped.output, false);
  }

  /**
   * 연결 얻기(`CLE-SOP-TOOL-STEPS` 「연결 얻기」). 통합 노드와 같은 조회 · 사용 판정 · 상태 확인을 거치고
   * 던지지 않는다. 중단 예외만 다시 던져 실행 층이 시한과 취소를 가르게 한다.
   */
  private async acquire(
    call: SopToolCall,
    main: Pick<MainCallPlan, 'binding' | 'integrationId' | 'fromExpression'>,
  ): Promise<Integration | OpFailure> {
    try {
      const integration = await this.integrations.getForExecution(
        main.integrationId,
        call.workspaceId,
        { nodeId: call.nodeId, fromExpression: main.fromExpression },
      );
      const unusable = checkIntegrationUsable(
        integration,
        main.binding.service,
      );
      return unusable
        ? acquireFailure(unusable.code, unusable.message)
        : integration;
    } catch (err) {
      if (isAbortErrorLike(err)) throw err;
      if (err instanceof IntegrationError) {
        return acquireFailure(err.code, err.message);
      }
      const code = httpExceptionCode(err);
      return acquireFailure(
        code ?? 'INTEGRATION_CALL_FAILED',
        errorMessage(err),
      );
    }
  }

  /** 3단계 요청 조립 실패를 결과로 바꾼다. */
  private assemblyFailure(contractId: string, err: unknown): SopToolFailure {
    if (err instanceof SopHttpPlaceholderError) {
      this.logger.warn(
        `sop tool input rejected: contract=${contractId} field=${err.placeholder} reason=placeholder`,
      );
      return sopToolFailure('SOP_TOOL_INVALID_INPUT');
    }
    if (err instanceof SopBindingInvalidError) {
      this.logger.warn(
        `sop tool binding invalid: contract=${contractId} reason=${err.message}`,
      );
      return sopToolFailure('SOP_TOOL_BINDING_INVALID');
    }
    throw err;
  }
}

/** 실행기 자기 단계에서 시한이 지났다. `call` 이 `SOP_TOOL_TIMEOUT` 결과로 바꾼다. */
class DeadlineReached extends Error {}

/** 실행기 호출 하나의 결과 재료. */
class ToolRun {
  readonly startedAt = Date.now();
  effect: SopToolEffect = 'read';
  readonly owner: SopToolOwner = {
    required: false,
    method: null,
    result: null,
  };
  readonly calls: SopToolCallRecord[] = [];

  constructor(private readonly call: SopToolCall) {}

  /** 주 호출이 성공 응답을 받았는가. 그 뒤의 실패는 상대가 처리했을 수 있다. */
  mainAnswered(): boolean {
    return this.calls.some(
      (record) => record.purpose === 'main' && record.outcome === 'response',
    );
  }

  /** 신호가 끊겼으면 시한은 `DeadlineReached`, 그 밖의 중단은 중단 이유를 던진다. */
  checkSignal(): void {
    const { signal } = this.call;
    if (!signal.aborted) return;
    if (isDeadlineSignal(signal)) throw new DeadlineReached();
    throw signal.reason;
  }

  fail(failure: SopToolFailure): SopToolResult {
    return { ...failure, ...this.common() };
  }

  succeed(output: Record<string, unknown>, replayed: boolean): SopToolResult {
    const success: SopToolSuccess = {
      ok: true,
      output,
      replayed,
      droppedRows: 0,
    };
    return { ...success, ...this.common() };
  }

  private common() {
    return {
      effect: this.effect,
      owner: { ...this.owner },
      dryRun: this.call.dryRun,
      durationMs: Date.now() - this.startedAt,
      calls: [...this.calls],
    };
  }
}

function acquireFailure(code: string, message: string): OpFailure {
  return { kind: 'failed', code, message, requestSent: false };
}

function httpExceptionCode(err: unknown): string | null {
  if (!(err instanceof HttpException)) return null;
  const response = err.getResponse();
  const code =
    typeof response === 'object' && response !== null
      ? (response as { code?: unknown }).code
      : undefined;
  return typeof code === 'string' ? code : null;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
