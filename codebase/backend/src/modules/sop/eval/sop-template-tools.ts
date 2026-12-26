/**
 * SOP 템플릿 시나리오의 픽스처 도구. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「재생 규칙」 · 「템플릿 픽스처는 Cafe24 응답
 * 모양이다」 · 「템플릿 픽스처 도구는 실행기 판정 차례를 복제한다」, `CLE-SOP-EVAL` 「실제 모델 평가」.
 *
 * 실행기 호출 형식 자리에서 Cafe24 클라이언트 대신 픽스처(`fixtures/template/cafe24.yaml`)의 Cafe24 응답을 돌려준다.
 * 템플릿 바인딩의 operation 으로 응답을 고르고 바인딩의 출력 매핑으로 도구 출력을 만든다. 실제 쇼핑몰은 부르지 않는다.
 *
 * 검사 순서와 판정은 실행기(`SopToolExecutor`)를 따르고 실행기와 같은 헬퍼를 그대로 쓴다. 헬퍼 동작은 바꾸지 않는다.
 *
 * - 실행기 단계 번호(`SopToolExecutor.execute`)로 적는다. 1단계 계약 찾기(안내 문서 검색 · 쓰기의 실행 키 · 바인딩
 *   종류), 2단계 principal · 회원 ID 출처 · 역할 → operation 메타데이터 → 사전 조회(`owner.check`), 3단계 입력 규격 ·
 *   operation 입력 풀기, 4 · 5단계 실행 키 재생 → 클레임 상태 확인 → 주 호출, 6단계 `owner.path` 대조와 출력 매핑.
 * - 회원 ID 출처는 연결 맵 대신 픽스처 쇼핑몰(`mallId`)과 견준다.
 * - 바인딩 충돌 검사 · 연결 얻기 · 호출 기록(ledger 테이블) · 대상 잠금 · 시한은 하지 않는다. 바인딩 충돌은 템플릿 승인
 *   검증 테스트가, 나머지는 실행기 테스트가 본다.
 * - 응답 실패(없는 주문 · 상품은 404, 맞지 않는 품목 · 수량은 400)는 실행 층 실패로 만들어 실행기의 분류
 *   (`classifyOpFailure`)를 거친다.
 * - 클레임 요청이 성공하면 그 품목에 클레임 번호를 적는다. 같은 품목을 다시 요청하면 상태 확인이 막는다.
 * - 대본 `failures` 는 주 호출 자리의 실패로 돌려준다(「변환 규칙」).
 * - 하네스는 dry-run 으로 부르지 않는다. 주 호출은 언제나 픽스처 응답이다.
 */
import type { CompiledProcedureBook } from '../book/procedure-book-compile';
import type {
  BindingOperationInfo,
  BindingOperationLookup,
} from '../book/procedure-book-binding-operations';
import type { ProcedureBookTool } from '../book';
import {
  isOpFailure,
  type OpFailure,
} from '../../../nodes/integration/_ops/integration-ops.types';
import { classifyOpFailure } from '../tool/classify';
import {
  checkToolInput,
  mapToolOutput,
  referenceFieldNames,
  type ToolOutputMapping,
} from '../tool/field-spec';
import {
  isOperationBinding,
  operationTarget,
  resolveOperationParams,
  type OperationBinding,
} from '../tool/operation-binding';
import {
  CLAIM_STATE_CHECK_OPERATION,
  claimStateCheckParams,
  claimTargetItemCodes,
  isCafe24ClaimCreate,
  judgeClaimState,
} from '../tool/sop-tool-claim-state';
import { sopToolFailure } from '../tool/sop-tool-codes';
import { actionKeyString } from '../tool/sop-tool-keys';
import {
  effectivePrincipal,
  ownerCheckArgs,
  ownerMatchesAt,
  ownerResultForRows,
  principalSourceMismatch,
  usesPrincipalSourceCheck,
  type OwnerCheckArgs,
} from '../tool/sop-tool-owner';
import type {
  SopCallPurpose,
  SopPrincipal,
  SopToolCall,
  SopToolCallRecord,
  SopToolFailure,
  SopToolOwner,
  SopToolResult,
} from '../tool/sop-tool.types';
import {
  bindingUsesPrincipal,
  SopBindingInvalidError,
} from '../tool/value-expression';
import type { SopToolPort } from '../runner/sop-runner.ports';
import {
  searchFixtureGuides,
  SopInjectedFailureQueue,
  type SopEvalInjectedFailure,
  type SopEvalToolCallLog,
} from './sop-eval-shared';
import type { SopTemplateData, SopTemplateOrder } from './sop-template-world';

/** 클레임 요청 operation → 응답 배열 키 */
const CLAIM_RESPONSE_KEYS: Readonly<Record<string, string>> = {
  cancellationrequests_create: 'cancellationrequests',
  returnrequests_create: 'returnrequests',
  exchangerequests_create_bulk: 'exchangerequests',
};

/** 클레임 번호 앞 글자. 픽스처 머리말의 반품 번호(`R20261201-0000001`)와 같은 꼴로 만든다 */
const CLAIM_NUMBER_PREFIXES: Readonly<Record<string, string>> = {
  cancellationrequests_create: 'C',
  returnrequests_create: 'R',
  exchangerequests_create_bulk: 'E',
};

/** 픽스처 응답. 실행 층 결과 가운데 하네스가 쓰는 두 꼴이다 */
type FixtureResponse =
  | { kind: 'response'; status: number; body: Record<string, unknown> }
  | OpFailure;

/** 사전 조회로 부른 조회 계약의 맥락. 주 계약과 같은 승인 버전과 출처 검사를 하지 않는 인자 이름이다 */
interface OwnerLookup {
  compiled: CompiledProcedureBook;
  trusted: Set<string>;
}

/** 단계 하나의 결과. 멈추면 그 결과가 호출의 결과다 */
type Step<T> = { ok: true; value: T } | { ok: false; result: SopToolResult };

function go<T>(value: T): Step<T> {
  return { ok: true, value };
}

function stop(result: SopToolResult): { ok: false; result: SopToolResult } {
  return { ok: false, result };
}

/** 호출 하나의 결과 공통 부분. 실행기의 `ToolRun` 자리다 */
class FixtureRun {
  readonly owner: SopToolOwner = {
    required: false,
    method: null,
    result: null,
  };
  readonly calls: SopToolCallRecord[] = [];
  effect: SopToolResult['effect'] = 'read';

  constructor(private readonly call: SopToolCall) {}

  fail(failure: SopToolFailure): SopToolResult {
    return { ...failure, ...this.common() };
  }

  succeed(
    output: Record<string, unknown>,
    replayed: boolean,
    droppedRows = 0,
  ): SopToolResult {
    return { ok: true, output, replayed, droppedRows, ...this.common() };
  }

  record(
    purpose: SopCallPurpose,
    contractId: string,
    operation: string,
    response: FixtureResponse,
  ): void {
    this.calls.push({
      purpose,
      contractId,
      service: 'cafe24',
      operation,
      outcome: response.kind === 'response' ? 'response' : 'failed',
      ...(response.status !== undefined ? { status: response.status } : {}),
      ...(response.kind === 'failed' ? { code: response.code } : {}),
      durationMs: 0,
    });
  }

  private common() {
    return {
      effect: this.effect,
      owner: this.owner,
      dryRun: this.call.dryRun,
      durationMs: 0,
      calls: this.calls,
    };
  }
}

/**
 * 시나리오 하나의 템플릿 픽스처 도구. 품목 행을 제자리에서 바꾸므로 시나리오마다 새로 만든다.
 *
 * @param bookOf 승인 버전 id → 절차집. 모르는 버전이면 `null`
 * @param roles 시나리오 principal 의 픽스처 역할(`principals.yaml`)
 * @param operations Cafe24 operation 메타데이터. 실행기와 같이 바인딩 입력을 operation 입력으로 풀 때 쓴다
 */
export class SopTemplateTools implements SopToolPort {
  readonly log: SopEvalToolCallLog[] = [];
  private readonly failures = new SopInjectedFailureQueue();
  private readonly ledger = new Map<string, Record<string, unknown>>();
  private claimSeq = 0;

  constructor(
    private readonly data: SopTemplateData,
    private readonly bookOf: (
      versionId: string,
    ) => CompiledProcedureBook | null,
    private readonly roles: readonly string[],
    private readonly operations: BindingOperationLookup,
  ) {}

  inject(failure: SopEvalInjectedFailure): void {
    this.failures.inject(failure);
  }

  /** principal 에 붙는 픽스처 역할(「픽스처 역할」). principal 이 없으면 역할도 없다. */
  principalRoles(principal: SopPrincipal | null): readonly string[] {
    return effectivePrincipal(principal) ? this.roles : [];
  }

  call(call: SopToolCall): Promise<SopToolResult> {
    const result = this.execute(call, new FixtureRun(call), null);
    this.log.push({
      contractId: call.contractId,
      input: Object.fromEntries(
        Object.entries(call.args).map(([name, arg]) => [name, arg.value]),
      ),
      ok: result.ok,
      ...(result.ok ? {} : { code: result.code }),
    });
    return Promise.resolve(result);
  }

  /**
   * 실행기 차례와 같은 이름의 단계로 나눈다(`SopToolExecutor.execute`). 판정 순서와 결과는 실행기 패리티 테스트
   * (`sop-template-tools-parity.spec.ts`)가 지킨다. `lookup` 이 있으면 사전 조회로 부른 조회 계약이다.
   */
  private execute(
    call: SopToolCall,
    run: FixtureRun,
    lookup: OwnerLookup | null,
  ): SopToolResult {
    // 1단계 계약 찾기
    const contract = this.findContract(call, run, lookup);
    if (!contract.ok) return contract.result;
    const { compiled, tool, binding, write, referenceFields } = contract.value;

    // 2단계 역할 · 소유권
    const principal = effectivePrincipal(call.principal);
    const refusedAccess = this.checkAccess(run, tool, binding, principal);
    if (refusedAccess) return refusedAccess;
    const described = this.describeOperation(run, binding);
    if (!described.ok) return described.result;
    if (binding.owner?.check !== undefined) {
      const refusedOwner = this.preLookup(
        call,
        run,
        { tool, compiled, check: binding.owner.check },
        binding.owner.params ?? {},
        lookup,
      );
      if (refusedOwner) return refusedOwner;
    }

    // 3단계 입력 매핑과 규격 검사
    const mapped = this.mapInput(run, tool, binding, described.value, {
      call,
      principal,
      referenceFields,
    });
    if (!mapped.ok) return mapped.result;
    const params = mapped.value;

    // 실행기와 같이 쓰기 계약의 dry-run 아닌 호출만 실행 키로 재생한다. 성공한 결과만 남긴다.
    const key =
      write && !call.dryRun && call.actionKey
        ? actionKeyString(call.actionKey)
        : null;
    const replayed = key !== null ? this.ledger.get(key) : undefined;
    if (replayed !== undefined) return run.succeed(replayed, true);

    // 4 · 5단계 클레임 상태 확인과 주 호출
    const refusedClaim = this.checkClaimState(call, run, tool, binding, {
      params,
      write,
    });
    if (refusedClaim) return refusedClaim;
    const main = this.callMain(run, tool, binding, { params, write });
    if (!main.ok) return main.result;

    // 6단계 `owner.path` 대조와 출력 매핑
    const output = this.mapOwnedOutput(
      run,
      tool,
      binding,
      main.value,
      principal,
    );
    if (!output.ok) return output.result;
    if (key !== null) this.ledger.set(key, output.output);
    return run.succeed(output.output, false, output.droppedRows);
  }

  /** 1단계. 계약을 찾고 안내 문서 · 쓰기의 실행 키 · 바인딩 종류를 본다 */
  private findContract(
    call: SopToolCall,
    run: FixtureRun,
    lookup: OwnerLookup | null,
  ): Step<{
    compiled: CompiledProcedureBook;
    tool: ProcedureBookTool;
    binding: OperationBinding;
    write: boolean;
    referenceFields: Set<string>;
  }> {
    const compiled = lookup?.compiled ?? this.bookOf(call.bookVersionId);
    const tool = compiled?.tools.find((t) => t.id === call.contractId);
    if (!compiled || !tool) {
      return stop(run.fail(sopToolFailure('SOP_TOOL_CONTRACT_NOT_FOUND')));
    }
    if (tool.returns === 'guides') {
      const found = searchFixtureGuides(
        tool,
        call.args,
        compiled,
        this.principalRoles(call.principal),
      );
      return stop(
        found.ok ? run.succeed(found.output, false) : run.fail(found),
      );
    }
    const referenceFields = referenceFieldNames(compiled.ontology);
    for (const name of lookup?.trusted ?? []) referenceFields.delete(name);
    run.effect = tool.type;
    const write = tool.type !== 'read';
    if (write && !call.actionKey) {
      return stop(run.fail(sopToolFailure('SOP_TOOL_CALL_INVALID')));
    }
    const binding = tool.binding;
    // 템플릿 픽스처는 Cafe24 operation 응답만 갖고 있다.
    if (!binding || !isOperationBinding(binding)) {
      return stop(run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID')));
    }
    return go({ compiled, tool, binding, write, referenceFields });
  }

  /** 2단계 앞부분. principal 유무 · 회원 ID 출처 · 역할을 본다. 거절이면 그 결과를 돌려준다 */
  private checkAccess(
    run: FixtureRun,
    tool: ProcedureBookTool,
    binding: OperationBinding,
    principal: SopPrincipal | null,
  ): SopToolResult | null {
    run.owner.required = tool.access === 'owner';
    run.owner.method =
      binding.owner?.check !== undefined
        ? 'check'
        : binding.owner?.path !== undefined
          ? 'path'
          : null;
    if (
      (tool.access === 'owner' || bindingUsesPrincipal(binding)) &&
      principal === null
    ) {
      run.owner.result = 'no_principal';
      return run.fail(sopToolFailure('SOP_TOOL_NOT_FOUND'));
    }
    if (
      principal !== null &&
      usesPrincipalSourceCheck(binding) &&
      principalSourceMismatch(principal.source, this.data.mallId) !== null
    ) {
      return run.fail(sopToolFailure('SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH'));
    }
    if (tool.requiredRoles.length > 0) {
      const roles = this.principalRoles(principal);
      if (!tool.requiredRoles.some((role) => roles.includes(role))) {
        return run.fail(sopToolFailure('SOP_TOOL_ROLE_DENIED'));
      }
    }
    return null;
  }

  /** 2단계 가운데. operation 메타데이터를 얻는다. 모르는 operation 이면 바인딩 결함이다 */
  private describeOperation(
    run: FixtureRun,
    binding: OperationBinding,
  ): Step<BindingOperationInfo> {
    const info = this.operations.describe(binding.service, binding.operation);
    return info === null
      ? stop(run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID')))
      : go(info);
  }

  /** 2단계 뒷부분. 사전 조회(`owner.check`). 조회 계약이 다시 사전 조회를 걸면 막는다 */
  private preLookup(
    call: SopToolCall,
    run: FixtureRun,
    contract: {
      tool: ProcedureBookTool;
      compiled: CompiledProcedureBook;
      check: string;
    },
    params: Parameters<typeof ownerCheckArgs>[0],
    lookup: OwnerLookup | null,
  ): SopToolResult | null {
    if (lookup !== null) {
      return run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID'));
    }
    return this.checkOwner(call, run, contract.tool, contract.compiled, {
      check: contract.check,
      params,
    });
  }

  /** 3단계. 입력 규격을 검사하고 바인딩 입력을 operation 입력으로 푼다 */
  private mapInput(
    run: FixtureRun,
    tool: ProcedureBookTool,
    binding: OperationBinding,
    info: BindingOperationInfo,
    ctx: {
      call: SopToolCall;
      principal: SopPrincipal | null;
      referenceFields: Set<string>;
    },
  ): Step<Record<string, unknown>> {
    const checked = checkToolInput(tool, ctx.call.args, ctx.referenceFields);
    if (!checked.ok) {
      return stop(run.fail(sopToolFailure('SOP_TOOL_INVALID_INPUT')));
    }
    const params = this.operationParams(binding, info, {
      inputFields: new Set(Object.keys(tool.input)),
      input: checked.input,
      principalUserId: ctx.principal?.userId ?? null,
    });
    return params === null
      ? stop(run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID')))
      : go(params);
  }

  /**
   * 4 · 5단계 클레임 상태 확인(`CLE-SOP-TOOL-SERVICE` 「클레임 상태 확인」). dry-run 은 보지 않는다. 막히면 그 결과를
   * 돌려준다.
   */
  private checkClaimState(
    call: SopToolCall,
    run: FixtureRun,
    tool: ProcedureBookTool,
    binding: OperationBinding,
    input: { params: Record<string, unknown>; write: boolean },
  ): SopToolResult | null {
    const { params, write } = input;
    if (
      call.dryRun ||
      !isCafe24ClaimCreate(operationTarget(binding, params, write))
    ) {
      return null;
    }
    const state = this.respond(
      CLAIM_STATE_CHECK_OPERATION,
      claimStateCheckParams(params),
    );
    run.record('state_check', tool.id, CLAIM_STATE_CHECK_OPERATION, state);
    if (state.kind === 'failed') {
      return run.fail(
        classifyOpFailure(state, { write: false, acquireFailed: false }),
      );
    }
    const verdict = judgeClaimState(state.body, claimTargetItemCodes(params));
    if (verdict === 'already_applied') {
      return run.fail(sopToolFailure('SOP_TOOL_ALREADY_APPLIED'));
    }
    if (verdict === 'malformed') {
      return run.fail(sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH'));
    }
    return null;
  }

  /** 4 · 5단계 주 호출. 대본 `failures` 가 있으면 그 실패를, 아니면 픽스처 응답을 돌려준다 */
  private callMain(
    run: FixtureRun,
    tool: ProcedureBookTool,
    binding: OperationBinding,
    input: { params: Record<string, unknown>; write: boolean },
  ): Step<unknown> {
    const injected = this.failures.next(tool.id);
    if (injected) {
      run.calls.push({
        purpose: 'main',
        contractId: tool.id,
        service: 'cafe24',
        operation: binding.operation,
        outcome: 'failed',
        code: injected.code,
        durationMs: 0,
      });
      return stop(run.fail(injected));
    }
    const response = this.respond(binding.operation, input.params);
    run.record('main', tool.id, binding.operation, response);
    if (response.kind === 'failed') {
      return stop(
        run.fail(
          classifyOpFailure(response, {
            write: input.write,
            acquireFailed: false,
          }),
        ),
      );
    }
    return go(response.body);
  }

  /** 바인딩 입력을 operation 입력으로 푼다. 승인 검사가 거르는 결함이면 `null` 이다 */
  private operationParams(
    binding: OperationBinding,
    info: BindingOperationInfo,
    ctx: Parameters<typeof resolveOperationParams>[2],
  ): Record<string, unknown> | null {
    try {
      return resolveOperationParams(binding, info, ctx);
    } catch (err) {
      if (err instanceof SopBindingInvalidError) return null;
      throw err;
    }
  }

  /** 사전 조회. 조회 계약을 같은 픽스처 경로로 불러 소유자를 확인한다(실행기 `checkOwner`) */
  private checkOwner(
    call: SopToolCall,
    run: FixtureRun,
    tool: ProcedureBookTool,
    compiled: CompiledProcedureBook,
    owner: { check: string; params: Parameters<typeof ownerCheckArgs>[0] },
  ): SopToolResult | null {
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
      return run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID'));
    }
    const lookupCall: SopToolCall = {
      ...call,
      contractId: owner.check,
      args: lookupArgs.args,
    };
    delete lookupCall.actionKey;
    delete lookupCall.targetKey;
    const lookupRun = new FixtureRun(lookupCall);
    const result = this.execute(lookupCall, lookupRun, {
      compiled,
      trusted: lookupArgs.trusted,
    });
    run.calls.push(
      ...lookupRun.calls.map((record) => ({
        ...record,
        purpose: 'owner_check' as const,
      })),
    );
    run.owner.result = result.owner.result;
    if (result.ok) {
      return result.owner.result === 'matched'
        ? null
        : run.fail(sopToolFailure('SOP_TOOL_NOT_FOUND'));
    }
    if (result.errorClass === 'not_found') {
      return run.fail(sopToolFailure('SOP_TOOL_NOT_FOUND'));
    }
    return run.fail({
      ok: false,
      errorClass: result.errorClass,
      code: result.code,
      message: result.message,
      ...(result.sourceCode !== undefined
        ? { sourceCode: result.sourceCode }
        : {}),
    });
  }

  /** 실행기 `mapOwnedOutput` 과 같다. 남의 대상은 없는 대상과 같은 결과다 */
  private mapOwnedOutput(
    run: FixtureRun,
    tool: ProcedureBookTool,
    binding: OperationBinding,
    body: unknown,
    principal: SopPrincipal | null,
  ):
    | { ok: true; output: Record<string, unknown>; droppedRows: number }
    | { ok: false; result: SopToolResult } {
    const ownerPath = binding.owner?.path;
    const userId = principal?.userId ?? null;
    const filterRows = ownerPath !== undefined && binding.rows !== undefined;
    let mapped: ToolOutputMapping;
    try {
      if (ownerPath !== undefined && !filterRows) {
        const matched = ownerMatchesAt(body, ownerPath, userId);
        run.owner.result = matched ? 'matched' : 'mismatched';
        if (!matched) {
          return {
            ok: false,
            result: run.fail(sopToolFailure('SOP_TOOL_NOT_FOUND')),
          };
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
      if (!(err instanceof SopBindingInvalidError)) throw err;
      return {
        ok: false,
        result: run.fail(sopToolFailure('SOP_TOOL_BINDING_INVALID')),
      };
    }
    if (!mapped.ok) {
      return {
        ok: false,
        result: run.fail(sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH')),
      };
    }
    if (filterRows) {
      run.owner.result = ownerResultForRows(
        mapped.droppedRows,
        (mapped.output.rows as unknown[]).length,
      );
    }
    return { ok: true, output: mapped.output, droppedRows: mapped.droppedRows };
  }

  /**
   * operation 하나의 픽스처 응답. 규칙은 픽스처 머리말이 정본이다. 실행기 패리티 테스트가 실행 층 자리에서 같은 응답을
   * 돌려주려고 직접 부르므로 공개한다.
   */
  respond(operation: string, params: Record<string, unknown>): FixtureResponse {
    switch (operation) {
      case 'order_list':
        return ok({ orders: this.listOrders(params) });
      case 'order_get':
        return this.withOrder(params, (o) => ({
          order: structuredClone(o.order),
        }));
      case 'order_items_list':
        return this.withOrder(params, (o) => ({
          items: structuredClone(o.items),
        }));
      case 'order_shipments_list':
        return this.withOrder(params, (o) => ({
          shipments: structuredClone(o.shipments),
        }));
      case 'product_get': {
        const product = this.data.products.find(
          (p) => String(p.product_no) === String(params.product_no),
        );
        return product
          ? ok({ product: structuredClone(product) })
          : failed(404, '상품을 찾을 수 없습니다');
      }
      default:
        if (Object.hasOwn(CLAIM_RESPONSE_KEYS, operation)) {
          return this.withOrder(params, (o) =>
            this.createClaim(operation, o, params),
          );
        }
        throw new Error(`템플릿 픽스처에 없는 operation 입니다: ${operation}`);
    }
  }

  /** 회원 ID 와 조회 기간(`order_date` 의 날짜)으로 거른 주문 행. 기간이 없으면 그쪽으로는 거르지 않는다 */
  private listOrders(
    params: Record<string, unknown>,
  ): Record<string, unknown>[] {
    const start =
      typeof params.start_date === 'string' ? params.start_date : null;
    const end = typeof params.end_date === 'string' ? params.end_date : null;
    return this.data.orders
      .filter((o) => o.order.member_id === params.member_id)
      .filter((o) => {
        const day = String(o.order.order_date).slice(0, 10);
        return (start === null || day >= start) && (end === null || day <= end);
      })
      .map((o) => structuredClone(o.order));
  }

  private withOrder(
    params: Record<string, unknown>,
    answer: (order: SopTemplateOrder) => Record<string, unknown> | OpFailure,
  ): FixtureResponse {
    const order = this.data.orders.find(
      (o) => o.order.order_id === String(params.order_id),
    );
    if (!order) return failed(404, '주문을 찾을 수 없습니다');
    const body = answer(order);
    return isOpFailure(body) ? body : ok(body);
  }

  /**
   * 클레임 요청 접수. 품목이 그 주문에 없거나 수량이 주문 수량보다 많으면 400 이다. 접수한 품목에는 클레임 번호를
   * 적어 같은 품목을 다시 요청하면 상태 확인이 막게 한다.
   */
  private createClaim(
    operation: string,
    order: SopTemplateOrder,
    params: Record<string, unknown>,
  ): Record<string, unknown> | OpFailure {
    const requested = Array.isArray(params.items) ? params.items : [];
    const targets: { item: Record<string, unknown>; quantity: number }[] = [];
    for (const entry of requested as Record<string, unknown>[]) {
      const item = order.items.find(
        (i) => i.order_item_code === entry.order_item_code,
      );
      const quantity = Number(entry.quantity);
      if (
        !item ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > Number(item.quantity)
      ) {
        return failed(400, '요청할 수 없는 품목 또는 수량입니다');
      }
      targets.push({ item, quantity });
    }
    if (targets.length === 0) return failed(400, '요청할 품목이 없습니다');
    this.claimSeq += 1;
    const claimNo = `${CLAIM_NUMBER_PREFIXES[operation]}${order.order.order_id.slice(0, 8)}-${String(this.claimSeq).padStart(7, '0')}`;
    for (const { item } of targets) item.claim_code = claimNo;
    return {
      [CLAIM_RESPONSE_KEYS[operation]]: [
        {
          order_id: order.order.order_id,
          items: targets.map(({ item, quantity }) => ({
            order_item_code: item.order_item_code,
            quantity,
          })),
          ...(operation === 'exchangerequests_create_bulk'
            ? { exchange_request_no: claimNo }
            : {}),
        },
      ],
    };
  }
}

function ok(body: Record<string, unknown>): FixtureResponse {
  return { kind: 'response', status: 200, body };
}

function failed(status: number, message: string): OpFailure {
  return {
    kind: 'failed',
    code: status === 404 ? 'CAFE24_NOT_FOUND' : 'CAFE24_BAD_REQUEST',
    message,
    requestSent: true,
    status,
  };
}
