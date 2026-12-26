/**
 * 고객 요청 승인의 정리 작업 큐. 근거: NERV `CLE-SOP-APPROVAL-DATA` 「정리 작업」, `CLE-PLAT-QUEUE`.
 *
 * 시스템 상태의 큐 목록이 서비스를 가져오지 않고 이름만 쓰도록 파일을 나눈다.
 */
export const SOP_APPROVAL_RECONCILE_QUEUE = 'sop-approval-reconcile';

/** 단계마다 한 번에 다루는 수. 남은 것은 다음 분에 처리한다. */
export const SOP_APPROVAL_RECONCILE_BATCH_LIMIT = 500;

/** 저장한 턴이 보낼 알림을 기다리는 시간. 이만큼 지나도 `notified_at` 이 비어 있으면 정리 작업이 보낸다. */
export const SOP_APPROVAL_NOTIFY_DELAY_SECONDS = 2 * 60;

/** 재시도 턴이 멈췄다고 보는 가장 짧은 시간. 턴 하나가 도는 시간보다 길다. */
export const SOP_APPROVAL_STALE_RETRY_MIN_SECONDS = 60 * 60;
