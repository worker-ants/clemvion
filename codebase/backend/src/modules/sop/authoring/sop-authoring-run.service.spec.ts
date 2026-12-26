import { HttpException, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { type DataSource, QueryFailedError, type Repository } from 'typeorm';
import { CustomValidationPipe } from '../../../common/pipes/validation.pipe';
import type { ModelConfigService } from '../../model-config/model-config.service';
import type { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { StartSopAuthoringRunDto } from './dto/start-sop-authoring-run.dto';
import { authoringSourceEmpty } from './sop-authoring-exceptions';
import * as reads from './sop-authoring-run.query';
import { SopAuthoringRunService } from './sop-authoring-run.service';
import * as store from './sop-authoring-run.store';
import type { SopAuthoringSourceReader } from './source/sop-authoring-source-reader';
import type { SopAuthoringSourceStore } from './source/sop-authoring-source-store';

jest.mock('./sop-authoring-run.store');
jest.mock('./sop-authoring-run.query');

const RUN_ID = '55555555-5555-4555-8555-555555555555';
const scope = { workspaceId: 'ws-1', bookId: 'book-1' };
const AT = new Date('2026-12-26T00:00:00Z');
const SECRET = '사내 비밀 규정';
const SOURCE = {
  kind: 'md' as const,
  name: '환불.md',
  chars: 8,
  text: SECRET,
  pages: [],
};

const row = (
  patch: Partial<reads.SopAuthoringRunRow> = {},
): reads.SopAuthoringRunRow => ({
  id: RUN_ID,
  status: 'queued',
  failureReason: null,
  sourceKind: 'md',
  sourceName: '환불.md',
  sourceChars: 8,
  itemCount: null,
  createdAt: AT,
  finishedAt: null,
  cancelRequested: false,
  draftRevision: null,
  phase: null,
  phaseDone: 0,
  phaseTotal: 0,
  modelConfigId: 'config-1',
  model: 'chat-model',
  inputTokens: 0,
  outputTokens: 0,
  startedAt: null,
  proposal: null,
  ...patch,
});

const db = jest.mocked(store);
const query = jest.mocked(reads);
const books = { findOne: jest.fn() };
const manager = { name: 'manager' };
const dataSource = {
  manager,
  transaction: jest.fn((work: (m: typeof manager) => unknown) => work(manager)),
};
const queue = { add: jest.fn() };
const modelConfigs = { resolveConfig: jest.fn() };
const reader = { read: jest.fn() };
const sources = { put: jest.fn(), drop: jest.fn() };
const service = new SopAuthoringRunService(
  books as unknown as Repository<ProcedureBook>,
  dataSource as unknown as DataSource,
  queue as unknown as Queue,
  modelConfigs as unknown as ModelConfigService,
  reader as unknown as SopAuthoringSourceReader,
  sources as unknown as SopAuthoringSourceStore,
);
let errors: jest.SpyInstance;

async function failureOf(work: Promise<unknown>) {
  const error = await work.then(
    () => {
      throw new Error('에러가 나지 않았다');
    },
    (err: unknown) => err,
  );
  if (!(error instanceof HttpException)) throw error;
  return { status: error.getStatus(), body: error.getResponse() };
}

const start = () => service.start(scope, 'user-1', { text: SECRET });

const activeConflict = () =>
  new QueryFailedError('INSERT', [], {
    code: '23505',
    constraint: 'uq_sop_authoring_run_procedure_book_active',
  } as unknown as Error);

beforeEach(() => {
  jest.resetAllMocks();
  errors = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  dataSource.transaction.mockImplementation((work) => work(manager));
  books.findOne.mockResolvedValue({ id: 'book-1' });
  modelConfigs.resolveConfig.mockResolvedValue({
    id: 'config-1',
    defaultModel: 'chat-model',
  });
  reader.read.mockResolvedValue(SOURCE);
  sources.put.mockResolvedValue(undefined);
  sources.drop.mockResolvedValue(undefined);
  queue.add.mockResolvedValue({ id: RUN_ID });
  db.insertAuthoringRun.mockResolvedValue(RUN_ID);
  db.dropQueuedAuthoringRun.mockResolvedValue(true);
  db.interruptStaleAuthoringRuns.mockResolvedValue(false);
  query.findAuthoringRunRow.mockResolvedValue(row());
  query.findActiveAuthoringRunId.mockResolvedValue(null);
});

describe('요청 (REQ-SOPAUTHOR-001 · 002)', () => {
  it('행을 만들고 원문을 Redis 에 둔 뒤 큐에는 ID 만 넣는다 (REQ-SOPAUTHOR-003)', async () => {
    await expect(start()).resolves.toMatchObject({
      id: RUN_ID,
      status: 'queued',
      sourceName: '환불.md',
      createdAt: AT.toISOString(),
      startedAt: null,
      proposal: null,
    });
    expect(modelConfigs.resolveConfig).toHaveBeenCalledWith(
      undefined,
      'ws-1',
      'chat',
    );
    expect(db.insertAuthoringRun).toHaveBeenCalledWith(manager, {
      scope,
      source: SOURCE,
      modelConfigId: 'config-1',
      model: 'chat-model',
      requestedBy: 'user-1',
    });
    expect(sources.put).toHaveBeenCalledWith(RUN_ID, SOURCE);
    expect(queue.add).toHaveBeenCalledWith(
      'run',
      { runId: RUN_ID },
      expect.objectContaining({ jobId: RUN_ID, attempts: 1 }),
    );
    expect(sources.put.mock.invocationCallOrder[0]).toBeLessThan(
      queue.add.mock.invocationCallOrder[0],
    );
  });

  it('멈춘 작성 실행을 정리한 뒤에 만든다 (REQ-SOPAUTHOR-014)', async () => {
    await start();
    expect(db.interruptStaleAuthoringRuns).toHaveBeenCalledWith(manager, scope);
    expect(
      db.interruptStaleAuthoringRuns.mock.invocationCallOrder[0],
    ).toBeLessThan(db.insertAuthoringRun.mock.invocationCallOrder[0]);
  });

  it('절차집, 모델 설정, 원문 순서로 확인하고 앞이 틀리면 뒤를 보지 않는다', async () => {
    books.findOne.mockResolvedValue(null);
    await expect(failureOf(start())).resolves.toMatchObject({
      status: 404,
      body: { code: 'RESOURCE_NOT_FOUND' },
    });
    expect(modelConfigs.resolveConfig).not.toHaveBeenCalled();

    books.findOne.mockResolvedValue({ id: 'book-1' });
    modelConfigs.resolveConfig.mockRejectedValueOnce(
      new HttpException({ code: 'MODEL_CONFIG_NOT_FOUND' }, 404),
    );
    await expect(failureOf(start())).resolves.toMatchObject({ status: 404 });
    expect(reader.read).not.toHaveBeenCalled();

    reader.read.mockRejectedValue(authoringSourceEmpty());
    await expect(failureOf(start())).resolves.toMatchObject({
      status: 422,
      body: { code: 'SOP_AUTHORING_SOURCE_EMPTY' },
    });
    expect(db.insertAuthoringRun).not.toHaveBeenCalled();
    expect(sources.put).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('확인하는 사이 절차집을 지웠으면 404 이고 원문을 두지 않는다', async () => {
    db.insertAuthoringRun.mockResolvedValue(null);
    await expect(failureOf(start())).resolves.toMatchObject({ status: 404 });
    expect(sources.put).not.toHaveBeenCalled();
  });

  it('끝나지 않은 작성 실행이 있으면 파일을 읽지 않고 409 다 (REQ-SOPAUTHOR-012)', async () => {
    query.findActiveAuthoringRunId.mockResolvedValue('run-0');
    await expect(failureOf(start())).resolves.toMatchObject({
      status: 409,
      body: { details: { runId: 'run-0' } },
    });
    // 멈춘 것을 먼저 정리해야 끊긴 작성 실행이 새 요청을 막지 않는다.
    expect(
      db.interruptStaleAuthoringRuns.mock.invocationCallOrder[0],
    ).toBeLessThan(query.findActiveAuthoringRunId.mock.invocationCallOrder[0]);
    expect(reader.read).not.toHaveBeenCalled();
    expect(db.insertAuthoringRun).not.toHaveBeenCalled();
  });

  it('파일을 읽는 사이 다른 요청이 먼저 만들었으면 그 ID 와 함께 409 다 (REQ-SOPAUTHOR-012)', async () => {
    db.insertAuthoringRun.mockRejectedValue(activeConflict());
    query.findActiveAuthoringRunId
      .mockResolvedValueOnce(null)
      .mockResolvedValue('run-0');
    await expect(failureOf(start())).resolves.toMatchObject({
      status: 409,
      body: {
        code: 'SOP_AUTHORING_RUN_IN_PROGRESS',
        details: { runId: 'run-0' },
      },
    });
    expect(sources.put).not.toHaveBeenCalled();
  });

  it('막던 작성 실행이 그 사이 끝났으면 다시 만들고 세 번까지만 해 본다', async () => {
    db.insertAuthoringRun.mockRejectedValueOnce(activeConflict());
    await expect(start()).resolves.toMatchObject({ id: RUN_ID });
    expect(db.insertAuthoringRun).toHaveBeenCalledTimes(2);

    db.insertAuthoringRun.mockReset().mockRejectedValue(activeConflict());
    await expect(start()).rejects.toBeInstanceOf(QueryFailedError);
    expect(db.insertAuthoringRun).toHaveBeenCalledTimes(3);
  });

  it('다른 DB 에러는 그대로 던진다', async () => {
    const other = new QueryFailedError('INSERT', [], {
      code: '23503',
      constraint: 'fk_sop_authoring_run_requested_by',
    } as unknown as Error);
    db.insertAuthoringRun.mockRejectedValue(other);
    await expect(start()).rejects.toBe(other);
    expect(db.insertAuthoringRun).toHaveBeenCalledTimes(1);
  });
});

describe('큐에 넣지 못했을 때', () => {
  /** Redis 에러에는 보내려던 명령의 인자가 실린다. */
  const redisError = () =>
    Object.assign(new Error(`SET failed: ${SECRET}`), {
      name: 'ReplyError',
      command: { name: 'set', args: [SECRET] },
    });

  it.each([
    ['원문', () => sources.put.mockRejectedValue(redisError())],
    ['작업', () => queue.add.mockRejectedValue(redisError())],
  ])(
    '%s 을(를) 넣지 못하면 행과 원문을 지우고 503 이며 로그에 원문이 없다',
    async (_label, arrange) => {
      arrange();
      const { status, body } = await failureOf(start());
      expect(status).toBe(503);
      expect(body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      expect(db.dropQueuedAuthoringRun).toHaveBeenCalledWith(manager, RUN_ID);
      expect(sources.drop).toHaveBeenCalledWith(RUN_ID);
      expect(errors).toHaveBeenCalledWith(
        `authoring run ${RUN_ID} could not be queued: ReplyError`,
      );
      expect(JSON.stringify([errors.mock.calls, body])).not.toContain(SECRET);
    },
  );

  it('Redis 가 답하지 않으면 5초까지만 기다리고 503 이다', async () => {
    sources.put.mockReturnValue(new Promise(() => undefined));
    sources.drop.mockReturnValue(new Promise(() => undefined));
    jest.useFakeTimers();
    try {
      const settled = jest.fn();
      const failure = failureOf(start()).finally(settled);
      await jest.advanceTimersByTimeAsync(4_999);
      expect(settled).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(settled).toHaveBeenCalledTimes(1);
      await expect(failure).resolves.toMatchObject({ status: 503 });
      expect(db.dropQueuedAuthoringRun).toHaveBeenCalledWith(manager, RUN_ID);
    } finally {
      jest.useRealTimers();
    }
  });

  it('응답은 늦었지만 워커가 이미 시작했으면 지우지 않고 받는다', async () => {
    queue.add.mockRejectedValue(new Error('timeout'));
    db.dropQueuedAuthoringRun.mockResolvedValue(false);
    await expect(start()).resolves.toMatchObject({ id: RUN_ID });
    expect(sources.drop).not.toHaveBeenCalled();
  });
});

describe('원문을 넣는 사이의 취소 (REQ-SOPAUTHOR-003)', () => {
  it('취소됐으면 뒤에 넣은 원문을 지우고 취소된 상태로 답한다', async () => {
    query.findAuthoringRunRow.mockResolvedValue(row({ status: 'cancelled' }));
    await expect(start()).resolves.toMatchObject({ status: 'cancelled' });
    expect(sources.drop).toHaveBeenCalledWith(RUN_ID);
    expect(sources.put.mock.invocationCallOrder[0]).toBeLessThan(
      sources.drop.mock.invocationCallOrder[0],
    );
  });

  it.each(['queued', 'running'] as const)(
    '%s 이면 워커가 읽을 원문을 지우지 않는다',
    async (status) => {
      query.findAuthoringRunRow.mockResolvedValue(row({ status }));
      await start();
      expect(sources.drop).not.toHaveBeenCalled();
    },
  );
});

describe('조회 (REQ-SOPAUTHOR-015 · 016)', () => {
  it('목록에는 제안을 싣지 않는다', async () => {
    query.listAuthoringRunRows.mockResolvedValue([
      row({ status: 'completed', itemCount: 3, finishedAt: AT }),
    ]);
    await expect(service.list(scope)).resolves.toEqual({
      items: [
        {
          id: RUN_ID,
          status: 'completed',
          failureReason: null,
          sourceKind: 'md',
          sourceName: '환불.md',
          sourceChars: 8,
          itemCount: 3,
          createdAt: AT.toISOString(),
          finishedAt: AT.toISOString(),
        },
      ],
    });
    expect(query.listAuthoringRunRows).toHaveBeenCalledWith(manager, scope);
    expect(db.interruptStaleAuthoringRuns).not.toHaveBeenCalled();
  });

  it('끝나지 않은 것이 있으면 멈춘 것을 정리하고 바뀐 때만 다시 읽는다 (REQ-SOPAUTHOR-014)', async () => {
    const running = row({ status: 'running' });
    const stopped = row({ status: 'failed', failureReason: 'interrupted' });
    query.listAuthoringRunRows.mockResolvedValue([running]);
    await service.list(scope);
    expect(query.listAuthoringRunRows).toHaveBeenCalledTimes(1);

    db.interruptStaleAuthoringRuns.mockResolvedValue(true);
    query.listAuthoringRunRows
      .mockResolvedValueOnce([running])
      .mockResolvedValueOnce([stopped]);
    await expect(service.list(scope)).resolves.toMatchObject({
      items: [{ status: 'failed', failureReason: 'interrupted' }],
    });

    query.findAuthoringRunRow
      .mockResolvedValueOnce(running)
      .mockResolvedValueOnce(stopped);
    await expect(service.get(scope, RUN_ID)).resolves.toMatchObject({
      status: 'failed',
      failureReason: 'interrupted',
    });
  });

  it('끝난 작성 실행은 정리하지 않고 제안과 함께 돌려준다', async () => {
    const proposal = {
      items: [],
      neededTools: [],
      droppedItemCount: 0,
      unreadParts: [],
    };
    query.findAuthoringRunRow.mockResolvedValue(
      row({ status: 'completed', proposal, startedAt: AT, finishedAt: AT }),
    );
    await expect(service.get(scope, RUN_ID)).resolves.toMatchObject({
      proposal,
      startedAt: AT.toISOString(),
    });
    expect(query.findAuthoringRunRow).toHaveBeenCalledWith(
      manager,
      scope,
      RUN_ID,
    );
    expect(db.interruptStaleAuthoringRuns).not.toHaveBeenCalled();
  });

  it('절차집이나 작성 실행이 없으면 404 다', async () => {
    query.findAuthoringRunRow.mockResolvedValue(null);
    const notFound = (message: string) => ({
      status: 404,
      body: { code: 'RESOURCE_NOT_FOUND', message },
    });
    await expect(failureOf(service.get(scope, RUN_ID))).resolves.toMatchObject(
      notFound('Authoring run not found'),
    );
    await expect(
      failureOf(service.cancel(scope, RUN_ID)),
    ).resolves.toMatchObject(notFound('Authoring run not found'));
    books.findOne.mockResolvedValue(null);
    await expect(failureOf(service.get(scope, RUN_ID))).resolves.toMatchObject(
      notFound('Procedure book not found'),
    );
    await expect(failureOf(service.list(scope))).resolves.toMatchObject(
      notFound('Procedure book not found'),
    );
    expect(books.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'book-1', workspaceId: 'ws-1' },
      }),
    );
    expect(db.requestAuthoringRunCancel).not.toHaveBeenCalled();
  });
});

describe('취소 (REQ-SOPAUTHOR-013)', () => {
  it('시작 전이면 바로 끝내고 Redis 의 원문을 지운다', async () => {
    db.cancelQueuedAuthoringRun.mockResolvedValue(true);
    await service.cancel(scope, RUN_ID);
    expect(db.cancelQueuedAuthoringRun).toHaveBeenCalledWith(manager, RUN_ID);
    expect(sources.drop).toHaveBeenCalledWith(RUN_ID);
    expect(db.requestAuthoringRunCancel).not.toHaveBeenCalled();
  });

  it('원문을 지우지 못해도 취소는 끝난다', async () => {
    db.cancelQueuedAuthoringRun.mockResolvedValue(true);
    sources.drop.mockRejectedValue(new Error('redis down'));
    await expect(service.cancel(scope, RUN_ID)).resolves.toMatchObject({
      id: RUN_ID,
    });
  });

  it('도는 중이거나 그 사이 시작했으면 요청만 남긴다', async () => {
    db.cancelQueuedAuthoringRun.mockResolvedValue(false);
    await service.cancel(scope, RUN_ID);
    expect(db.requestAuthoringRunCancel).toHaveBeenCalledWith(manager, RUN_ID);
    expect(sources.drop).not.toHaveBeenCalled();
  });

  it('이미 끝났으면 그대로 돌려준다', async () => {
    query.findAuthoringRunRow.mockResolvedValue(row({ status: 'completed' }));
    await expect(service.cancel(scope, RUN_ID)).resolves.toMatchObject({
      status: 'completed',
    });
    expect(db.cancelQueuedAuthoringRun).not.toHaveBeenCalled();
    expect(db.requestAuthoringRunCancel).not.toHaveBeenCalled();
  });
});

describe('요청 형식', () => {
  const pipe = new CustomValidationPipe();
  const validate = (body: unknown) =>
    pipe.transform(body, {
      type: 'body',
      metatype: StartSopAuthoringRunDto,
    }) as Promise<StartSopAuthoringRunDto>;

  it('글과 모델 설정을 받고 둘 다 뺄 수 있다', async () => {
    await expect(validate({})).resolves.toEqual({});
    await expect(
      validate({ text: '환불', modelConfigId: RUN_ID }),
    ).resolves.toEqual({ text: '환불', modelConfigId: RUN_ID });
  });

  it.each([
    ['글이 배열', { text: ['환불', '교환'] }],
    ['글이 null', { text: null }],
    ['모델 설정이 빈 글', { modelConfigId: '' }],
    ['모델 설정이 UUID 가 아님', { modelConfigId: 'cfg' }],
    ['정하지 않은 칸이 있음', { text: '환불', extra: 'x' }],
  ])('%s 이면 400 이다', async (_label, body) => {
    await expect(failureOf(validate(body))).resolves.toMatchObject({
      status: 400,
      body: { code: 'VALIDATION_ERROR' },
    });
  });
});
