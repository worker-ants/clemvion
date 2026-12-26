import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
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
import { searchesKnowledgeBase } from '../book';
import { createBindingOperationLookup } from '../book/procedure-book-binding-metadata';
import type { SopConnection } from '../sop-connections';
import type {
  ResolvedBinding,
  WorkflowBindingRequest,
} from './binding-adapter';
import { createBindingResolver } from './binding-adapters';
import {
  ACQUIRE_SCOPE_MISSING,
  childFailureCode,
  classifyChildExecution,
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
import { operationResponseRoot } from './operation-binding';
import { SopGuideSearch } from './sop-guide-search';
import { SopKnowledgeSearch } from './sop-knowledge-search';
import type { SopToolCallState } from './sop-tool-call.entity';
import {
  CLAIM_STATE_CHECK_OPERATION,
  claimStateCheckParams,
  claimTargetItemCodes,
  isCafe24ClaimCreate,
  judgeClaimState,
} from './sop-tool-claim-state';
import { sopToolFailure, type SopToolCode } from './sop-tool-codes';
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
import { DeadlineReached, failureOf, ToolRun } from './sop-tool-run';
import { childDepthOf, SopToolWorkflows } from './sop-tool-workflows';
import type {
  SopPrincipal,
  SopToolCall,
  SopToolCallRecord,
  SopToolFailure,
  SopToolOwner,
  SopToolResult,
} from './sop-tool.types';
import type {
  SopWorkflowRunner,
  SopWorkflowRunResult,
} from './sop-workflow-runner.port';
import {
  bindingUsesPrincipal,
  SopBindingInputError,
  SopBindingInvalidError,
} from './value-expression';
import { fitWorkflowParameters, workflowRunInput } from './workflow-binding';

/** 실행기가 통합 서비스에서 쓰는 것. 실행 시점 조회 하나뿐이다. */
export type SopToolIntegrations = Pick<IntegrationsService, 'getForExecution'>;

/** 단계 하나의 결과. 실패면 실행기가 호출을 거기서 끝낸다. */
type Step<T> = ({ ok: true } & T) | SopToolFailure;

/** 바인딩의 소유자 확인(`owner`). */
type BindingOwner = NonNullable<ProcedureBookBinding['owner']>;

/** 사전 조회(`owner.check`)로 조회 계약을 부를 때 주 호출이 넘기는 값. */
interface OwnerLookup {
  /** 주 계약과 같은 승인 버전. 다시 읽지 않는다. */
  compiled: CompiledProcedureBook;
  /** 참조 필드 출처 검사를 하지 않는 인자 이름. `$principal.userId` · 리터럴로 만든 인자다. */
  trusted: ReadonlySet<string>;
}

/** 1단계를 마친 호출. 2단계부터 이 값을 함께 쓴다. */
interface BoundCall {
  call: SopToolCall;
  /** 주 호출의 사전 조회로 부른 조회 계약이면 주 호출이 넘긴 값. 주 호출이면 null 이다. */
  lookup: OwnerLookup | null;
  compiled: CompiledProcedureBook;
  tool: ProcedureBookTool;
  binding: ProcedureBookBinding;
  /** 워크플로우 바인딩은 연결을 쓰지 않아 null 이다. */
  connection: SopConnection | null;
  /** 회원 ID 가 빈 principal 은 없는 것으로 본다. */
  principal: SopPrincipal | null;
  /** 쓰기 계약인가. */
  write: boolean;
}

/** 부를 워크플로우와 그 입력. */
interface WorkflowTarget {
  service: 'workflow';
  workflowId: string;
  input: Record<string, unknown>;
}

/** 3단계가 만든 주 호출의 요청. 워크플로우 바인딩만 실행 층을 거치지 않는다. */
type MainTarget = OpTarget | WorkflowTarget;

/** 자식 실행을 만들지 못한 까닭과 실행기 코드. */
const NOT_STARTED_CODES: Readonly<
  Record<
    Extract<SopWorkflowRunResult, { kind: 'not_started' }>['reason'],
    SopToolCode
  >
> = {
  not_found: 'SOP_TOOL_NO_WORKFLOW',
  too_deep: 'SOP_TOOL_WORKFLOW_NOT_CALLABLE',
  unavailable: 'SOP_TOOL_UNAVAILABLE',
};

/** 실행 층 호출 하나를 보내는 데 필요한 값. 상태 확인과 주 호출이 함께 쓴다. */
interface OpSend {
  purpose: Extract<SopToolCallRecord['purpose'], 'state_check' | 'main'>;
  /** 호출 기록에 남길 operation. */
  operation: string;
  /** 권한 범위를 볼 Cafe24 operation. null 이면 보지 않는다. */
  scopeOperation: string | null;
  target: OpTarget;
  ctx: OpContext;
  /** 실패를 쓰기 호출로 나눌지. */
  write: boolean;
}

/** 보낸 호출의 답. 실패는 실행기 에러 분류로 나눈 것이다. */
type SentCall =
  | { kind: 'mocked' }
  | { kind: 'failed'; failure: SopToolFailure }
  | { kind: 'response'; body: unknown; record: SopToolCallRecord };

/**
 * SOP 도구 실행기. 절차집 승인 버전의 도구 계약 하나를 실행 층(`IntegrationOps.run`)이나 자식 실행으로 부른다.
 * 정본은 NERV `CLE-SOP-TOOL` 「실행 7단계」와 하위 문서(`-STEPS` · `-OWNER` · `-CALL` · `-SERVICE`)다.
 *
 * HTTP · Cafe24 · MakeShop · 이메일 · 웹훅 · MCP 바인딩의 계약 찾기 · 역할 · 소유권 · 입력 매핑 · dry-run 값 전달 ·
 * 실행 층 호출 · 호출 기록 · 응답 매핑을 맡는다. `returns: guides` 계약은 바인딩 · 연결 · 2단계를 보지 않고 안내 문서
 * 검색(`SopGuideSearch`)이나 지식 저장소 검색(`SopKnowledgeSearch`)으로 간다. Cafe24 바인딩의 소유자 확인 · `$principal.userId` 는 회원 ID 출처 확인을 거친다.
 * MakeShop 에서 아직 실행하지 않는 조합은 쓸 수 없는 조합으로 막는다(`findServiceConflict`). Cafe24 클레임 생성은
 * 시작 기록 뒤 주 호출 전에 품목 상태를 확인한다(`checkClaimState`).
 *
 * 워크플로우 바인딩은 연결을 보지 않고 노드가 고른 워크플로우를 자식 실행으로 부른다(`callWorkflow`). 부를 수 있는지는
 * 3단계에서 확인한다(`SopToolWorkflows`). 정본은 `CLE-SOP-TOOL-SERVICE-WF` 다.
 *
 * `execute` 가 단계 순서를 정하고 단계마다 메서드 하나가 맡는다. 서비스마다 다른 요청 조립 · 응답 읽기 · 권한 범위는
 * 바인딩 어댑터(`binding-adapters.ts`)가 정한다.
 *
 * 신호가 시한이 아닌 이유로 끊기면 받은 예외를 다시 던진다. 자식 실행을 부른 뒤에는 던지지 않고 끊긴 자식의 결과를
 * 돌려준다. 그 밖의 실패는 모두 결과로 돌려준다.
 *
 * 평가 하네스의 템플릿 픽스처 도구(`eval/sop-template-tools.ts`)가 이 판정 차례를 복제하고, 패리티 테스트
 * (`eval/sop-template-tools-parity.spec.ts`)가 두 쪽의 결과를 견줘 어긋남을 잡는다.
 */
@Injectable()
export class SopToolExecutor {
  private readonly logger = new Logger(SopToolExecutor.name);
  private readonly resolveBinding: ReturnType<typeof createBindingResolver>;

  constructor(
    private readonly contracts: SopToolContracts,
    private readonly ops: IntegrationOps,
    @Inject(IntegrationsService)
    private readonly integrations: SopToolIntegrations,
    private readonly ledger: SopToolLedger,
    private readonly guides: SopGuideSearch,
    private readonly knowledge: SopKnowledgeSearch,
    private readonly workflows: SopToolWorkflows,
  ) {
    this.resolveBinding = createBindingResolver(
      createBindingOperationLookup(ops),
    );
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
   * @param workflowRunner 자식 실행을 부르는 함수. 워크플로우 바인딩을 실제로 부르는 실행에만 쓴다. dry-run 에는 없어도 된다.
   * @returns 성공 또는 분류된 실패. 계약 · 연결 · 호출 기록의 문제와 시한 초과도 실패 결과로 돌려준다.
   * @throws 신호가 시한이 아닌 이유로 끊기면 그 중단 이유. 주 호출을 실행 층에 넘긴 뒤라면 호출 기록은 `started` 로 남는다.
   */
  async call(
    call: SopToolCall,
    workflowRunner?: SopWorkflowRunner,
  ): Promise<SopToolResult> {
    const run = new ToolRun(call, workflowRunner);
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
   * 7단계를 차례로 한다. `lookup` 이 있으면 주 호출의 사전 조회로 부른 조회 계약이다.
   * 실행 키가 없는 읽기 호출이고 주 계약과 같은 승인 버전을 쓴다.
   */
  private async execute(
    call: SopToolCall,
    run: ToolRun,
    lookup: OwnerLookup | null,
  ): Promise<SopToolResult> {
    // 1단계 계약과 연결 찾기
    const found = await this.findContract(call, run, lookup);
    if (!found.ok) return run.fail(found);
    if (found.tool.returns === 'guides') {
      return this.searchGuides(call, run, found.compiled, found.tool);
    }
    const step1 = this.bindCall(call, run, lookup, found.compiled, found.tool);
    if (!step1.ok) return run.fail(step1);
    const { bound } = step1;

    // 2단계 역할 · 소유권
    const step2 = await this.authorize(run, bound);
    if (!step2.ok) return run.fail(step2);
    const { resolved } = step2;

    // 3단계 입력 매핑과 규격 검사
    const step3 = await this.assembleTarget(bound, resolved);
    if (!step3.ok) return run.fail(step3);
    const { target } = step3;
    run.checkSignal();

    // 4 · 5단계 dry-run 값 전달 · 호출 기록 · 실행 층 호출
    const opened = await this.openRecord(
      run,
      bound,
      resolved.operation,
      target,
    );
    if (!opened.ok) return run.fail(opened);
    if ('replay' in opened) return run.succeed(opened.replay, true);
    const { ledgerId } = opened;

    // Cafe24 클레임 생성은 시작 기록 뒤 주 호출 전에 품목 상태를 본다. 대상 잠금이 확인부터 주 호출까지 이어진다.
    // dry-run 은 주 호출을 모의 응답으로 대신하므로 보지 않는다(`CLE-SOP-TOOL-SERVICE` 「클레임 상태 확인」).
    if (
      !call.dryRun &&
      target.service !== 'workflow' &&
      isCafe24ClaimCreate(target)
    ) {
      const refused = await this.checkClaimState(run, bound, target, ledgerId);
      if (refused) return run.fail(refused);
    }

    // 5 · 6단계 주 호출과 응답 매핑
    const result = await this.callMain(run, bound, resolved, target, ledgerId);
    await (result.ok
      ? this.finishRecord(ledgerId, 'succeeded', { output: result.output })
      : this.finishRecord(
          ledgerId,
          ledgerStateForFailure(result, run.mainAnswered()),
          { errorCode: result.code },
        ));
    return result;
  }

  /** 1단계 앞부분. 승인 버전을 읽어 계약을 찾는다. */
  private async findContract(
    call: SopToolCall,
    run: ToolRun,
    lookup: OwnerLookup | null,
  ): Promise<
    Step<{ compiled: CompiledProcedureBook; tool: ProcedureBookTool }>
  > {
    let compiled: CompiledProcedureBook | null;
    try {
      compiled =
        lookup?.compiled ??
        (await this.contracts.find(call.workspaceId, call.bookVersionId));
    } catch (err) {
      this.logger.error(
        `procedure book version read failed: ${errorMessage(err)}`,
      );
      return sopToolFailure('SOP_TOOL_UNAVAILABLE');
    }
    run.checkSignal();
    const tool = compiled?.tools.find((t) => t.id === call.contractId);
    if (!compiled || !tool)
      return sopToolFailure('SOP_TOOL_CONTRACT_NOT_FOUND');
    return { ok: true, compiled, tool };
  }

  /**
   * `returns: guides` 계약. 바인딩 · 연결 · 2단계를 보지 않고 검색으로 간다. `source: knowledge_base` 면 노드가 고른
   * 지식 저장소에서, 아니면 승인 버전의 안내 문서에서 찾는다.
   * 결과 `effect` 는 계약 유형과 상관없이 `read` 이고 `calls` 는 비어 있다(「안내 문서 검색 — 결과」).
   * dry-run 에서도 같은 방법으로 찾고 모의 응답을 만들지 않는다(같은 절). 그래서 `call.dryRun` 을 보지 않는다.
   */
  private async searchGuides(
    call: SopToolCall,
    run: ToolRun,
    compiled: CompiledProcedureBook,
    tool: ProcedureBookTool,
  ): Promise<SopToolResult> {
    if (searchesKnowledgeBase(tool)) {
      const found = await this.knowledge.search(call);
      return found.ok
        ? run.succeed(
            { rows: found.rows, knowledgeBase: found.knowledgeBase },
            false,
          )
        : run.fail(found.failure);
    }
    const found = await this.guides.search(call, compiled.guides);
    return found.ok
      ? run.succeed({ rows: found.rows }, false)
      : run.fail(found.failure);
  }

  /**
   * 1단계 뒷부분. 쓰기 계약의 실행 키 · 바인딩 · 연결이 있는지 본다. 워크플로우 바인딩은 연결을 보지 않는다.
   *
   * @throws 자식 실행을 부르는 함수 없이 워크플로우 바인딩을 실제로 부르려 했다. 조립이 잘못된 것이라 결과로 바꾸지 않는다.
   */
  private bindCall(
    call: SopToolCall,
    run: ToolRun,
    lookup: OwnerLookup | null,
    compiled: CompiledProcedureBook,
    tool: ProcedureBookTool,
  ): Step<{ bound: BoundCall }> {
    run.effect = tool.type;
    const write = tool.type !== 'read';
    if (write && !call.actionKey)
      return sopToolFailure('SOP_TOOL_CALL_INVALID');
    const { binding } = tool;
    if (!binding) return sopToolFailure('SOP_TOOL_BINDING_INVALID');
    let connection: SopConnection | null = null;
    if (binding.service === 'workflow') {
      if (!call.dryRun && !run.workflowRunner) {
        throw new Error(
          'workflow binding was called without a workflow runner',
        );
      }
    } else {
      connection = call.connections[binding.service] ?? null;
      if (!connection) return sopToolFailure('SOP_TOOL_NO_CONNECTION');
    }
    const principal = effectivePrincipal(call.principal);
    return {
      ok: true,
      bound: {
        call,
        lookup,
        compiled,
        tool,
        binding,
        connection,
        principal,
        write,
      },
    };
  }

  /**
   * 2단계 역할 · 소유권. 순서는 `CLE-SOP-TOOL-OWNER` 「2단계 순서」다. 바인딩은 역할 확인 뒤에 푼다.
   * 역할이 모자란 호출은 바인딩이 틀렸어도 역할 실패로 끝난다.
   */
  private async authorize(
    run: ToolRun,
    bound: BoundCall,
  ): Promise<Step<{ resolved: ResolvedBinding }>> {
    const { tool, binding, connection, principal } = bound;
    run.owner.required = tool.access === 'owner';
    run.owner.method = ownerMethodOf(binding.owner);
    if (
      (tool.access === 'owner' || bindingUsesPrincipal(binding)) &&
      principal === null
    ) {
      run.owner.result = 'no_principal';
      return sopToolFailure('SOP_TOOL_NOT_FOUND');
    }
    // 회원 ID 출처 확인. 입력만 보고 연결을 얻지 않으므로 dry-run 에서도 같다. 위에서 principal 이 없으면 이미 끝났다.
    if (principal !== null && usesPrincipalSourceCheck(binding)) {
      const mismatch = principalSourceMismatch(
        principal.source,
        connection?.mallId,
      );
      if (mismatch !== null) {
        this.logger.warn(
          `sop tool principal source mismatch: contract=${tool.id} reason=${mismatch}`,
        );
        return sopToolFailure('SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH');
      }
    }
    if (tool.requiredRoles.length > 0) {
      const roles = principalRoles(principal);
      if (!tool.requiredRoles.some((role) => roles.includes(role))) {
        return sopToolFailure('SOP_TOOL_ROLE_DENIED');
      }
    }
    const resolved = this.resolveBinding(binding);
    if (resolved === null) {
      return this.bindingInvalid(tool.id, 'unknown-operation');
    }
    const conflict =
      findBindingConflict(tool, binding, bound.compiled.tools) ??
      findServiceConflict(tool, binding, resolved.operationWrite);
    if (conflict !== null) return this.bindingInvalid(tool.id, conflict);
    if (binding.owner?.check !== undefined) {
      // 조회 계약이 다시 사전 조회를 걸면 재귀가 끝나지 않는다. 충돌 검사가 막지만 방어로 한 번 더 막는다.
      if (bound.lookup !== null) {
        return this.bindingInvalid(tool.id, 'owner-check-nested');
      }
      const refused = await this.checkOwner(run, bound, {
        check: binding.owner.check,
        params: binding.owner.params ?? {},
        mainMocked:
          bound.call.dryRun && (bound.write || resolved.mocksReadInDryRun),
      });
      if (refused) return refused;
    }
    return { ok: true, resolved };
  }

  /**
   * 2단계 5번 사전 조회(`CLE-SOP-TOOL-OWNER` 「사전 조회」). 조회 계약을 같은 principal · 연결 맵 · dry-run 여부 ·
   * 신호로 부르고 실행 키는 넘기지 않는다. 조회 계약도 자기 7단계를 모두 거친다.
   *
   * dry-run 에서 조회를 모의 응답으로 대신했으면 소유자를 확인하지 못한 것이다. 주 호출도 모의 응답이 될 때만 이어 가고
   * 실제로 나갈 읽기 호출이면 막는다. `owner.result` 는 null 로 둔다.
   *
   * @returns 주 호출을 멈출 실패. 소유자가 맞거나 확인 없이 이어 가면 null 이고 주 계약의 3단계로 간다.
   */
  private async checkOwner(
    run: ToolRun,
    { call, compiled, tool, principal }: BoundCall,
    owner: {
      check: string;
      params: NonNullable<BindingOwner['params']>;
      /** 주 호출을 모의 응답으로 대신할 호출인가. */
      mainMocked: boolean;
    },
  ): Promise<SopToolFailure | null> {
    let lookupArgs: OwnerCheckArgs;
    try {
      lookupArgs = ownerCheckArgs(
        owner.params,
        tool,
        call.args,
        principal?.userId ?? null,
      );
    } catch (err) {
      return this.bindingFailure(tool.id, err);
    }

    const lookupCall: SopToolCall = {
      workspaceId: call.workspaceId,
      bookVersionId: call.bookVersionId,
      contractId: owner.check,
      args: lookupArgs.args,
      principal: call.principal,
      connections: call.connections,
      workflows: call.workflows,
      knowledgeBase: call.knowledgeBase,
      dryRun: call.dryRun,
      signal: call.signal,
      nodeExecutionId: call.nodeExecutionId,
      executionId: call.executionId,
      recursionDepth: call.recursionDepth,
      workflowId: call.workflowId,
      nodeId: call.nodeId,
    };
    const lookupRun = new ToolRun(lookupCall, run.workflowRunner);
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
      if (result.dryRun && owner.mainMocked) return null;
      // 목록 조회 계약이 행을 하나라도 뺐거나 빈 목록이면 소유자를 확인하지 못한 것이다. 없는 대상과 같이 끝낸다.
      return result.owner.result === 'matched'
        ? null
        : sopToolFailure('SOP_TOOL_NOT_FOUND');
    }
    if (result.errorClass === 'not_found') {
      return sopToolFailure('SOP_TOOL_NOT_FOUND');
    }
    // 그 밖의 실패는 조회 결과의 분류 · 코드를 그대로 돌려준다. 호출 기록을 만들기 전이라 다시 불러도 된다.
    return failureOf(result);
  }

  /** 3단계. 인자를 입력 규격으로 검사하고 실행 층이나 자식 실행에 넘길 요청을 만든다. */
  private async assembleTarget(
    { call, lookup, compiled, tool, principal, write }: BoundCall,
    resolved: ResolvedBinding,
  ): Promise<Step<{ target: MainTarget }>> {
    const referenceFields = referenceFieldNames(compiled.ontology);
    for (const name of lookup?.trusted ?? []) referenceFields.delete(name);
    const checked = checkToolInput(tool, call.args, referenceFields);
    if (!checked.ok) {
      return this.inputRejected(tool.id, checked.field, checked.reason);
    }
    try {
      const target = resolved.buildTarget(
        {
          inputFields: new Set(Object.keys(tool.input)),
          input: checked.input,
          responseInputs: responseInputNames(call.args),
          principalUserId: principal?.userId ?? null,
        },
        { write, actionKey: call.actionKey },
      );
      return target.service === 'workflow'
        ? await this.assembleWorkflow(call, target)
        : { ok: true, target };
    } catch (err) {
      if (err instanceof SopBindingInputError) {
        return this.inputRejected(tool.id, err.field, err.reason);
      }
      return this.bindingFailure(tool.id, err);
    }
  }

  /** 이름표를 노드가 고른 워크플로우로 바꾸고 값을 그 워크플로우의 파라미터에 맞춘다. */
  private async assembleWorkflow(
    call: SopToolCall,
    { label, names, params }: WorkflowBindingRequest,
  ): Promise<Step<{ target: WorkflowTarget }>> {
    const callable = await this.workflows.check(call, label);
    if (!callable.ok) return callable;
    const fitted = fitWorkflowParameters(callable.definitions, {
      names,
      params,
    });
    if (!fitted.ok) {
      this.logger.warn(
        `sop tool workflow input rejected: contract=${call.contractId} reason=${fitted.reason}`,
      );
      return sopToolFailure(fitted.code);
    }
    return {
      ok: true,
      target: {
        service: 'workflow',
        workflowId: callable.workflowId,
        input: workflowRunInput(fitted.parameters),
      },
    };
  }

  /**
   * 실행 키 확인 · 시작 기록 · 대상 잠금(`CLE-SOP-TOOL-CALL`). 읽기 계약과 dry-run 은 기록하지 않아 `ledgerId` 가
   * null 이다.
   *
   * @returns 보내도 되면 `ledgerId`, 같은 실행 키로 이미 성공했으면 그 출력(`replay`).
   */
  private async openRecord(
    run: ToolRun,
    { call, tool, binding, connection, write }: BoundCall,
    operation: string,
    target: MainTarget,
  ): Promise<
    Step<{ ledgerId: string | null } | { replay: Record<string, unknown> }>
  > {
    if (!write || call.dryRun || !call.actionKey) {
      return { ok: true, ledgerId: null };
    }
    // 호출 대상은 둘 가운데 하나다. 워크플로우 바인딩은 연결이 없고 나머지는 1단계에서 연결을 얻었다.
    const integrationId = connection?.integrationId ?? null;
    const calledWorkflowId =
      target.service === 'workflow' ? target.workflowId : null;
    const calleeId = integrationId ?? calledWorkflowId;
    // 표의 CHECK 도 같은 것을 본다.
    if (calleeId === null) {
      throw new Error('write call has neither a connection nor a workflow');
    }
    const started = await this.ledger.start({
      workspaceId: call.workspaceId,
      executionId: call.actionKey.executionId,
      actionKey: actionKeyString(call.actionKey),
      targetKey: targetKeyString(calleeId, operation, call.targetKey),
      contractId: tool.id,
      service: binding.service,
      operation,
      integrationId,
      calledWorkflowId,
    });
    // 실행 키 확인 · 시작 기록 · 대상 잠금 중에 시한이 지났으면 그 결과보다 시한이 먼저다(`CLE-SOP-TOOL-CALL`
    // 「시한과 취소」). 잠금 대기 상한과 도구 호출 시한 최솟값이 둘 다 5초라 `target_busy` 와 시한이 함께 올 수 있다.
    // `started` 는 `stopIfAborted()` 가 기록을 `not_executed` 로 끝맺으며 같은 판정을 한다.
    if (started.kind !== 'started') run.checkSignal();
    switch (started.kind) {
      case 'unavailable':
        return sopToolFailure('SOP_TOOL_LEDGER_UNAVAILABLE');
      case 'already_started':
        return sopToolFailure('SOP_TOOL_ALREADY_STARTED');
      case 'target_busy':
        return sopToolFailure('SOP_TOOL_TARGET_BUSY');
      case 'replay':
        return { ok: true, replay: started.output };
      case 'started':
        return { ok: true, ledgerId: started.id };
    }
  }

  /** 호출 기록을 끝맺는다. 기록을 만들지 않은 호출이면 아무것도 하지 않는다. */
  private async finishRecord(
    ledgerId: string | null,
    state: Exclude<SopToolCallState, 'started'>,
    detail: Parameters<SopToolLedger['finish']>[2] = {},
  ): Promise<void> {
    if (ledgerId === null) return;
    await this.ledger.finish(ledgerId, state, detail);
  }

  /**
   * 실행 층에 넘기기 전에 신호가 끊겼으면 호출 기록을 `not_executed` 로 끝맺고 던진다.
   * 이 때의 중단은 보내지 않은 것이 확실하다.
   */
  private async stopIfAborted(
    call: SopToolCall,
    run: ToolRun,
    ledgerId: string | null,
  ): Promise<void> {
    if (!call.signal.aborted) return;
    await this.finishRecord(
      ledgerId,
      'not_executed',
      isDeadlineSignal(call.signal) ? { errorCode: 'SOP_TOOL_TIMEOUT' } : {},
    );
    run.checkSignal();
  }

  /**
   * Cafe24 클레임 상태 확인(`CLE-SOP-TOOL-SERVICE` 「클레임 상태 확인」). 주 호출과 같은 연결 · 신호로 주문 품목
   * 목록을 읽고 `calls` 에 목적 값 `state_check` 로 남긴다. 읽기 호출이라 429 에는 실행 층이 다시 보낸다.
   *
   * 대상 품목이 이미 접수됐거나 확인이 실패하면 주 호출을 보내지 않는다. 그래서 호출 기록을 `not_executed` 로
   * 끝맺고 그 실패를 돌려준다. 실패는 읽기 호출 분류표대로 분류한다. 주 호출을 보내도 되면 null 이다.
   *
   * @throws 신호가 시한이 아닌 이유로 끊기면 그 중단 이유. 호출 기록은 `not_executed` 로 끝맺은 뒤 던진다.
   */
  private async checkClaimState(
    run: ToolRun,
    bound: BoundCall,
    main: OperationOpTarget,
    ledgerId: string | null,
  ): Promise<SopToolFailure | null> {
    await this.stopIfAborted(bound.call, run, ledgerId);
    let sent: SentCall;
    try {
      sent = await this.send(run, bound, {
        purpose: 'state_check',
        operation: CLAIM_STATE_CHECK_OPERATION,
        scopeOperation: CLAIM_STATE_CHECK_OPERATION,
        target: {
          service: 'cafe24',
          operationId: CLAIM_STATE_CHECK_OPERATION,
          params: claimStateCheckParams(main.params),
        },
        ctx: opContextOf(bound.call),
        write: false,
      });
    } catch (err) {
      // 실행 층이 던지는 것은 시한이 아닌 중단뿐이다. 주 호출은 아직 보내지 않았다.
      await this.finishRecord(ledgerId, 'not_executed');
      throw err;
    }
    const failure = this.claimStateFailure(bound.tool.id, sent, main);
    if (failure !== null) {
      await this.finishRecord(ledgerId, 'not_executed', {
        errorCode: failure.code,
      });
    }
    return failure;
  }

  /** 상태 확인의 답을 주 호출을 막는 실패로 바꾼다. 보내도 되면 null 이다. */
  private claimStateFailure(
    contractId: string,
    sent: SentCall,
    main: OperationOpTarget,
  ): SopToolFailure | null {
    if (sent.kind === 'failed') return sent.failure;
    // dry-run 에서는 상태 확인을 하지 않고, 읽기 호출은 모의 응답으로 대신하지 않는다. 닿으면 판정할 수 없다.
    if (sent.kind === 'mocked') {
      return this.claimStateUnreadable(contractId, 'mocked');
    }
    const verdict = judgeClaimState(
      operationResponseRoot(sent.body),
      claimTargetItemCodes(main.params),
    );
    switch (verdict) {
      case 'clear':
        return null;
      case 'already_applied':
        return sopToolFailure('SOP_TOOL_ALREADY_APPLIED');
      case 'malformed':
        return this.claimStateUnreadable(contractId, 'items_missing');
    }
  }

  /**
   * 주 호출과 6단계. 실행 층이 던지는 것은 시한이 아닌 중단뿐이다. 주 호출을 넘긴 뒤라 호출 기록은 `started` 로
   * 둔 채 다시 던진다(`CLE-SOP-TOOL-CALL` 「보낸 뒤」). 자식 실행은 끊겨도 결과로 돌아온다.
   */
  private async callMain(
    run: ToolRun,
    bound: BoundCall,
    resolved: ResolvedBinding,
    target: MainTarget,
    ledgerId: string | null,
  ): Promise<SopToolResult> {
    const { call, lookup, tool, write } = bound;
    await this.stopIfAborted(call, run, ledgerId);
    let sent: SentCall;
    if (target.service === 'workflow') {
      sent = await this.callWorkflow(run, bound, resolved.operation, target);
    } else {
      const ctx = opContextOf(call);
      // 사전 조회는 주 호출이 아니라서 쓰기 주 호출의 값을 더하지 않는다.
      const mainWrite = lookup === null && (write || resolved.operationWrite);
      sent = await this.send(run, bound, {
        purpose: 'main',
        operation: resolved.operation,
        scopeOperation: resolved.scopeOperation,
        target,
        ctx: mainWrite ? { ...ctx, ...resolved.mainWriteContext } : ctx,
        write,
      });
    }
    switch (sent.kind) {
      case 'mocked':
        return run.succeed(mockToolOutput(tool), false);
      case 'failed':
        return run.fail(sent.failure);
      case 'response': {
        const step6 = this.mapResponse(run, bound, resolved, sent);
        if (!step6.ok) return run.fail(step6);
        return run.succeed(step6.output, false, step6.droppedRows);
      }
    }
  }

  /**
   * 고른 워크플로우를 자식 실행으로 부르고 `calls` 에 남긴다. dry-run 이면 자식을 만들지 않는다.
   *
   * 신호가 끊겨도 던지지 않는다. 자식이 어떻게 끝났는지 알고 있으므로 쓰기의 호출 기록을 `unknown` 으로 끝맺을 수 있다.
   */
  private async callWorkflow(
    run: ToolRun,
    { call, tool, binding, write }: BoundCall,
    operation: string,
    { workflowId, input }: WorkflowTarget,
  ): Promise<SentCall> {
    const record = {
      purpose: 'main' as const,
      contractId: tool.id,
      service: binding.service,
      operation,
    };
    if (call.dryRun) {
      run.calls.push({ ...record, outcome: 'mocked', durationMs: 0 });
      return { kind: 'mocked' };
    }
    const sentAt = Date.now();
    // 부르는 함수가 없으면 1단계가 이미 던졌다.
    const result = await run.workflowRunner!.run({
      workspaceId: call.workspaceId,
      workflowId,
      input,
      parentExecutionId: call.executionId,
      callerNodeExecutionId: call.nodeExecutionId,
      recursionDepth: childDepthOf(call),
      signal: call.signal,
    });
    const durationMs = Date.now() - sentAt;
    if (result.kind === 'not_started') {
      const code = NOT_STARTED_CODES[result.reason];
      run.calls.push({ ...record, outcome: 'failed', code, durationMs });
      return { kind: 'failed', failure: sopToolFailure(code) };
    }
    const childExecutionId = result.executionId;
    if (!result.completed) {
      run.calls.push({
        ...record,
        outcome: 'failed',
        code: childFailureCode(result),
        childExecutionId,
        durationMs,
      });
      return {
        kind: 'failed',
        failure: classifyChildExecution(result, {
          write,
          ownerPath: binding.owner?.path !== undefined,
        }),
      };
    }
    const answered: SopToolCallRecord = {
      ...record,
      outcome: 'response',
      childExecutionId,
      durationMs,
    };
    run.calls.push(answered);
    return { kind: 'response', body: result.output, record: answered };
  }

  /**
   * 실행 층 호출 하나를 보내고 `calls` 에 남긴다.
   *
   * @throws 신호가 시한이 아닌 이유로 끊기면 그 중단 이유. 이때는 `calls` 에 남기지 않는다.
   */
  private async send(
    run: ToolRun,
    bound: BoundCall,
    plan: OpSend,
  ): Promise<SentCall> {
    let acquireFailed = false;
    const acquire = async (): Promise<Integration | OpFailure> => {
      const outcome = await this.acquire(bound, plan.scopeOperation);
      if (isOpFailure(outcome)) acquireFailed = true;
      return outcome;
    };
    const sentAt = Date.now();
    const answer = await this.ops.run(plan.target, plan.ctx, acquire);
    const durationMs = Date.now() - sentAt;
    const record = {
      purpose: plan.purpose,
      contractId: bound.tool.id,
      service: bound.binding.service,
      operation: plan.operation,
    };
    switch (answer.kind) {
      case 'mocked':
        run.calls.push({ ...record, outcome: 'mocked', durationMs });
        return { kind: 'mocked' };
      case 'failed':
        run.calls.push({
          ...record,
          outcome: 'failed',
          ...(answer.status !== undefined ? { status: answer.status } : {}),
          code: answer.code,
          durationMs,
        });
        return {
          kind: 'failed',
          failure: classifyOpFailure(answer, {
            write: plan.write,
            acquireFailed,
            ownerPath: bound.binding.owner?.path !== undefined,
          }),
        };
      case 'response': {
        const answered: SopToolCallRecord = {
          ...record,
          outcome: 'response',
          ...(answer.status !== undefined ? { status: answer.status } : {}),
          durationMs,
        };
        run.calls.push(answered);
        return { kind: 'response', body: answer.body, record: answered };
      }
    }
  }

  /**
   * 연결 얻기(`CLE-SOP-TOOL-STEPS` 「연결 얻기」). 통합 노드와 같은 조회 · 사용 판정 · 상태 확인을 거치고
   * 던지지 않는다. 중단 예외만 다시 던져 실행 층이 시한과 취소를 가르게 한다.
   *
   * Cafe24 연결은 실행 층 `scopeStatus` 가 `missing` 이면 보내지 않는다(`CLE-SOP-TOOL-SERVICE` 「권한 범위 확인」).
   * 실행 층의 `send` · `run` 은 권한 범위를 보지 않고, 범위가 모자란 403 은 통합 상태를 바꾼다. 목록이 없는 연결
   * (`unknown`)은 보낸다. MakeShop 연결은 보지 않는다(`scopeOperation` 이 null 이다).
   */
  private async acquire(
    { call, binding, connection }: BoundCall,
    scopeOperation: string | null,
  ): Promise<Integration | OpFailure> {
    // 연결이 없는 호출은 1단계가 끝냈고 워크플로우 바인딩은 실행 층에 오지 않는다. 닿으면 보내지 않는다.
    if (connection === null) {
      return acquireFailure('INTEGRATION_NOT_CONNECTED', 'no connection');
    }
    try {
      const integration = await this.integrations.getForExecution(
        connection.integrationId,
        call.workspaceId,
        { nodeId: call.nodeId, fromExpression: connection.fromExpression },
      );
      const unusable = checkIntegrationUsable(integration, binding.service);
      if (unusable) return acquireFailure(unusable.code, unusable.message);
      if (
        scopeOperation !== null &&
        this.ops.scopeStatus(integration, 'cafe24', scopeOperation) ===
          'missing'
      ) {
        return acquireFailure(
          ACQUIRE_SCOPE_MISSING,
          `connection lacks the scope for cafe24 operation "${scopeOperation}"`,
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

  /**
   * 6단계 2: `owner.path` 대조는 출력 매핑보다 먼저다. 단건은 응답 본문이, 목록은 행 항목이 뿌리다.
   * 쓰기 계약의 `owner.path` 는 2단계가 막았으므로 여기 닿는 것은 읽기 응답뿐이다.
   */
  private mapResponse(
    run: ToolRun,
    { tool, binding, principal }: BoundCall,
    resolved: ResolvedBinding,
    answer: { body: unknown; record: SopToolCallRecord },
  ): Step<Pick<MappedOutput, 'output' | 'droppedRows'>> {
    const read = resolved.readBody(answer.body);
    if (read.droppedContent) {
      answer.record.droppedContent = read.droppedContent;
    }
    if (!read.ok) {
      return this.outputMismatch(tool.id, '(body)', read.reason ?? 'not_json');
    }
    const { body } = read;
    const ownerPath = binding.owner?.path;
    const userId = principal?.userId ?? null;
    const filterRows = ownerPath !== undefined && binding.rows !== undefined;
    let mapped: ToolOutputMapping;
    try {
      if (ownerPath !== undefined && !filterRows) {
        const matched = ownerMatchesAt(body, ownerPath, userId);
        run.owner.result = matched ? 'matched' : 'mismatched';
        // 남의 대상은 없는 대상과 같은 결과다. 응답은 버리고 출력을 만들지 않는다.
        if (!matched) return sopToolFailure('SOP_TOOL_NOT_FOUND');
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
      return this.bindingFailure(tool.id, err);
    }
    if (!mapped.ok) {
      return this.outputMismatch(tool.id, mapped.field, mapped.reason);
    }
    if (filterRows) {
      run.owner.result = ownerResultForRows(
        mapped.droppedRows,
        (mapped.output.rows as unknown[]).length,
      );
    }
    return mapped;
  }

  /** 바인딩 결함 예외를 실패로 바꾼다. 다른 예외는 다시 던진다. */
  private bindingFailure(contractId: string, err: unknown): SopToolFailure {
    if (!(err instanceof SopBindingInvalidError)) throw err;
    return this.bindingInvalid(contractId, err.message);
  }

  private bindingInvalid(contractId: string, reason: string): SopToolFailure {
    this.logger.warn(
      `sop tool binding invalid: contract=${contractId} reason=${reason}`,
    );
    return sopToolFailure('SOP_TOOL_BINDING_INVALID');
  }

  private inputRejected(
    contractId: string,
    field: string,
    reason: string,
  ): SopToolFailure {
    this.logger.warn(
      `sop tool input rejected: contract=${contractId} field=${field} reason=${reason}`,
    );
    return sopToolFailure('SOP_TOOL_INVALID_INPUT');
  }

  private outputMismatch(
    contractId: string,
    field: string,
    reason: string,
  ): SopToolFailure {
    this.logger.warn(
      `sop tool output mismatch: contract=${contractId} field=${field} reason=${reason}`,
    );
    return sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH');
  }

  private claimStateUnreadable(
    contractId: string,
    reason: string,
  ): SopToolFailure {
    this.logger.warn(
      `sop tool claim state unreadable: contract=${contractId} reason=${reason}`,
    );
    return sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH');
  }
}

/** 출력 규격에 맞은 응답. */
type MappedOutput = Extract<ToolOutputMapping, { ok: true }>;

/** 읽기 계약의 응답에서 읽은 인자의 이름. 표시는 턴 처리가 붙이고, 출처가 `api` 가 아니면 표시가 있어도 세지 않는다. */
function responseInputNames(args: SopToolCall['args']): ReadonlySet<string> {
  return new Set(
    Object.keys(args).filter(
      (name) =>
        args[name].source === 'api' && args[name].readFromResponse === true,
    ),
  );
}

/** 실행 층에 넘길 실행 문맥. 쓰기 주 호출은 바인딩 어댑터의 `mainWriteContext` 를 더한다. */
function opContextOf(call: SopToolCall): OpContext {
  return {
    nodeExecutionId: call.nodeExecutionId,
    workflowId: call.workflowId,
    nodeId: call.nodeId,
    dryRun: call.dryRun ? 'writes' : 'off',
    signal: call.signal,
  };
}

/** 바인딩 `owner` 의 확인 방법(「확인 방법」 표). */
function ownerMethodOf(
  owner: BindingOwner | undefined,
): SopToolOwner['method'] {
  if (owner?.check !== undefined) return 'check';
  if (owner?.path !== undefined) return 'path';
  return null;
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
