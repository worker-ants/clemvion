import { WORKSPACE_ERROR_BODIES } from './workspace-error-bodies';

/**
 * 워크스페이스 응답 본문 상수의 코드와 영문 문구를 고정한다(NERV Task CLE-T-35J3MA). 서비스와 다른 spec 은 이 상수를
 * 참조하므로 문구를 바꾸면 여기서만 고친다. 코드는 프런트엔드 공용 매핑(`server-error-messages.ts`)의 키라 바꾸지 않는다.
 */
describe('WORKSPACE_ERROR_BODIES', () => {
  it('코드와 영문 문구가 그대로다', () => {
    expect(WORKSPACE_ERROR_BODIES).toEqual({
      workspaceNotFound: {
        code: 'WORKSPACE_NOT_FOUND',
        message: 'Workspace not found.',
      },
      memberNotFound: {
        code: 'MEMBER_NOT_FOUND',
        message: 'Member not found.',
      },
      invitationWorkspaceNotFound: {
        code: 'workspace_not_found',
        message: 'Workspace not found.',
      },
      invitationNotFound: {
        code: 'invitation_not_found',
        message: 'Invitation not found.',
      },
      invitationAlreadyAccepted: {
        code: 'invitation_already_accepted',
        message: 'This invitation has already been accepted.',
      },
      invitationAlreadyUsed: {
        code: 'invitation_already_used',
        message: 'This invitation has already been used.',
      },
    });
  });

  it('문구에 한국어가 없다(서버 문구는 영문 고정)', () => {
    for (const body of Object.values(WORKSPACE_ERROR_BODIES)) {
      expect(body.message).not.toMatch(/[ㄱ-ㆎ가-힣]/);
    }
  });
});
