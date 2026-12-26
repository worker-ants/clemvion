/**
 * 턴 밖에서 메시지 하나를 분류한다. 개념 분류와 절차 선택의 분류까지만 부르고 절차에 들어가지 않는다. 값 획득 · 확인 ·
 * 실행 · 응답 작성이 없어서 도구를 부르지 않고 추적 이벤트도 내보내지 않는다. 판정은 턴이 쓰는 `routeMessage` 와
 * `decideProcedure` 를 그대로 쓴다.
 * 근거: NERV `CLE-SOP-INBOX` 「다시 분류」.
 */
import { createInitialSopRunnerState } from './sop-runner-state';
import { resolveSopRunnerLimits } from './sop-runner-limits';
import {
  SopLlmProviderError,
  type SopBookVersion,
  type SopLlmPort,
  type SopRunnerPorts,
  type SopToolPort,
} from './sop-runner.ports';
import type {
  SopHistoryEntry,
  SopPrincipal,
  SopRunnerLimits,
} from './sop-runner.types';
import { decideProcedure, routeMessage } from './sop-select';
import { SopTraceRecorder } from './sop-trace';
import { SopHandoffSignal, SopTurnRuntime } from './sop-turn-runtime';

/** 개념 분류 한 번과 절차 분류 한 번. 턴당 · 세션 호출 한도는 이 분류에 걸지 않는다. */
const CLASSIFY_LLM_CALLS = 2;

export interface SopMessageClassifyInput {
  version: SopBookVersion;
  workspaceId: string;
  principal: SopPrincipal | null;
  /** 이 메시지보다 앞선 대화. 최근 `limits.historyMessages` 개만 쓴다. */
  history: SopHistoryEntry[];
  text: string;
  /** 분류 결과에 있으면 주 요청보다 먼저 대상으로 삼는 개념 */
  baseConceptId: string | null;
  limits?: Partial<SopRunnerLimits>;
  signal?: AbortSignal;
}

/** 분류에 쓰는 포트. 도구 호출과 응답 작성은 넘겨받지 않는다. */
export type SopMessageClassifyPorts = Pick<
  SopRunnerPorts,
  'embedding' | 'clock'
> & {
  llm: Pick<SopLlmPort, 'classify'>;
  tools: Pick<SopToolPort, 'principalRoles'>;
};

export type SopMessageClassification =
  | {
      /** 절차 하나를 골랐다. 고객 조건이 맞지 않아 거절될 절차도 넣는다. */
      outcome: 'procedure_found';
      reason: null;
      conceptId: string;
      procedureId: string;
    }
  | {
      /** `undecided` 는 후보가 있고 분류가 「방법을 정하지 않음」을 골랐다. `concept_only` 는 맞는 절차가 없다. */
      outcome: 'undecided' | 'concept_only';
      reason: null;
      conceptId: string;
      procedureId: null;
    }
  | {
      outcome: 'none' | 'human' | 'end';
      reason: null;
      conceptId: null;
      procedureId: null;
    }
  | {
      outcome: 'failed';
      reason: 'provider_error' | 'invalid_answer' | 'narrow_failed';
      conceptId: null;
      procedureId: null;
    };

const withoutTarget = (
  outcome: 'none' | 'human' | 'end',
): SopMessageClassification => ({
  outcome,
  reason: null,
  conceptId: null,
  procedureId: null,
});

const failed = (
  reason: 'provider_error' | 'invalid_answer' | 'narrow_failed',
): SopMessageClassification => ({
  outcome: 'failed',
  reason,
  conceptId: null,
  procedureId: null,
});

/**
 * 메시지 하나를 빈 세션 상태로 분류한다. 모델이 형식에 맞게 답하지 못했으면 runner 의 턴과 다르게 「해당 없음」으로 보지
 * 않고 `invalid_answer` 로 가른다.
 *
 * @throws 신호가 끊기면 `SopTurnAbortedError`.
 */
export async function classifySopMessage(
  input: SopMessageClassifyInput,
  ports: SopMessageClassifyPorts,
): Promise<SopMessageClassification> {
  const rt = createRuntime(input, ports);
  try {
    const route = await routeMessage(rt, input.text);
    if (answerWasInvalid(rt)) return failed('invalid_answer');
    if (route.ended) return withoutTarget('end');
    if (route.conceptNone) return withoutTarget('none');
    const opened = route.routed.map((id) => rt.findCase(id)!);
    // 개념을 추리지 못하면 분류하지 않아 요청 건이 없다
    if (opened.length === 0) return failed('narrow_failed');
    const target =
      opened.find((item) => item.concept === input.baseConceptId) ?? opened[0];
    const { decision } = await decideProcedure(
      rt,
      target,
      input.text,
      opened.length > 1,
    );
    if (answerWasInvalid(rt)) return failed('invalid_answer');
    const conceptId = target.concept;
    switch (decision.kind) {
      case 'narrow_failed':
        return failed('narrow_failed');
      case 'enter':
      case 'declined':
        return {
          outcome: 'procedure_found',
          reason: null,
          conceptId,
          procedureId: decision.entry.procedure.id,
        };
      case 'ask':
        return {
          outcome: 'undecided',
          reason: null,
          conceptId,
          procedureId: null,
        };
      default:
        return {
          outcome: 'concept_only',
          reason: null,
          conceptId,
          procedureId: null,
        };
    }
  } catch (err) {
    if (err instanceof SopHandoffSignal && err.reason === 'customer_request') {
      return withoutTarget('human');
    }
    if (err instanceof SopLlmProviderError) return failed('provider_error');
    throw err;
  }
}

/** 어댑터가 두 번 물어도 답이 형식에 맞지 않았는가. 어댑터는 그때 「해당 없음」을 돌려주고 메타에만 표시한다. */
function answerWasInvalid(rt: SopTurnRuntime): boolean {
  return rt.trace.events.some(
    (event) => event.type === 'llm' && event.data.schemaViolation === true,
  );
}

function createRuntime(
  input: SopMessageClassifyInput,
  ports: SopMessageClassifyPorts,
): SopTurnRuntime {
  const limits: SopRunnerLimits = {
    ...resolveSopRunnerLimits(input.limits),
    maxLlmCallsPerTurn: CLASSIFY_LLM_CALLS,
    maxLlmCallsPerSession: null,
  };
  // 실행 식별자는 추적 이벤트와 사용량 귀속에만 쓰인다. 추적은 내보내지 않고 귀속은 아래 포트에서 비운다.
  const ctx = {
    nodeId: '',
    nodeExecutionId: '',
    workflowId: '',
    executionId: '',
    workspaceId: input.workspaceId,
    dryRun: false,
    principal: input.principal,
    connections: {},
    workflows: {},
    recursionDepth: 0,
    knowledgeBase: null,
    ...(input.signal ? { signal: input.signal } : {}),
  };
  const state = createInitialSopRunnerState();
  state.history = [...input.history];
  const turnIndex = 1;
  const trace = new SopTraceRecorder(ctx, turnIndex, ports.clock);
  trace.setBook(input.version.bookId, input.version.version);
  return new SopTurnRuntime(
    state,
    input.version,
    ctx,
    runnerPorts(ports),
    limits,
    trace,
    turnIndex,
  );
}

/** 분류에 쓰지 않는 연산은 부르면 에러로 끝낸다. 분류 규칙이 바뀌어 도구나 응답 작성을 부르게 되면 바로 드러난다. */
function runnerPorts(ports: SopMessageClassifyPorts): SopRunnerPorts {
  const unused = (name: string) => () =>
    Promise.reject(new Error(`턴 밖의 분류는 ${name} 를 부르지 않습니다`));
  return {
    llm: {
      classify: (request, scope) =>
        ports.llm.classify(request, {
          ...scope,
          workflowId: null,
          executionId: null,
          nodeId: null,
          nodeExecutionId: null,
        }),
      extract: unused('extract'),
      judge: unused('judge'),
      compose: unused('compose'),
    },
    tools: {
      principalRoles: (principal) => ports.tools.principalRoles(principal),
      call: unused('도구'),
    },
    book: {
      latest: unused('절차집 조회'),
      byVersion: unused('절차집 조회'),
    },
    embedding: ports.embedding,
    clock: ports.clock,
  };
}
