/**
 * SOP 골든셋 픽스처 도구. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「재생 규칙」.
 *
 * [SOP 도구 실행기](CLE-SOP-TOOL)의 입력 · 결과 형식을 그대로 따르고, 외부 API 대신 시나리오마다 새로 만든 픽스처 행을
 * 읽고 바꾼다. 검사 순서는 실행기와 같다(계약 찾기 → 쓰기의 action 키 → principal · 역할 → 입력 규격 → 호출).
 * 연산 처리기는 `sop-golden-tool-handlers.ts` 에 있다.
 *
 * - 처리기가 던진 실패는 그 코드로, 주입한 일시 실패는 `SOP_TOOL_UNAVAILABLE` 로 돌려준다(「변환 규칙」).
 * - 결과는 계약 출력 규격에 있는 필드만 담는다. 목록 계약은 실행기처럼 `rows` 에 담는다.
 * - 안내 문서 검색은 운영 승인 경로의 문서 글(`guideEmbeddingText`)을 agent-demo 의 결정적 가짜 임베딩으로 견준다.
 */
import type { CompiledProcedureBook } from '../book/procedure-book-compile';
import type { ProcedureBookTool } from '../book';
import { checkToolInput, referenceFieldNames } from '../tool/field-spec';
import { sopToolFailure } from '../tool/sop-tool-codes';
import { actionKeyString } from '../tool/sop-tool-keys';
import { effectivePrincipal } from '../tool/sop-tool-owner';
import type {
  SopPrincipal,
  SopToolCall,
  SopToolCallRecord,
  SopToolFailure,
  SopToolOwner,
  SopToolResult,
} from '../tool/sop-tool.types';
import type { SopToolPort } from '../runner/sop-runner.ports';
import {
  searchFixtureGuides,
  SopInjectedFailureQueue,
  type SopEvalInjectedFailure,
  type SopEvalToolCallLog,
} from './sop-eval-shared';
import {
  createSopGoldenToolHandlers,
  SopFixtureFailure,
  type SopGoldenToolHandler,
} from './sop-golden-tool-handlers';
import type { SopGoldenData } from './sop-golden-world';

/**
 * 시나리오 하나의 픽스처 도구. 행을 제자리에서 바꾸므로 시나리오마다 새로 만든다.
 *
 * @param bookOf 승인 버전 id → 절차집. 모르는 버전이면 `null`
 * @param roles 시나리오 principal 의 픽스처 역할(`principals.yaml`). 운영 실행기의 역할 표 자리를 대신한다
 */
export class SopGoldenTools implements SopToolPort {
  readonly log: SopEvalToolCallLog[] = [];
  private readonly failures = new SopInjectedFailureQueue();
  private readonly ledger = new Map<string, Record<string, unknown>>();
  private readonly handlers: ReadonlyMap<string, SopGoldenToolHandler>;

  constructor(
    data: SopGoldenData,
    private readonly bookOf: (
      versionId: string,
    ) => CompiledProcedureBook | null,
    private readonly roles: readonly string[],
  ) {
    this.handlers = createSopGoldenToolHandlers(data);
  }

  /** 대본 `failures` 를 넣는다. 같은 도구에 여러 번 넣으면 넣은 순서대로 쓴다. */
  inject(failure: SopEvalInjectedFailure): void {
    this.failures.inject(failure);
  }

  /**
   * principal 에 붙는 픽스처 역할(CLE-SOP-EVAL-GOLDEN 「픽스처 역할」). runner 의 절차 진입 확인과
   * 이 도구의 `requiredRoles` · 안내 문서 `acl.roles` 확인이 함께 쓴다. principal 이 없으면 역할도 없다.
   */
  principalRoles(principal: SopPrincipal | null): readonly string[] {
    return effectivePrincipal(principal) ? this.roles : [];
  }

  /** 처리기가 있는 계약 id. 테스트가 픽스처 절차집의 계약과 견준다. */
  implemented(): string[] {
    return [...this.handlers.keys()];
  }

  call(call: SopToolCall): Promise<SopToolResult> {
    return Promise.resolve(this.run(call));
  }

  private run(call: SopToolCall): SopToolResult {
    const owner: SopToolOwner = { required: false, method: null, result: null };
    const calls: SopToolCallRecord[] = [];
    let effect: SopToolResult['effect'] = 'read';
    const finish = (
      body:
        | { ok: true; output: Record<string, unknown>; replayed: boolean }
        | SopToolFailure,
      input: Record<string, unknown> = {},
    ): SopToolResult => {
      this.log.push({
        contractId: call.contractId,
        input,
        ok: body.ok,
        ...(body.ok ? {} : { code: body.code }),
      });
      const common = {
        effect,
        owner,
        dryRun: call.dryRun,
        durationMs: 0,
        calls,
      };
      return body.ok
        ? { ...body, droppedRows: 0, ...common }
        : { ...body, ...common };
    };

    const book = this.bookOf(call.bookVersionId);
    const tool = book?.tools.find((t) => t.id === call.contractId);
    if (!book || !tool)
      return finish(sopToolFailure('SOP_TOOL_CONTRACT_NOT_FOUND'));
    effect = tool.type;
    if (tool.type !== 'read' && !call.actionKey) {
      return finish(sopToolFailure('SOP_TOOL_CALL_INVALID'));
    }

    const principal = effectivePrincipal(call.principal);
    owner.required = tool.access === 'owner';
    owner.method =
      tool.binding?.owner?.check !== undefined
        ? 'check'
        : tool.binding?.owner?.path !== undefined
          ? 'path'
          : null;
    if (tool.access === 'owner' && principal === null) {
      owner.result = 'no_principal';
      return finish(sopToolFailure('SOP_TOOL_NOT_FOUND'));
    }
    if (tool.requiredRoles.length > 0) {
      const roles = this.principalRoles(principal);
      if (!tool.requiredRoles.some((role) => roles.includes(role))) {
        return finish(sopToolFailure('SOP_TOOL_ROLE_DENIED'));
      }
    }

    if (tool.returns === 'guides') {
      return finish(
        searchFixtureGuides(call.args, book, this.principalRoles(principal)),
      );
    }

    const checked = checkToolInput(
      tool,
      call.args,
      referenceFieldNames(book.ontology),
    );
    if (!checked.ok) return finish(sopToolFailure('SOP_TOOL_INVALID_INPUT'));
    const input = checked.input;

    const key = call.actionKey ? actionKeyString(call.actionKey) : null;
    if (key !== null && this.ledger.has(key)) {
      return finish(
        { ok: true, output: this.ledger.get(key)!, replayed: true },
        input,
      );
    }

    const record = (
      outcome: SopToolCallRecord['outcome'],
      code?: string,
    ): void => {
      calls.push({
        purpose: 'main',
        contractId: tool.id,
        service: tool.binding?.service ?? 'http',
        operation:
          tool.binding?.service === 'http'
            ? `${tool.binding.method} ${tool.binding.path}`
            : (tool.binding?.operation ?? tool.id),
        outcome,
        ...(code !== undefined ? { code } : {}),
        durationMs: 0,
      });
    };

    const injected = this.failures.next(tool.id);
    if (injected) {
      record('failed', injected.code);
      return finish(injected, input);
    }

    const handler = this.handlers.get(tool.id);
    if (!handler) {
      throw new Error(`픽스처 도구에 처리기가 없습니다: ${tool.id}`);
    }
    let raw: ReturnType<SopGoldenToolHandler>;
    try {
      raw = handler(input, principal);
    } catch (err) {
      if (!(err instanceof SopFixtureFailure)) throw err;
      if (err.code === 'SOP_TOOL_NOT_FOUND' && owner.required) {
        owner.result = 'mismatched';
      }
      const failure = sopToolFailure(err.code);
      record('failed', failure.code);
      return finish(failure, input);
    }
    // 목록은 행이 하나 이상일 때만 소유권이 맞았다고 본다(CLE-SOP-TOOL-OWNER 「목록의 소유권」).
    if (owner.required && !(Array.isArray(raw) && raw.length === 0)) {
      owner.result = 'matched';
    }
    record('response');
    const output = mapOutput(tool, raw);
    if (key !== null) this.ledger.set(key, output);
    return finish({ ok: true, output, replayed: false }, input);
  }
}

/**
 * 처리기 결과를 계약 출력 규격으로 옮긴다. 규격에 없는 필드는 버리고, 목록 계약은 `rows` 에 담는다. 규격의 필수 필드가
 * 없으면 픽스처 결함이라 던진다.
 */
function mapOutput(
  tool: ProcedureBookTool,
  raw: Record<string, unknown> | Record<string, unknown>[],
): Record<string, unknown> {
  if (tool.rows !== undefined) {
    if (!Array.isArray(raw)) {
      throw new Error(`픽스처 도구 ${tool.id} 는 목록을 돌려줘야 합니다`);
    }
    return { rows: raw.map((row) => pick(tool.id, tool.rows!, row)) };
  }
  if (Array.isArray(raw)) {
    throw new Error(`픽스처 도구 ${tool.id} 는 목록 계약이 아닙니다`);
  }
  return pick(tool.id, tool.output, raw);
}

function pick(
  toolId: string,
  specs: ProcedureBookTool['output'],
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, spec] of Object.entries(specs)) {
    const value = raw[field];
    if (value === undefined || value === null) {
      if (spec.optional) continue;
      throw new Error(`픽스처 도구 ${toolId} 결과에 ${field} 가 없습니다`);
    }
    out[field] = value;
  }
  return out;
}
