/**
 * runner 와 어댑터를 묶어 턴 한도를 본다. runner 는 포트 호출 하나를 LLM 호출 한 번으로 세고,
 * 어댑터의 재시도 · 형식 재질문은 그 수에 들어가지 않는다(`CLE-SOP-TURN-LLM` 「사용량 기록」).
 */
import { runTurn } from '../runner/sop-run-turn';
import { createInitialSopRunnerState } from '../runner/sop-runner-state';
import { SOP_LIMIT_HANDOFF_TEXT } from '../runner/sop-reply';
import type { SopRunnerLimits } from '../runner/sop-runner.types';
import { fakePorts, testContext } from '../runner/__tests__/sop-fakes';
import { runnerBook } from '../runner/__tests__/sop-runner-book';
import { SopLlmAdapter } from './sop-llm.adapter';
import {
  chatResult,
  FakeLlmService,
  providerError,
} from './__tests__/fake-llm-service';

function setup() {
  const llm = new FakeLlmService();
  llm.addConfig('judge-cfg');
  const ports = fakePorts(runnerBook());
  const adapter = new SopLlmAdapter(
    llm,
    { judgment: { llmConfigId: 'judge-cfg' }, timeoutMs: 1000 },
    { now: () => 0, sleep: () => Promise.resolve() },
  );
  return { llm, ports: { ...ports, llm: adapter } };
}

function run(env: ReturnType<typeof setup>, limits: Partial<SopRunnerLimits>) {
  return runTurn(
    createInitialSopRunnerState(),
    { kind: 'message', text: '뭔가 이상해요' },
    testContext({ limits }),
    env.ports,
  );
}

describe('SOP LLM 어댑터 + runner 턴 한도', () => {
  it('재시도와 형식 재질문이 있어도 포트 호출 하나를 한 번으로 센다', async () => {
    const env = setup();
    env.llm.replies = [
      providerError(503),
      chatResult('not json'),
      chatResult('{"primary":"NONE","others":[]}'),
    ];

    const result = await run(env, { maxLlmCallsPerTurn: 1 });

    // 첫 포트 호출(개념 분류)이 chat 을 세 번 불렀어도 한도 1 은 둘째 포트 호출에서야 걸린다.
    expect(env.llm.calls).toHaveLength(3);
    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject({
      reason: 'limit',
      detail: { limit: 'maxLlmCallsPerTurn', value: 1 },
    });
    expect(result.reply.text).toBe(SOP_LIMIT_HANDOFF_TEXT);
    expect(result.state.counters.sessionLlmCalls).toBe(1);
    const llmEvents = result.trace.filter((event) => event.type === 'llm');
    expect(llmEvents).toHaveLength(1);
    expect(llmEvents[0]).toMatchObject({
      data: { op: 'classify', role: 'judgment', callIndex: 2 },
    });
  });

  it('재시도 뒤에도 남은 제공자 에러는 error 턴으로 끝난다', async () => {
    const env = setup();
    env.llm.replies = [providerError(401)];

    const result = await run(env, {});

    expect(result.outcome).toBe('error');
    expect(result.error).toEqual({ kind: 'auth' });
    expect(env.llm.calls).toHaveLength(1);
    expect(result.state).toEqual(createInitialSopRunnerState());
  });
});
