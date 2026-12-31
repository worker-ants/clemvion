/**
 * runner 단위 테스트의 가짜 포트. LLM · 도구 · 절차집 · 임베딩 · 시계를 시나리오마다 정한다.
 * 실제 LLM · DB · 네트워크를 부르지 않는다.
 */
import type { CompiledProcedureBook } from '../../book';
import {
  SopLlmProviderError,
  type SopApprovalPort,
  type SopApprovalRecord,
  type SopBookPort,
  type SopBookVersion,
  type SopClassifyPurpose,
  type SopClassifyRequest,
  type SopClassifyResult,
  type SopComposeRequest,
  type SopComposeResult,
  type SopEmbeddingPort,
  type SopEmbedRequest,
  type SopExtractRequest,
  type SopExtractResult,
  type SopJudgeRequest,
  type SopJudgeResult,
  type SopLlmPort,
  type SopLlmResponse,
  type SopLlmScope,
  type SopRunnerPorts,
  type SopToolCall,
  type SopToolErrorClass,
  type SopToolPort,
  type SopToolResult,
  type SopTraceEvent,
  type SopTracePort,
} from '../sop-runner.ports';
import {
  createInitialSopRunnerState,
  readSopRunnerState,
  serializeSopRunnerState,
} from '../sop-runner-state';
import type {
  SopApprovalCloseReason,
  SopApprovalDecision,
  SopLlmErrorKind,
  SopPrincipal,
  SopRunnerState,
  SopTurnContext,
  SopTurnInput,
} from '../sop-runner.types';
import { runTurn, type SopTurnResult } from '../sop-run-turn';

type Handler<Req, Res> = (request: Req) => Res;

export interface FakeLlmCall {
  op: 'classify' | 'extract' | 'judge' | 'compose';
  purpose: string;
  request: unknown;
  scope: SopLlmScope;
}

/**
 * 가짜 LLM. 분류는 목적마다 처리기를 두고, 추출은 필드 이름마다 정규식으로 발화에서 값을 찾아 근거 구간과 함께 준다.
 * `failOn` 에 맞는 호출은 제공자 에러를 던진다.
 */
export class FakeLlm implements SopLlmPort {
  readonly calls: FakeLlmCall[] = [];
  classifyBy: Partial<
    Record<SopClassifyPurpose, Handler<SopClassifyRequest, SopClassifyResult>>
  > = {};
  /** 필드 이름 → 발화에서 값을 찾는 정규식 */
  extractPatterns: Record<string, RegExp> = {};
  /** 정규식 대신 쓰는 추출 처리기 */
  extractBy: Handler<SopExtractRequest, SopExtractResult> | null = null;
  judgeBy: Handler<SopJudgeRequest, SopJudgeResult> = () => ({
    verdict: 'true',
    reason: '',
  });
  composeBy: Handler<SopComposeRequest, SopComposeResult> = (request) => ({
    text: `[${request.purpose}]`,
  });
  failOn: {
    op: FakeLlmCall['op'];
    purpose?: string;
    kind: SopLlmErrorKind;
    retryAfterMs?: number;
  } | null = null;

  classify(
    request: SopClassifyRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopClassifyResult>> {
    return this.respond('classify', request.purpose, request, scope, () => {
      const handler = this.classifyBy[request.purpose];
      return handler ? handler(request) : { primary: null, others: [] };
    });
  }

  extract(
    request: SopExtractRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopExtractResult>> {
    return this.respond('extract', 'extract', request, scope, () => {
      if (this.extractBy) return this.extractBy(request);
      const values: SopExtractResult['values'] = {};
      for (const field of request.fields) {
        const pattern = this.extractPatterns[field.name];
        const match = pattern ? pattern.exec(request.utterance) : null;
        if (match) {
          values[field.name] = {
            value: match[1] ?? match[0],
            evidence: [match.index, match.index + match[0].length],
          };
        }
      }
      return { values };
    });
  }

  judge(
    request: SopJudgeRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopJudgeResult>> {
    return this.respond('judge', request.purpose, request, scope, () =>
      this.judgeBy(request),
    );
  }

  compose(
    request: SopComposeRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopComposeResult>> {
    return this.respond('compose', request.purpose, request, scope, () =>
      this.composeBy(request),
    );
  }

  /** 목적별 호출 */
  callsOf(op: FakeLlmCall['op'], purpose?: string): FakeLlmCall[] {
    return this.calls.filter(
      (call) =>
        call.op === op && (purpose === undefined || call.purpose === purpose),
    );
  }

  private respond<T>(
    op: FakeLlmCall['op'],
    purpose: string,
    request: unknown,
    scope: SopLlmScope,
    run: () => T,
  ): Promise<SopLlmResponse<T>> {
    this.calls.push({ op, purpose, request, scope });
    if (
      this.failOn &&
      this.failOn.op === op &&
      (this.failOn.purpose === undefined || this.failOn.purpose === purpose)
    ) {
      return Promise.reject(
        new SopLlmProviderError(
          this.failOn.kind,
          'provider said no: secret-detail',
          null,
          this.failOn.retryAfterMs ?? null,
        ),
      );
    }
    return Promise.resolve({
      result: run(),
      meta: { promptVersion: 'test', promptHash: 'hash', durationMs: 1 },
    });
  }
}

export type FakeToolHandler = (
  call: SopToolCall,
  attempt: number,
) => SopToolResult;

/** 가짜 도구 실행기. 계약 ID 마다 처리기를 두고 호출을 기록한다. */
export class FakeTools implements SopToolPort {
  readonly calls: SopToolCall[] = [];
  handlers: Record<string, FakeToolHandler> = {};
  /** 운영 실행기처럼 principal 이 있으면 `customer` 하나다. 테스트가 바꿔 끼운다. */
  principalRoles = (principal: SopPrincipal | null): readonly string[] =>
    principal ? ['customer'] : [];

  call(call: SopToolCall): Promise<SopToolResult> {
    this.calls.push(call);
    const attempt = this.calls.filter(
      (item) => item.contractId === call.contractId,
    ).length;
    const handler = this.handlers[call.contractId];
    if (!handler) {
      return Promise.resolve(toolFail('unavailable', 'NO_HANDLER'));
    }
    return Promise.resolve(handler(call, attempt));
  }

  callsTo(contractId: string): SopToolCall[] {
    return this.calls.filter((call) => call.contractId === contractId);
  }
}

const toolEnvelope = {
  effect: 'read' as const,
  owner: { required: false, method: null, result: null },
  dryRun: false,
  durationMs: 2,
  calls: [],
};

export function toolOk(
  output: Record<string, unknown>,
  extra: Partial<SopToolResult> = {},
): SopToolResult {
  return {
    ...toolEnvelope,
    ok: true,
    output,
    replayed: false,
    droppedRows: 0,
    ...extra,
  } as SopToolResult;
}

export function toolFail(
  errorClass: SopToolErrorClass,
  code: string,
  extra: { retryAfterMs?: number; sourceCode?: string } = {},
): SopToolResult {
  return {
    ...toolEnvelope,
    ok: false,
    errorClass,
    code,
    message: `raw provider text for ${code}`,
    ...extra,
  };
}

/** 승인 버전 목록을 들고 있는 가짜 절차집 포트 */
export class FakeBook implements SopBookPort {
  readonly versions = new Map<number, SopBookVersion>();
  latestVersion: number | null = null;

  add(
    book: CompiledProcedureBook,
    version = 1,
    embeddings: SopBookVersion['embeddings'] = null,
  ): SopBookVersion {
    const entry: SopBookVersion = {
      bookId: 'book-1',
      versionId: `book-1-v${version}`,
      version,
      book,
      embeddings,
    };
    this.versions.set(version, entry);
    if (this.latestVersion === null || version > this.latestVersion) {
      this.latestVersion = version;
    }
    return entry;
  }

  latest(): Promise<SopBookVersion | null> {
    return Promise.resolve(
      this.latestVersion === null
        ? null
        : (this.versions.get(this.latestVersion) ?? null),
    );
  }

  byVersion(version: number): Promise<SopBookVersion | null> {
    return Promise.resolve(this.versions.get(version) ?? null);
  }
}

export class FakeEmbedding implements SopEmbeddingPort {
  readonly calls: SopEmbedRequest[] = [];
  result: Awaited<ReturnType<SopEmbeddingPort['embed']>> = {
    ok: false,
    reason: 'failed',
  };

  embed(request: SopEmbedRequest): ReturnType<SopEmbeddingPort['embed']> {
    this.calls.push(request);
    return Promise.resolve(this.result);
  }
}

export class FakeTraceSink implements SopTracePort {
  readonly events: SopTraceEvent[] = [];

  emit(event: SopTraceEvent): void {
    this.events.push(event);
  }
}

/**
 * 가짜 승인 요청 저장소. 포트가 부르는 세 함수에 더해 노드의 저장({@link save})과 담당자의 결정({@link decide})을 흉내 낸다.
 * `calls` 에는 포트로 들어온 호출만 `함수:인자` 로 남긴다.
 */
export class FakeApprovals implements SopApprovalPort {
  readonly rows = new Map<string, SopApprovalRecord>();
  readonly calls: string[] = [];
  /** 턴 결과로 반영까지 마친 결정. 실패했을 때 이 행만 다시 부를 수 있다. */
  private readonly applied = new Set<string>();

  read(id: string): Promise<SopApprovalRecord | null> {
    this.calls.push('read');
    return Promise.resolve(this.copy(id));
  }

  close(
    id: string,
    reason: Extract<
      SopApprovalCloseReason,
      'customer_cancelled' | 'version_changed'
    >,
  ): Promise<SopApprovalRecord | null> {
    this.calls.push(`close:${reason}`);
    const row = this.rows.get(id);
    if (row?.status === 'pending') {
      Object.assign(row, { status: 'closed', closeReason: reason });
    }
    return Promise.resolve(this.copy(id));
  }

  markActionStarted(id: string): Promise<boolean> {
    this.calls.push('mark');
    const row = this.rows.get(id);
    const allowed =
      row?.status === 'approved' &&
      (row.result === null ||
        (row.result === 'failed' && this.applied.has(id)));
    if (allowed) {
      Object.assign(row, {
        actionStarted: true,
        result: row.result === null ? null : 'unknown',
      });
    }
    return Promise.resolve(allowed);
  }

  /** 노드가 턴 결과를 저장한다. 닫힌 행만 새 요청으로 다시 쓴다. */
  save(result: Pick<SopTurnResult, 'approvals'>): void {
    for (const { approvalRequestId, result: value } of result.approvals
      ?.settled ?? []) {
      const row = this.rows.get(approvalRequestId);
      if (row?.status === 'approved') row.result = value;
      this.applied.add(approvalRequestId);
    }
    for (const { approvalRequestId } of result.approvals?.requested ?? []) {
      const row = this.rows.get(approvalRequestId);
      if (row === undefined || row.status === 'closed') {
        this.put(approvalRequestId);
      }
    }
  }

  /** 새 요청으로 쓴다. 저장소처럼 앞선 결정의 반영 표시도 지운다. */
  put(id: string, patch: Partial<SopApprovalRecord> = {}): void {
    this.applied.delete(id);
    this.rows.set(id, {
      approvalRequestId: id,
      status: 'pending',
      closeReason: null,
      result: null,
      decidedAt: null,
      actionStarted: false,
      ...patch,
    });
  }

  decide(id: string, status: SopApprovalDecision): void {
    const row = this.rows.get(id);
    if (row?.status !== 'pending') throw new Error(`${id} 는 결정할 수 없다`);
    Object.assign(row, { status, decidedAt: '2026-12-10T01:00:00.000Z' });
  }

  private copy(id: string): SopApprovalRecord | null {
    const row = this.rows.get(id);
    return row ? { ...row } : null;
  }
}

export interface FakePorts extends SopRunnerPorts {
  llm: FakeLlm;
  tools: FakeTools;
  book: FakeBook;
  embedding: FakeEmbedding;
  trace: FakeTraceSink;
  approvals?: FakeApprovals;
}

export function fakePorts(book: CompiledProcedureBook): FakePorts {
  const books = new FakeBook();
  books.add(book);
  let tick = 0;
  return {
    llm: new FakeLlm(),
    tools: new FakeTools(),
    book: books,
    embedding: new FakeEmbedding(),
    trace: new FakeTraceSink(),
    clock: {
      now: () => new Date('2026-12-10T00:00:00.000Z'),
      monotonicMs: () => (tick += 5),
    },
  };
}

export const TEST_MEMBER_ID = 'member-0001';

export function testContext(
  overrides: Partial<SopTurnContext> = {},
): SopTurnContext {
  return {
    nodeId: 'node-1',
    nodeExecutionId: 'nx-1',
    workflowId: 'wf-1',
    executionId: 'ex-1',
    workspaceId: 'ws-1',
    dryRun: false,
    principal: { userId: TEST_MEMBER_ID, source: null },
    connections: {},
    workflows: {},
    recursionDepth: 0,
    knowledgeBase: null,
    ...overrides,
  };
}

/** 체크포인트에 저장했다 읽은 상태 */
export const throughCheckpoint = (state: SopRunnerState): SopRunnerState =>
  readSopRunnerState(
    JSON.parse(JSON.stringify(serializeSopRunnerState(state))) as unknown,
  )!;

/** 체크포인트에 저장했다 읽은 상태로 턴을 돌린다. 글로 준 입력은 고객 메시지다. */
export const sendViaCheckpoint = (
  ports: FakePorts,
  input: SopTurnInput | string,
  state: SopRunnerState = createInitialSopRunnerState(),
  context: Partial<SopTurnContext> = {},
): Promise<SopTurnResult> =>
  runTurn(
    throughCheckpoint(state),
    typeof input === 'string' ? { kind: 'message', text: input } : input,
    testContext(context),
    ports,
  );

/** 요청 건이 지금 되묻는 값의 이름 */
export const askedNeeds = (result: SopTurnResult, index = 0): string[] =>
  (result.state.cases[index].asking?.needs ?? []).map(({ need }) => need);
