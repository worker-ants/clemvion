import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThanOrEqual, Repository } from 'typeorm';
import { Notification } from './entities/notification.entity';
import type {
  NotificationMessageCode,
  NotificationMessageParams,
} from './notification-message-codes';
import { User } from '../users/entities/user.entity';
import { QueryNotificationDto } from './dto/query-notification.dto';
import { UpdateNotificationSettingsDto } from './dto/update-notification-settings.dto';
import { NotificationSettingsDto } from './dto/responses/notification-settings-response.dto';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { pickSortColumn } from '../../common/utils/list-sort';
import { WebsocketService } from '../websocket/websocket.service';
import { MailService } from '../mail/mail.service';
import {
  ChannelToggleType,
  NotificationChannel,
  computeNotificationChannel,
} from './notification-channel';

/**
 * 벨 조회 범위에서 워크스페이스 조건을 따르지 않는 유형 (CLE-T-NE4KKZ).
 *
 * 초대 알림은 초대한 워크스페이스로 저장되지만 받는 사람은 아직 그 워크스페이스 멤버가 아니다.
 * 그래서 이 유형만 워크스페이스와 무관하게 본인 알림으로 보여 준다. 나머지 유형은 현재 워크스페이스로 묶는다.
 */
const CROSS_WORKSPACE_TYPE = 'team_invite';

/**
 * 벨 조회 · 미읽음 수 · 모두 읽음 · 모두 닫기가 함께 쓰는 범위 조건.
 * `alias` 가 없으면 별칭 없는 UPDATE 빌더용이다. 매개변수는 {@link inboxScopeParams} 로 넘긴다.
 */
function inboxScopeClause(alias?: string): string {
  const p = alias ? `${alias}.` : '';
  return `(${p}workspace_id = :workspaceId OR ${p}type = :crossWorkspaceType)`;
}

/**
 * 벨에서 빼는 채널. 인앱을 끈 유형은 채널 `email` 로 저장하므로 벨 목록 · 미읽음 수 ·
 * 모두 읽음 · 모두 닫기에서 뺀다([알림 설정 「인앱 끄기」](CLE-OBS-NOTIFY-SETTINGS#인앱-끄기), CLE-T-EJFQ1Y).
 */
function bellChannelClause(alias?: string): string {
  const p = alias ? `${alias}.` : '';
  return `${p}channel <> 'email'`;
}

function inboxScopeParams(workspaceId: string): {
  workspaceId: string;
  crossWorkspaceType: string;
} {
  return { workspaceId, crossWorkspaceType: CROSS_WORKSPACE_TYPE };
}

/** 알림 설정 API 가 저장하는 키. 정본은 CLE-OBS-NOTIFY-SETTINGS 「설정 키」 표다. */
const SETTINGS_KEYS = [
  'integrationExpiryEmail',
  'executionFailedEmail',
  'scheduleFailedEmail',
  'executionFailedInApp',
  'scheduleFailedInApp',
  'integrationExpiryInApp',
  'dailyDigestEmail',
  'sopApprovalRequestedEmail',
] as const;

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  /** 지연 해석된 WebsocketService 싱글턴 캐시 ({@link getWebsocket}). */
  private websocketService?: WebsocketService;

  constructor(
    @InjectRepository(Notification)
    private readonly notificationRepository: Repository<Notification>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly moduleRef: ModuleRef,
    private readonly mailService: MailService,
  ) {}

  /**
   * WebsocketService 를 앱 컨텍스트에서 지연 해석한다 (strict:false 전역 조회).
   *
   * NotificationsModule 이 WebsocketModule 을 file-level 로 import 하면 nodes 배럴
   * 초기화 중 require 순환(→ workflows → import-workflow.dto 의 `[...ALL_NODE_TYPES]`
   * 미초기화)이 발생하므로, 모듈 import 대신 ModuleRef 로 실행 시점에 싱글턴을 해석해
   * 캐시한다. WebsocketService 는 default singleton 이라 1회 해석 후 재사용 안전.
   */
  private getWebsocket(): WebsocketService {
    if (!this.websocketService) {
      this.websocketService = this.moduleRef.get(WebsocketService, {
        strict: false,
      });
    }
    return this.websocketService;
  }

  /**
   * Background 본문 실행(backgroundRun) 단위로 attribute 된 알림 조회 (createdAt ASC).
   *
   * `background_failed` 알림은 딥링크용 resource_type/resource_id 에 workflow 를 담고
   * (spec §1.1·_layout.md §3.1 딥링크 계약), per-run attribution 은 별도 `background_run_id`
   * 컬럼으로 분리한다 (migration V107). Background 본문 모니터링 API(background-runs.service)가
   * 알림 정보를 자기 응답에 동봉할 때, Repository 를 직접 주입받지 않고 본 서비스에 위임한다
   * (비즈니스 규약·정렬 기준을 단일 sink 에 모음, spec/data-flow/8-notifications.md §2.1).
   */
  async findByBackgroundRun(backgroundRunId: string): Promise<Notification[]> {
    return this.notificationRepository.find({
      where: { backgroundRunId },
      order: { createdAt: 'ASC' },
    });
  }

  async findAll(
    workspaceId: string,
    userId: string,
    query: QueryNotificationDto,
  ): Promise<PaginatedResponseDto<Notification>> {
    const {
      page = 1,
      limit = 20,
      sort = 'created_at',
      order = 'desc',
      type,
      isRead,
    } = query;

    // dismissed (`dismissed_at IS NOT NULL`) 알림은 목록에서 제외 — spec §4.3.
    // hasRecentByResource (중복 방지) 는 본 필터를 적용하지 않는다 (spec §4.4).
    const qb = this.notificationRepository
      .createQueryBuilder('n')
      .where('n.user_id = :userId', { userId })
      .andWhere(inboxScopeClause('n'), inboxScopeParams(workspaceId))
      .andWhere(bellChannelClause('n'))
      .andWhere('n.dismissed_at IS NULL');

    if (type) {
      qb.andWhere('n.type = :type', { type });
    }
    if (isRead !== undefined) {
      qb.andWhere('n.is_read = :isRead', { isRead });
    }

    const sortColumn = this.getSortColumn(sort);
    qb.orderBy(`n.${sortColumn}`, order.toUpperCase() as 'ASC' | 'DESC');

    const totalItems = await qb.getCount();
    const data = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getMany();

    return PaginatedResponseDto.create(data, totalItems, page, limit);
  }

  async getUnreadCount(
    workspaceId: string,
    userId: string,
  ): Promise<{ count: number }> {
    // dismissed 알림은 미읽음 카운트에서 제외 — spec §4.3.
    const count = await this.notificationRepository
      .createQueryBuilder('n')
      .where('n.user_id = :userId', { userId })
      .andWhere(inboxScopeClause('n'), inboxScopeParams(workspaceId))
      .andWhere(bellChannelClause('n'))
      .andWhere('n.is_read = false')
      .andWhere('n.dismissed_at IS NULL')
      .getCount();
    return { count };
  }

  async markAsRead(id: string, userId: string): Promise<Notification> {
    const notification = await this.notificationRepository.findOne({
      where: { id, userId },
    });
    if (!notification) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Notification not found',
      });
    }

    notification.isRead = true;
    return this.notificationRepository.save(notification);
  }

  async markAllRead(
    workspaceId: string,
    userId: string,
  ): Promise<{ affected: number }> {
    const result = await this.notificationRepository
      .createQueryBuilder()
      .update(Notification)
      .set({ isRead: true })
      .where('user_id = :userId', { userId })
      .andWhere(inboxScopeClause(), inboxScopeParams(workspaceId))
      .andWhere(bellChannelClause())
      .andWhere('is_read = false')
      .execute();

    return { affected: result.affected || 0 };
  }

  /**
   * 단건 dismiss — 알림을 사용자 popover/list 에서 숨긴다 (soft delete).
   *
   * spec/data-flow/8-notifications.md §4.2.
   * - 원자 UPDATE: `dismissed_at IS NULL` 인 행에만 `dismissed_at=now()` 를 적용.
   *   동시 요청 race condition 회피 (review session 17_09_09 I-4) — findOne-then-save
   *   패턴은 last-write-wins 위험이 있어 단일 SQL UPDATE 로 통합.
   * - 본인 소유 알림이 아니면 `NotFoundException`. 본인 소유 + 이미 dismissed 인
   *   경우는 멱등 성공 (기존 dismissed_at 반환).
   * - row 자체는 보존 (hasRecentByResource 중복 방지에 영향 없도록, spec §4.4).
   * - 응답의 `dismissedAt` 은 ISO 8601 UTC 문자열 (DTO 명세 일치, review session
   *   17_09_09 I-18).
   */
  async dismiss(
    id: string,
    userId: string,
  ): Promise<{ id: string; dismissedAt: string }> {
    // 1) 원자 UPDATE — dismissed_at IS NULL 인 행만 갱신. RETURNING 으로 dismissed_at 회수.
    //    TypeORM `.returning(string)` 의 raw SQL 형태로 컬럼명을 정확히 지정한다
    //    (배열 형태는 entity property 이름을 받지만, snake_case 컬럼명과 매핑 시
    //    드라이버에 따라 회귀가 있어 raw SQL 표기가 안정적).
    const updateResult = await this.notificationRepository
      .createQueryBuilder()
      .update(Notification)
      .set({ dismissedAt: () => 'NOW()' })
      .where('id = :id', { id })
      .andWhere('user_id = :userId', { userId })
      .andWhere('dismissed_at IS NULL')
      .returning('id, dismissed_at')
      .execute();

    if ((updateResult.affected ?? 0) > 0) {
      const row = (
        updateResult.raw as Array<{
          id: string;
          dismissed_at: Date | string;
        }>
      )[0];
      const dismissedAtIso =
        row.dismissed_at instanceof Date
          ? row.dismissed_at.toISOString()
          : new Date(row.dismissed_at).toISOString();
      return { id: row.id, dismissedAt: dismissedAtIso };
    }

    // 2) UPDATE 가 0행 영향 → 본인 소유 + 이미 dismissed 이거나, 미존재/타인 소유.
    //    findOne 으로 분기. 본인 소유 + 이미 dismissed 면 멱등 성공으로 처리.
    const existing = await this.notificationRepository.findOne({
      where: { id, userId },
    });
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Notification not found',
      });
    }
    return {
      id: existing.id,
      dismissedAt: (existing.dismissedAt as Date).toISOString(),
    };
  }

  /**
   * 일괄 dismiss — 현재 워크스페이스에서 로그인 사용자의 모든 visible 알림을
   * dismiss 처리한다. 초대 알림은 워크스페이스와 무관하게 포함한다 ({@link inboxScopeClause}). 이미 dismissed 인 행은 건드리지 않으므로 affected count 에서 제외.
   *
   * spec/data-flow/8-notifications.md §4.2.
   */
  async dismissAll(
    workspaceId: string,
    userId: string,
  ): Promise<{ affected: number }> {
    const result = await this.notificationRepository
      .createQueryBuilder()
      .update(Notification)
      .set({ dismissedAt: () => 'NOW()' })
      .where('user_id = :userId', { userId })
      .andWhere(inboxScopeClause(), inboxScopeParams(workspaceId))
      .andWhere(bellChannelClause())
      .andWhere('dismissed_at IS NULL')
      .execute();

    return { affected: result.affected || 0 };
  }

  /**
   * Idempotency 헬퍼 — 같은 (workspace, type, resourceId, title) 조합으로
   * `withinMs` 이내에 발사된 알림이 있는지 검사. `integration_action_required`
   * 같이 동일 상태 전이를 반복 발사하지 않으려는 호출자가 사용 (spec §11.2).
   * title 까지 매칭하므로 다른 status_reason (다른 title) 은 별도 카운트.
   *
   * **dismissed row 포함** — 사용자가 닫았다는 사실이 알림 재발사 빈도를 다시
   * 풀어버리면 같은 장애에 대해 over-noise 가 발생한다. dismiss 는 표시 차원의
   * 결정일 뿐 중복 방지의 "최근 발사 여부" 와 별개 (spec §4.4 + Rationale).
   */
  async hasRecentByResource(params: {
    workspaceId: string;
    type: string;
    resourceId: string;
    title: string;
    withinMs: number;
  }): Promise<boolean> {
    const cutoff = new Date(Date.now() - params.withinMs);
    const count = await this.notificationRepository.count({
      where: {
        workspaceId: params.workspaceId,
        type: params.type,
        resourceId: params.resourceId,
        title: params.title,
        createdAt: MoreThanOrEqual(cutoff),
      },
    });
    return count > 0;
  }

  /**
   * 단일 알림 적재 표면 — 한 사용자에게 알림 1건을 INSERT 하고 즉시
   * `notification.new` WS emit 한다. 배치가 필요한 fan-out 호출자는 {@link createMany}.
   *
   * spec/data-flow/8-notifications.md §1 (Source → Sink) 의 단일 `notify()` 표면.
   * preference 확인·channel 계산은 현행 설계상 호출자 책임이며(spec §1 표), 본 표면은
   * 적재 + 실시간 push({@link emitNew}) + `channel ∈ {email, both}` 시 이메일 발송
   * ({@link dispatchEmails}, best-effort)을 담당한다.
   *
   * `resourceType`/`resourceId` 는 팝오버 딥링크 계약(`_layout.md §3.1`)의 라우팅 키다.
   * `backgroundRunId` 는 그와 분리된 per-run attribution 전용(background_failed 만 사용,
   * REST 미노출 — migration V107, {@link findByBackgroundRun}).
   * `approvalRequestId` 는 고객 요청 승인 알림의 승인 요청 ID 다. 화면이 링크를 만들도록 REST 와 WebSocket 에 싣는다.
   * `messageCode` · `messageParams` 를 주면 화면이 현재 언어로 문구를 고른다. `title` · `message` 에는 영문 원문을 준다.
   */
  async notify(entry: {
    workspaceId: string;
    userId: string;
    type: string;
    title: string;
    message: string;
    resourceType?: string;
    resourceId?: string;
    backgroundRunId?: string;
    approvalRequestId?: string;
    messageCode?: NotificationMessageCode;
    messageParams?: NotificationMessageParams;
    channel?: 'in_app' | 'email' | 'both';
  }): Promise<Notification> {
    const row = this.notificationRepository.create({
      workspaceId: entry.workspaceId,
      userId: entry.userId,
      type: entry.type,
      title: entry.title,
      message: entry.message,
      channel: entry.channel ?? 'in_app',
      isRead: false,
    });
    if (entry.resourceType) row.resourceType = entry.resourceType;
    if (entry.resourceId) row.resourceId = entry.resourceId;
    if (entry.backgroundRunId) row.backgroundRunId = entry.backgroundRunId;
    if (entry.approvalRequestId) {
      row.approvalRequestId = entry.approvalRequestId;
    }
    if (entry.messageCode) {
      row.messageCode = entry.messageCode;
      row.messageParams = entry.messageParams ?? {};
    }
    const saved = await this.notificationRepository.save(row);
    this.emitNew(saved);
    await this.dispatchEmails([saved]);
    return saved;
  }

  /**
   * Persist a batch of notifications in a single INSERT. Safe against empty
   * arrays (no-op). Used by background workers that fan out to many users.
   * 엔트리별 `resourceType`/`resourceId` 는 딥링크 라우팅 키, `backgroundRunId` 는
   * 분리된 per-run attribution 전용(background_failed, REST 미노출 — V107).
   * 저장된 각 row 에 대해 `notification.new` WS emit — 기존 배치 호출자
   * (background/alerts/integration) 도 실시간 push 를 확보한다 (spec §1·§2.2).
   */
  async createMany(
    entries: Array<{
      workspaceId: string;
      userId: string;
      type: string;
      title: string;
      message: string;
      resourceType?: string;
      resourceId?: string;
      backgroundRunId?: string;
      approvalRequestId?: string;
      channel?: 'in_app' | 'email' | 'both';
    }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    const rows = entries.map((e) => {
      const row = this.notificationRepository.create({
        workspaceId: e.workspaceId,
        userId: e.userId,
        type: e.type,
        title: e.title,
        message: e.message,
        channel: e.channel ?? 'in_app',
        isRead: false,
      });
      if (e.resourceType) row.resourceType = e.resourceType;
      if (e.resourceId) row.resourceId = e.resourceId;
      if (e.backgroundRunId) row.backgroundRunId = e.backgroundRunId;
      if (e.approvalRequestId) row.approvalRequestId = e.approvalRequestId;
      return row;
    });
    const saved = await this.notificationRepository.save(rows);
    for (const row of saved) {
      this.emitNew(row);
    }
    await this.dispatchEmails(saved);
  }

  /**
   * 알림 설정(이메일 채널 토글) 조회 — spec/2-navigation/9-user-profile.md §6.2.
   * JSONB 에 키가 없어도 타입별 기본값을 적용한 **해소값**을 반환한다
   * (integration=opt-in 기본 false, failures=opt-out 기본 true).
   */
  async getSettings(userId: string): Promise<NotificationSettingsDto> {
    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: { id: true, notificationPreferences: true },
    });
    return this.resolveSettings(user?.notificationPreferences);
  }

  /**
   * 알림 설정 부분 수정 — 제공된 키만 기존 JSONB 에 머지(다른 키 보존).
   */
  async updateSettings(
    userId: string,
    patch: UpdateNotificationSettingsDto,
  ): Promise<NotificationSettingsDto> {
    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: { id: true, notificationPreferences: true },
    });
    if (!user) {
      // 플랫 `{code, message}` — 코드베이스의 다른 USER_NOT_FOUND 발행처와 동일 shape.
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      });
    }
    const merged = { ...(user.notificationPreferences ?? {}) };
    for (const key of SETTINGS_KEYS) {
      if (patch[key] !== undefined) merged[key] = patch[key];
    }
    await this.userRepository.update(userId, {
      notificationPreferences: merged,
    });
    return this.resolveSettings(merged);
  }

  private resolveSettings(
    prefs: User['notificationPreferences'] | undefined,
  ): NotificationSettingsDto {
    const p = prefs ?? {};
    return {
      integrationExpiryEmail: p.integrationExpiryEmail ?? false, // opt-in
      executionFailedEmail: p.executionFailedEmail ?? true, // opt-out
      scheduleFailedEmail: p.scheduleFailedEmail ?? true, // opt-out
      executionFailedInApp: p.executionFailedInApp ?? true, // opt-out
      scheduleFailedInApp: p.scheduleFailedInApp ?? true, // opt-out
      integrationExpiryInApp: p.integrationExpiryInApp ?? true, // opt-out
      dailyDigestEmail: p.dailyDigestEmail ?? false, // opt-in
      sopApprovalRequestedEmail: p.sopApprovalRequestedEmail ?? false, // opt-in
    };
  }

  /**
   * 발사원이 수신자마다 알림 채널을 계산할 때 쓰는 헬퍼. 인앱 키와 이메일 키로
   * `both` · `in_app` · `email` · `null`(보내지 않음) 가운데 하나를 고른다
   * ([알림 설정 「채널 계산」](CLE-OBS-NOTIFY-SETTINGS#채널-계산), CLE-T-EJFQ1Y).
   *
   * 설정을 조회만 하고 저장 경로(`notify` · `createMany`)에는 끼어들지 않는다. 채널 계산은
   * 발사원 책임이다. 조회되지 않은 사용자는 설정이 없는 것으로 보고 기본값을 채운다.
   * 값이 `null` 인 수신자는 발사원이 건너뛴다.
   */
  async resolveNotificationChannels(
    userIds: string[],
    type: ChannelToggleType,
  ): Promise<Map<string, NotificationChannel | null>> {
    const map = new Map<string, NotificationChannel | null>();
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return map;
    const users = await this.userRepository.find({
      where: { id: In(ids) },
      select: { id: true, notificationPreferences: true },
    });
    const prefsById = new Map(
      users.map((u) => [u.id, u.notificationPreferences]),
    );
    for (const id of ids) {
      map.set(id, computeNotificationChannel(prefsById.get(id), type));
    }
    return map;
  }

  /**
   * `channel ∈ {email, both}` 인 알림 row 에 대해 이메일을 발송하고 성공 시
   * `email_sent_at` 을 채운다 (spec/data-flow/8-notifications.md §1·§2.2·§3).
   *
   * **완전 best-effort** — 적재(source of truth)는 이미 커밋됐으므로 이메일 경로의
   * 어떤 실패도 호출자에게 전파되지 않는다 (전체 try/catch + per-row allSettled).
   * 발송 실패는 warn 만 남기고 재시도하지 않으며, 그 row 의 `email_sent_at` 은
   * NULL 로 남는다 (spec §3 Rationale "Email 실패는 warn 만, 재시도 없음").
   *
   * User email 은 대상 userId 를 `In(...)` 으로 한 번에 조회한다 (N+1 회피).
   */
  private async dispatchEmails(rows: Notification[]): Promise<void> {
    try {
      const emailRows = rows.filter(
        (r) => r.channel === 'email' || r.channel === 'both',
      );
      if (emailRows.length === 0) return;

      const userIds = [...new Set(emailRows.map((r) => r.userId))];
      const users = await this.userRepository.find({
        where: { id: In(userIds) },
        select: { id: true, email: true },
      });
      const emailByUser = new Map(users.map((u) => [u.id, u.email]));

      await Promise.allSettled(
        emailRows.map((row) =>
          this.sendOneEmail(row, emailByUser.get(row.userId)),
        ),
      );
    } catch (err) {
      // find() 등 dispatch 준비 단계 실패도 적재/emit 를 되돌리지 않는다.
      this.logger.warn(
        `notification email dispatch skipped (${rows.length} rows): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * 단건 알림 이메일 발송 + 성공 시 `email_sent_at` UPDATE. 실패는 warn 만(삼킴).
   * email 주소가 없으면(사용자 삭제 등) 발송 skip.
   */
  private async sendOneEmail(
    row: Notification,
    email: string | undefined,
  ): Promise<void> {
    if (!email) {
      this.logger.warn(
        `notification email skipped — no email for user (id=${row.id}, userId=${row.userId})`,
      );
      return;
    }
    try {
      await this.mailService.sendNotificationEmail(email, {
        title: row.title,
        message: row.message,
        type: row.type,
      });
      await this.notificationRepository.update(row.id, {
        emailSentAt: new Date(),
      });
    } catch (err) {
      // 재시도 없음 — email_sent_at 은 NULL 로 남아 운영자가 모니터링 (spec §3).
      this.logger.warn(
        `notification email failed (id=${row.id}, type=${row.type}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * 적재된 알림 row 를 `notifications:<userId>` 채널에 `notification.new` 로 push.
   *
   * WS 전달은 **완전 best-effort** — 적재(source of truth)는 이미 커밋됐으므로 emit
   * 경로의 어떤 실패도 호출자에게 전파되면 안 된다. `emitNotificationEvent` 가 broadcast
   * 예외는 자체 삼키지만, 그 앞단의 {@link getWebsocket}(ModuleRef 지연 해석)도 throw
   * 할 수 있어 여기서 통째로 감싼다 — 해석 실패든 broadcast 실패든 warn 만 남기고 삼킨다.
   */
  private emitNew(row: Notification): void {
    // 채널 email 행은 벨에 보이지 않으므로 실시간 전송도 하지 않는다 (CLE-T-EJFQ1Y).
    if (row.channel === 'email') return;
    try {
      this.getWebsocket().emitNotificationEvent(row.userId, {
        id: row.id,
        type: row.type,
        title: row.title,
        message: row.message,
        resourceType: row.resourceType ?? null,
        resourceId: row.resourceId ?? null,
        ...(row.approvalRequestId
          ? { approvalRequestId: row.approvalRequestId }
          : {}),
        ...(row.messageCode
          ? {
              messageCode: row.messageCode,
              messageParams: row.messageParams ?? {},
            }
          : {}),
      });
    } catch (err) {
      this.logger.warn(
        `notification.new emit skipped (id=${row.id}, userId=${row.userId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private getSortColumn(sort: string): string {
    const allowed: Record<string, string> = {
      created_at: 'created_at',
      type: 'type',
    };
    return pickSortColumn(allowed, sort, 'created_at');
  }
}
