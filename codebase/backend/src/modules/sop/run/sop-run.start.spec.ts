import { QueryFailedError } from 'typeorm';
import { createSopRun, sopRunJobOptions } from './sop-run.start';

const ACTIVE_INDEX = 'uq_active';
const violation = (constraint: string) =>
  new QueryFailedError(
    'INSERT',
    [],
    Object.assign(new Error('duplicate key'), { code: '23505', constraint }),
  );

describe('createSopRun', () => {
  const insert = jest.fn<Promise<string>, []>();
  const conflict = jest.fn<Promise<Error | null>, []>();
  const create = () =>
    createSopRun({ activeIndex: ACTIVE_INDEX, insert, conflict });

  beforeEach(() => {
    insert.mockReset();
    conflict.mockReset().mockResolvedValue(null);
  });

  it('막고 있는 실행이 있으면 다시 만들지 않고 그 에러를 던진다', async () => {
    const inProgress = new Error('in progress');
    insert.mockRejectedValue(violation(ACTIVE_INDEX));
    conflict.mockResolvedValue(inProgress);

    await expect(create()).rejects.toBe(inProgress);
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it('막던 실행이 끝났으면 세 번까지 만들어 보고 안 되면 DB 에러를 던진다', async () => {
    const blocked = violation(ACTIVE_INDEX);
    insert.mockRejectedValueOnce(blocked).mockResolvedValueOnce('run-1');
    await expect(create()).resolves.toBe('run-1');

    insert.mockReset().mockRejectedValue(blocked);
    await expect(create()).rejects.toBe(blocked);
    expect(insert).toHaveBeenCalledTimes(3);
  });

  it('다른 제약에 걸린 에러는 막은 실행을 찾지 않고 그대로 던진다', async () => {
    const other = violation('uq_other');
    insert.mockRejectedValue(other);

    await expect(create()).rejects.toBe(other);
    expect(conflict).not.toHaveBeenCalled();
  });
});

describe('sopRunJobOptions', () => {
  it('작업은 실행 ID 로 한 번만 돌고 실패한 것만 남긴다', () => {
    expect(sopRunJobOptions('run-1')).toEqual({
      jobId: 'run-1',
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: 100,
    });
  });
});
