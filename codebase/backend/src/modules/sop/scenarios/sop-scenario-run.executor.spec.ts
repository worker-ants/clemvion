import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { ShutdownStateService } from '../../execution-engine/shutdown/shutdown-state.service';
import type { SopLlmAdapterFactory } from '../llm/sop-llm.adapter.factory';
import { FakeEmbedding, FakeLlm } from '../runner/__tests__/sop-fakes';
import { runnerBook } from '../runner/__tests__/sop-runner-book';
import type { SopQueryEmbedder } from '../tool/sop-query-embedder';
import {
  sopScenarioDefinitionSchema,
  type SopScenarioDefinition,
} from './sop-scenario-definition';
import * as playModule from './sop-scenario-play';
import { SopScenarioRunExecutor } from './sop-scenario-run.executor';
import * as store from './sop-scenario-run.store';
import {
  SOP_SCENARIO_BEAT_INTERVAL_MS,
  SOP_SCENARIO_SHUTDOWN_CHECK_MS,
} from './sop-scenario-run.watch';
import type { SopScenarioTargets } from './sop-scenario-targets';

jest.mock('./sop-scenario-run.store');

const RUN: store.SopScenarioClaimedRun = {
  id: 'run-1',
  workspaceId: 'ws-1',
  bookId: 'book-1',
  draftRevision: 3,
  version: null,
  modelConfigId: 'config-1',
  model: 'chat-model',
};

/** 도구를 부르지 않는 한 턴. 상담원을 찾으면 넘긴다. */
const talk = (text: string): SopScenarioDefinition =>
  sopScenarioDefinitionSchema.parse({
    now: '2026-12-10T09:00:00+09:00',
    customer: { verified: false },
    tools: {},
    turns: [{ input: { kind: 'message', text } }],
  });

const HANDOFF = talk('상담원 바꿔 주세요');

function humanLlm(): FakeLlm {
  const llm = new FakeLlm();
  llm.classifyBy.concept = ({ utterance }) => ({
    primary: /상담원/.test(utterance) ? 'HUMAN' : null,
    others: [],
  });
  return llm;
}

const db = jest.mocked(store);
const manager = { name: 'manager' };
const dataSource = { manager } as unknown as DataSource;
const shutdown = { isShuttingDown: false };
const targets = { load: jest.fn() };
const llm = { create: jest.fn() };
const embedder = new FakeEmbedding();
let errors: jest.SpyInstance;

const executor = new SopScenarioRunExecutor(
  dataSource,
  targets as unknown as SopScenarioTargets,
  llm as unknown as SopLlmAdapterFactory,
  embedder as unknown as SopQueryEmbedder,
  shutdown as unknown as ShutdownStateService,
);

const works = (...definitions: SopScenarioDefinition[]) =>
  db.listScenarioRunWork.mockResolvedValue(
    definitions.map((definition, index) => ({
      resultId: `result-${index + 1}`,
      definition,
    })),
  );

const ended = () =>
  db.finishScenarioRun.mock.calls.map(([, runId, from, end]) => ({
    runId,
    from,
    end,
  }));

const FAILED = (reason: string) => [
  { runId: 'run-1', from: 'running', end: { status: 'failed', reason } },
];

beforeEach(() => {
  jest.useFakeTimers();
  shutdown.isShuttingDown = false;
  errors = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  llm.create.mockReset().mockImplementation(humanLlm);
  targets.load.mockReset().mockResolvedValue({
    ok: true,
    version: {
      bookId: 'book-1',
      versionId: '',
      version: 0,
      book: runnerBook(),
      embeddings: null,
    },
  });
  db.claimScenarioRun.mockReset().mockResolvedValue(RUN);
  db.beatScenarioRun
    .mockReset()
    .mockResolvedValue({ cancelRequested: false, timedOut: false });
  db.startScenarioResult.mockReset().mockResolvedValue(true);
  db.appendScenarioTurn.mockReset().mockResolvedValue(true);
  db.finishScenarioResult.mockReset().mockResolvedValue(true);
  db.finishScenarioRun.mockReset().mockResolvedValue(true);
  works(HANDOFF);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/** 모델 호출이 신호가 끊길 때까지 끝나지 않는 LLM. 첫 호출이 시작되면 `started` 가 풀린다. */
function hangingLlm() {
  let begin = (): void => undefined;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const hanging = humanLlm();
  hanging.classify = (_request, scope) => {
    begin();
    return new Promise((_resolve, reject) => {
      scope.signal?.addEventListener('abort', () =>
        reject(new Error('aborted')),
      );
    });
  };
  llm.create.mockReturnValue(hanging);
  return started;
}

describe('끝까지 도는 시나리오 실행', () => {
  it('고른 모델로 시나리오마다 새 모델 포트를 만들고 차례로 돌린 뒤 completed 로 끝낸다', async () => {
    works(HANDOFF, talk('안녕하세요'));
    await executor.execute('run-1');

    expect(targets.load).toHaveBeenCalledWith(
      RUN,
      RUN,
      expect.any(AbortSignal),
    );
    expect(llm.create.mock.calls).toEqual([
      [{ judgment: { llmConfigId: 'config-1', model: 'chat-model' } }],
      [{ judgment: { llmConfigId: 'config-1', model: 'chat-model' } }],
    ]);
    expect(
      db.appendScenarioTurn.mock.calls.map(([, resultId]) => resultId),
    ).toEqual(['result-1', 'result-2']);
    expect(db.finishScenarioResult.mock.calls.map((call) => call[1])).toEqual([
      'result-1',
      'result-2',
    ]);
    expect(ended()).toEqual([
      { runId: 'run-1', from: 'running', end: { status: 'completed' } },
    ]);
  });

  it('모델이 쓴 토큰을 더해 끝낼 때 넘긴다', async () => {
    jest
      .spyOn(playModule, 'playSopScenario')
      .mockImplementation(async (_input, _ports, hooks) => {
        hooks.onUsage({ input: 10, output: 2 });
        hooks.onUsage({ input: 5, output: 1 });
        return Promise.resolve({ status: 'passed', stopReason: null });
      });
    works(HANDOFF, HANDOFF);
    await executor.execute('run-1');
    expect(db.finishScenarioRun.mock.calls[0][4]).toEqual({
      input: 30,
      output: 6,
    });
  });

  it('도구 값이 없어 멈춘 시나리오가 있어도 다음 시나리오를 돌린다 (REQ-SOPSCENARIO-005)', async () => {
    const statuses = [
      { status: 'failed', stopReason: 'tool_value_missing' },
      { status: 'passed', stopReason: null },
    ] as const;
    const play = jest.spyOn(playModule, 'playSopScenario');
    statuses.forEach((status) => play.mockResolvedValueOnce(status));
    works(HANDOFF, HANDOFF);
    await executor.execute('run-1');
    expect(db.finishScenarioResult.mock.calls.map((call) => call[2])).toEqual(
      statuses,
    );
    expect(ended()[0].end).toEqual({ status: 'completed' });
  });

  it('시나리오 안의 예상하지 못한 에러는 로그에 남기고 다음 시나리오를 돌린다', async () => {
    jest
      .spyOn(playModule, 'playSopScenario')
      .mockResolvedValueOnce({
        status: 'failed',
        stopReason: 'internal_error',
        error: new Error('boom'),
      })
      .mockResolvedValueOnce({ status: 'unjudged', stopReason: null });
    works(HANDOFF, HANDOFF);
    await executor.execute('run-1');
    expect(errors).toHaveBeenCalledWith(
      'scenario result result-1 failed: boom',
      expect.any(String),
    );
    expect(db.finishScenarioResult).toHaveBeenCalledTimes(2);
  });

  it('도는 동안 지워진 시나리오만 건너뛴다', async () => {
    works(HANDOFF, HANDOFF, HANDOFF);
    db.startScenarioResult.mockResolvedValueOnce(false);
    db.appendScenarioTurn.mockResolvedValueOnce(false);
    await executor.execute('run-1');
    // 첫째는 시작 전에, 둘째는 턴을 남길 때 없어졌다.
    expect(llm.create).toHaveBeenCalledTimes(2);
    expect(db.finishScenarioResult.mock.calls.map((call) => call[1])).toEqual([
      'result-3',
    ]);
    expect(ended()[0].end).toEqual({ status: 'completed' });
    expect(errors).not.toHaveBeenCalled();
  });
});

describe('시작하지 않거나 실패로 끝나는 시나리오 실행', () => {
  it('이미 시작했거나 취소된 실행이면 아무것도 하지 않는다 (REQ-SOPSCENARIO-010)', async () => {
    db.claimScenarioRun.mockResolvedValue(null);
    await executor.execute('run-1');
    expect(targets.load).not.toHaveBeenCalled();
    expect(db.finishScenarioRun).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each(['draft_changed', 'embedding_failed'] as const)(
    '대상을 준비하지 못하면 모델을 부르지 않고 %s 로 끝낸다 (REQ-SOPSCENARIO-003)',
    async (reason) => {
      targets.load.mockResolvedValue({ ok: false, reason });
      await executor.execute('run-1');
      expect(llm.create).not.toHaveBeenCalled();
      expect(ended()).toEqual(FAILED(reason));
    },
  );

  it('결과를 쓰지 못하면 남은 시나리오를 돌리지 않고 internal_error 로 끝낸다', async () => {
    works(HANDOFF, HANDOFF);
    db.appendScenarioTurn.mockRejectedValue(new Error('db down'));
    await executor.execute('run-1');
    expect(llm.create).toHaveBeenCalledTimes(1);
    expect(db.finishScenarioResult).not.toHaveBeenCalled();
    expect(ended()).toEqual(FAILED('internal_error'));
  });

  it('예상하지 못한 에러는 internal_error 로 끝내고 로그에 남긴다', async () => {
    targets.load.mockRejectedValue(new Error('db down'));
    await executor.execute('run-1');
    expect(ended()).toEqual(FAILED('internal_error'));
    expect(errors).toHaveBeenCalledWith(
      'scenario run run-1 failed: db down',
      expect.any(String),
    );
  });
});

describe('도중에 멈추는 시나리오 실행', () => {
  it.each([
    ['취소', { cancelRequested: true, timedOut: false }, 'cancelled'],
    ['시한', { cancelRequested: false, timedOut: true }, 'timeout'],
    ['취소와 시한', { cancelRequested: true, timedOut: true }, 'cancelled'],
  ])(
    '%s: 진행 신호에서 읽으면 도는 모델 호출을 끊고 멈춘다 (REQ-SOPSCENARIO-009)',
    async (_label, beat, reason) => {
      works(HANDOFF, HANDOFF);
      const started = hangingLlm();
      const done = executor.execute('run-1');
      await started;
      db.beatScenarioRun.mockResolvedValue(beat);
      await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
      await done;

      expect(llm.create).toHaveBeenCalledTimes(1);
      expect(db.finishScenarioResult).not.toHaveBeenCalled();
      expect(ended()).toEqual(
        reason === 'cancelled'
          ? [
              {
                runId: 'run-1',
                from: 'running',
                end: { status: 'cancelled' },
              },
            ]
          : FAILED(reason),
      );
      expect(errors).not.toHaveBeenCalled();
    },
  );

  it('서버가 종료 중이면 1초 안에 interrupted 로 끝낸다 (REQ-SOPSCENARIO-010)', async () => {
    const started = hangingLlm();
    const done = executor.execute('run-1');
    await started;
    shutdown.isShuttingDown = true;
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_SHUTDOWN_CHECK_MS);
    await done;
    expect(ended()).toEqual(FAILED('interrupted'));
  });

  it('종료 중에 받은 실행은 모델을 부르지 않고 interrupted 로 끝낸다', async () => {
    shutdown.isShuttingDown = true;
    await executor.execute('run-1');
    expect(llm.create).not.toHaveBeenCalled();
    expect(ended()).toEqual(FAILED('interrupted'));
  });

  it('마지막 진행 신호 뒤에 취소를 요청받았으면 cancelled 로 끝내고 쓴 토큰을 남긴다 (REQ-SOPSCENARIO-009)', async () => {
    jest
      .spyOn(playModule, 'playSopScenario')
      .mockImplementation(async (_input, _ports, hooks) => {
        hooks.onUsage({ input: 10, output: 2 });
        return Promise.resolve({ status: 'passed', stopReason: null });
      });
    // 취소를 요청받은 행은 completed 로 바꾸지 못한다.
    db.finishScenarioRun.mockResolvedValueOnce(false);
    await executor.execute('run-1');
    expect(ended().map(({ end }) => end)).toEqual([
      { status: 'completed' },
      { status: 'cancelled' },
    ]);
    expect(db.finishScenarioRun.mock.calls.map((call) => call[4])).toEqual([
      { input: 10, output: 2 },
      { input: 10, output: 2 },
    ]);
  });

  it('실패로 끝내지 못했으면 이미 끝났거나 지워진 것이라 다시 끝내지 않는다', async () => {
    targets.load.mockResolvedValue({ ok: false, reason: 'draft_changed' });
    db.finishScenarioRun.mockResolvedValueOnce(false);
    await executor.execute('run-1');
    expect(ended()).toEqual(FAILED('draft_changed'));
  });

  it('대상을 준비하는 동안에도 취소되고 준비하는 쪽도 신호를 받는다', async () => {
    targets.load.mockReturnValue(new Promise(() => undefined));
    const done = executor.execute('run-1');
    db.beatScenarioRun.mockResolvedValue({
      cancelRequested: true,
      timedOut: false,
    });
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
    await done;
    expect(ended()[0].end).toEqual({ status: 'cancelled' });
    const [[, , signal]] = targets.load.mock.calls as [
      [unknown, unknown, AbortSignal],
    ];
    expect(signal.aborted).toBe(true);
  });

  it('이미 끝났거나 지워진 실행이면 모델 호출을 끊고 아무것도 남기지 않는다', async () => {
    const started = hangingLlm();
    const done = executor.execute('run-1');
    await started;
    db.beatScenarioRun.mockResolvedValue(null);
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
    await done;
    expect(db.finishScenarioRun).not.toHaveBeenCalled();
  });
});

describe('진행 신호', () => {
  it('5초마다 지금까지의 토큰과 함께 남기고 끝나면 멈춘다', async () => {
    const started = hangingLlm();
    const done = executor.execute('run-1');
    await started;
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS * 2);
    expect(db.beatScenarioRun.mock.calls).toEqual([
      [manager, 'run-1', { input: 0, output: 0 }],
      [manager, 'run-1', { input: 0, output: 0 }],
    ]);
    db.beatScenarioRun.mockResolvedValue(null);
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
    await done;
    expect(jest.getTimerCount()).toBe(0);
  });

  it('진행 신호를 남기지 못해도 멈추지 않고 다음 신호를 보낸다', async () => {
    const started = hangingLlm();
    const done = executor.execute('run-1');
    await started;
    db.beatScenarioRun.mockRejectedValueOnce(new Error('db blip'));
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
    expect(db.finishScenarioRun).not.toHaveBeenCalled();
    db.beatScenarioRun.mockResolvedValue({
      cancelRequested: true,
      timedOut: false,
    });
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
    await done;
    expect(ended()[0].end).toEqual({ status: 'cancelled' });
  });

  it('앞선 신호가 끝나지 않았으면 겹쳐 보내지 않는다', async () => {
    const started = hangingLlm();
    const done = executor.execute('run-1');
    await started;
    let answer = (_beat: null): void => undefined;
    db.beatScenarioRun.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS * 3);
    expect(db.beatScenarioRun).toHaveBeenCalledTimes(1);
    answer(null);
    await done;
  });
});
