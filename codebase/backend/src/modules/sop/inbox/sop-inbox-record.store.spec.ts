import {
  BOOK_ID,
  USER_ID,
  WORKSPACE_ID,
} from './__test-utils__/sop-inbox-fixtures';
import {
  saveInboxResult,
  type SopInboxClassification,
} from './sop-inbox-record.store';

/** 저장한 값과 동시 요청은 `test/sop-inbox-store.e2e-spec.ts` 가 실제 Postgres 로 본다. */

const LEASE_TOKEN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const query = jest.fn();

beforeEach(() => query.mockReset().mockResolvedValue([[{ status: 'new' }], 1]));

const save = (classification: SopInboxClassification) =>
  saveInboxResult(
    { query },
    { workspaceId: WORKSPACE_ID, bookId: BOOK_ID },
    {
      id: 1,
      leaseToken: LEASE_TOKEN,
      version: 4,
      userId: USER_ID,
      classification,
    },
  );

/** 실행한 UPDATE 가 고치는 컬럼 */
function updatedColumns(): string[] {
  const [sql] = query.mock.calls[0] as [string];
  const set = /\bSET\b([\s\S]*?)\n(?:FROM|WHERE)\b/.exec(sql)?.[1] ?? '';
  return [...set.matchAll(/^\s*(\w+) = /gm)].map((match) => match[1]);
}

describe('다시 분류 결과 저장', () => {
  it('실패하면 이유만 적고 점유를 푼다. 판정 컬럼과 상태는 고치지 않는다 (REQ-SOPINBOX-010)', async () => {
    const status = await save({
      outcome: 'failed',
      reason: 'time_limit',
      conceptId: null,
      procedureId: null,
    });
    expect(status).toBe('new');
    expect(query).toHaveBeenCalledTimes(1);
    expect(updatedColumns().sort()).toEqual([
      'lease_token',
      'lease_until',
      'result_reason',
      'updated_at',
    ]);
    expect(query.mock.calls[0][1]).toEqual([
      1,
      BOOK_ID,
      WORKSPACE_ID,
      LEASE_TOKEN,
      'time_limit',
    ]);
  });

  it('판정하면 결과를 모두 적고 앞선 실패 이유를 비운다', async () => {
    await save({
      outcome: 'concept_only',
      reason: null,
      conceptId: 'refund',
      procedureId: null,
    });
    expect(updatedColumns()).toEqual(
      expect.arrayContaining([
        'result',
        'result_reason',
        'result_version',
        'result_concept_id',
        'result_procedure_id',
        'result_at',
        'status',
        'lease_token',
      ]),
    );
    expect(query.mock.calls[0][0]).toMatch(/result_reason = NULL/);
  });

  it('실패를 저장할 때도 점유를 잃었으면 null 이다', async () => {
    query.mockResolvedValue([[], 0]);
    expect(
      await save({
        outcome: 'failed',
        reason: 'provider_error',
        conceptId: null,
        procedureId: null,
      }),
    ).toBeNull();
  });
});
