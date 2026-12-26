import type { SopApprovalSignalRow } from '../../sop/approval/sop-approval-request.store';

const UPDATE = /^\s*UPDATE/;

/**
 * 승인 요청의 저장 쿼리를 받아 적는 트랜잭션 manager. 어떤 저장을 불렀는지만 보고 쿼리 자체의 뜻은 DB 를 쓰는
 * `sop-approval-request-store.e2e-spec.ts` 가 본다.
 */
export function makeSopApprovalManager(signal: SopApprovalSignalRow | null) {
  const query = jest.fn((sql: string, params: unknown[]) => {
    if (sql.includes('INSERT INTO sop_approval_request')) {
      return Promise.resolve([{ id: params[0] }]);
    }
    if (UPDATE.test(sql)) return Promise.resolve([[], 0]);
    if (sql.includes('AS "approvalRequestId"')) {
      return Promise.resolve(signal ? [signal] : []);
    }
    if (sql.includes('FROM node_execution ne')) {
      return Promise.resolve([{ nodeId: 'node-sop' }]);
    }
    if (sql.includes('nextval')) return Promise.resolve([{ id: '41' }]);
    return Promise.resolve([]);
  });
  const sent = (part: string): unknown[][] =>
    query.mock.calls.filter(([sql]) => sql.includes(part)).map(([, p]) => p);
  return {
    query,
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    queryRunner: { isTransactionActive: true },
    /** 새 요청을 넣은 저장의 값 */
    requested: () => sent('INSERT INTO sop_approval_request'),
    /** 결정을 반영한 저장의 값 */
    settled: () => sent('applied_at = now()'),
    /** 기다리던 요청을 닫은 저장의 값 */
    closed: () => sent("SET status = 'closed'"),
  };
}

/** 담당자가 승인했고 아직 반영하지 않은 요청 */
export function approvedSignal(
  overrides: Partial<SopApprovalSignalRow> = {},
): SopApprovalSignalRow {
  return {
    approvalRequestId: 'apr-1',
    executionId: 'exec-1',
    nodeExecutionId: 'ne-1',
    nodeId: 'node-sop',
    workspaceId: 'ws-1',
    status: 'approved',
    decidedAt: new Date('2026-12-26T00:00:00.000Z'),
    customerMessage: null,
    appliedAt: null,
    result: null,
    ...overrides,
  };
}
