import {
  BOOK_ID,
  NODE_ID,
  WORKSPACE_ID,
} from './__test-utils__/sop-inbox-fixtures';
import { findInboxEntries } from './sop-inbox-item.query';

const query = jest.fn();
const JUDGED_AT = new Date('2026-12-02T00:00:00.000Z');

/** 처리 기록이 없는 개념 공백의 행 */
const row = {
  id: '1',
  kind: 'concept',
  at: new Date('2026-12-01T00:00:00.000Z'),
  bookVersion: 3,
  workflowId: '77777777-7777-4777-8777-777777777777',
  executionId: '88888888-8888-4888-8888-888888888888',
  nodeId: NODE_ID,
  sessionId: '99999999-9999-4999-8999-999999999999',
  turnIndex: 1,
  status: null,
  dismissReason: null,
  changedById: null,
  changedByName: null,
  changedAt: null,
  embedded: null,
  result: null,
  resultReason: null,
  resultVersion: null,
  resultConceptId: null,
  resultProcedureId: null,
  resultAt: null,
  turnStart: { input: { kind: 'message', text: '환불이요' } },
  conceptId: null,
};
const conceptOnly = {
  result: 'concept_only',
  resultVersion: 4,
  resultConceptId: 'refund',
  resultAt: JUDGED_AT,
};

async function read(overrides: Partial<Record<keyof typeof row, unknown>>) {
  query.mockResolvedValue([{ ...row, ...overrides }]);
  const [entry] = await findInboxEntries(
    { query },
    { workspaceId: WORKSPACE_ID, bookId: BOOK_ID },
    null,
    [1],
  );
  return entry;
}

describe('다시 분류 결과 읽기', () => {
  it('다시 분류하지 않은 항목은 결과와 실패 이유가 모두 없다', async () => {
    expect(await read({})).toMatchObject({
      kind: 'concept',
      conceptId: null,
      result: null,
      lastFailureReason: null,
    });
  });

  it('판정한 뒤 실패한 항목은 앞서 판정한 결과로 묶고 실패 이유를 따로 읽는다 (REQ-SOPINBOX-010)', async () => {
    const entry = await read({ ...conceptOnly, resultReason: 'time_limit' });
    expect(entry).toMatchObject({
      kind: 'procedure',
      conceptId: 'refund',
      lastFailureReason: 'time_limit',
    });
    expect(entry.result).toEqual({
      outcome: 'concept_only',
      version: 4,
      conceptId: 'refund',
      procedureId: null,
      at: JUDGED_AT,
    });
  });

  it('판정한 적 없이 실패한 항목은 실패 이유만 읽는다', async () => {
    expect(await read({ resultReason: 'provider_error' })).toMatchObject({
      kind: 'concept',
      result: null,
      lastFailureReason: 'provider_error',
    });
  });

  it('결과에 failed 가 적힌 옛 행은 결과 없이 실패 이유만 읽는다', async () => {
    expect(
      await read({
        result: 'failed',
        resultReason: 'invalid_answer',
        resultVersion: 4,
        resultAt: JUDGED_AT,
      }),
    ).toMatchObject({
      kind: 'concept',
      conceptId: null,
      result: null,
      lastFailureReason: 'invalid_answer',
    });
  });
});
