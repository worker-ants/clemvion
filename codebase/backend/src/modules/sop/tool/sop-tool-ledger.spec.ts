import { Logger } from '@nestjs/common';
import { QueryFailedError, type Repository } from 'typeorm';
import type { SopToolLedgerEntry } from './sop-tool-call.entity';
import { SopToolLedger } from './sop-tool-ledger';

const input = {
  workspaceId: 'ws-1',
  executionId: 'e-1',
  actionKey: '["e-1","n-1","c-1","p-1"]',
  targetKey: null,
  contractId: 'return_request',
  service: 'http',
  operation: 'POST /returns',
  integrationId: 'int-1',
  calledWorkflowId: null,
};

const LOCK_MS = 120_000;

function setup() {
  const repo = {
    findOne: jest.fn().mockResolvedValue(null),
    insert: jest.fn().mockResolvedValue({ identifiers: [{ id: 'l-1' }] }),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    manager: { transaction: jest.fn() },
  };
  const ledger = new SopToolLedger(
    repo as unknown as Repository<SopToolLedgerEntry>,
    LOCK_MS,
  );
  return { ledger, repo };
}

/**
 * 대상 키가 있는 호출의 트랜잭션. `busy` 면 잠금 확인 조회가 행을 돌려준다. 트랜잭션 안의 쓰기는 `tx` 저장소로 간다.
 * 실제 SQL 의 뜻(잠금 시간 비교 · 직렬화)은 e2e `sop-tool-executor.e2e-spec.ts` 가 본다.
 */
function lockedSetup(busy = false) {
  const base = setup();
  const tx = {
    insert: jest.fn().mockResolvedValue({ identifiers: [{ id: 'l-1' }] }),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const query = jest.fn((sql: string, _params?: unknown[]) =>
    Promise.resolve(
      sql.includes('SELECT 1') && busy ? [{ '?column?': 1 }] : [],
    ),
  );
  const em = { query, getRepository: jest.fn(() => tx) };
  base.repo.manager.transaction.mockImplementation(
    (work: (m: typeof em) => Promise<unknown>) => work(em),
  );
  return { ...base, tx, query };
}

const lockedInput = {
  ...input,
  targetKey: '["int-1","POST /returns","A-1"]',
};

function pgError(code: string): QueryFailedError {
  return new QueryFailedError(
    'INSERT',
    [],
    Object.assign(new Error('pg'), { code }),
  );
}

describe('SopToolLedger.start', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('inserts a started record when none exists', async () => {
    const { ledger, repo } = setup();
    expect(await ledger.start(input)).toEqual({ kind: 'started', id: 'l-1' });
    expect(repo.findOne).toHaveBeenCalledWith({
      where: { workspaceId: 'ws-1', actionKey: input.actionKey },
    });
    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ ...input, state: 'started', output: null }),
    );
  });

  it('treats a unique violation on insert as already started', async () => {
    const { ledger, repo } = setup();
    repo.insert.mockRejectedValue(pgError('23505'));
    expect(await ledger.start(input)).toEqual({ kind: 'already_started' });
  });

  it.each([
    ['insert', pgError('57P01')],
    ['read', new Error('connection lost')],
  ])('reports unavailable when %s fails', async (stage, err) => {
    const { ledger, repo } = setup();
    if (stage === 'read') repo.findOne.mockRejectedValue(err);
    else repo.insert.mockRejectedValue(err);
    expect(await ledger.start(input)).toEqual({ kind: 'unavailable' });
  });

  it.each(['started', 'unknown'])('refuses a %s record', async (state) => {
    const { ledger, repo } = setup();
    repo.findOne.mockResolvedValue({ id: 'l-0', state });
    expect(await ledger.start(input)).toEqual({ kind: 'already_started' });
    expect(repo.insert).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('replays a succeeded record', async () => {
    const { ledger, repo } = setup();
    repo.findOne.mockResolvedValue({
      id: 'l-0',
      state: 'succeeded',
      output: { returnId: 'r-1' },
    });
    expect(await ledger.start(input)).toEqual({
      kind: 'replay',
      output: { returnId: 'r-1' },
    });
  });

  it('restarts a not_executed record with a conditional update', async () => {
    const { ledger, repo } = setup();
    repo.findOne.mockResolvedValue({ id: 'l-0', state: 'not_executed' });
    expect(await ledger.start(input)).toEqual({ kind: 'started', id: 'l-0' });
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'l-0', state: 'not_executed' },
      expect.objectContaining({ state: 'started', finishedAt: null }),
    );
    // 잠금 시간은 DB 시계(now())로 비교하므로 시작 시각도 DB 가 정한다.
    expect(repo.update.mock.calls[0][1]).toMatchObject({
      startedAt: expect.any(Function),
    });
  });

  // 계약의 바인딩이 통합에서 워크플로우로 바뀐 뒤 되돌리면 두 열을 함께 바꿔야 CHECK 를 지킨다.
  it('replaces both target columns when a restart changes the binding kind', async () => {
    const { ledger, repo } = setup();
    repo.findOne.mockResolvedValue({
      id: 'l-0',
      state: 'not_executed',
      integrationId: 'int-1',
      calledWorkflowId: null,
    });
    await ledger.start({
      ...input,
      service: 'workflow',
      operation: '교환 접수',
      integrationId: null,
      calledWorkflowId: 'wf-1',
    });
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'l-0', state: 'not_executed' },
      expect.objectContaining({
        service: 'workflow',
        operation: '교환 접수',
        integrationId: null,
        calledWorkflowId: 'wf-1',
      }),
    );
  });

  it('loses a concurrent restart as already started', async () => {
    const { ledger, repo } = setup();
    repo.findOne.mockResolvedValue({ id: 'l-0', state: 'not_executed' });
    repo.update.mockResolvedValue({ affected: 0 });
    expect(await ledger.start(input)).toEqual({ kind: 'already_started' });
  });

  it('reports unavailable when the restart update fails', async () => {
    const { ledger, repo } = setup();
    repo.findOne.mockResolvedValue({ id: 'l-0', state: 'not_executed' });
    repo.update.mockRejectedValue(pgError('57P01'));
    expect(await ledger.start(input)).toEqual({ kind: 'unavailable' });
  });

  it('reports unavailable when the insert returns no id', async () => {
    const { ledger, repo } = setup();
    repo.insert.mockResolvedValue({ identifiers: [] });
    expect(await ledger.start(input)).toEqual({ kind: 'unavailable' });
  });
});

describe('SopToolLedger.finish', () => {
  afterEach(() => jest.restoreAllMocks());

  it('finishes only a started record and stores output on success', async () => {
    const { ledger, repo } = setup();
    await ledger.finish('l-1', 'succeeded', { output: { returnId: 'r-1' } });
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'l-1', state: 'started' },
      expect.objectContaining({
        state: 'succeeded',
        output: { returnId: 'r-1' },
        errorCode: null,
      }),
    );
  });

  it('drops output on failure states', async () => {
    const { ledger, repo } = setup();
    await ledger.finish('l-1', 'unknown', {
      errorCode: 'SOP_TOOL_UNKNOWN_OUTCOME',
    });
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'l-1', state: 'started' },
      expect.objectContaining({
        state: 'unknown',
        output: null,
        errorCode: 'SOP_TOOL_UNKNOWN_OUTCOME',
      }),
    );
  });

  it('logs and swallows a write failure', async () => {
    const { ledger, repo } = setup();
    const log = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    repo.update.mockRejectedValue(new Error('db down'));
    await expect(
      ledger.finish('l-1', 'not_executed', {}),
    ).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith('sop_tool_call finish failed: db down');
  });
});

describe('SopToolLedger.start — target lock', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('does not open a transaction without a target key', async () => {
    const { ledger, repo } = setup();
    expect(await ledger.start(input)).toEqual({ kind: 'started', id: 'l-1' });
    expect(repo.manager.transaction).not.toHaveBeenCalled();
  });

  it('serializes on the lock key, ages stale started records, then checks and inserts in one transaction', async () => {
    const { ledger, repo, tx, query } = lockedSetup();
    expect(await ledger.start(lockedInput)).toEqual({
      kind: 'started',
      id: 'l-1',
    });
    expect(repo.manager.transaction).toHaveBeenCalledTimes(1);
    expect(repo.insert).not.toHaveBeenCalled();
    expect(tx.insert).toHaveBeenCalledWith(
      expect.objectContaining({ ...lockedInput, state: 'started' }),
    );
    const [timeout, lock, age, busy] = query.mock.calls;
    expect(timeout[0]).toBe("SET LOCAL lock_timeout = '5000ms'");
    expect(lock[0]).toContain('pg_advisory_xact_lock');
    expect(lock[1]).toEqual([`sop_tool_target:ws-1:${lockedInput.targetKey}`]);
    expect(age[0]).toMatch(/UPDATE sop_tool_call\s+SET state = 'unknown'/);
    expect(age[1]).toEqual(['ws-1', lockedInput.targetKey, LOCK_MS]);
    expect(busy[0]).toContain("state IN ('started', 'unknown')");
    expect(busy[1]).toEqual([
      'ws-1',
      lockedInput.targetKey,
      lockedInput.actionKey,
      LOCK_MS,
    ]);
  });

  it('refuses a busy target without creating a record', async () => {
    const { ledger, repo, tx } = lockedSetup(true);
    expect(await ledger.start(lockedInput)).toEqual({ kind: 'target_busy' });
    expect(tx.insert).not.toHaveBeenCalled();
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it('checks the lock before restarting a not_executed record', async () => {
    const busy = lockedSetup(true);
    busy.repo.findOne.mockResolvedValue({ id: 'l-0', state: 'not_executed' });
    expect(await busy.ledger.start(lockedInput)).toEqual({
      kind: 'target_busy',
    });
    expect(busy.tx.update).not.toHaveBeenCalled();
    expect(busy.repo.update).not.toHaveBeenCalled();

    const free = lockedSetup(false);
    free.repo.findOne.mockResolvedValue({ id: 'l-0', state: 'not_executed' });
    expect(await free.ledger.start(lockedInput)).toEqual({
      kind: 'started',
      id: 'l-0',
    });
    expect(free.tx.update).toHaveBeenCalledWith(
      { id: 'l-0', state: 'not_executed' },
      expect.objectContaining({ state: 'started', finishedAt: null }),
    );
  });

  it.each(['started', 'unknown', 'succeeded'])(
    'answers a %s record of the same action key before taking the lock',
    async (state) => {
      const { ledger, repo } = lockedSetup(true);
      repo.findOne.mockResolvedValue({ id: 'l-0', state, output: {} });
      const result = await ledger.start(lockedInput);
      expect(result.kind).toBe(
        state === 'succeeded' ? 'replay' : 'already_started',
      );
      expect(repo.manager.transaction).not.toHaveBeenCalled();
    },
  );

  it('treats a unique violation inside the transaction as already started', async () => {
    const { ledger, tx } = lockedSetup();
    tx.insert.mockRejectedValue(pgError('23505'));
    expect(await ledger.start(lockedInput)).toEqual({
      kind: 'already_started',
    });
  });

  it('reports target_busy when the lock wait times out', async () => {
    const { ledger, query, tx } = lockedSetup();
    query.mockResolvedValueOnce([]).mockRejectedValueOnce(pgError('55P03'));
    expect(await ledger.start(lockedInput)).toEqual({ kind: 'target_busy' });
    expect(tx.insert).not.toHaveBeenCalled();
  });

  it('reports unavailable when the lock query fails', async () => {
    const { ledger, query, tx } = lockedSetup();
    query.mockRejectedValueOnce(pgError('57P01'));
    expect(await ledger.start(lockedInput)).toEqual({ kind: 'unavailable' });
    expect(tx.insert).not.toHaveBeenCalled();
  });
});
