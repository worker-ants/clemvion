import { isValidUuid } from '../../../common/utils/uuid';
import { sopApprovalRequestId } from './sop-approval-id';

const KEY = {
  executionId: 'ex-1',
  nodeId: 'node-1',
  caseId: 'c1',
  actionId: 'a1',
};

describe('sopApprovalRequestId', () => {
  it('네 값이 같으면 늘 같은 UUID 다', () => {
    expect(sopApprovalRequestId(KEY)).toBe(sopApprovalRequestId({ ...KEY }));
    // 저장된 요청을 다시 찾는 값이라 계산이 바뀌면 배포 전에 만든 요청을 잃는다.
    expect(sopApprovalRequestId(KEY)).toBe(
      '603768a7-f7d0-5041-a999-94b4ff505806',
    );
    expect(isValidUuid(sopApprovalRequestId(KEY))).toBe(true);
  });

  it.each(['executionId', 'nodeId', 'caseId', 'actionId'] as const)(
    '%s 가 다르면 다른 UUID 다',
    (field) => {
      expect(sopApprovalRequestId({ ...KEY, [field]: 'other' })).not.toBe(
        sopApprovalRequestId(KEY),
      );
    },
  );

  it('값의 경계가 달라지면 다른 UUID 다', () => {
    expect(
      sopApprovalRequestId({ ...KEY, caseId: 'c1","a1', actionId: '' }),
    ).not.toBe(
      sopApprovalRequestId({ ...KEY, caseId: 'c1', actionId: 'a1","' }),
    );
  });
});
