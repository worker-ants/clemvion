import { HttpException, Injectable, Logger } from '@nestjs/common';
import { errorMessage } from '../../../common/utils/error-message';
import { isAbortErrorLike } from '../../../nodes/core/abort-error.util';
import { IntegrationError } from '../../../nodes/integration/_base/integration-error';
import { checkIntegrationUsable } from '../../../nodes/integration/_ops/integration-usage';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import {
  isOpFailure,
  type OpContext,
  type OpFailure,
  type OperationOpTarget,
  type OpTarget,
} from '../../../nodes/integration/_ops/integration-ops.types';
import { isDeadlineSignal } from '../../../nodes/integration/_ops/op-deadline';
import type { Integration } from '../../integrations/entities/integration.entity';
import { IntegrationsService } from '../../integrations/integrations.service';
import type {
  CompiledProcedureBook,
  ProcedureBookBinding,
  ProcedureBookTool,
} from '../book';
import { createBindingOperationLookup } from '../book/procedure-book-binding-metadata';
import type {
  BindingOperationInfo,
  BindingOperationLookup,
} from '../book/procedure-book-binding-operations';
import {
  ACQUIRE_SCOPE_MISSING,
  classifyOpFailure,
  ledgerStateForFailure,
} from './classify';
import {
  checkToolInput,
  mapToolOutput,
  mockToolOutput,
  referenceFieldNames,
  type ToolOutputMapping,
} from './field-spec';
import {
  buildHttpRequest,
  httpOperationLabel,
  readHttpResponseBody,
  SopHttpPlaceholderError,
} from './http-binding';
import {
  isOperationBinding,
  operationResponseRoot,
  operationTarget,
  resolveOperationParams,
} from './operation-binding';
import { SopGuideSearch } from './sop-guide-search';
import {
  CLAIM_STATE_CHECK_OPERATION,
  claimStateCheckParams,
  claimTargetItemCodes,
  isCafe24ClaimCreate,
  judgeClaimState,
} from './sop-tool-claim-state';
import { sopToolFailure } from './sop-tool-codes';
import { SopToolContracts } from './sop-tool-contracts';
import { actionKeyString, targetKeyString } from './sop-tool-keys';
import { SopToolLedger } from './sop-tool-ledger';
import {
  effectivePrincipal,
  findBindingConflict,
  findServiceConflict,
  ownerCheckArgs,
  ownerMatchesAt,
  ownerResultForRows,
  principalRoles,
  principalSourceMismatch,
  usesPrincipalSourceCheck,
  type OwnerCheckArgs,
} from './sop-tool-owner';
import type {
  SopActionKey,
  SopPrincipal,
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
  binding: ProcedureBookBinding;
  target: OpTarget;
  ctx: OpContext;
  operation: string;
  write: boolean;
  ledgerId: string | null;
  integrationId: string;
  fromExpression: boolean;
}

/** Cafe24 클레임 상태 확인 하나를 보내는 데 필요한 값. 주 호출과 같은 연결 · 신호를 쓴다. */
interface ClaimStateCheckPlan {
  tool: ProcedureBookTool;
  /** 주 호출. 입력에서 주문번호와 대상 품목 코드를 읽는다. */
  target: OperationOpTarget;
  /** 읽기 호출의 실행 문맥. 429 재전송 끄기를 넘기지 않는다. */
  ctx: OpContext;
  ledgerId: string | null;
  integrationId: string;
  fromExpression: boolean;
}

/** 연결 얻기에 넘기는 값. Cafe24 operation 이면 권한 범위를 그 operation 으로 본다. */
interface AcquirePlan {
  service: ProcedureBookBinding['service'];
  operation: string | null;
  integrationId: string;
  fromExpression: boolean;
}

/** 바인딩의 소유자 확인(`owner`). */
type BindingOwner = NonNullable<ProcedureBookBinding['owner']>;

/** 사전 조회(`owner.check`)로 조회 계약을 부를 때 주 호출이 넘기는 값. */
interface OwnerLookup {
  /** 주 계약과 같은 승인 버전. 다시 읽지 않는다. */
  compiled: CompiledProcedureBook;
  /** 참조 필드 출처 검사를 하지 않는 인자 이름. `$principal.userId` · 리터럴로 만든 인자다. */
  trusted: ReadonlySet<string>;
}

/**
 * SOP 도구 실행기. 절차집 승인 버전의 도구 계약 하나를 실행 층(`IntegrationOps.run`)으로 부른다.
 * 정본은 NERV `CLE-SOP-TOOL` 「실행 7단계」와 하위 문서(`-STEPS` · `-OWNER` · `-CALL` · `-SERVICE`)다.
 *
 * 0단계 범위는 HTTP · Cafe24 · MakeShop 바인딩의 계약 찾기 · 역할 · 소유권 · 입력 매핑 · dry-run 값 전달 ·
 * 실행 층 호출 · 호출 기록 · 응답 매핑이다. `returns: guides` 계약은 바인딩 · 연결 · 2단계를 보지 않고 안내 문서
 * 검색(`SopGuideSearch`)으로 간다. Cafe24 바인딩의 소유자 확인 · `$principal.userId` 는 회원 ID 출처 확인을 거친다.
 * MakeShop 에서 아직 실행하지 않는 조합은 쓸 수 없는 조합으로 막는다(`findServiceConflict`). Cafe24 클레임 생성은
 * 시작 기록 뒤 주 호출 전에 품목 상태를 확인한다(`checkClaimState`).
 *
 * 신호가 시한이 아닌 이유로 끊기면 받은 예외를 다시 던진다. 그 밖의 실패는 모두 결과로 돌려준다.
 *
 * 평가 하네스의 템플릿 픽스처 도구(`eval/sop-template-tools.ts`)가 이 판정 차례를 복제하고, 패리티 테스트
 * (`eval/sop-template-tools-parity.spec.ts`)가 두 쪽의 결과를 견줘 어긋남을 잡는다.
 */
@Injectable()
export class SopToolExecutor {
  private readonly logger = new Logger(SopToolExecutor.name);
  /** Cafe24 · MakeShop operation 의 입력 필드 · 부수효과. 승인 검사와 같은 메타데이터다. */
  private readonly operations: BindingOperationLookup;

  constructor(
    private readonly contracts: SopToolContracts,
    private readonly ops: IntegrationOps,
    private readonly integrations: IntegrationsService,
    private readonly ledger: SopToolLedger,
    private readonly guides: SopGuideSearch,
  ) {
    this.operations = createBindingOperationLookup(ops);
  }

  /**
   * principal 에 붙는 역할. 2단계 역할 확인과 같은 표다(`CLE-SOP-TOOL-OWNER` 「역할」).
   * runner 가 절차에 들어갈 때 쓴다. 회원 ID 가 빈 principal 은 2단계처럼 없는 것으로 본다.
   */
  principalRoles(principal: SopPrincipal | null): readonly string[] {
    return principalRoles(effectivePrincipal(principal));
  }

  /**
   * 도구 계약 하나를 부른다.
   *
   * @returns 성공 또는 분류된 실패. 계약 · 연결 · 호출 기록의 문제와 시한 초과도 실패 결과로 돌려준다.
   * @throws 신호가 시한이 아닌 이유로 끊기면 그 중단 이유. 주 호출을 실행 층에 넘긴 뒤라면 호출 기록은 `started` 로 남는다.
   */
  async call(call: SopToolCall): Promise<SopToolResult> {
    const run = new ToolRun(call);
    try {
      return await this.execute(call, run, null);
    } catch (err) {
      if (err instanceof DeadlineReached) {
        return run.fail(sopToolFailure('SOP_TOOL_TIMEOUT'));
      }
      throw err;
    }
  }

  /**
   * `returns: guides` 계약. 바인딩 · 연결 · 2단계를 보지 않고 안내 문서 검색으로 간다.
   * 결과 `effect` 는 계약 유형과 상관없이 `read` 이고 `calls` 는 비어 있다(「안내 문서 검색 — 결과」).
   * dry-run 에서도 같은 방법으로 찾고 모의 응답을 만들지 않는다(같은 절). 그래서 `call.dryRun` 을 보지 않는다.
   */
  private async executeGuides(
    call: SopToolCall,
    run: ToolRun,
    compiled: CompiledProcedureBook,
  ): Promise<SopToolResult> {
    const found = await this.guides.search(call, compiled.guides);
    return found.ok
      ? run.succeed({ rows: found.rows }, false)
      : run.fail(found.failure);
  }

  /**
   * 7단계를 차례로 한다. `lookup` 이 있으면 주 호출의 사전 조회로 부른 조회 계약이다.
   * 실행 키가 없는 읽기 호출이고 주 계약과 같은 승인 버전을 쓴다.
   */
  private async execute(
    call: SopToolCall,
    run: ToolRun,
    lookup: OwnerLookup | null,
  ): Promise<SopToolResult> {
    // ── 1단계 계약과 연결 찾기 ──
    let compiled: CompiledProcedureBook | null;
    try {
      compiled =
        lookup?.compiled ??
        (await this.contracts.find(call.workspaceId, call.bookVersionId));
    } catch (err) {
      this.logger.error(
        `procedure book version read failed: ${errorMessage(err)}`,
      );
      return run.fail(sopToolFailure('SOP_TOOL_UNAVAILABLE'));
    }
    run.checkSignal();
    const tool = compiled?.tools.find((t) => t.id === call.contractId);
    if (!compiled || !tool) {
      return run.fail(sopToolFailure('SOP_TOOL_CONTRACT_NOT_FOUND'));
    }
    if (tool.returns === 'guides') {
      return this.executeGuides(call, run, compiled);
    }
    const referenceFields = referenceFieldNames(compiled.ontology);
    for (const name of lookup?.trusted ?? []) referenceFields.delete(name);
    run.effect = tool.type;

    const write = tool.type !== 'read';
    if (write && !call.actionKey) {
      return run.fail(sopToolFailure('SOP_TOOL_CALL_INVALID'));
    }
    const binding = tool.binding;
    if (!binding) return run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID'));
    const connection = call.connections[binding.service];
    if (!connection) return run.fail(sopToolFailure('SOP_TOOL_NO_CONNECTION'));

    // ── 2단계 역할 · 소유권. 순서는 `CLE-SOP-TOOL-OWNER` 「2단계 순서」다 ──
    const principal = effectivePrincipal(call.principal);
    run.owner.required = tool.access === 'owner';
    run.owner.method = ownerMethodOf(binding.owner);
    if (
      (tool.access === 'owner' || bindingUsesPrincipal(binding)) &&
      principal === null
    ) {
      run.owner.result = 'no_principal';
      return run.fail(sopToolFailure('SOP_TOOL_NOT_FOUND'));
    }
    // 회원 ID 출처 확인. 입력만 보고 연결을 얻지 않으므로 dry-run 에서도 같다. 위에서 principal 이 없으면 이미 끝났다.
    if (principal !== null && usesPrincipalSourceCheck(binding)) {
      const mismatch = principalSourceMismatch(
        principal.source,
        connection.mallId,
      );
      if (mismatch !== null) {
        this.logger.warn(
          `sop tool principal source mismatch: contract=${tool.id} reason=${mismatch}`,
        );
        return run.fail(sopToolFailure('SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH'));
      }
    }
    if (tool.requiredRoles.length > 0) {
      const roles = principalRoles(principal);
      if (!tool.requiredRoles.some((role) => roles.includes(role))) {
        return run.fail(sopToolFailure('SOP_TOOL_ROLE_DENIED'));
      }
    }
    let operationInfo: BindingOperationInfo | null = null;
    if (isOperationBinding(binding)) {
      operationInfo = this.operations.describe(
        binding.service,
        binding.operation,
      );
      if (operationInfo === null) {
        this.logger.warn(
          `sop tool binding invalid: contract=${tool.id} reason=unknown-operation`,
        );
        return run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID'));
      }
    }
    const conflict =
      findBindingConflict(tool, binding, compiled.tools) ??
      findServiceConflict(tool, binding, operationInfo?.effect === 'write');
    if (conflict !== null) {
      this.logger.warn(
        `sop tool binding invalid: contract=${tool.id} reason=${conflict}`,
      );
      return run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID'));
    }
    if (binding.owner?.check !== undefined) {
      // 조회 계약이 다시 사전 조회를 걸면 재귀가 끝나지 않는다. 충돌 검사가 막지만 방어로 한 번 더 막는다.
      if (lookup !== null) {
        this.logger.warn(
          `sop tool binding invalid: contract=${tool.id} reason=owner-check-nested`,
        );
        return run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID'));
      }
      const refused = await this.checkOwner(call, run, tool, compiled, {
        check: binding.owner.check,
        params: binding.owner.params ?? {},
      });
      if (refused) return refused;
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
      principalUserId: principal?.userId ?? null,
    };
    let target: OpTarget;
    try {
      target = buildTarget(
        binding,
        operationInfo,
        valueCtx,
        write,
        call.actionKey,
      );
    } catch (err) {
      return run.fail(this.assemblyFailure(tool.id, err));
    }
    run.checkSignal();

    // ── 4 · 5단계 dry-run 값 전달 · 호출 기록 · 실행 층 호출 ──
    const operation = isOperationBinding(binding)
      ? binding.operation
      : httpOperationLabel(binding);
    // Cafe24 쓰기의 주 호출은 429 에 다시 보내지 않는다. 다시 보낼지는 실행 키로 다시 부르는 쪽이 정한다
    // (`CLE-SOP-TOOL-SERVICE` 「Cafe24 쓰기 계약」). 사전 조회는 주 호출이 아니라 넘기지 않는다.
    const cafe24MainWrite =
      lookup === null &&
      binding.service === 'cafe24' &&
      (write || operationInfo?.effect === 'write');
    const readCtx: OpContext = {
      nodeExecutionId: call.nodeExecutionId,
      workflowId: call.workflowId,
      nodeId: call.nodeId,
      dryRun: call.dryRun ? 'writes' : 'off',
      signal: call.signal,
    };
    const ctx: OpContext = cafe24MainWrite
      ? { ...readCtx, rateLimitRetry: 'off' }
      : readCtx;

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
      // 실행 키 확인 · 시작 기록 · 대상 잠금 중에 시한이 지났으면 그 결과보다 시한이 먼저다(`CLE-SOP-TOOL-CALL`
      // 「시한과 취소」). 잠금 대기 상한과 도구 호출 시한 최솟값이 둘 다 5초라 `target_busy` 와 시한이 함께 올 수 있다.
      // `started` 는 `callMain()` 이 기록을 `not_executed` 로 끝맺으며 같은 판정을 한다.
      if (started.kind !== 'started') run.checkSignal();
      switch (started.kind) {
        case 'unavailable':
          return run.fail(sopToolFailure('SOP_TOOL_LEDGER_UNAVAILABLE'));
        case 'already_started':
          return run.fail(sopToolFailure('SOP_TOOL_ALREADY_STARTED'));
        case 'target_busy':
          return run.fail(sopToolFailure('SOP_TOOL_TARGET_BUSY'));
        case 'replay':
          return run.succeed(started.output, true);
        case 'started':
          ledgerId = started.id;
      }
    }

    // Cafe24 클레임 생성은 시작 기록 뒤 주 호출 전에 품목 상태를 본다. 대상 잠금이 확인부터 주 호출까지 이어진다.
    // dry-run 은 주 호출을 모의 응답으로 대신하므로 보지 않는다(`CLE-SOP-TOOL-SERVICE` 「클레임 상태 확인」).
    if (!call.dryRun && isCafe24ClaimCreate(target)) {
      const refused = await this.checkClaimState(call, run, {
        tool,
        target,
        ctx: readCtx,
        ledgerId,
        integrationId: connection.integrationId,
        fromExpression: connection.fromExpression,
      });
      if (refused) return refused;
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
      const outcome = await this.acquire(call, {
        service: binding.service,
        operation: isOperationBinding(binding) ? binding.operation : null,
        integrationId: main.integrationId,
        fromExpression: main.fromExpression,
      });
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
    // 응답 경로의 뿌리는 실행 층이 돌려준 응답 본문이다. HTTP 만 JSON 글을 읽는다.
    const body = isOperationBinding(binding)
      ? { ok: true as const, body: operationResponseRoot(opResult.body) }
      : readHttpResponseBody(binding.method, opResult.body);
    if (!body.ok) {
      this.logger.warn(
        `sop tool output mismatch: contract=${tool.id} field=(body) reason=not_json`,
      );
      return run.fail(sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH'));
    }

    // 6단계 2: `owner.path` 대조와 출력 매핑
    const owned = this.mapOwnedOutput(call, run, tool, binding, body.body);
    if ('result' in owned) return owned.result;
    const mapped = owned.mapped;
    return run.succeed(mapped.output, false, mapped.droppedRows);
  }

  /**
   * Cafe24 클레임 상태 확인(`CLE-SOP-TOOL-SERVICE` 「클레임 상태 확인」). 주 호출과 같은 연결 · 신호로 주문 품목
   * 목록을 읽고 `calls` 에 목적 값 `state_check` 로 남긴다. 읽기 호출이라 429 에는 실행 층이 다시 보낸다.
   *
   * 대상 품목이 이미 접수됐거나 확인이 실패하면 주 호출을 보내지 않는다. 그래서 호출 기록을 `not_executed` 로
   * 끝맺고 그 결과를 돌려준다. 실패는 읽기 호출 분류표대로 분류한다. 주 호출을 보내도 되면 null 이다.
   *
   * @throws 신호가 시한이 아닌 이유로 끊기면 그 중단 이유. 호출 기록은 `not_executed` 로 끝맺은 뒤 던진다.
   */
  private async checkClaimState(
    call: SopToolCall,
    run: ToolRun,
    check: ClaimStateCheckPlan,
  ): Promise<SopToolResult | null> {
    const { tool, target, ctx, ledgerId } = check;
    const finishNotExecuted = async (errorCode?: string): Promise<void> => {
      if (ledgerId === null) return;
      await this.ledger.finish(
        ledgerId,
        'not_executed',
        errorCode === undefined ? {} : { errorCode },
      );
    };
    const refuse = async (failure: SopToolFailure): Promise<SopToolResult> => {
      await finishNotExecuted(failure.code);
      return run.fail(failure);
    };
    // 시작 기록 · 대상 잠금 중에 끊겼으면 상태 확인도 주 호출도 보내지 않는다.
    if (call.signal.aborted) {
      await finishNotExecuted(
        isDeadlineSignal(call.signal) ? 'SOP_TOOL_TIMEOUT' : undefined,
      );
      run.checkSignal();
    }

    let acquireFailed = false;
    const acquire = async (): Promise<Integration | OpFailure> => {
      const outcome = await this.acquire(call, {
        service: 'cafe24',
        operation: CLAIM_STATE_CHECK_OPERATION,
        integrationId: check.integrationId,
        fromExpression: check.fromExpression,
      });
      if (isOpFailure(outcome)) acquireFailed = true;
      return outcome;
    };
    const record: Omit<SopToolCallRecord, 'outcome' | 'durationMs'> = {
      purpose: 'state_check',
      contractId: tool.id,
      service: 'cafe24',
      operation: CLAIM_STATE_CHECK_OPERATION,
    };
    const sentAt = Date.now();
    let opResult: Awaited<ReturnType<IntegrationOps['run']>>;
    try {
      opResult = await this.ops.run(
        {
          service: 'cafe24',
          operationId: CLAIM_STATE_CHECK_OPERATION,
          params: claimStateCheckParams(target.params),
        },
        ctx,
        acquire,
      );
    } catch (err) {
      // 실행 층이 던지는 것은 시한이 아닌 중단뿐이다. 주 호출은 아직 보내지 않았다.
      await finishNotExecuted();
      throw err;
    }
    const durationMs = Date.now() - sentAt;

    if (opResult.kind === 'failed') {
      run.calls.push({
        ...record,
        outcome: 'failed',
        ...(opResult.status !== undefined ? { status: opResult.status } : {}),
        code: opResult.code,
        durationMs,
      });
      return refuse(
        classifyOpFailure(opResult, { write: false, acquireFailed }),
      );
    }
    if (opResult.kind === 'mocked') {
      // dry-run 에서는 상태 확인을 하지 않고, 읽기 호출은 모의 응답으로 대신하지 않는다. 닿으면 판정할 수 없다.
      run.calls.push({ ...record, outcome: 'mocked', durationMs });
      this.logger.warn(
        `sop tool claim state unreadable: contract=${tool.id} reason=mocked`,
      );
      return refuse(sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH'));
    }
    run.calls.push({
      ...record,
      outcome: 'response',
      status: opResult.status,
      durationMs,
    });

    const verdict = judgeClaimState(
      operationResponseRoot(opResult.body),
      claimTargetItemCodes(target.params),
    );
    const failure = this.claimVerdictFailure(tool.id, verdict);
    return failure === null ? null : refuse(failure);
  }

  /** 클레임 상태 판정을 주 호출을 막는 실패로 바꾼다. 보내도 되면 null. */
  private claimVerdictFailure(
    contractId: string,
    verdict: ReturnType<typeof judgeClaimState>,
  ): SopToolFailure | null {
    switch (verdict) {
      case 'clear':
        return null;
      case 'already_applied':
        return sopToolFailure('SOP_TOOL_ALREADY_APPLIED');
      case 'malformed':
        this.logger.warn(
          `sop tool claim state unreadable: contract=${contractId} reason=items_missing`,
        );
        return sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH');
    }
  }

  /**
   * 6단계 2: `owner.path` 대조는 출력 매핑보다 먼저다. 단건은 응답 본문이, 목록은 행 항목이 뿌리다.
   * 쓰기 계약의 `owner.path` 는 2단계가 막았으므로 여기 닿는 것은 읽기 응답뿐이다.
   *
   * @returns 매핑 결과. 실패하면 호출을 끝낼 결과를 `result` 로 돌려준다.
   */
  private mapOwnedOutput(
    call: SopToolCall,
    run: ToolRun,
    tool: ProcedureBookTool,
    binding: ProcedureBookBinding,
    body: unknown,
  ):
    | { mapped: Extract<ToolOutputMapping, { ok: true }> }
    | { result: SopToolResult } {
    const ownerPath = binding.owner?.path;
    const userId = effectivePrincipal(call.principal)?.userId ?? null;
    const filterRows = ownerPath !== undefined && binding.rows !== undefined;
    let mapped: ToolOutputMapping;
    try {
      if (ownerPath !== undefined && !filterRows) {
        const matched = ownerMatchesAt(body, ownerPath, userId);
        run.owner.result = matched ? 'matched' : 'mismatched';
        // 남의 대상은 없는 대상과 같은 결과다. 응답은 버리고 출력을 만들지 않는다.
        if (!matched) {
          return { result: run.fail(sopToolFailure('SOP_TOOL_NOT_FOUND')) };
        }
      }
      mapped = mapToolOutput(
        tool,
        binding,
        body,
        filterRows
          ? (item) => ownerMatchesAt(item, ownerPath, userId)
          : undefined,
      );
    } catch (err) {
      if (err instanceof SopBindingInvalidError) {
        this.logger.warn(
          `sop tool binding invalid: contract=${tool.id} reason=${err.message}`,
        );
        return { result: run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID')) };
      }
      throw err;
    }
    if (!mapped.ok) {
      this.logger.warn(
        `sop tool output mismatch: contract=${tool.id} field=${mapped.field} reason=${mapped.reason}`,
      );
      return { result: run.fail(sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH')) };
    }
    if (filterRows) {
      run.owner.result = ownerResultForRows(
        mapped.droppedRows,
        (mapped.output.rows as unknown[]).length,
      );
    }
    return { mapped };
  }

  /**
   * 2단계 5번 사전 조회(`CLE-SOP-TOOL-OWNER` 「사전 조회」). 조회 계약을 같은 principal · 연결 맵 · dry-run 여부 ·
   * 신호로 부르고 실행 키는 넘기지 않는다. 조회 계약도 자기 7단계를 모두 거친다.
   *
   * @returns 주 호출을 멈출 실패 결과. 소유자가 맞으면 null 이고 주 계약의 3단계로 간다.
   */
  private async checkOwner(
    call: SopToolCall,
    run: ToolRun,
    tool: ProcedureBookTool,
    compiled: CompiledProcedureBook,
    owner: { check: string; params: NonNullable<BindingOwner['params']> },
  ): Promise<SopToolResult | null> {
    let lookupArgs: OwnerCheckArgs;
    try {
      lookupArgs = ownerCheckArgs(
        owner.params,
        tool,
        call.args,
        effectivePrincipal(call.principal)?.userId ?? null,
      );
    } catch (err) {
      if (!(err instanceof SopBindingInvalidError)) throw err;
      this.logger.warn(
        `sop tool binding invalid: contract=${tool.id} reason=${err.message}`,
      );
      return run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID'));
    }

    const lookupCall: SopToolCall = {
      workspaceId: call.workspaceId,
      bookVersionId: call.bookVersionId,
      contractId: owner.check,
      args: lookupArgs.args,
      principal: call.principal,
      connections: call.connections,
      dryRun: call.dryRun,
      signal: call.signal,
      nodeExecutionId: call.nodeExecutionId,
      workflowId: call.workflowId,
      nodeId: call.nodeId,
    };
    const lookupRun = new ToolRun(lookupCall);
    let result: SopToolResult;
    try {
      result = await this.execute(lookupCall, lookupRun, {
        compiled,
        trusted: lookupArgs.trusted,
      });
    } finally {
      // 조회의 외부 호출은 주 결과에 남긴다. 조회가 시한으로 끊겨 던져도 이미 보낸 호출은 남긴다.
      run.calls.push(
        ...lookupRun.calls.map((record) => ({
          ...record,
          purpose: 'owner_check' as const,
        })),
      );
    }

    run.owner.result = result.owner.result;
    if (result.ok) {
      // 목록 조회 계약이 행을 하나라도 뺐거나 빈 목록이면 소유자를 확인하지 못한 것이다. 없는 대상과 같이 끝낸다.
      if (result.owner.result === 'matched') return null;
      return run.fail(sopToolFailure('SOP_TOOL_NOT_FOUND'));
    }
    if (result.errorClass === 'not_found') {
      return run.fail(sopToolFailure('SOP_TOOL_NOT_FOUND'));
    }
    // 그 밖의 실패는 조회 결과의 분류 · 코드를 그대로 돌려준다. 호출 기록을 만들기 전이라 다시 불러도 된다.
    return run.fail(failureOf(result));
  }

  /**
   * 연결 얻기(`CLE-SOP-TOOL-STEPS` 「연결 얻기」). 통합 노드와 같은 조회 · 사용 판정 · 상태 확인을 거치고
   * 던지지 않는다. 중단 예외만 다시 던져 실행 층이 시한과 취소를 가르게 한다.
   *
   * Cafe24 연결은 실행 층 `scopeStatus` 가 `missing` 이면 보내지 않는다(`CLE-SOP-TOOL-SERVICE` 「권한 범위 확인」).
   * 실행 층의 `send` · `run` 은 권한 범위를 보지 않고, 범위가 모자란 403 은 통합 상태를 바꾼다. 목록이 없는 연결
   * (`unknown`)은 보낸다. MakeShop 연결은 보지 않는다.
   */
  private async acquire(
    call: SopToolCall,
    plan: AcquirePlan,
  ): Promise<Integration | OpFailure> {
    try {
      const integration = await this.integrations.getForExecution(
        plan.integrationId,
        call.workspaceId,
        { nodeId: call.nodeId, fromExpression: plan.fromExpression },
      );
      const unusable = checkIntegrationUsable(integration, plan.service);
      if (unusable) return acquireFailure(unusable.code, unusable.message);
      const { service, operation } = plan;
      if (
        service === 'cafe24' &&
        operation !== null &&
        this.ops.scopeStatus(integration, 'cafe24', operation) === 'missing'
      ) {
        return acquireFailure(
          ACQUIRE_SCOPE_MISSING,
          `connection lacks the scope for cafe24 operation "${operation}"`,
        );
      }
      return integration;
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

/**
 * 3단계 요청 조립. Cafe24 · MakeShop 은 operation 입력을, HTTP 는 요청을 만든다.
 *
 * @throws SopBindingInvalidError · SopHttpPlaceholderError 바인딩 결함과 HTTP 자리표시자 값. `assemblyFailure` 가 결과로 바꾼다.
 */
function buildTarget(
  binding: ProcedureBookBinding,
  operationInfo: BindingOperationInfo | null,
  valueCtx: ValueExpressionContext,
  write: boolean,
  actionKey: SopActionKey | undefined,
): OpTarget {
  if (isOperationBinding(binding)) {
    // 2단계가 operation 을 찾았다. 여기서 없으면 순서가 어긋난 것이다.
    if (operationInfo === null) {
      throw new SopBindingInvalidError('operation not described');
    }
    return operationTarget(
      binding,
      resolveOperationParams(binding, operationInfo, valueCtx),
      write,
    );
  }
  return {
    service: 'http',
    request: buildHttpRequest(binding, valueCtx, { write, actionKey }),
    baseUrlOnly: true,
    ...(write ? { declaredEffect: 'write' as const } : {}),
  };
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

  succeed(
    output: Record<string, unknown>,
    replayed: boolean,
    droppedRows = 0,
  ): SopToolResult {
    const success: SopToolSuccess = {
      ok: true,
      output,
      replayed,
      droppedRows,
    };
    return { ...success, ...this.common() };
  }

  /**
   * 결과의 `dryRun` 은 주 호출을 모의 응답으로 대신했는지다(`CLE-SOP-TOOL` 「결과」). dry-run 실행이어도 실제로 보낸
   * 읽기 호출과 보내기 전에 끝난 호출은 false 다.
   */
  private common() {
    return {
      effect: this.effect,
      owner: { ...this.owner },
      dryRun: this.calls.some(
        (record) => record.purpose === 'main' && record.outcome === 'mocked',
      ),
      durationMs: Date.now() - this.startedAt,
      calls: [...this.calls],
    };
  }
}

/** 바인딩 `owner` 의 확인 방법(「확인 방법」 표). */
function ownerMethodOf(
  owner: BindingOwner | undefined,
): SopToolOwner['method'] {
  if (owner?.check !== undefined) return 'check';
  if (owner?.path !== undefined) return 'path';
  return null;
}

/** 실패 결과에서 실패 부분만 떼어 낸다. 공통 필드(`owner` · `calls` 등)는 받는 쪽이 자기 것을 붙인다. */
function failureOf(result: SopToolFailure): SopToolFailure {
  return {
    ok: false,
    errorClass: result.errorClass,
    code: result.code,
    message: result.message,
    ...(result.sourceCode !== undefined
      ? { sourceCode: result.sourceCode }
      : {}),
    ...(result.retryAfterMs !== undefined
      ? { retryAfterMs: result.retryAfterMs }
      : {}),
  };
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
