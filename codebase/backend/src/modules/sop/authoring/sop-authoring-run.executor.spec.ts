import { Logger, NotFoundException } from '@nestjs/common';
import { type DataSource, QueryFailedError, type Repository } from 'typeorm';
import type { ShutdownStateService } from '../../execution-engine/shutdown/shutdown-state.service';
import type { LlmService } from '../../llm/llm.service';
import { createEmptyProcedureBookDefinition } from '../book';
import {
  chatResult,
  type FakeChatCall,
  FakeLlmService,
  providerError,
} from '../llm/__tests__/fake-llm-service';
import type { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import {
  SOP_SCENARIO_BEAT_INTERVAL_MS,
  SOP_SCENARIO_SHUTDOWN_CHECK_MS,
} from '../scenarios/sop-scenario-run.watch';
import { SopAuthoringRunExecutor } from './sop-authoring-run.executor';
import * as store from './sop-authoring-run.store';
import type { SopAuthoringSourceStore } from './source/sop-authoring-source-store';

jest.mock('./sop-authoring-run.store');

/** 원문에만 있는 글. 로그와 에러에 남으면 안 된다. */
const SECRET = '사내 비밀 규정';
const TEXT = `환불은 7일 안에 신청한다. ${SECRET} 문장이다.`;

const RUN: store.SopAuthoringClaimedRun = {
  id: 'run-1',
  workspaceId: 'ws-1',
  bookId: 'book-1',
  sourceChars: TEXT.length,
  modelConfigId: 'cfg',
  model: 'chat-model',
};

const OUTLINE = {
  candidates: [
    {
      kind: 'guide',
      name: '환불 기준',
      idName: 'refund',
      quotes: ['환불은 7일 안에 신청한다'],
    },
  ],
};

const db = jest.mocked(store);
const manager = { name: 'manager' };
const books = { findOne: jest.fn() };
const sources = { take: jest.fn(), drop: jest.fn() };
const shutdown = { isShuttingDown: false };
let llm: FakeLlmService;
let logs: jest.SpyInstance[];

const run = () =>
  new SopAuthoringRunExecutor(
    { manager } as unknown as DataSource,
    books as unknown as Repository<ProcedureBook>,
    llm as unknown as LlmService,
    sources as unknown as SopAuthoringSourceStore,
    shutdown as unknown as ShutdownStateService,
  ).execute('run-1');

const ended = () => db.finishAuthoringRun.mock.calls.map(([, , end]) => end);
const failed = (reason: string) => [{ status: 'failed', reason }];
const logged = () => JSON.stringify(logs.flatMap(({ mock }) => mock.calls));

beforeEach(() => {
  jest.useFakeTimers();
  jest.resetAllMocks();
  shutdown.isShuttingDown = false;
  logs = (['error', 'warn', 'log', 'debug'] as const).map((level) =>
    jest.spyOn(Logger.prototype, level).mockImplementation(),
  );
  llm = new FakeLlmService();
  llm.addConfig('cfg');
  llm.replies = [chatResult(JSON.stringify(OUTLINE))];
  books.findOne.mockResolvedValue({
    id: 'book-1',
    draft: createEmptyProcedureBookDefinition(),
    draftRevision: 7,
  });
  sources.take.mockResolvedValue({ text: TEXT, pages: [] });
  db.claimAuthoringRun.mockResolvedValue(RUN);
  db.beatAuthoringRun.mockResolvedValue({
    cancelRequested: false,
    timedOut: false,
  });
  db.finishAuthoringRun.mockResolvedValue(true);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/** 신호가 끊길 때까지 답하지 않는 모델. 첫 호출이 시작되면 돌려준 약속이 풀린다. */
function hangingModel(): Promise<FakeChatCall> {
  return new Promise((resolve) => {
    jest
      .spyOn(llm, 'chat')
      .mockImplementation((config, params, context, opts) => {
        resolve({ config, params, context, opts });
        return new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () =>
            reject(new Error(`aborted while reading ${TEXT}`)),
          );
        });
      });
  });
}

describe('끝까지 도는 작성 실행', () => {
  it('원문과 저장된 초안으로 제안을 만들어 completed 로 끝낸다 (REQ-SOPAUTHOR-004)', async () => {
    await run();

    expect(sources.take).toHaveBeenCalledWith('run-1');
    expect(books.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'book-1', workspaceId: 'ws-1' },
      }),
    );
    expect(llm.resolved).toEqual([{ id: 'cfg', workspaceId: 'ws-1' }]);
    expect(llm.calls[0].params).toMatchObject({ model: 'chat-model' });
    expect(llm.calls[0].params.tools).toBeUndefined();
    expect(db.finishAuthoringRun).toHaveBeenCalledTimes(1);
    const [on, runId, end, state] = db.finishAuthoringRun.mock.calls[0];
    expect([on, runId]).toEqual([manager, 'run-1']);
    expect(end).toMatchObject({
      status: 'completed',
      proposal: { items: [{ key: 'guide-1', problems: [] }] },
    });
    expect(state).toEqual({
      draftRevision: 7,
      progress: { phase: 'assembling', done: 0, total: 0 },
      usage: { input: 10, output: 5 },
    });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('저장하지 못한 제안은 버리고 글 없이 internal_error 로 끝낸다 (REQ-SOPAUTHOR-003)', async () => {
    db.finishAuthoringRun.mockRejectedValueOnce(
      new QueryFailedError(
        'UPDATE sop_authoring_run',
        [TEXT],
        Object.assign(new Error(`invalid input: ${TEXT}`), { code: '22P02' }),
      ),
    );
    await run();
    expect(ended().at(-1)).toEqual(failed('internal_error')[0]);
    expect(logged()).toContain('QueryFailedError(22P02)');
    expect(logged()).not.toContain(SECRET);
  });
});

describe('끝을 남기지 못할 때', () => {
  it('실패도 남기지 못하면 큐에 던지는 에러에 원문이 없다 (REQ-SOPAUTHOR-003)', async () => {
    const down = (parameters: string[]) =>
      new QueryFailedError(
        'UPDATE sop_authoring_run',
        parameters,
        new Error('Connection terminated'),
      );
    db.finishAuthoringRun
      .mockRejectedValueOnce(down([TEXT]))
      .mockRejectedValueOnce(down([]));
    const thrown: unknown = await run().catch((err: unknown) => err);

    expect(thrown).toBeInstanceOf(QueryFailedError);
    expect(JSON.stringify(thrown)).not.toContain(SECRET);
    expect(String(thrown)).not.toContain(SECRET);
    expect(ended().at(-1)).toEqual(failed('internal_error')[0]);
    expect(logged()).not.toContain(SECRET);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('서버 설정으로 바꾼 상한', () => {
  const LIMITS = {
    SOP_AUTHORING_MAX_ITEMS: '1',
    SOP_AUTHORING_MAX_LLM_CALLS: '1',
    SOP_AUTHORING_TIMEOUT_MS: '7000',
  };

  afterEach(() => {
    for (const name of Object.keys(LIMITS)) delete process.env[name];
  });

  it('항목 수와 모델 호출 수를 지킨다', async () => {
    process.env.SOP_AUTHORING_MAX_ITEMS = LIMITS.SOP_AUTHORING_MAX_ITEMS;
    process.env.SOP_AUTHORING_MAX_LLM_CALLS =
      LIMITS.SOP_AUTHORING_MAX_LLM_CALLS;
    const quotes = ['환불은 7일 안에 신청한다'];
    llm.replies = [
      chatResult(
        JSON.stringify({
          candidates: [
            { kind: 'procedure', name: '환불 접수', idName: 'refund', quotes },
            { kind: 'guide', name: '환불 기준', idName: 'guide', quotes },
          ],
        }),
      ),
    ];
    await run();

    // 후보를 뽑는 데 한 번을 써서 절차의 칸을 묻지 못한다.
    expect(llm.calls).toHaveLength(1);
    expect(ended()).toMatchObject([
      {
        status: 'completed',
        proposal: {
          items: [
            {
              kind: 'procedure',
              problems: [{ code: 'SOP_AUTHORING_ITEM_NOT_FILLED' }],
            },
          ],
          droppedItemCount: 1,
        },
      },
    ]);
  });

  it('진행 신호에 시한을 싣는다', async () => {
    process.env.SOP_AUTHORING_TIMEOUT_MS = LIMITS.SOP_AUTHORING_TIMEOUT_MS;
    const called = hangingModel();
    const done = run();
    await called;
    db.beatAuthoringRun.mockResolvedValue(null);
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
    await done;

    expect(db.beatAuthoringRun.mock.calls[0][3]).toBe(7_000);
  });
});

describe('시작하지 않거나 실패로 끝나는 작성 실행', () => {
  it('이미 시작했거나 취소된 것이면 남은 원문만 지운다 (REQ-SOPAUTHOR-003)', async () => {
    db.claimAuthoringRun.mockResolvedValue(null);
    await run();
    expect(sources.drop).toHaveBeenCalledWith('run-1');
    expect(sources.take).not.toHaveBeenCalled();
    expect(db.finishAuthoringRun).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('원문이 사라졌으면 모델을 부르지 않고 source_expired 로 끝낸다 (REQ-SOPAUTHOR-014)', async () => {
    sources.take.mockResolvedValue(null);
    await run();
    expect(llm.calls).toEqual([]);
    expect(ended()).toEqual(failed('source_expired'));
  });

  it('도는 동안 절차집을 지웠으면 모델을 부르지 않고 아무것도 남기지 않는다', async () => {
    books.findOne.mockResolvedValue(null);
    await run();
    expect(llm.calls).toEqual([]);
    expect(db.finishAuthoringRun).not.toHaveBeenCalled();
  });

  it('요청한 뒤에 모델 설정을 지웠으면 model_error 로 끝낸다', async () => {
    llm.resolveError = new NotFoundException({
      code: 'MODEL_CONFIG_NOT_FOUND',
    });
    await run();
    expect(ended()).toEqual(failed('model_error'));
    expect(logged()).toContain('invalid_request 404');
  });

  it('제공자가 거절하면 model_error 로 끝내고 로그에는 종류와 글자 수만 남긴다 (REQ-SOPAUTHOR-003)', async () => {
    llm.replies = [providerError(401, `bad key for ${TEXT}`)];
    await run();
    expect(ended()).toEqual(failed('model_error'));
    expect(logs[0]).toHaveBeenCalledTimes(1);
    expect(logs[0]).toHaveBeenCalledWith(
      `authoring run run-1 failed: SopAuthoringModelError(auth 401) phase=outlining chars=${TEXT.length}`,
    );
    expect(logged()).not.toContain(SECRET);
  });

  it.each([
    [
      '원문을 읽지 못함',
      () => sources.take.mockRejectedValue(new SyntaxError(`near ${TEXT}`)),
      'SyntaxError',
    ],
    [
      '초안을 읽지 못함',
      () => books.findOne.mockRejectedValue(new Error(`down ${TEXT}`)),
      'Error',
    ],
  ])(
    '%s: internal_error 로 끝내고 로그에 원문을 남기지 않는다',
    async (_label, arrange, kind) => {
      arrange();
      await run();
      expect(ended()).toEqual(failed('internal_error'));
      expect(logs[0]).toHaveBeenCalledWith(
        `authoring run run-1 failed: ${kind} phase=none chars=${TEXT.length}`,
      );
      expect(logged()).not.toContain(SECRET);
    },
  );
});

describe('도중에 멈추는 작성 실행', () => {
  it.each([
    [
      '취소',
      { cancelRequested: true, timedOut: false },
      { status: 'cancelled' },
    ],
    [
      '시한',
      { cancelRequested: false, timedOut: true },
      { status: 'failed', reason: 'timeout' },
    ],
  ])(
    '%s: 도는 모델 호출을 끊고 제안을 남기지 않는다 (REQ-SOPAUTHOR-013)',
    async (_label, beat, end) => {
      const called = hangingModel();
      const done = run();
      const { opts } = await called;
      db.beatAuthoringRun.mockResolvedValue(beat);
      await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
      await done;

      expect(opts?.signal?.aborted).toBe(true);
      expect(llm.chat).toHaveBeenCalledTimes(1);
      expect(ended()).toEqual([end]);
      expect(logged()).toBe('[]');
    },
  );

  it('마지막 진행 신호 뒤에 취소를 요청받았으면 제안을 버리고 cancelled 로 끝낸다 (REQ-SOPAUTHOR-013)', async () => {
    // 취소를 요청받은 행은 completed 로 바꾸지 못한다.
    db.finishAuthoringRun.mockResolvedValueOnce(false);
    await run();
    expect(ended()).toEqual([
      expect.objectContaining({ status: 'completed' }),
      { status: 'cancelled' },
    ]);
  });

  it('서버가 종료 중이면 1초 안에 interrupted 로 끝낸다 (REQ-SOPAUTHOR-014)', async () => {
    const called = hangingModel();
    const done = run();
    await called;
    shutdown.isShuttingDown = true;
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_SHUTDOWN_CHECK_MS);
    await done;
    expect(ended()).toEqual(failed('interrupted'));
  });

  it('종료 중에 받은 것은 모델을 부르지 않고 interrupted 로 끝낸다', async () => {
    shutdown.isShuttingDown = true;
    await run();
    await jest.advanceTimersByTimeAsync(0);
    expect(llm.calls).toEqual([]);
    expect(ended()).toEqual(failed('interrupted'));
  });

  it('그 사이 끝났거나 지워졌으면 모델 호출을 끊고 아무것도 남기지 않는다', async () => {
    const called = hangingModel();
    const done = run();
    const { opts } = await called;
    db.beatAuthoringRun.mockResolvedValue(null);
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
    await done;
    expect(opts?.signal?.aborted).toBe(true);
    expect(db.finishAuthoringRun).not.toHaveBeenCalled();
  });

  it('5초마다 지금 단계 · 초안 revision · 토큰을 시한과 함께 남긴다', async () => {
    const called = hangingModel();
    const done = run();
    await called;
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
    expect(db.beatAuthoringRun.mock.calls).toEqual([
      [
        manager,
        'run-1',
        {
          draftRevision: 7,
          progress: { phase: 'outlining', done: 0, total: 1 },
          usage: { input: 0, output: 0 },
        },
        600_000,
      ],
    ]);
    db.beatAuthoringRun.mockResolvedValue(null);
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
    await done;
    expect(jest.getTimerCount()).toBe(0);
  });

  it('진행 신호를 남기지 못해도 멈추지 않는다', async () => {
    const called = hangingModel();
    const done = run();
    await called;
    db.beatAuthoringRun.mockRejectedValueOnce(new Error('db blip'));
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
    expect(db.finishAuthoringRun).not.toHaveBeenCalled();
    db.beatAuthoringRun.mockResolvedValue({
      cancelRequested: true,
      timedOut: false,
    });
    await jest.advanceTimersByTimeAsync(SOP_SCENARIO_BEAT_INTERVAL_MS);
    await done;
    expect(ended()).toEqual([{ status: 'cancelled' }]);
  });
});
