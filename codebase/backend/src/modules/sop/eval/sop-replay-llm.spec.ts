import {
  SopLlmProviderError,
  type SopClassifyRequest,
  type SopComposeRequest,
  type SopExtractRequest,
  type SopJudgeRequest,
  type SopLlmCallMeta,
  type SopLlmPort,
  type SopLlmScope,
} from '../runner/sop-runner.ports';
import { sopJudgePrompt } from '../llm/sop-llm.prompts';
import {
  sopCallKey,
  sopCallKeyFor,
  sopCallKeyInput,
  sopPromptFor,
  type SopLlmOp,
  type SopLlmRequestOf,
} from './sop-call-key';
import type { SopGoldenCalls, SopGoldenRecord } from './sop-golden-recording';
import {
  ReplaySopLlm,
  SOP_REPLAY_PLACEHOLDER_TEXT,
  SopReplayMissError,
} from './sop-replay-llm';
import { RecordingSopLlm } from './sop-recording-llm';

const scope: SopLlmScope = {
  workspaceId: 'ws',
  workflowId: 'wf',
  executionId: 'ex',
  nodeId: 'node',
  nodeExecutionId: 'ne',
  turnIndex: 0,
};

const history = [{ role: 'customer' as const, text: '노트북이 안 켜져요' }];

const classifyRequest: SopClassifyRequest = {
  purpose: 'concept',
  utterance: '노트북이 안 켜져요',
  history: [],
  candidates: [
    { id: 'sym.power', label: '전원 불량' },
    { id: 'inq.return', label: '반품 문의' },
  ],
  multi: true,
};

const extractRequest: SopExtractRequest = {
  utterance: '주문번호는 A1001 이에요',
  history,
  fields: [{ name: '주문번호', type: { kind: 'string' } }],
  focus: { conceptLabel: '전원 불량' },
};

const judgeRequest: SopJudgeRequest = {
  purpose: 'semantic_value',
  question: '구매한 지 30일이 지났나',
  value: '2026-10-01',
  utterance: '한 달쯤 전에 샀어요',
  history,
  focus: { conceptLabel: '전원 불량', procedureLabel: '전원 불량 교환' },
};

const composeRequest: SopComposeRequest = {
  purpose: 'reply',
  materials: { cases: [{ concept: '전원 불량', status: 'asking' }] },
  history,
  lastCustomerMessage: '노트북이 안 켜져요',
};

function meta(op: string, extra: Partial<SopLlmCallMeta> = {}): SopLlmCallMeta {
  return {
    promptVersion: `sop.${op}@1`,
    promptHash: 'recordedhash',
    provider: 'gemini',
    model: 'gemini-test',
    usage: { input: 100, output: 20 },
    durationMs: 900,
    finish: 'stop',
    ...extra,
  };
}

function judgeRecord(
  verdict: 'true' | 'false',
  reason: string,
): SopGoldenRecord {
  return { op: 'judge', result: { verdict, reason }, meta: meta('judge') };
}

function callsFor(
  scenarioId: string,
  key: string,
  records: SopGoldenRecord[],
): SopGoldenCalls {
  return { [scenarioId]: { [key]: records } };
}

describe('sopCallKeyFor', () => {
  it('clemvion 지시문의 해시와 정리한 요청으로 키를 만든다', () => {
    const prompt = sopJudgePrompt(judgeRequest);
    expect(sopCallKeyFor('judge', judgeRequest)).toEqual({
      prompt,
      key: sopCallKey(
        'judge',
        prompt.hash,
        sopCallKeyInput('judge', judgeRequest),
      ),
    });
  });

  it('분류 목적이 다르면 지시문이 달라 키도 다르다', () => {
    const concept = sopCallKeyFor('classify', classifyRequest);
    const procedure = sopCallKeyFor('classify', {
      ...classifyRequest,
      purpose: 'procedure',
    });
    expect(procedure.prompt.version).not.toBe(concept.prompt.version);
    expect(procedure.key).not.toBe(concept.key);
  });
});

describe('ReplaySopLlm', () => {
  const { key } = sopCallKeyFor('judge', judgeRequest);

  it('같은 키의 기록 연산이 호출 연산과 다르면 어긋났다고 던진다', async () => {
    const { key } = sopCallKeyFor('judge', judgeRequest);
    const calls: SopGoldenCalls = {
      s1: {
        [key]: [
          {
            op: 'compose',
            result: { text: '다른 연산' },
            meta: { promptVersion: 'v', promptHash: 'h', durationMs: 1 },
          },
        ],
      },
    };
    const replay = new ReplaySopLlm(calls, 's1');
    await expect(replay.judge(judgeRequest, scope)).rejects.toThrow(/어긋/);
  });

  it('같은 요청이면 기록한 결과를 돌려주고 소요 시간 0 · 재생 표시를 단다', async () => {
    const llm = new ReplaySopLlm(
      callsFor('s1', key, [judgeRecord('true', '30일이 지났다')]),
      's1',
    );
    const response = await llm.judge(judgeRequest, scope);
    expect(response.result).toEqual({
      verdict: 'true',
      reason: '30일이 지났다',
    });
    expect(response.meta).toEqual({
      ...meta('judge'),
      durationMs: 0,
      replayed: true,
    });
  });

  it('기록은 시나리오마다 따로 본다', async () => {
    const llm = new ReplaySopLlm(
      callsFor('other', key, [judgeRecord('true', 'x')]),
      's1',
    );
    await expect(llm.judge(judgeRequest, scope)).rejects.toThrow(
      SopReplayMissError,
    );
  });

  it('같은 키를 기록보다 많이 부르면 마지막 기록을 되풀이한다', async () => {
    const llm = new ReplaySopLlm(
      callsFor('s1', key, [
        judgeRecord('true', '첫째'),
        judgeRecord('false', '둘째'),
      ]),
      's1',
    );
    const reasons: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      reasons.push((await llm.judge(judgeRequest, scope)).result.reason);
    }
    expect(reasons).toEqual(['첫째', '둘째', '둘째']);
  });

  it('판단 연산의 기록이 없으면 연산 이름 · 프롬프트 버전 · 키를 담아 던진다', async () => {
    const llm = new ReplaySopLlm({}, 's1');
    const prompt = sopJudgePrompt(judgeRequest);
    const error: unknown = await llm
      .judge(judgeRequest, scope)
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(SopReplayMissError);
    // runner 가 제공자 에러로 바꿔 턴을 끝내지 않고 시나리오가 실패하게 한다
    expect(error).not.toBeInstanceOf(SopLlmProviderError);
    const message = (error as Error).message;
    expect(message).toContain('judge');
    expect(message).toContain(prompt.version);
    expect(message).toContain(key);
    expect(llm.misses).toEqual([
      { scenarioId: 's1', op: 'judge', promptVersion: prompt.version, key },
    ]);
  });

  it('기록한 지시문 해시와 지금 지시문 해시가 다르면 키가 달라 찾지 못한다', async () => {
    const staleKey = sopCallKey(
      'judge',
      '000000000000',
      sopCallKeyInput('judge', judgeRequest),
    );
    const llm = new ReplaySopLlm(
      callsFor('s1', staleKey, [judgeRecord('true', 'x')]),
      's1',
    );
    await expect(llm.judge(judgeRequest, scope)).rejects.toThrow(
      SopReplayMissError,
    );
  });

  it.each([
    ['classify', (llm: ReplaySopLlm) => llm.classify(classifyRequest, scope)],
    ['extract', (llm: ReplaySopLlm) => llm.extract(extractRequest, scope)],
  ])('%s 도 기록이 없으면 던진다', async (_op, call) => {
    const llm = new ReplaySopLlm({}, 's1');
    await expect(call(llm)).rejects.toThrow(SopReplayMissError);
    expect(llm.misses).toHaveLength(1);
  });

  it('응답 작성 기록이 없으면 자리표시 응답을 돌려주고 던지지 않는다', async () => {
    const llm = new ReplaySopLlm({}, 's1');
    const { key: composeKey, prompt } = sopCallKeyFor(
      'compose',
      composeRequest,
    );
    const response = await llm.compose(composeRequest, scope);
    expect(SOP_REPLAY_PLACEHOLDER_TEXT).toBe('(기록 없는 응답)');
    expect(response).toEqual({
      result: { text: SOP_REPLAY_PLACEHOLDER_TEXT },
      meta: {
        promptVersion: prompt.version,
        promptHash: prompt.hash,
        durationMs: 0,
        replayed: true,
      },
    });
    expect(llm.composeMisses).toEqual([
      {
        scenarioId: 's1',
        op: 'compose',
        promptVersion: prompt.version,
        key: composeKey,
      },
    ]);
    expect(llm.misses).toEqual([]);
  });

  it('돌려준 결과를 고쳐도 기록은 바뀌지 않는다', async () => {
    const llm = new ReplaySopLlm(
      callsFor('s1', key, [judgeRecord('true', '원래')]),
      's1',
    );
    const first = await llm.judge(judgeRequest, scope);
    first.result.reason = '바꿈';
    first.meta.provider = '바꿈';
    const second = await llm.judge(judgeRequest, scope);
    expect(second.result.reason).toBe('원래');
    expect(second.meta.provider).toBe('gemini');
  });
});

describe('RecordingSopLlm', () => {
  /** 어댑터처럼 그 요청에 쓴 지시문의 버전 · 해시를 meta 에 싣는다 */
  function sentMeta<Op extends SopLlmOp>(
    op: Op,
    request: SopLlmRequestOf<Op>,
    callIndex: number,
  ): SopLlmCallMeta {
    const prompt = sopPromptFor(op, request);
    return meta(op, {
      promptVersion: prompt.version,
      promptHash: prompt.hash,
      callIndex,
    });
  }

  function fakePort(): SopLlmPort & { calls: number } {
    let calls = 0;
    const port = {
      get calls() {
        return calls;
      },
      classify: jest.fn(async (request: SopClassifyRequest) => {
        calls += 1;
        return {
          result: { primary: 'sym.power', others: [] },
          meta: sentMeta('classify', request, 0),
        };
      }),
      extract: jest.fn(async (request: SopExtractRequest) => {
        calls += 1;
        return {
          result: {
            values: {
              주문번호: {
                value: 'A1001',
                evidence: [7, 12] as [number, number],
              },
            },
          },
          meta: sentMeta('extract', request, 1),
        };
      }),
      judge: jest.fn(async (request: SopJudgeRequest) => {
        calls += 1;
        return {
          result: { verdict: 'true' as const, reason: `${calls}번째 판정` },
          meta: sentMeta('judge', request, 2),
        };
      }),
      compose: jest.fn(async (request: SopComposeRequest) => {
        calls += 1;
        return {
          result: { text: '확인해 볼게요' },
          meta: sentMeta('compose', request, 3),
        };
      }),
    };
    return port;
  }

  it('시나리오를 시작하지 않고 부르면 던진다', async () => {
    const recorder = new RecordingSopLlm(fakePort());
    await expect(recorder.judge(judgeRequest, scope)).rejects.toThrow(
      /시나리오/,
    );
  });

  it('응답은 그대로 돌려주고 호출 키 아래에 턴 안 순번을 뺀 meta 로 쌓는다', async () => {
    const inner = fakePort();
    const recorder = new RecordingSopLlm(inner);
    recorder.beginScenario('s1');
    const response = await recorder.judge(judgeRequest, scope);
    expect(response.meta.callIndex).toBe(2);
    expect(inner.judge).toHaveBeenCalledWith(judgeRequest, scope);

    const { key, prompt } = sopCallKeyFor('judge', judgeRequest);
    const { callIndex: _callIndex, ...recordedMeta } = response.meta;
    expect(recorder.calls).toEqual({
      s1: {
        [key]: [{ op: 'judge', result: response.result, meta: recordedMeta }],
      },
    });
    expect(recorder.prompts).toEqual({
      [prompt.version.split('@')[0]]: `${prompt.version}:${prompt.hash}`,
    });
  });

  it('기록한 호출을 같은 요청으로 재생하면 같은 결과가 같은 순서로 나온다', async () => {
    const recorder = new RecordingSopLlm(fakePort());
    recorder.beginScenario('s1');
    const recorded = [
      (await recorder.classify(classifyRequest, scope)).result,
      (await recorder.extract(extractRequest, scope)).result,
      (await recorder.judge(judgeRequest, scope)).result,
      (await recorder.judge(judgeRequest, scope)).result,
      (await recorder.compose(composeRequest, scope)).result,
    ];
    recorder.beginScenario('s2');
    await recorder.judge(judgeRequest, scope);

    const replay = new ReplaySopLlm(recorder.calls, 's1');
    const replayed = [
      (await replay.classify(classifyRequest, scope)).result,
      (await replay.extract(extractRequest, scope)).result,
      (await replay.judge(judgeRequest, scope)).result,
      (await replay.judge(judgeRequest, scope)).result,
      (await replay.compose(composeRequest, scope)).result,
    ];
    expect(replayed).toEqual(recorded);
    expect(replayed[2]).not.toEqual(replayed[3]);
    expect(Object.keys(recorder.calls)).toEqual(['s1', 's2']);
    expect(replay.misses).toEqual([]);
    expect(replay.composeMisses).toEqual([]);
  });

  it('같은 id 로 다시 시작하면 그 시나리오의 이전 기록을 비운다', async () => {
    const recorder = new RecordingSopLlm(fakePort());
    recorder.beginScenario('s1');
    await recorder.judge(judgeRequest, scope);
    recorder.beginScenario('s2');
    await recorder.judge(judgeRequest, scope);
    recorder.beginScenario('s1');
    expect(recorder.calls.s1).toEqual({});
    expect(Object.keys(recorder.calls.s2)).toHaveLength(1);
  });

  it('같은 요청을 두 번 부르면 같은 키 아래 두 건이 쌓인다', async () => {
    const recorder = new RecordingSopLlm(fakePort());
    recorder.beginScenario('s1');
    await recorder.judge(judgeRequest, scope);
    await recorder.judge(judgeRequest, scope);
    const { key } = sopCallKeyFor('judge', judgeRequest);
    expect(Object.keys(recorder.calls.s1)).toEqual([key]);
    expect(recorder.calls.s1[key]).toHaveLength(2);
  });

  it('모델에 보낸 지시문이 호출 키의 지시문과 다르면 기록하지 않고 던진다', async () => {
    const inner = fakePort();
    (inner.judge as jest.Mock).mockResolvedValueOnce({
      result: { verdict: 'true', reason: '다른 지시문' },
      meta: meta('judge', {
        promptVersion: sopPromptFor('judge', judgeRequest).version,
        promptHash: 'otherhash000',
      }),
    });
    const recorder = new RecordingSopLlm(inner);
    recorder.beginScenario('s1');
    await expect(recorder.judge(judgeRequest, scope)).rejects.toThrow(/지시문/);
    expect(recorder.calls).toEqual({ s1: {} });
    expect(recorder.prompts).toEqual({});
  });

  it('제공자 에러는 기록하지 않고 그대로 던진다', async () => {
    const inner = fakePort();
    (inner.judge as jest.Mock).mockRejectedValueOnce(
      new SopLlmProviderError('timeout', '시간 초과'),
    );
    const recorder = new RecordingSopLlm(inner);
    recorder.beginScenario('s1');
    await expect(recorder.judge(judgeRequest, scope)).rejects.toThrow(
      SopLlmProviderError,
    );
    expect(recorder.calls).toEqual({ s1: {} });
  });
});
