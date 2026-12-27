import { HttpException, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { type DataSource, QueryFailedError, type Repository } from 'typeorm';
import { CustomValidationPipe } from '../../../common/pipes/validation.pipe';
import type { ModelConfigService } from '../../model-config/model-config.service';
import type { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { StartSopScenarioRunDto } from './dto/start-sop-scenario-run.dto';
import type { SopScenarioDefinition } from './sop-scenario-definition';
import * as reads from './sop-scenario-run.query';
import { SopScenarioRunService } from './sop-scenario-run.service';
import * as store from './sop-scenario-run.store';
import type { SopScenarioTargets } from './sop-scenario-targets';

jest.mock('./sop-scenario-run.store');
jest.mock('./sop-scenario-run.query');

const RUN_ID = '55555555-5555-4555-8555-555555555555';
const S1 = '33333333-3333-4333-8333-333333333331';
const S2 = '33333333-3333-4333-8333-333333333332';
const scope = { workspaceId: 'ws-1', bookId: 'book-1' };
const AT = new Date('2026-12-25T00:00:00Z');

const definition = (turns = 1): SopScenarioDefinition => ({
  now: '2026-12-25T10:00:00+09:00',
  customer: { verified: false },
  tools: {},
  turns: Array.from({ length: turns }, () => ({
    input: { kind: 'message', text: '취소해 주세요' },
  })),
});

const row = (
  patch: Partial<reads.SopScenarioRunRow> = {},
): reads.SopScenarioRunRow => ({
  id: RUN_ID,
  draftRevision: 3,
  version: null,
  status: 'queued',
  failureReason: null,
  modelConfigId: 'config-1',
  model: 'chat-model',
  inputTokens: 0,
  outputTokens: 0,
  cancelRequested: false,
  createdAt: AT,
  startedAt: null,
  finishedAt: null,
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
const targets = { assertRunnable: jest.fn() };
const modelConfigs = { resolveConfig: jest.fn() };
const service = new SopScenarioRunService(
  books as unknown as Repository<ProcedureBook>,
  dataSource as unknown as DataSource,
  queue as unknown as Queue,
  targets as unknown as SopScenarioTargets,
  modelConfigs as unknown as ModelConfigService,
);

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

const start = (patch: Partial<StartSopScenarioRunDto> = {}) =>
  service.start(scope, 'user-1', {
    target: { kind: 'draft', expectedRevision: 3 },
    scenarioIds: [S1, S2],
    ...patch,
  });

const activeConflict = () =>
  new QueryFailedError('INSERT', [], {
    code: '23505',
    constraint: 'uq_sop_scenario_run_workspace_active',
  } as unknown as Error);

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(Logger.prototype, 'error').mockImplementation();
  dataSource.transaction.mockImplementation((work) => work(manager));
  books.findOne.mockResolvedValue({ id: 'book-1' });
  targets.assertRunnable.mockResolvedValue({ draftRevision: 3, version: null });
  modelConfigs.resolveConfig.mockResolvedValue({
    id: 'config-1',
    defaultModel: 'chat-model',
  });
  db.lockScenariosForRun.mockResolvedValue(
    new Map([
      [S1, definition()],
      [S2, definition()],
    ]),
  );
  db.insertScenarioRun.mockResolvedValue(RUN_ID);
  db.dropQueuedScenarioRun.mockResolvedValue(true);
  query.findScenarioRunRow.mockResolvedValue(row());
  query.listScenarioRunItemRows.mockResolvedValue([]);
  query.findActiveScenarioRun.mockResolvedValue(null);
  queue.add.mockResolvedValue({ id: RUN_ID });
});

describe('실행 요청 (REQ-SOPSCENARIO-002 · 008)', () => {
  it('확인한 대상과 모델 설정으로 행을 만들고 큐에 넣는다', async () => {
    await expect(start()).resolves.toMatchObject({
      id: RUN_ID,
      status: 'queued',
      target: { kind: 'draft', draftRevision: 3 },
      modelConfigId: 'config-1',
      model: 'chat-model',
      createdAt: AT.toISOString(),
      startedAt: null,
      results: [],
    });
    expect(modelConfigs.resolveConfig).toHaveBeenCalledWith(
      undefined,
      'ws-1',
      'chat',
    );
    expect(db.insertScenarioRun).toHaveBeenCalledWith(manager, {
      scope,
      target: { draftRevision: 3, version: null },
      modelConfigId: 'config-1',
      model: 'chat-model',
      requestedBy: 'user-1',
      scenarioIds: [S1, S2],
    });
    expect(queue.add).toHaveBeenCalledWith(
      'run',
      { runId: RUN_ID },
      expect.objectContaining({ jobId: RUN_ID, attempts: 1 }),
    );
  });

  it('멈춘 시나리오 실행을 정리한 뒤에 만든다 (REQ-SOPSCENARIO-010)', async () => {
    await start();
    expect(db.interruptStaleScenarioRuns).toHaveBeenCalledWith(
      dataSource,
      'ws-1',
    );
    expect(
      db.interruptStaleScenarioRuns.mock.invocationCallOrder[0],
    ).toBeLessThan(db.insertScenarioRun.mock.invocationCallOrder[0]);
  });

  it('대상을 돌릴 수 없으면 행을 만들지 않는다 (REQ-SOPSCENARIO-003)', async () => {
    targets.assertRunnable.mockRejectedValue(
      new HttpException({ code: 'PROCEDURE_BOOK_CHECK_FAILED' }, 422),
    );
    await expect(failureOf(start())).resolves.toMatchObject({ status: 422 });
    expect(db.insertScenarioRun).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it.each([
    ['절차집', () => db.lockScenariosForRun.mockResolvedValue(null)],
    [
      '시나리오 하나',
      () =>
        db.lockScenariosForRun.mockResolvedValue(new Map([[S1, definition()]])),
    ],
  ])('%s 이(가) 없으면 404 이고 행을 만들지 않는다', async (_name, arrange) => {
    arrange();
    await expect(failureOf(start())).resolves.toMatchObject({
      status: 404,
      body: { code: 'RESOURCE_NOT_FOUND' },
    });
    expect(db.insertScenarioRun).not.toHaveBeenCalled();
  });

  it('턴을 모두 합쳐 100개까지 받고 101개면 400 이다', async () => {
    const of = (sizes: number[]) =>
      new Map(
        sizes.map((size, index) => [
          `33333333-3333-4333-8333-33333333334${index}`,
          definition(size),
        ]),
      );
    const run = (sizes: number[]) => {
      const locked = of(sizes);
      db.lockScenariosForRun.mockResolvedValue(locked);
      return start({ scenarioIds: [...locked.keys()] });
    };
    await expect(run([20, 20, 20, 20, 20])).resolves.toMatchObject({
      id: RUN_ID,
    });
    await expect(
      failureOf(run([20, 20, 20, 20, 20, 1])),
    ).resolves.toMatchObject({
      status: 400,
      body: {
        code: 'VALIDATION_ERROR',
        details: [{ field: 'scenarioIds', code: 'INVALID_FIELD' }],
      },
    });
  });

  it('저장된 정의가 지금 형식에 맞지 않으면 그 자리를 400 으로 알린다', async () => {
    db.lockScenariosForRun.mockResolvedValue(
      new Map<string, unknown>([
        [S1, definition()],
        [S2, { ...definition(), turns: [] }],
      ]),
    );
    const { status, body } = await failureOf(start());
    expect(status).toBe(400);
    expect(body).toMatchObject({
      details: [{ field: 'scenarioIds[1].turns' }],
    });
  });

  it('끝나지 않은 시나리오 실행이 있으면 어느 절차집의 무엇인지 409 로 알린다', async () => {
    db.insertScenarioRun.mockRejectedValue(activeConflict());
    query.findActiveScenarioRun.mockResolvedValue({
      runId: 'run-0',
      procedureBookId: 'book-9',
    });
    await expect(failureOf(start())).resolves.toMatchObject({
      status: 409,
      body: {
        code: 'SOP_SCENARIO_RUN_IN_PROGRESS',
        details: { runId: 'run-0', procedureBookId: 'book-9' },
      },
    });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('막던 시나리오 실행이 그 사이 끝났으면 다시 만든다', async () => {
    db.insertScenarioRun.mockRejectedValueOnce(activeConflict());
    await expect(start()).resolves.toMatchObject({ id: RUN_ID });
    expect(db.insertScenarioRun).toHaveBeenCalledTimes(2);
  });

  it('다른 DB 오류는 그대로 던진다', async () => {
    const other = new QueryFailedError('INSERT', [], {
      code: '23503',
      constraint: 'fk_sop_scenario_run_requested_by',
    } as unknown as Error);
    db.insertScenarioRun.mockRejectedValue(other);
    await expect(start()).rejects.toBe(other);
    expect(db.insertScenarioRun).toHaveBeenCalledTimes(1);
  });

  it('큐에 넣지 못하면 만든 행을 지우고 503 이다', async () => {
    queue.add.mockRejectedValue(new Error('redis down'));
    await expect(failureOf(start())).resolves.toMatchObject({
      status: 503,
      body: { code: 'SERVICE_UNAVAILABLE' },
    });
    expect(db.dropQueuedScenarioRun).toHaveBeenCalledWith(manager, RUN_ID);
  });

  it('큐가 답하지 않으면 5초까지만 기다리고 503 이다', async () => {
    queue.add.mockReturnValue(new Promise(() => {}));
    jest.useFakeTimers();
    try {
      const settled = jest.fn();
      const failure = failureOf(start()).finally(settled);
      await jest.advanceTimersByTimeAsync(4_999);
      expect(queue.add).toHaveBeenCalledTimes(1);
      expect(settled).not.toHaveBeenCalled();
      expect(db.dropQueuedScenarioRun).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(settled).toHaveBeenCalledTimes(1);
      await expect(failure).resolves.toMatchObject({
        status: 503,
        body: { code: 'SERVICE_UNAVAILABLE' },
      });
      expect(db.dropQueuedScenarioRun).toHaveBeenCalledWith(manager, RUN_ID);
    } finally {
      jest.useRealTimers();
    }
  });

  it('응답은 늦었지만 워커가 이미 시작했으면 지우지 않고 받는다', async () => {
    queue.add.mockRejectedValue(new Error('timeout'));
    db.dropQueuedScenarioRun.mockResolvedValue(false);
    await expect(start()).resolves.toMatchObject({ id: RUN_ID });
  });
});

describe('조회 (REQ-SOPSCENARIO-010 · 013)', () => {
  it('끝나지 않은 시나리오 실행을 읽을 때 멈춘 것을 정리하고 다시 읽는다', async () => {
    query.findScenarioRunRow
      .mockResolvedValueOnce(row({ status: 'running' }))
      .mockResolvedValueOnce(
        row({ status: 'failed', failureReason: 'interrupted' }),
      );
    await expect(service.get(scope, RUN_ID)).resolves.toMatchObject({
      status: 'failed',
      failureReason: 'interrupted',
    });
    expect(db.interruptStaleScenarioRuns).toHaveBeenCalledWith(
      dataSource,
      'ws-1',
    );
  });

  it('끝난 시나리오 실행은 정리하지 않고 돌려준다', async () => {
    query.findScenarioRunRow.mockResolvedValue(row({ status: 'completed' }));
    await service.get(scope, RUN_ID);
    expect(db.interruptStaleScenarioRuns).not.toHaveBeenCalled();
  });

  it('절차집 · 시나리오 실행 · 결과가 없으면 404 다', async () => {
    query.findScenarioRunRow.mockResolvedValue(null);
    query.findScenarioResultRow.mockResolvedValue(null);
    const messages: unknown[] = [];
    for (const work of [
      () => service.get(scope, RUN_ID),
      () => service.cancel(scope, RUN_ID),
      () => service.getResult(scope, 'result-1'),
    ]) {
      const { status, body } = await failureOf(work());
      expect(status).toBe(404);
      messages.push((body as { message: string }).message);
    }
    expect(messages).toEqual([
      'Scenario run not found',
      'Scenario run not found',
      'Scenario result not found',
    ]);
    books.findOne.mockResolvedValue(null);
    await expect(failureOf(service.get(scope, RUN_ID))).resolves.toMatchObject({
      status: 404,
      body: { message: 'Procedure book not found' },
    });
    expect(db.requestScenarioRunCancel).not.toHaveBeenCalled();
  });

  it('결과의 턴에 남은 자격 증명을 가리고 시나리오 정의는 그대로 돌려준다 (REQ-SOPSCENARIO-011)', async () => {
    query.findScenarioResultRow.mockResolvedValue({
      id: 'result-1',
      runId: RUN_ID,
      scenarioId: S1,
      scenarioName: '취소',
      scenarioRevision: 2,
      status: 'passed',
      stopReason: null,
      definition: definition(),
      turns: [
        {
          toolCalls: [
            {
              contractId: 'orders.get',
              effect: 'read',
              args: {},
              valueIndex: 0,
              result: 'succeeded',
              output: { password: 'plain' },
            },
          ],
          actual: {
            turnEnd: 'answered',
            conceptNone: false,
            stateChanges: [],
            cases: [
              {
                concept: 'order-cancel',
                procedure: 'cancel',
                status: 'done',
                asks: [],
                options: [],
                collected: {
                  orderToken: { value: 'plain', source: 'user' },
                  주문번호: { value: 'A100', source: 'user' },
                },
                handoff: null,
                pendingAction: null,
              },
            ],
          },
          failures: [
            {
              path: 'cases[0].collected.orderToken.value',
              expected: 'plain-expected',
              actual: 'plain',
            },
          ],
        },
      ],
      draftRevision: null,
      version: 4,
      model: 'chat-model',
      requestedAt: AT,
    });
    const result = await service.getResult(scope, 'result-1');
    expect(result).toMatchObject({
      target: { kind: 'version', version: 4 },
      scenarioName: '취소',
      definition: definition(),
    });
    expect(JSON.stringify(result.turns)).not.toContain('plain');
    const [{ actual, failures }] = result.turns;
    expect(actual!.cases[0].collected).toEqual({
      orderToken: { value: '***', source: null },
      주문번호: { value: 'A100', source: 'user' },
    });
    expect(failures).toEqual([
      {
        path: 'cases[0].collected.orderToken.value',
        expected: '***',
        actual: '***',
      },
    ]);
  });
});

describe('취소 (REQ-SOPSCENARIO-009)', () => {
  it('시작 전이면 바로 cancelled 로 끝내고 그 사이 시작했을 때를 위해 요청도 남긴다', async () => {
    await service.cancel(scope, RUN_ID);
    expect(db.finishScenarioRun).toHaveBeenCalledWith(
      dataSource,
      RUN_ID,
      'queued',
      { status: 'cancelled' },
    );
    expect(db.requestScenarioRunCancel).toHaveBeenCalledWith(manager, RUN_ID);
  });

  it('도는 중이면 요청만 남긴다', async () => {
    query.findScenarioRunRow.mockResolvedValue(row({ status: 'running' }));
    await service.cancel(scope, RUN_ID);
    expect(db.finishScenarioRun).not.toHaveBeenCalled();
    expect(db.requestScenarioRunCancel).toHaveBeenCalledTimes(1);
  });

  it('이미 끝났으면 그대로 돌려준다', async () => {
    query.findScenarioRunRow.mockResolvedValue(row({ status: 'completed' }));
    await expect(service.cancel(scope, RUN_ID)).resolves.toMatchObject({
      status: 'completed',
    });
  });
});

describe('요청 형식', () => {
  const pipe = new CustomValidationPipe();
  const validate = (body: unknown) =>
    pipe.transform(body, {
      type: 'body',
      metatype: StartSopScenarioRunDto,
    }) as Promise<StartSopScenarioRunDto>;
  const draft = { kind: 'draft', expectedRevision: 3 };

  it('초안과 승인 버전을 받고 구분 값을 남긴다', async () => {
    await expect(
      validate({ target: draft, scenarioIds: [S1] }),
    ).resolves.toEqual({ target: draft, scenarioIds: [S1] });
    await expect(
      validate({
        target: { kind: 'version', version: 4 },
        scenarioIds: [S1, S2],
        modelConfigId: RUN_ID,
      }),
    ).resolves.toEqual({
      target: { kind: 'version', version: 4 },
      scenarioIds: [S1, S2],
      modelConfigId: RUN_ID,
    });
  });

  it.each([
    ['없음', undefined],
    ['null', null],
    ['문자열', 'draft'],
    ['배열', [draft]],
    ['빈 객체', {}],
    ['모르는 종류', { kind: 'latest', expectedRevision: 3 }],
    ['종류 없음', { expectedRevision: 3 }],
    ['revision 없음', { kind: 'draft' }],
    ['0', { kind: 'draft', expectedRevision: 0 }],
    ['소수', { kind: 'version', version: 1.5 }],
    ['다른 종류의 필드', { kind: 'draft', version: 4 }],
    ['두 종류의 필드', { ...draft, version: 4 }],
  ])('대상이 %s 이면 400 이다', async (_name, target) => {
    await expect(
      failureOf(validate({ target, scenarioIds: [S1] })),
    ).resolves.toMatchObject({ status: 400 });
  });

  it.each([
    ['없음', undefined],
    ['0개', []],
    [
      '21개',
      Array.from(
        { length: 21 },
        (_, i) =>
          `33333333-3333-4333-8333-3333333333${String(i).padStart(2, '0')}`,
      ),
    ],
    ['같은 시나리오 두 번', [S1, S1]],
    [
      '대소문자만 다른 같은 시나리오',
      [
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
      ],
    ],
    ['UUID 아님', ['x']],
    ['배열 아님', S1],
  ])('시나리오가 %s 이면 400 이다', async (_name, scenarioIds) => {
    await expect(
      failureOf(validate({ target: draft, scenarioIds })),
    ).resolves.toMatchObject({ status: 400 });
  });

  it.each([[null], ['x'], ['']])(
    '모델 설정이 %j 이면 400 이다',
    async (modelConfigId) => {
      await expect(
        failureOf(
          validate({ target: draft, scenarioIds: [S1], modelConfigId }),
        ),
      ).resolves.toMatchObject({ status: 400 });
    },
  );
});
