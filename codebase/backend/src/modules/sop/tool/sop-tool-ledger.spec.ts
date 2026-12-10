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
};

function setup() {
  const repo = {
    findOne: jest.fn().mockResolvedValue(null),
    insert: jest.fn().mockResolvedValue({ identifiers: [{ id: 'l-1' }] }),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const ledger = new SopToolLedger(
    repo as unknown as Repository<SopToolLedgerEntry>,
  );
  return { ledger, repo };
}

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
