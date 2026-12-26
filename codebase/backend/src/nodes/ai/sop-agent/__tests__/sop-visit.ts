/**
 * SOP 에이전트 노드에 들어가고 답하는 시험의 틀. 실제 runner 를 가짜 LLM 과 가짜 도구로 돌린다.
 */
import type {
  ExecutionContext,
  NodeHandlerOutput,
  ResumableNodeHandlerOutput,
} from '../../../core/node-handler.interface';
import type { ConversationThreadService } from '../../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import type { SopNodeRuntimePort } from '../../../../modules/sop/node/sop-node-runtime';
import { runTurn, type SopToolCall } from '../../../../modules/sop/runner';
import {
  fakePorts,
  toolOk,
  type FakePorts,
} from '../../../../modules/sop/runner/__tests__/sop-fakes';
import { runnerBook } from '../../../../modules/sop/runner/__tests__/sop-runner-book';
import { actionKeyString } from '../../../../modules/sop/tool/sop-tool-keys';
import { SopAgentHandler } from '../sop-agent.handler';

export const CONFIG = {
  procedureBookId: '11111111-1111-4111-8111-111111111111',
  model: 'judge-model',
};
export const PRINCIPAL = {
  userId: 'member-1',
  method: 'hmac' as const,
  source: null,
};

export type Output = Record<string, unknown>;

export interface World {
  ports: FakePorts;
  runtime: SopNodeRuntimePort;
  handler: SopAgentHandler;
  /** 실제로 보낸 취소. 같은 키로 되돌려 준 호출은 들지 않는다 */
  sent: { key: string; orderNo: unknown }[];
}

/** 쓰기 기록(`sop_tool_call`)처럼 같은 키의 성공 기록이 있으면 보내지 않고 앞 결과를 되돌려 준다. */
export function world(threads?: ConversationThreadService): World {
  const ports = fakePorts(runnerBook());
  ports.llm.classifyBy.concept = (request) => ({
    primary: /취소/.test(request.utterance) ? 'inq.cancel' : null,
    others: [],
  });
  ports.llm.extractPatterns = { 주문번호: /A\d{3}/ };
  ports.tools.handlers['orders.get'] = () => toolOk({ status: '결제완료' });

  const sent: World['sent'] = [];
  const ledger = new Map<string, Record<string, unknown>>();
  ports.tools.handlers['orders.cancel'] = (call: SopToolCall) => {
    const key = actionKeyString(call.actionKey!);
    const before = ledger.get(key);
    if (before) return toolOk(before, { replayed: true });
    const orderNo = call.args.orderNo.value;
    const output = { result: `${String(orderNo)} 취소 접수` };
    ledger.set(key, output);
    sent.push({ key, orderNo });
    return toolOk(output);
  };

  const runtime: SopNodeRuntimePort = {
    check: jest.fn().mockResolvedValue({
      ok: true,
      connections: {},
      workflows: {},
      version: 1,
    }),
    runTurn: jest.fn((request) =>
      runTurn(
        request.state,
        request.input,
        { ...request.ctx, principal: { userId: 'member-1', source: null } },
        { ...ports, trace: request.trace ?? ports.trace },
      ),
    ),
  };
  return {
    ports,
    runtime,
    handler: new SopAgentHandler(runtime, threads),
    sent,
  };
}

export function contextWith(
  previous: unknown,
  overrides: Partial<ExecutionContext> = {},
): ExecutionContext {
  return {
    executionId: 'exec-1',
    workflowId: 'wf-1',
    nodeId: 'node-1',
    nodeExecutionId: 'ne-1',
    variables: { __workspaceId: 'ws-1' },
    nodeOutputCache: {},
    structuredOutputCache:
      previous === undefined ? {} : { 'node-1': previous as NodeHandlerOutput },
    rawConfig: { ...CONFIG },
    principal: PRINCIPAL,
    ...overrides,
  } as unknown as ExecutionContext;
}

/** 저장했다가 다시 읽은 노드 출력. 엔진은 `_resumeState` 를 저장하지 않는다. */
export function stored(output: unknown): Output {
  const { _resumeState: _dropped, ...rest } = output as Output;
  void _dropped;
  return JSON.parse(JSON.stringify(rest)) as Output;
}

/** 노드에 들어가 대기한다. `previous` 는 이 노드가 앞서 남긴 출력이다. */
export async function enter(
  env: World,
  previous?: unknown,
  overrides?: Partial<ExecutionContext>,
  config: Record<string, unknown> = CONFIG,
): Promise<Output> {
  const out = await env.handler.execute(
    {},
    config,
    contextWith(previous, { rawConfig: { ...config }, ...overrides }),
  );
  return out as unknown as Output;
}

export async function say(
  env: World,
  waiting: Output,
  text: string,
  source: 'ai_message' | 'form_submitted' = 'ai_message',
): Promise<Output> {
  const state = (waiting as unknown as ResumableNodeHandlerOutput)._resumeState;
  return (await env.handler.processMultiTurnMessage(text, state, {
    source,
  })) as Output;
}

/** 보류 중인 확인 카드를 확정한다. */
export function confirmCard(env: World, waiting: Output): Promise<Output> {
  const state = waiting._resumeState as {
    pendingConfirmations: {
      caseId: string;
      actionId: string;
      version: number;
    }[];
  };
  const [card] = state.pendingConfirmations;
  return say(
    env,
    waiting,
    JSON.stringify({
      caseId: card.caseId,
      actionId: card.actionId,
      version: card.version,
      decision: 'confirm',
    }),
    'form_submitted',
  );
}

/** 주문 하나를 취소하는 방문. 노드가 끝난 출력을 돌려준다. */
export async function cancelVisit(
  env: World,
  orderNo: string,
  previous?: unknown,
): Promise<Output> {
  const waiting = await enter(env, previous);
  const card = await say(env, waiting, `${orderNo} 주문 취소해 주세요`);
  return confirmCard(env, card);
}

export const metaOf = (output: unknown): Record<string, unknown> =>
  (output as { meta: Record<string, unknown> }).meta;
export const caseIds = (output: unknown): string[] =>
  (
    output as { output: { result: { cases: { caseId: string }[] } } }
  ).output.result.cases.map((item) => item.caseId);
