/**
 * 시나리오에 적은 도구 값을 돌려주는 도구 포트. 도구 실행기 · 통합 · 안내 문서 검색 · 지식 저장소 검색을 부르지 않는다.
 * 근거: NERV `CLE-SOP-SCENARIO` 「도구 값」.
 *
 * 값을 돌려주기 전에 실행기와 같은 차례로 계약 · 고객 · 역할 · 입력을 보고 같은 코드로 거절한다. 차례가 같은지는
 * `sop-scenario-tools-parity.spec.ts` 가 실제 실행기와 맞대어 지킨다. 바인딩 매핑 · 연결 · 회원 ID 출처 · 사전 조회 ·
 * 대상 잠금 · 재생은 하지 않는다.
 */
import { searchesKnowledgeBase } from '../book';
import type {
  CompiledProcedureBook,
  ProcedureBookGuide,
  ProcedureBookTool,
} from '../book';
import type {
  SopToolCall,
  SopToolEffect,
  SopToolErrorClass,
  SopToolPort,
  SopToolResult,
} from '../runner/sop-runner.ports';
import type { SopPrincipal } from '../runner/sop-runner.types';
import {
  checkToolInput,
  isListContract,
  matchesKind,
  referenceFieldNames,
} from '../tool/field-spec';
import { canSeeGuide, readGuideSearchInput } from '../tool/sop-guide-search';
import { sopToolFailure, type SopToolCode } from '../tool/sop-tool-codes';
import { effectivePrincipal, principalRoles } from '../tool/sop-tool-owner';
import { bindingUsesPrincipal } from '../tool/value-expression';
import type {
  SopScenarioDefinition,
  SopScenarioToolValue,
} from './sop-scenario-definition';

/** 도구 값이 계약과 맞지 않는 까닭. `value_kind` 는 계약에 맞지 않는 종류의 값을 적은 것이다. */
export type SopScenarioToolValueProblem =
  'missing' | 'kind' | 'value_kind' | 'guide_not_found';

/**
 * 도구 값이 없거나 계약과 맞지 않아 시나리오를 그 턴에서 끝낸다. runner 는 도구 포트가 던진 에러를 잡지 않으므로 턴 밖까지
 * 그대로 나간다.
 */
export class SopScenarioStopError extends Error {
  constructor(
    readonly reason: 'tool_value_missing' | 'tool_value_invalid',
    readonly contractId: string,
    /** 맞지 않는 출력 필드(`상태`, `rows[1].번호`)나 안내 문서 ID */
    readonly field: string | null = null,
    readonly problem: SopScenarioToolValueProblem | null = null,
  ) {
    super(`${reason}: ${contractId}`);
    this.name = 'SopScenarioStopError';
  }
}

/** 도구 호출 하나의 기록. 결과 화면에만 쓰고 모델에 넘기지 않는다. */
export interface SopScenarioToolCallRecord {
  contractId: string;
  effect: SopToolEffect;
  args: Record<string, unknown>;
  /** 쓴 도구 값의 자리(0부터). 실행기 판정에 걸려 값을 쓰지 않았거나 값이 없으면 null */
  valueIndex: number | null;
  result: 'succeeded' | 'failed' | 'stopped';
  output?: Record<string, unknown>;
  errorClass?: SopToolErrorClass;
  code?: string;
  /** 고객이 볼 수 없어 뺀 안내 문서와 그 문서가 요구하는 역할 */
  hiddenGuides?: { guideId: string; roles: string[] }[];
}

/** 실패 값의 분류마다 돌려줄 실행기 코드 */
const FAILURE_CODES = {
  not_found: 'SOP_TOOL_NOT_FOUND',
  invalid_input: 'SOP_TOOL_INVALID_INPUT',
  rejected: 'SOP_TOOL_REJECTED',
  auth: 'SOP_TOOL_AUTH_FAILED',
  unavailable: 'SOP_TOOL_UNAVAILABLE',
  unknown_outcome: 'SOP_TOOL_UNKNOWN_OUTCOME',
  output_mismatch: 'SOP_TOOL_OUTPUT_MISMATCH',
} as const satisfies Record<SopToolErrorClass, SopToolCode>;

type Fields = Record<string, unknown>;

/** 시나리오 하나에 하나를 만든다. 계약마다 몇 번째 호출인지 세므로 시나리오끼리 나눠 쓰지 않는다. */
export class SopScenarioTools implements SopToolPort {
  private readonly used = new Map<string, number>();
  private records: SopScenarioToolCallRecord[] = [];

  constructor(
    private readonly book: Pick<
      CompiledProcedureBook,
      'tools' | 'guides' | 'ontology'
    >,
    private readonly values: SopScenarioDefinition['tools'],
  ) {}

  /** 아직 가져가지 않은 호출 기록 */
  get calls(): readonly SopScenarioToolCallRecord[] {
    return this.records;
  }

  /** 쌓인 호출 기록을 돌려주고 비운다. 턴이 끝날 때마다 부른다. */
  takeCalls(): SopScenarioToolCallRecord[] {
    const taken = this.records;
    this.records = [];
    return taken;
  }

  principalRoles(principal: SopPrincipal | null): readonly string[] {
    return principalRoles(effectivePrincipal(principal));
  }

  // 던지는 에러가 거절된 Promise 로 나가야 해서 async 로 둔다.
  // eslint-disable-next-line @typescript-eslint/require-await
  async call(call: SopToolCall): Promise<SopToolResult> {
    const run = new ScenarioToolRun(call);
    this.records.push(run.record);

    const tool = this.book.tools.find((t) => t.id === call.contractId);
    if (!tool) return run.refuse('SOP_TOOL_CONTRACT_NOT_FOUND');
    const refused =
      tool.returns === 'guides'
        ? checkGuideCall(call)
        : this.checkCall(run, call, tool);
    if (refused !== null) return run.refuse(refused);

    const value = this.nextValue(run, tool.id);
    if (value.kind === 'failure') {
      return run.refuse(FAILURE_CODES[value.errorClass]);
    }
    if (searchesKnowledgeBase(tool)) {
      return run.succeed(documentOutput(run, value));
    }
    return run.succeed(
      tool.returns === 'guides'
        ? this.guideOutput(run, call, value)
        : dataOutput(run, tool, value),
    );
  }

  /** 실행기의 1 ~ 3단계 가운데 시나리오에 남는 판정. 차례도 실행기와 같다. */
  private checkCall(
    run: ScenarioToolRun,
    call: SopToolCall,
    tool: ProcedureBookTool,
  ): SopToolCode | null {
    run.setEffect(tool.type);
    if (tool.type !== 'read' && !call.actionKey) return 'SOP_TOOL_CALL_INVALID';

    const principal = effectivePrincipal(call.principal);
    run.owner.required = tool.access === 'owner';
    const needsPrincipal =
      tool.access === 'owner' ||
      (tool.binding !== undefined && bindingUsesPrincipal(tool.binding));
    if (needsPrincipal && principal === null) {
      run.owner.result = 'no_principal';
      return 'SOP_TOOL_NOT_FOUND';
    }
    const roles = principalRoles(principal);
    if (
      tool.requiredRoles.length > 0 &&
      !tool.requiredRoles.some((role) => roles.includes(role))
    ) {
      return 'SOP_TOOL_ROLE_DENIED';
    }
    const checked = checkToolInput(
      tool,
      call.args,
      referenceFieldNames(this.book.ontology),
    );
    return checked.ok ? null : 'SOP_TOOL_INVALID_INPUT';
  }

  /** 이 계약의 다음 도구 값. 모자라면 마지막 값을 되풀이한다. */
  private nextValue(
    run: ScenarioToolRun,
    contractId: string,
  ): SopScenarioToolValue {
    const list = Object.hasOwn(this.values, contractId)
      ? this.values[contractId]
      : [];
    if (list.length === 0) throw run.stop('tool_value_missing');
    const count = this.used.get(contractId) ?? 0;
    this.used.set(contractId, count + 1);
    const index = Math.min(count, list.length - 1);
    run.record.valueIndex = index;
    return list[index];
  }

  /**
   * 적은 차례대로 고객이 볼 수 있는 문서를 모두 돌려준다. 유사도 순서와 `topK` 는 재현하지 않는다. 같은 문서를 여러 번 적어도
   * 한 번만 돌려주므로 결과가 절차집의 안내 문서 수를 넘지 않는다.
   */
  private guideOutput(
    run: ScenarioToolRun,
    call: SopToolCall,
    value: SopScenarioToolValue,
  ): Fields {
    if (value.kind !== 'guides') {
      throw run.stop('tool_value_invalid', null, 'value_kind');
    }
    const roles = principalRoles(effectivePrincipal(call.principal));
    const visible: ProcedureBookGuide[] = [];
    const hidden: NonNullable<SopScenarioToolCallRecord['hiddenGuides']> = [];
    for (const guideId of new Set(value.guideIds)) {
      const guide = this.book.guides.find((g) => g.id === guideId);
      if (!guide) {
        throw run.stop('tool_value_invalid', guideId, 'guide_not_found');
      }
      if (canSeeGuide(guide, roles)) visible.push(guide);
      else hidden.push({ guideId, roles: [...guide.acl.roles] });
    }
    if (hidden.length > 0) run.record.hiddenGuides = hidden;
    return searchOutput(
      run,
      visible.map(({ id, title, body }) => ({ docId: id, title, body })),
    );
  }
}

/** 적은 차례대로 문서를 모두 돌려준다. 저장소의 문서에는 역할이 없어 거르지 않는다. 문서 ID 는 적은 자리로 만든다. */
function documentOutput(
  run: ScenarioToolRun,
  value: SopScenarioToolValue,
): Fields {
  if (value.kind !== 'documents') {
    throw run.stop('tool_value_invalid', null, 'value_kind');
  }
  return searchOutput(
    run,
    value.documents.map(({ title, body }, index) => ({
      docId: `document-${index + 1}`,
      title,
      body,
    })),
  );
}

/** 검색 계약의 출력. 본문은 길고 적은 곳에서 볼 수 있어 기록에는 어느 문서를 돌려줬는지만 남긴다. */
function searchOutput(
  run: ScenarioToolRun,
  documents: { docId: string; title: string; body: string }[],
): Fields {
  run.record.output = {
    rows: documents.map(({ docId, title }) => ({ docId, title })),
  };
  // 유사도를 계산하지 않는다. 화면에도 보이지 않는다.
  return { rows: documents.map((document) => ({ ...document, score: 0 })) };
}

/** 안내 문서 계약은 검색 입력만 본다. 실행기도 고객 필요 여부와 `requiredRoles` 를 보지 않는다. */
function checkGuideCall(call: SopToolCall): SopToolCode | null {
  return readGuideSearchInput(call.args) === null
    ? 'SOP_TOOL_INVALID_INPUT'
    : null;
}

/** 단건 · 목록 계약의 출력. 규격의 필드만 옮기고 규격에 없는 필드는 실행기의 매핑처럼 버린다. */
function dataOutput(
  run: ScenarioToolRun,
  tool: ProcedureBookTool,
  value: SopScenarioToolValue,
): Fields {
  if (value.kind !== (isListContract(tool) ? 'rows' : 'output')) {
    throw run.stop('tool_value_invalid', null, 'value_kind');
  }
  if (value.kind === 'output') {
    return pickFields(run, tool.output, value.output, '');
  }
  if (value.kind !== 'rows') return {};
  const output = pickFields(run, tool.output, value.output ?? {}, '');
  const rows = value.rows.map((row, index) =>
    pickFields(run, tool.rows ?? {}, row, `rows[${index}].`),
  );
  return { ...output, rows };
}

function pickFields(
  run: ScenarioToolRun,
  specs: ProcedureBookTool['output'],
  fields: Fields,
  prefix: string,
): Fields {
  const out: Fields = {};
  for (const [name, spec] of Object.entries(specs)) {
    const value = Object.hasOwn(fields, name) ? fields[name] : undefined;
    if (value === undefined || value === null) {
      if (spec.optional) continue;
      throw run.stop('tool_value_invalid', prefix + name, 'missing');
    }
    if (!matchesKind(spec, value)) {
      throw run.stop('tool_value_invalid', prefix + name, 'kind');
    }
    out[name] = value;
  }
  return out;
}

/** 호출 하나의 공통 결과와 기록 */
class ScenarioToolRun {
  readonly owner: SopToolResult['owner'] = {
    required: false,
    method: null,
    result: null,
  };
  readonly record: SopScenarioToolCallRecord;

  constructor(call: SopToolCall) {
    this.record = {
      contractId: call.contractId,
      effect: 'read',
      args: Object.fromEntries(
        Object.entries(call.args).map(([name, arg]) => [name, arg.value]),
      ),
      valueIndex: null,
      result: 'stopped',
    };
  }

  setEffect(effect: SopToolEffect): void {
    this.record.effect = effect;
  }

  succeed(output: Fields): SopToolResult {
    this.record.result = 'succeeded';
    this.record.output ??= output;
    return {
      ok: true,
      output,
      replayed: false,
      droppedRows: 0,
      ...this.common(),
    };
  }

  refuse(code: SopToolCode): SopToolResult {
    const failure = sopToolFailure(code);
    this.record.result = 'failed';
    this.record.errorClass = failure.errorClass;
    this.record.code = failure.code;
    return { ...failure, ...this.common() };
  }

  stop(
    reason: SopScenarioStopError['reason'],
    field: string | null = null,
    problem: SopScenarioToolValueProblem | null = null,
  ): SopScenarioStopError {
    return new SopScenarioStopError(
      reason,
      this.record.contractId,
      field,
      problem,
    );
  }

  private common() {
    return {
      effect: this.record.effect,
      owner: this.owner,
      dryRun: false,
      durationMs: 0,
      calls: [],
    };
  }
}
