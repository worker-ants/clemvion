/**
 * 고객 요청 승인의 요청 ID. 근거: NERV `CLE-SOP-APPROVAL` 「시작」.
 */
import { createHash } from 'node:crypto';

/** 승인 요청 하나를 정하는 값. 실행 안의 노드 · 요청 건 · 보류 action 이다. */
export interface SopApprovalRequestKey {
  executionId: string;
  nodeId: string;
  caseId: string;
  actionId: string;
}

/**
 * 네 값에서 정해지는 UUID. 턴이 저장되기 전에 멈춰 다시 돌아도 같은 요청을 다시 찾는다. 값의 경계가 섞이지 않게 JSON
 * 배열로 이어 해시한다.
 */
export function sopApprovalRequestId(key: SopApprovalRequestKey): string {
  const hash = createHash('sha256')
    .update(
      JSON.stringify([key.executionId, key.nodeId, key.caseId, key.actionId]),
    )
    .digest('hex');
  // 이름에서 만든 UUID(버전 5)의 모양에 맞춘다. DB 의 uuid 컬럼과 `isValidUuid` 가 받는다.
  const variant = ((parseInt(hash[16], 16) & 0x3) | 0x8).toString(16);
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `5${hash.slice(13, 16)}`,
    `${variant}${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join('-');
}
