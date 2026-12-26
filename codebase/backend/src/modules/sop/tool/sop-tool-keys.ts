import { createHash } from 'node:crypto';
import type { SopActionKey } from './sop-tool.types';

/** 호출 기록 · 대상 잠금 · `Idempotency-Key` 가 쓰는 키 문자열. */

/**
 * 실행 키 문자열. 네 값을 `CLE-SOP-TURN-RESIL` 「실행 키」의 순서로 잇는다. 값 안의 구분자 때문에 서로 다른 키가
 * 같은 문자열이 되지 않게 JSON 배열로 잇는다.
 */
export function actionKeyString(key: SopActionKey): string {
  return JSON.stringify([
    key.executionId,
    key.nodeId,
    key.caseId,
    key.pendingActionId,
  ]);
}

/**
 * 잠금 키. 부르는 대상의 ID(연결의 통합 ID, 워크플로우 바인딩이면 워크플로우 ID), operation, 대상 키 값을
 * 잇는다(`CLE-SOP-TOOL-CALL` 「실행 키와 대상 키」). 대상 키가 없거나 비었으면 `null` 이다.
 */
export function targetKeyString(
  calledTargetId: string,
  operation: string,
  targetKey: readonly string[] | undefined,
): string | null {
  if (!targetKey || targetKey.length === 0) return null;
  return JSON.stringify([calledTargetId, operation, ...targetKey]);
}

/** `Idempotency-Key` 값. 실행 키 문자열의 SHA-256 16진 문자열이다. */
export function idempotencyKeyOf(key: SopActionKey): string {
  return createHash('sha256').update(actionKeyString(key)).digest('hex');
}
