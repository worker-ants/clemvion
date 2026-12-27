import type { SopBookVersion } from '../../runner';
import type { SopInboxEntry } from '../sop-inbox-item.query';

export const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
export const BOOK_ID = '22222222-2222-4222-8222-222222222222';
export const USER_ID = '33333333-3333-4333-8333-333333333333';
export const NODE_ID = '44444444-4444-4444-8444-444444444444';
export const EMBEDDING_CONFIG_ID = '55555555-5555-4555-8555-555555555555';

/** 보강함이 읽는 값만 채운 승인 버전 */
export function inboxVersion(version = 4): SopBookVersion {
  return {
    bookId: BOOK_ID,
    versionId: '66666666-6666-4666-8666-666666666666',
    version,
    book: {
      concepts: [
        { id: 'refund', label: '환불', guides: [], system: false },
        { id: 'delivery', label: '배송', guides: [], system: false },
      ],
      procedures: [{ id: 'refund.request', label: '환불 접수' }],
    } as unknown as SopBookVersion['book'],
    embeddings: {
      configId: EMBEDDING_CONFIG_ID,
      model: 'embed-1',
      concepts: {},
      entryProcedures: {},
    },
  };
}

/** 개념 공백 항목 하나. 시각은 ID 가 클수록 나중이다. */
export function inboxEntry(
  id: number,
  overrides: Partial<SopInboxEntry> = {},
): SopInboxEntry {
  return {
    id,
    kind: 'concept',
    conceptId: null,
    text: `글 ${id}`,
    textState: 'full',
    principalUserId: null,
    principalDropped: false,
    at: new Date(Date.UTC(2026, 11, 1, 0, 0, id)),
    bookVersion: 3,
    workflowId: '77777777-7777-4777-8777-777777777777',
    executionId: '88888888-8888-4888-8888-888888888888',
    nodeId: NODE_ID,
    sessionId: '99999999-9999-4999-8999-999999999999',
    turnIndex: 1,
    status: 'new',
    dismissReason: null,
    changedBy: null,
    changedAt: null,
    embedded: false,
    result: null,
    lastFailureReason: null,
    ...overrides,
  };
}
