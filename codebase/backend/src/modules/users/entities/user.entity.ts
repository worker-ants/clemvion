import {
  BeforeInsert,
  BeforeUpdate,
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

import { isValidBcryptHash } from '../../../shared/utils/bcrypt-format';

@Entity('user')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true, length: 255 })
  email: string;

  @Column({
    name: 'password_hash',
    type: 'varchar',
    nullable: true,
    length: 255,
  })
  passwordHash: string | null;

  @Column({ length: 100 })
  name: string;

  @Column({ name: 'avatar_url', type: 'varchar', nullable: true, length: 500 })
  avatarUrl: string | null;

  @Column({ length: 10, default: 'ko' })
  locale: string;

  @Column({ length: 10, default: 'light' })
  theme: string;

  @Column({ name: 'two_factor_enabled', default: false })
  twoFactorEnabled: boolean;

  @Column({
    name: 'two_factor_secret',
    type: 'varchar',
    nullable: true,
    length: 255,
  })
  twoFactorSecret: string | null;

  /**
   * TOTP 설정 시작 시각. 설정 시작이 `twoFactorSecret` 과 같은 조건부 갱신으로 쓰고, 켜기와 끄기가 비운다.
   * 값이 없거나 10분이 지났으면 활성화 검증이 대기 secret 을 만료로 보고 함께 비운다.
   * 비밀은 아니지만 응답에 싣지 않는다(NERV CLE-ACCT-SIGNIN 「TOTP 켜기」, CLE-ACCT-DATA, CLE-T-FRCRF7).
   */
  @Column({
    name: 'two_factor_setup_started_at',
    type: 'timestamptz',
    nullable: true,
  })
  twoFactorSetupStartedAt: Date | null;

  /**
   * TOTP 복구 코드(SHA-256 해시 배열). 사용 시 해당 항목 제거.
   * `two_factor_enabled = true` 인 사용자에게 활성화 시점에 10개를 일회성으로 발급한다.
   */
  @Column({
    name: 'totp_recovery_codes',
    type: 'text',
    array: true,
    nullable: true,
  })
  totpRecoveryCodes: string[] | null;

  /**
   * WebAuthn 복구 코드(SHA-256 해시 배열). 사용 시 해당 항목 제거.
   * 첫 WebAuthn credential 등록 시점에 10개 발급. 모든 credential 삭제 시
   * `WebAuthnService.deleteCredential` 이 NULL 화 (DB 트리거 아님 — CLE-ACCT-SIGNIN REQ-SIGNIN-024 · 「복구 코드」).
   */
  @Column({
    name: 'webauthn_recovery_codes',
    type: 'text',
    array: true,
    nullable: true,
  })
  webauthnRecoveryCodes: string[] | null;

  @Column({ name: 'email_verified', default: false })
  emailVerified: boolean;

  @Column({
    name: 'email_verify_token',
    type: 'varchar',
    nullable: true,
    length: 255,
  })
  emailVerifyToken: string | null;

  @Column({
    name: 'email_verify_expires_at',
    type: 'timestamptz',
    nullable: true,
  })
  emailVerifyExpiresAt: Date | null;

  @Column({
    name: 'password_reset_token',
    type: 'varchar',
    nullable: true,
    length: 255,
  })
  passwordResetToken: string | null;

  @Column({
    name: 'password_reset_expires_at',
    type: 'timestamptz',
    nullable: true,
  })
  passwordResetExpiresAt: Date | null;

  /**
   * 이메일 변경 흐름의 pending 신규 이메일 (CLE-ACCT-SIGNIN 「이메일 변경」).
   * request 시 저장, verify 시 `email` 로 승격되며 NULL, cancel 시 NULL.
   */
  @Column({
    name: 'pending_email',
    type: 'varchar',
    nullable: true,
    length: 255,
  })
  pendingEmail: string | null;

  /**
   * 이메일 변경 확인 토큰 **SHA-256 해시** (1h 유효). raw 토큰은 메일 링크로만 전달
   * (email_verify_token / password_reset_token 과 동일 at-rest 정책 §1.1).
   * 확인/취소/만료 시 NULL.
   */
  @Column({
    name: 'email_change_token',
    type: 'varchar',
    nullable: true,
    length: 255,
  })
  emailChangeToken: string | null;

  /**
   * 이메일 변경 토큰 만료 시각 (UTC). request/resend 시 `Date.now() + EMAIL_CHANGE_TTL_MS`(1h)
   * 로 갱신. verify 성공·cancel·pending 정리 시 NULL.
   */
  @Column({
    name: 'email_change_expires_at',
    type: 'timestamptz',
    nullable: true,
  })
  emailChangeExpiresAt: Date | null;

  @Column({ name: 'login_attempts', default: 0 })
  loginAttempts: number;

  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  @Column({
    name: 'oauth_provider',
    type: 'varchar',
    nullable: true,
    length: 50,
  })
  oauthProvider: string | null;

  @Column({
    name: 'oauth_provider_id',
    type: 'varchar',
    nullable: true,
    length: 255,
  })
  oauthProviderId: string | null;

  @Column({ name: 'notification_preferences', type: 'jsonb', default: {} })
  notificationPreferences: {
    // Integration 만료/조치필요 이메일 — **opt-in**(누락/false = 이메일 off).
    // 4-integration §11.3, integration 노티파이어가 caller-side 로 적용.
    integrationExpiryEmail?: boolean;
    // 워크플로우/스케줄 실행 실패 이메일 — **opt-out**(누락/true = 이메일 on,
    // 9-user-profile §5.1 기본 인앱+이메일). 사용자가 false 로 끄면 인앱만.
    // 발사원 dispatch 가 `NotificationsService.resolveNotificationChannels` 로 적용.
    executionFailedEmail?: boolean;
    scheduleFailedEmail?: boolean;
    // 유형별 인앱(벨) 토글 — **opt-out**(누락/true = 벨에 보임). 끄면 채널이 `email` 이 되거나
    // 이메일도 꺼져 있으면 알림 행을 만들지 않는다. 키와 기본값의 정본은 CLE-OBS-NOTIFY-SETTINGS
    // 「설정 키」, 계산은 `computeNotificationChannel` (CLE-T-EJFQ1Y).
    executionFailedInApp?: boolean;
    scheduleFailedInApp?: boolean;
    integrationExpiryInApp?: boolean;
    // 일일 요약 메일 — **opt-in**(누락/false = 보내지 않음). 매일 09:00 제품 기본 시간대에 지난 24시간의
    // 실패 알림을 모아 보낸다. 정본은 CLE-OBS-NOTIFY-SETTINGS 「일일 요약」(CLE-T-BAXAN4).
    dailyDigestEmail?: boolean;
    // 고객 요청 승인 이메일 — **opt-in**(누락/false = 이메일 off). 인앱은 끄는 키가 없고 늘 보낸다.
    // 정본은 CLE-OBS-NOTIFY-SETTINGS 「설정 키」, 계산은 `computeNotificationChannel`.
    sopApprovalRequestedEmail?: boolean;
  };

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  /**
   * `password_hash` 포맷 invariant 강제. "bcrypt only, nullable for OAuth-only"
   * 규약을 entity-level 에서 enforce.
   * 근거: [가입과 로그인 「이메일·비밀번호 인증 규칙」](CLE-ACCT-SIGNIN-SIGNUP#이메일비밀번호-인증-규칙) 의 «비밀번호 저장» 행.
   *
   * null / undefined 는 통과 (OAuth-only 사용자). string 이지만 bcrypt 포맷이
   * 아닌 모든 값은 throw — DB 저장 차단.
   *
   * 본 가드의 목적: application 코드가 항상 `bcrypt.hash(...)` 를 거치는
   * 현재 구조의 invariant 를 미래 회귀 (raw string set, 평문 'x' 같은 e2e
   * fixture 의 production 유출 등) 로부터 보호. ai-review PR #301 security W1
   * 후속.
   *
   * 로그 안전성: 에러 메시지에 실제 hash 값을 포함하지 않는다 (type 과
   * length 만 노출).
   */
  @BeforeInsert()
  @BeforeUpdate()
  validatePasswordHashFormat(): void {
    if (this.passwordHash === null || this.passwordHash === undefined) return;
    if (isValidBcryptHash(this.passwordHash)) return;
    const observedType = typeof this.passwordHash;
    const observedLength =
      typeof this.passwordHash === 'string' ? this.passwordHash.length : 'N/A';
    throw new Error(
      `Invalid password_hash format: must be bcrypt hash (60 chars, $2[aby]$ prefix). ` +
        `Got type=${observedType}, length=${observedLength}. ` +
        `SoT: CLE-ACCT-SIGNIN 「이메일·비밀번호 인증 규칙」.`,
    );
  }
}
