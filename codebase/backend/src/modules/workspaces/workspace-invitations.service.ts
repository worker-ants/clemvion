import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  IsNull,
  LessThan,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { randomBytes } from 'crypto';
import { isUUID } from 'class-validator';
import {
  InvitationRole,
  WorkspaceInvitation,
} from './entities/workspace-invitation.entity';
import { Workspace } from './entities/workspace.entity';
import { WorkspaceMember } from './entities/workspace-member.entity';
import { WORKSPACE_ERROR_BODIES } from './workspace-error-bodies';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { normalizeEmail } from '../users/utils/normalize-email';
import { MailService } from '../mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIFICATION_MESSAGE_CODES } from '../notifications/notification-message-codes';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-action.const';
import {
  assertMayChangeAdminRole,
  isAdminOrAbove,
  type WorkspaceRoleName,
} from '../../common/constants/workspace-roles';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface InvitationMeta {
  workspaceName: string;
  invitedByName: string | null;
  email: string;
  role: InvitationRole;
  expiresAt: Date;
}

function generateToken(): string {
  // 48 random bytes → 64-char base64url string. NERV CLE-ACCT-WS-INVITE 「토큰 정책」.
  return randomBytes(48).toString('base64url');
}

/**
 * 초대가 없거나 로그인 사용자의 초대가 아닐 때의 404 `invitation_not_found`. 본인 초대 경로는 형식이 틀린 초대 id 와
 * 남의 초대 id 를 같은 응답으로 돌려줘야 하므로 컨트롤러의 `ParseUUIDPipe` 예외와 서비스가 이 함수 하나를 쓴다.
 * 토큰 경로의 404(`assertTokenUsable`)도 같은 본문을 쓴다.
 */
export function invitationNotFoundException(): NotFoundException {
  return new NotFoundException({
    ...WORKSPACE_ERROR_BODIES.invitationNotFound,
  });
}

/**
 * Manages pending workspace invitations for users who may not yet have accounts.
 * Spec: NERV CLE-ACCT-WS-INVITE 「초대」.
 *
 * Per-(workspace, email) pending row is **single** (enforced by partial UNIQUE
 * idx_workspace_invitation_pending_unique). Re-inviting the same email or
 * resending overwrites the same row — the previous token becomes invalid as
 * soon as the column is replaced.
 */
@Injectable()
export class WorkspaceInvitationsService {
  private readonly logger = new Logger(WorkspaceInvitationsService.name);

  constructor(
    @InjectRepository(WorkspaceInvitation)
    private readonly invitationRepository: Repository<WorkspaceInvitation>,
    @InjectRepository(Workspace)
    private readonly workspaceRepository: Repository<Workspace>,
    @InjectRepository(WorkspaceMember)
    private readonly memberRepository: Repository<WorkspaceMember>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly mailService: MailService,
    private readonly dataSource: DataSource,
    private readonly notificationsService: NotificationsService,
    private readonly auditLogsService: AuditLogsService,
    private readonly usersService: UsersService,
  ) {}

  /**
   * Admin+ invites an email address to a team workspace. 관리자 역할로 초대하거나 대기 중인 관리자
   * 초대를 다른 역할로 덮어쓰는 것은 owner 만 한다(NERV CLE-ACCT-WS-MEMBER 「관리자 역할 규칙」).
   */
  async invite(
    workspaceId: string,
    email: string,
    role: InvitationRole,
    requesterId: string,
  ): Promise<WorkspaceInvitation> {
    // 토큰 이메일로 저장하는 값이다. 기존 가입자 조회는 이 값이 아니라 입력을 쓴다(아래).
    const normalized = normalizeEmail(email);
    const requesterRole = await this.requireAdminOrAbove(
      workspaceId,
      requesterId,
    );

    const workspace = await this.workspaceRepository.findOne({
      where: { id: workspaceId },
    });
    if (!workspace) {
      throw new NotFoundException({
        ...WORKSPACE_ERROR_BODIES.invitationWorkspaceNotFound,
      });
    }
    if (workspace.type !== 'team') {
      throw new ForbiddenException({
        code: 'workspace_type_mismatch',
        message: 'Invitations are only available in team workspaces.',
      });
    }
    assertMayChangeAdminRole(requesterRole, role);

    // 기존 가입자는 가입과 로그인 「이메일 비교 규칙」대로 찾는다. 입력을 소문자로 바꾸지 않고 넘긴다. 대소문자만 다른
    // 계정이 여럿이면 입력과 대소문자까지 같은 계정을 고르기 때문이다. 어느 계정인지 정할 수 없으면(`ambiguous`)
    // 가입하지 않은 이메일처럼 멤버 여부 확인과 인앱 알림 없이 초대 메일만 보낸다
    // (NERV CLE-ACCT-WS 「초대」 REQ-WSPACE-070 · 072, CLE-T-KG01YT).
    const lookup = await this.usersService.lookupByEmail(email);
    const existingUser = lookup.kind === 'found' ? lookup.user : null;
    if (existingUser) {
      const existingMember = await this.memberRepository.findOne({
        where: { workspaceId, userId: existingUser.id },
      });
      if (existingMember) {
        throw new ConflictException({
          code: 'already_a_member',
          message: 'The user is already a member of this workspace.',
        });
      }
    }

    const token = generateToken();
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

    // Wrap pending-lookup + write in a transaction so two concurrent invites
    // for the same (workspace, email) don't race past the partial-UNIQUE
    // constraint. If a parallel INSERT wins between our findOne and save the
    // QueryFailedError gets remapped to a clean ConflictException instead of
    // bubbling up as a 500.
    let saved: WorkspaceInvitation;
    try {
      saved = await this.dataSource.transaction(async (manager) => {
        const invitationRepo = manager.getRepository(WorkspaceInvitation);
        // 대기 초대를 잠그고 읽는다 — 잠그지 않으면 «지금 역할» 을 읽은 사이 소유자가 admin 으로 올린 초대를 `save` 가
        // 되돌린다. 대기 초대가 없으면 잠글 행이 없고, 동시 INSERT 는 아래 부분 UNIQUE 위반 처리가 맡는다.
        const pending = await invitationRepo.findOne({
          where: { workspaceId, email: normalized, acceptedAt: IsNull() },
          lock: { mode: 'pessimistic_write' },
        });
        if (pending) {
          assertMayChangeAdminRole(requesterRole, pending.role);
          pending.token = token;
          pending.role = role;
          pending.invitedBy = requesterId;
          pending.expiresAt = expiresAt;
          return invitationRepo.save(pending);
        }
        const invitation = invitationRepo.create({
          workspaceId,
          email: normalized,
          role,
          token,
          invitedBy: requesterId,
          expiresAt,
        });
        return invitationRepo.save(invitation);
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'invitation_already_pending',
          message:
            'An invitation to this email was sent at the same time. Try again in a moment.',
        });
      }
      throw err;
    }

    const inviter = await this.userRepository.findOne({
      where: { id: requesterId },
    });
    await this.dispatchEmail(
      normalized,
      workspace.name,
      inviter?.name ?? null,
      token,
    );

    // 초대 대상 이메일이 이미 가입자(비멤버)면 in-app 알림(벨) 발사
    // (NERV CLE-OBS-NOTIFY-SETTINGS 의 `team_invite`). existingUser 가 멤버였다면
    // 위에서 이미 ConflictException 이므로, 여기 도달한 existingUser 는 비멤버다.
    if (existingUser) {
      await this.dispatchTeamInviteNotification(
        existingUser.id,
        workspaceId,
        workspace.name,
        inviter?.name ?? null,
        saved.id,
      );
    }

    // 감사 로그(best-effort). 초대 발급은 mode='invitation' 으로 직접 추가(direct_add)와 구분.
    // resourceId 는 초대 row(saved.id) — 아직 멤버 row 가 없으므로(수락 시 생성). raw 이메일은
    // details 에 저장하지 않는다(PII 최소화, user.email_changed 와 동일 원칙) — 초대 row 로 상관.
    await this.auditLogsService.record({
      workspaceId,
      userId: requesterId,
      action: AUDIT_ACTIONS.MEMBER_INVITED,
      resourceType: 'member',
      resourceId: saved.id,
      details: { mode: 'invitation', role },
    });

    return saved;
  }

  /**
   * 기존 가입자에게 `team_invite` 알림 발사 (spec §1.1). channel='in_app' — 이메일
   * 채널은 위 `dispatchEmail`(수락 토큰을 담은 초대 링크 이메일)이 담당하므로, 알림
   * record 의 이메일 발송을 켜면 토큰 없는 범용 알림 이메일이 중복 발송된다(§Rationale
   * "team_invite 채널 — 이메일 중복 회피"). 따라서 알림 record 는 벨(in_app)만 담당하고
   * 이메일은 초대 링크 이메일 1통으로 일원화한다. §5.1 "팀 초대=인앱+이메일"의 이메일은
   * 이 초대 링크 이메일로 충족된다. 벨의 문구는 화면이 문구 코드로 현재 언어를 고르고 `title` · `message` 는 영문
   * 원문이다(CLE-OBS-NOTIFY-INBOX 「화면 문구」). **best-effort** — 발사 실패가 초대 생성을 되돌리면
   * 안 되므로 삼킨다.
   */
  private async dispatchTeamInviteNotification(
    userId: string,
    workspaceId: string,
    workspaceName: string,
    inviterName: string | null,
    invitationId: string,
  ): Promise<void> {
    try {
      await this.notificationsService.notify({
        workspaceId,
        userId,
        type: 'team_invite',
        title: 'Workspace invitation',
        message: `${inviterName ?? 'An admin'} invited you to the "${workspaceName}" workspace.`,
        ...(inviterName === null
          ? {
              messageCode: NOTIFICATION_MESSAGE_CODES.teamInviteWithoutInviter,
              messageParams: { workspaceName },
            }
          : {
              messageCode: NOTIFICATION_MESSAGE_CODES.teamInviteWithInviter,
              messageParams: { inviterName, workspaceName },
            }),
        resourceType: 'workspace_invitation',
        resourceId: invitationId,
        channel: 'in_app',
      });
    } catch (err) {
      this.logger.error(
        `Failed to dispatch team_invite notification (invitation=${invitationId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Admin+ resends a pending invitation. Issues a fresh token (old one becomes
   * invalid) and resets the expiry clock from now.
   */
  async resend(
    workspaceId: string,
    invitationId: string,
    requesterId: string,
  ): Promise<WorkspaceInvitation> {
    await this.assertAdmin(workspaceId, requesterId);

    const invitation = await this.invitationRepository.findOne({
      where: { id: invitationId, workspaceId },
    });
    if (!invitation) {
      throw invitationNotFoundException();
    }
    if (invitation.acceptedAt) {
      throw new ConflictException({
        ...WORKSPACE_ERROR_BODIES.invitationAlreadyAccepted,
      });
    }

    invitation.token = generateToken();
    invitation.expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
    invitation.invitedBy = requesterId;
    const saved = await this.invitationRepository.save(invitation);

    const [workspace, inviter] = await Promise.all([
      this.workspaceRepository.findOne({ where: { id: workspaceId } }),
      this.userRepository.findOne({ where: { id: requesterId } }),
    ]);
    if (!workspace) {
      throw new NotFoundException({
        ...WORKSPACE_ERROR_BODIES.invitationWorkspaceNotFound,
      });
    }
    await this.dispatchEmail(
      invitation.email,
      workspace.name,
      inviter?.name ?? null,
      saved.token,
    );

    return saved;
  }

  /**
   * Public token lookup for the registration page (no auth). Returns the
   * minimum metadata needed to prefill the sign-up form. Expired / consumed
   * tokens raise GoneException(410) so the frontend can show a clear message.
   */
  async getMetaByToken(token: string): Promise<InvitationMeta> {
    const invitation = await this.invitationRepository.findOne({
      where: { token },
    });
    this.assertTokenUsable(invitation);
    return this.buildMeta(invitation);
  }

  /**
   * 초대 id 모드의 메타 조회(CLE-T-86E38Q). 초대 알림을 누른 로그인 사용자가 자기 이메일로 온 초대만 본다.
   * 없거나 남의 초대면 404 다(`findForRecipient`).
   */
  async getMetaForRecipient(
    invitationId: string,
    userId: string,
  ): Promise<InvitationMeta> {
    const invitation = await this.findForRecipient(invitationId, userId);
    this.assertTokenUsable(invitation);
    return this.buildMeta(invitation);
  }

  /**
   * 초대 id 모드의 수락(CLE-T-86E38Q). 토큰 수락과 같은 원자적 소비 · 멤버 추가를 쓴다. 이메일이 맞는 초대만
   * 찾으므로 불일치 400 은 없다.
   */
  async acceptById(
    invitationId: string,
    userId: string,
  ): Promise<{ workspaceId: string; role: InvitationRole }> {
    const invitation = await this.findForRecipient(invitationId, userId);
    this.assertTokenUsable(invitation);
    return this.dataSource.transaction(async (manager) =>
      this.applyAccept(
        manager,
        invitation.id,
        invitation.workspaceId,
        invitation.role,
        userId,
      ),
    );
  }

  /**
   * Accept an invitation. Caller must be an authenticated user whose email
   * matches the invitation's email (case-insensitive).
   *
   * Single transaction with a guarded UPDATE on accepted_at so a concurrent
   * second accept call observes the row already consumed (returns 410).
   */
  async accept(
    token: string,
    userId: string,
  ): Promise<{ workspaceId: string; role: InvitationRole }> {
    const invitation = await this.invitationRepository.findOne({
      where: { token },
    });
    this.assertTokenUsable(invitation);

    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException({
        code: 'user_not_found',
        message: 'User not found.',
      });
    }
    if (user.email.toLowerCase() !== invitation.email) {
      throw new BadRequestException({
        code: 'invitation_email_mismatch',
        message: 'The invitation email does not match the signed-in email.',
      });
    }

    return this.dataSource.transaction(async (manager) =>
      this.applyAccept(
        manager,
        invitation.id,
        invitation.workspaceId,
        invitation.role,
        userId,
      ),
    );
  }

  /**
   * Used by AuthService during invitationToken-driven sign-up. Caller is
   * responsible for creating the User row in the same transaction; we just add
   * the membership and stamp the invitation as consumed.
   *
   * Email comparison is the caller's responsibility (sign-up uses the token's
   * email as the source of truth).
   */
  async consumeForRegistration(
    manager: EntityManager,
    token: string,
    userId: string,
  ): Promise<{ workspaceId: string; role: InvitationRole; email: string }> {
    const invitationRepo = manager.getRepository(WorkspaceInvitation);
    const invitation = await invitationRepo.findOne({ where: { token } });
    this.assertTokenUsable(invitation);

    const consumed = await this.applyAccept(
      manager,
      invitation.id,
      invitation.workspaceId,
      invitation.role,
      userId,
    );
    return { ...consumed, email: invitation.email };
  }

  /** Admin+ lists pending invitations for a workspace. */
  async listPending(
    workspaceId: string,
    requesterId: string,
  ): Promise<WorkspaceInvitation[]> {
    await this.assertAdmin(workspaceId, requesterId);
    return this.invitationRepository.find({
      where: { workspaceId, acceptedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });
  }

  /** Admin+ revokes a pending invitation. No-op if already accepted. */
  async revoke(
    workspaceId: string,
    invitationId: string,
    requesterId: string,
  ): Promise<void> {
    await this.assertAdmin(workspaceId, requesterId);
    const invitation = await this.invitationRepository.findOne({
      where: { id: invitationId, workspaceId },
    });
    if (!invitation) {
      throw invitationNotFoundException();
    }
    if (invitation.acceptedAt) {
      throw new ConflictException({
        ...WORKSPACE_ERROR_BODIES.invitationAlreadyAccepted,
      });
    }
    await this.invitationRepository.remove(invitation);
  }

  /**
   * Drop expired & unaccepted invitations. Called by a periodic job (or test).
   * Returns the number of rows removed.
   */
  async pruneExpired(now: Date): Promise<number> {
    const result = await this.invitationRepository.delete({
      acceptedAt: IsNull(),
      expiresAt: LessThan(now),
    });
    return result.affected ?? 0;
  }

  private async applyAccept(
    manager: EntityManager,
    invitationId: string,
    workspaceId: string,
    role: InvitationRole,
    userId: string,
  ): Promise<{ workspaceId: string; role: InvitationRole }> {
    const invitationRepo = manager.getRepository(WorkspaceInvitation);
    const memberRepo = manager.getRepository(WorkspaceMember);

    // Atomic consume — second concurrent caller sees affected=0 and races out.
    const update = await invitationRepo
      .createQueryBuilder()
      .update(WorkspaceInvitation)
      .set({ acceptedAt: () => 'NOW()', acceptedBy: userId })
      .where('id = :id AND accepted_at IS NULL', { id: invitationId })
      .execute();
    if (!update.affected) {
      throw new GoneException({
        ...WORKSPACE_ERROR_BODIES.invitationAlreadyUsed,
      });
    }

    const existingMember = await memberRepo.findOne({
      where: { workspaceId, userId },
    });
    if (!existingMember) {
      const member = memberRepo.create({
        workspaceId,
        userId,
        role,
        joinedAt: new Date(),
      });
      await memberRepo.save(member);
    }

    return { workspaceId, role };
  }

  private async dispatchEmail(
    email: string,
    workspaceName: string,
    invitedByName: string | null,
    token: string,
  ): Promise<void> {
    try {
      await this.mailService.sendWorkspaceInvitationEmail(
        email,
        workspaceName,
        invitedByName,
        token,
      );
    } catch (err) {
      // Mail failure shouldn't roll back the invitation row — admin can
      // resend or surface the link manually. Log loudly so the operator
      // knows to investigate the mail transport.
      this.logger.error(
        `Failed to send invitation email to ${email}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async buildMeta(
    invitation: WorkspaceInvitation,
  ): Promise<InvitationMeta> {
    const [workspace, inviter] = await Promise.all([
      this.workspaceRepository.findOne({
        where: { id: invitation.workspaceId },
      }),
      invitation.invitedBy
        ? this.userRepository.findOne({ where: { id: invitation.invitedBy } })
        : Promise.resolve(null),
    ]);
    if (!workspace) {
      // Defensive: workspace deleted while invitation still pending. Surface as
      // 404 rather than returning a meaningless empty workspaceName.
      throw new NotFoundException({
        ...WORKSPACE_ERROR_BODIES.invitationWorkspaceNotFound,
      });
    }

    return {
      workspaceName: workspace.name,
      invitedByName: inviter?.name ?? null,
      email: invitation.email,
      role: invitation.role,
      expiresAt: invitation.expiresAt,
    };
  }

  /**
   * 초대 id 와 로그인 사용자로 본인 초대를 찾는다. 초대 id 가 UUID 가 아니거나, 행이 없거나(취소한 초대는 행을
   * 지운다), 초대 이메일이 로그인 이메일과 다르면 모두 같은 404 `invitation_not_found` 를 던진다. 남의 초대 id 로는
   * 그 초대가 있는지 · 수락됐는지 · 만료됐는지 알 수 없게 하려고 상태 검사(`assertTokenUsable`)보다 먼저 판정한다.
   */
  private async findForRecipient(
    invitationId: string,
    userId: string,
  ): Promise<WorkspaceInvitation> {
    if (!isUUID(invitationId)) throw invitationNotFoundException();
    const [invitation, user] = await Promise.all([
      this.invitationRepository.findOne({ where: { id: invitationId } }),
      this.userRepository.findOne({ where: { id: userId } }),
    ]);
    if (
      !invitation ||
      !user ||
      user.email.toLowerCase() !== invitation.email.toLowerCase()
    ) {
      throw invitationNotFoundException();
    }
    return invitation;
  }

  /**
   * Asserts the invitation row is usable for accept / consume / metadata
   * lookup. Centralizes the 404 / 410 / 410 mapping that was previously
   * duplicated in three call sites.
   */
  private assertTokenUsable(
    invitation: WorkspaceInvitation | null,
  ): asserts invitation is WorkspaceInvitation {
    if (!invitation) {
      throw new NotFoundException({
        ...WORKSPACE_ERROR_BODIES.invitationNotFound,
      });
    }
    if (invitation.acceptedAt) {
      throw new GoneException({
        ...WORKSPACE_ERROR_BODIES.invitationAlreadyUsed,
      });
    }
    if (invitation.expiresAt.getTime() < Date.now()) {
      throw new GoneException({
        code: 'invitation_expired',
        message: 'This invitation has expired.',
      });
    }
  }

  /**
   * Admin 이상인지 검사만 한다(반환값 없음). 요청자 역할이 필요 없는 호출처(`resend` · `listPending` · `revoke`)가 쓰고,
   * 필요한 호출처는 `requireAdminOrAbove` 를 쓴다. 이 서비스의 거부 코드는 소문자 `admin_required` 라서 워크스페이스 서비스의
   * 같은 이름 검사와 합치지 않았다.
   */
  private async assertAdmin(
    workspaceId: string,
    userId: string,
  ): Promise<void> {
    await this.requireAdminOrAbove(workspaceId, userId);
  }

  /**
   * Admin 이상인지 검사하고 요청자의 역할을 돌려준다. 관리자 역할을 건드리는 초대는 이 역할로
   * `assertMayChangeAdminRole`(소유자 전용)을 이어서 판정한다.
   *
   * HTTP 경로에서 이 분기는 닿지 않는다 — 초대 라우트는 `@Roles('admin')` 라 `RolesGuard` 가 경로
   * 워크스페이스로 먼저 막는다(비멤버 `NOT_A_MEMBER` · 역할 미달 `ADMIN_REQUIRED`). 이 검사는 가드
   * 인식이 깨졌을 때의 **두 번째 선**이라 남긴다 — 소문자 `admin_required` 는 이 선에서만 나간다
   * (NERV CLE-API-ERRCODES-EXCEPT 「3. 예외 등록 코드」 · NERV CLE-ACCT-WS-AUTHZ Rationale 「경로 파라미터 워크스페이스도 가드가 본다」).
   */
  private async requireAdminOrAbove(
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceRoleName> {
    const member = await this.memberRepository.findOne({
      where: { workspaceId, userId },
    });
    const role = member?.role;
    if (!role || !isAdminOrAbove(role)) {
      throw new ForbiddenException({
        code: 'admin_required',
        message: 'Admin role or higher is required.',
      });
    }
    return role;
  }
}

/**
 * Returns true if `err` is a Postgres unique-violation error. We can't rely on
 * a typed error class because the driver returns a generic QueryFailedError
 * whose driverError carries the SQLSTATE in a `code` field (`23505`).
 */
function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const driverError = (
    err as QueryFailedError & { driverError?: { code?: string } }
  ).driverError;
  return driverError?.code === '23505';
}
