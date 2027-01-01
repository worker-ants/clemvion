/**
 * 워크스페이스 모듈이 여러 자리에서 같은 코드로 내는 에러 응답 본문(`{ code, message }`). 서버 `message` 는 영문 고정
 * 문구이고 화면 문구는 프런트엔드가 코드로 고른다(NERV CLE-UI-I18N-BACKEND 규칙 3 · 5). 쓰는 법은 인증 모듈의
 * `AUTH_ERROR_BODIES` 와 같다. 상태 코드는 쓰는 자리가 고르고 본문은 펼쳐서 넘긴다(NERV Task CLE-T-35J3MA).
 *
 * 한 자리에서만 내는 본문은 그 자리에 둔다. 멤버십 · 역할 거부 본문은 `common/constants/workspace-roles.ts` 에 있다.
 */
export const WORKSPACE_ERROR_BODIES = {
  /** 워크스페이스가 없다. */
  workspaceNotFound: {
    code: 'WORKSPACE_NOT_FOUND',
    message: 'Workspace not found.',
  },
  /** 멤버 행이 없다. */
  memberNotFound: { code: 'MEMBER_NOT_FOUND', message: 'Member not found.' },
  /** 초대 경로에서 워크스페이스가 없다. 초대 응답의 코드는 소문자다. */
  invitationWorkspaceNotFound: {
    code: 'workspace_not_found',
    message: 'Workspace not found.',
  },
  /** 초대가 없거나 로그인 사용자의 초대가 아니다. */
  invitationNotFound: {
    code: 'invitation_not_found',
    message: 'Invitation not found.',
  },
  /** 관리자가 재발송 · 취소하려는 초대가 이미 수락됐다(409). */
  invitationAlreadyAccepted: {
    code: 'invitation_already_accepted',
    message: 'This invitation has already been accepted.',
  },
  /** 초대받은 사람이 이미 쓴 초대를 다시 쓰려 한다(410). */
  invitationAlreadyUsed: {
    code: 'invitation_already_used',
    message: 'This invitation has already been used.',
  },
} as const;
