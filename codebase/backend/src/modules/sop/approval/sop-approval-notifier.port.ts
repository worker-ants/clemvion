/**
 * 새 고객 요청 승인을 담당자에게 알리는 포트. 근거: NERV `CLE-SOP-APPROVAL-DATA` 「알림」.
 *
 * 실행 엔진이 부르고 구현은 `SopApprovalNotifier` 다. 구현이 쓰는 알림 서비스 파일은 웹소켓 게이트웨이를 거쳐 실행 엔진을
 * 가져온다. 엔진이 구현 클래스를 직접 가져오면 import 가 순환하므로 토큰으로 받는다.
 */
export const SOP_APPROVAL_NOTIFIER = Symbol('SOP_APPROVAL_NOTIFIER');

export interface SopApprovalNotifierPort {
  /** 승인 요청을 저장한 트랜잭션이 커밋된 뒤에 부른다. 던지지 않는다. */
  notifyCreated(approvalRequestIds: string[]): Promise<void>;
}
