import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { S3Service } from '../../common/services/s3.service';
import { AUTH_ERROR_BODIES } from '../auth/auth-error-bodies';
import { updateReturningRows } from '../../common/utils/update-returning-rows';
import { User } from './entities/user.entity';
import {
  PASSWORD_VERIFY_CODES,
  comparePassword,
  hashPassword,
  validatePasswordStrength,
} from '../../common/utils/password.util';

/** `UsersService.lookupByEmail` 결과. */
export type EmailLookup =
  { kind: 'found'; user: User } | { kind: 'none' } | { kind: 'ambiguous' };

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly s3Service: S3Service,
  ) {}

  /**
   * 아바타로 허용하는 확장자 → `Content-Type`.
   *
   * **확장자 화이트리스트로 판정한다** — 업로드 클라이언트가 보내는 `mimetype` 은 신뢰할
   * 수 없고(임의 지정 가능), 여기서 정한 값을 그대로 오브젝트의 `Content-Type` 으로 쓴다.
   * 공개 버킷에서 이 헤더가 곧 브라우저의 렌더 방식이므로, `image/*` 로 고정하는 것이
   * `text/html` 이 저장돼 같은 오리진에서 실행되는 경로를 원천 차단한다.
   *
   * SVG 는 **의도적으로 제외**한다 — 스크립트를 품을 수 있는 유일한 이미지 포맷이라
   * 공개 URL 로 서빙하면 저장형 XSS 표면이 된다.
   */
  // Swagger 산문의 확장자 목록과 동기화됐는지 테스트가 대조하므로 `public` 이다
  // (`users-avatar-swagger-sync.spec.ts`).
  static readonly AVATAR_CONTENT_TYPES: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
  };

  /** 아바타 크기 상한. 컨트롤러의 multer 한도와 **같은 값이어야** 한다. */
  static readonly AVATAR_MAX_BYTES = 2 * 1024 * 1024;

  /** 이 횟수만큼 연속 실패하면 계정을 잠근다. */
  static readonly LOGIN_LOCK_THRESHOLD = 5;

  /** 잠금 지속 시간(분). DB `NOW()` 기준이라 앱 서버 시계에 의존하지 않는다. */
  static readonly LOGIN_LOCK_MINUTES = 10;

  /**
   * 아바타 키 접두. **생성(`updateAvatar`)과 복원(`deletePreviousAvatarObject`)이 같은
   * 문자열을 봐야 한다** — 따로 하드코딩하면 레이아웃을 바꿀 때 한쪽만 고쳐지고, 그 결과는
   * 예외가 아니라 조용히 쌓이는 고아 객체다.
   */
  private static avatarKeyPrefix(userId: string): string {
    return `avatars/${userId}/`;
  }

  /**
   * 아바타 이미지를 업로드하고 `user.avatarUrl` 을 **공개 URL** 로 갱신한다.
   *
   * ## 공개 버킷 전제 (사용자 결정 2026-08-31)
   *
   * 이 경로가 만드는 오브젝트는 **URL 을 아는 누구나 읽을 수 있다.** 세 안(공개 URL /
   * 서명 URL / 백엔드 프록시) 중 공개 URL 이 선택됐고, 그 대가가 이것이다.
   *
   * 완화는 **키의 추측 불가능성**이다 — `avatars/{userId}/{uuid}.{ext}` 의 `uuid` 가
   * 없으면 userId 만으로 키가 완성돼 워크스페이스 멤버 목록을 아는 사람이 아바타를
   * 열거할 수 있다. 그래서 uuid 는 장식이 아니라 **접근 통제의 일부**다.
   *
   * @throws BadRequestException `FILE_REQUIRED` — 파일 부재.
   * @throws BadRequestException `INVALID_FILE_TYPE` — 허용되지 않는 확장자.
   * @throws NotFoundException `USER_NOT_FOUND` — 사용자 없음.
   */
  async updateAvatar(
    userId: string,
    file: Express.Multer.File | undefined,
  ): Promise<User> {
    if (!file?.buffer?.length) {
      throw new BadRequestException({
        // 확장자 불허(`INVALID_FILE_TYPE`)와 **다른 코드**다 — 클라이언트가 취할 행동이
        // 다르다("파일을 고르세요" vs "다른 형식으로 바꾸세요"). 저장소 규약이 메시지
        // 문자열 파싱을 금지하므로 코드로 갈라야 분기할 수 있다.
        code: 'FILE_REQUIRED',
        message: 'Avatar image file is required',
      });
    }

    // `ext` 는 사용자가 보낸 **파일명**에서 나오므로 `constructor`·`__proto__`·
    // `toString` 같은 `Object.prototype` 상속 이름이 될 수 있다. 일반 객체 인덱싱은 그
    // 이름들에 truthy 를 돌려줘 화이트리스트를 통과시킨다(실측: 7개 전부 truthy).
    // **소유 프로퍼티인지 먼저 묻는다.**
    const ext = file.originalname.split('.').pop()?.toLowerCase();
    const contentType =
      ext &&
      Object.prototype.hasOwnProperty.call(
        UsersService.AVATAR_CONTENT_TYPES,
        ext,
      )
        ? UsersService.AVATAR_CONTENT_TYPES[ext]
        : undefined;
    if (!contentType) {
      throw new BadRequestException({
        code: 'INVALID_FILE_TYPE',
        message: `Only ${Object.keys(UsersService.AVATAR_CONTENT_TYPES).join(', ')} images are allowed`,
      });
    }

    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user)
      throw new NotFoundException({
        // `message` 를 빼면 같은 `code` 를 쓰는 형제 엔드포인트(`getMe`·`updateMe`·
        // `changePassword`)와 응답 본문이 갈린다.
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      });

    const previousUrl = user.avatarUrl;
    const key = `${UsersService.avatarKeyPrefix(userId)}${randomUUID()}.${ext}`;
    await this.s3Service.upload(key, file.buffer, contentType);

    // **`save(user)` 가 아니라 컬럼 단위 `update` 다.**
    //
    // `user` 는 S3 업로드 **앞에서** 읽은 스냅샷이다. 업로드는 네트워크 I/O 라 수백 ms~수 초
    // 걸리고, 그 사이 다른 요청이 같은 row 를 바꿀 수 있다(로그인 실패 카운터·계정 잠금·
    // 2FA 등록 — 전부 `usersService.update()` 의 부분 갱신 경로다). 그 뒤 이 스냅샷으로
    // 엔티티를 저장하면 **그 변경들이 조용히 옛 값으로 되돌아간다**(lost update).
    //
    // 아바타 교체가 건드려야 하는 컬럼은 `avatarUrl` 하나뿐이다. 컬럼을 지정해 쓰면 다른
    // 컬럼을 아예 UPDATE 문에 싣지 않으므로 이 경쟁 자체가 성립하지 않는다 — 락도
    // `@VersionColumn` 도 필요 없다.
    const avatarUrl = this.s3Service.getPublicUrl(key);
    await this.userRepository.update(userId, { avatarUrl });
    // 재조회와 옛 객체 정리는 서로의 결과를 쓰지 않으므로 병렬로 기다린다.
    //
    // **"DB 저장 뒤에 정리" 불변식은 그대로다** — 둘 다 위 `update()` 가 성공한 뒤에야
    // 시작한다. 순서를 뒤집으면(정리를 저장 앞에) 저장 실패 시 사용자에게 이미 지워진
    // 아바타를 가리키는 URL 이 남는다 — 고아 객체(과금·용량)보다 나쁘다.
    const [updated] = await Promise.all([
      // 응답 봉투가 쓸 최신 상태. 업로드 도중 바뀐 다른 컬럼도 여기서 반영된다.
      this.userRepository.findOneOrFail({ where: { id: userId } }),
      this.deletePreviousAvatarObject(userId, previousUrl),
    ]);
    return updated;
  }

  /**
   * 교체된 아바타 객체를 best-effort 로 지운다.
   *
   * **URL 전체가 아니라 `avatars/{userId}/…` 조각으로 키를 복원한다** — 저장된 값은
   * `publicBaseUrl` 이 섞인 완성 URL 이고, 그 base 는 배포 환경에 따라(그리고 시간에
   * 따라) 달라진다. base 를 걷어내는 방식이면 도메인이 바뀐 뒤의 옛 URL 에서 키를 못
   * 찾는다. 자기 userId 접두로 앵커를 잡으면 base 와 무관하고, 남의 키를 지울 수도 없다.
   *
   * **버킷 세그먼트는 일부러 보지 않는다.** 앵커 앞부분(`{base}/{bucket}`)을 통째로
   * 버리므로, 옛 URL 이 지금과 다른 버킷을 가리켜도 삭제는 **현재 설정된 버킷**에서
   * 일어난다. 즉 버킷을 옮기면 옛 버킷의 객체는 남고(고아), 현재 버킷의 같은 키를
   * 지우려 시도한다 — 그 키는 **같은 userId 접두 아래**라 남의 객체를 건드릴 위험은
   * 없고, 없으면 그냥 실패해 아래 `warn` 으로 떨어진다. 버킷 이전은 별도 마이그레이션
   * 작업이지 이 best-effort 정리의 몫이 아니다.
   *
   * 실패는 삼킨다 — 아바타 교체는 이미 성공했고, 고아 객체 하나가 사용자 흐름을 깨뜨릴
   * 이유가 없다. 대신 `warn` 으로 관측 가능하게 남긴다.
   */
  private async deletePreviousAvatarObject(
    userId: string,
    previousUrl: string | null | undefined,
  ): Promise<void> {
    if (!previousUrl) return;
    const marker = UsersService.avatarKeyPrefix(userId);
    const at = previousUrl.indexOf(marker);
    // 우리가 올린 객체가 아니면(외부 URL 을 `PATCH /users/me` 로 넣은 경우) 건드리지 않는다.
    if (at < 0) return;

    // **파싱도 try 안이다.** 첫 판은 `decodeURIComponent` 를 밖에 두었는데, 옛
    // `avatarUrl` 에 깨진 퍼센트 인코딩(`%zz`)이 있으면 `URIError` 가 전파돼 — 업로드와
    // DB 저장이 **이미 성공한 뒤에** — 클라이언트가 500 을 받았다. 그 값은 사용자가
    // `PATCH /users/me` 로 직접 넣을 수 있고 `@IsUrl` 은 퍼센트 인코딩 유효성을 보지 않는다.
    // 바로 위 JSDoc 이 "실패는 삼킨다" 고 적고 있었으므로 **보장이 구현보다 넓었다**.
    try {
      const key = decodeURIComponent(previousUrl.slice(at));
      // 쿼리스트링·프래그먼트가 붙어 있으면 키가 아니다 — 잘라낸다.
      const cleanKey = key.split(/[?#]/)[0];
      await this.s3Service.delete(cleanKey);
    } catch (err) {
      this.logger.warn(
        `avatar cleanup failed (orphan object left): previousUrl=${previousUrl} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  async findById(id: string): Promise<User | null> {
    return this.userRepository.findOne({ where: { id } });
  }

  /**
   * 이메일로 계정을 찾는다. 대소문자를 무시하고 비교한다(`LOWER(email)`, V101 인덱스).
   *
   * 대소문자만 다른 기존 계정이 둘 이상 맞으면 입력(앞뒤 공백 제거)과 대소문자까지 같은
   * 계정을 쓴다. 그런 계정이 없으면 어느 계정인지 정할 수 없으므로 `ambiguous` 다.
   * 호출자는 `ambiguous` 를 거부로 다룬다(로그인 실패 · 메일 없음 · OAuth 연결 · 생성 금지).
   * CLE-ACCT-SIGNIN 「이메일 비교 규칙」, CLE-T-SFWX84.
   */
  async lookupByEmail(email: string): Promise<EmailLookup> {
    const input = email.trim();
    const matches = await this.userRepository
      .createQueryBuilder('u')
      .where('LOWER(u.email) = LOWER(:email)', { email: input })
      .getMany();
    if (matches.length === 0) return { kind: 'none' };
    if (matches.length === 1) return { kind: 'found', user: matches[0] };
    const exact = matches.find((u) => u.email === input);
    if (exact) return { kind: 'found', user: exact };
    // 이메일 원문은 남기지 않는다. 운영자가 중복 계정 정리 대상을 가늠할 수 있게 묶음 크기만 적는다.
    this.logger.warn(
      `email lookup ambiguous — ${matches.length} accounts differ only by case`,
    );
    return { kind: 'ambiguous' };
  }

  /**
   * `lookupByEmail` 의 계정만 돌려준다. 맞는 계정이 없거나 모호하면 `null` 이다.
   * 로그인 · 비밀번호 재설정 요청 · 인증 메일 재발송이 쓴다. 이 경로들은 두 경우를
   * 같은 응답으로 다룬다.
   */
  async findByEmail(email: string): Promise<User | null> {
    const result = await this.lookupByEmail(email);
    return result.kind === 'found' ? result.user : null;
  }

  async findByOauth(
    provider: string,
    providerId: string,
  ): Promise<User | null> {
    return this.userRepository.findOne({
      where: { oauthProvider: provider, oauthProviderId: providerId },
    });
  }

  async create(data: Partial<User>): Promise<User> {
    const user = this.userRepository.create(data);
    return this.userRepository.save(user);
  }

  // 근거: [가입 처리](CLE-ACCT-SIGNIN-SIGNUP#가입-처리)
  /**
   * 인증 메일 발송이 실패한 가입의 사용자 행을 지운다. 이메일 인증 전이고 가입 때 저장한 토큰 해시가 그대로이며
   * 워크스페이스 멤버가 아닌 행만 지운다. 그사이 인증 메일을 다시 보냈거나 소셜 로그인으로 연결한 계정, 관리자가
   * 멤버로 추가한 계정은 조건에 맞지 않아 남는다.
   *
   * @returns 지웠으면 `true`.
   */
  async deleteUnverifiedSignup(
    id: string,
    emailVerifyTokenHash: string,
  ): Promise<boolean> {
    const result = await this.userRepository
      .createQueryBuilder()
      .delete()
      .where({
        id,
        emailVerified: false,
        emailVerifyToken: emailVerifyTokenHash,
      })
      .andWhere(
        `NOT EXISTS (
          SELECT 1 FROM "workspace_member" wm WHERE wm."user_id" = "user"."id"
        )`,
      )
      .execute();
    return (result.affected ?? 0) > 0;
  }

  /**
   * 부분 갱신. `avatarUrl` 이 페이로드에 있으면 **옛 S3 객체도 정리**한다.
   *
   * ## 왜 `'avatarUrl' in data` 로 가두는가
   *
   * 이 메서드의 호출부는 17곳이고 대부분 totp·webauthn·auth 의 뜨거운 경로다. 무조건
   * 사전 조회를 하면 그 전부가 SELECT 를 하나씩 더 낸다. 아바타를 담은 페이로드는
   * 프로필 수정과 OAuth 연동뿐이라, 그때만 조회한다.
   *
   * ## 왜 "값이 바뀐 경우에만" 인가
   *
   * OAuth 재연동은 **같은** `avatarUrl` 을 다시 넘긴다. 값 비교 없이 지우면 방금 저장한
   * — 즉 사용 중인 — 객체를 날린다. 정리의 조건은 "페이로드에 있다" 가 아니라 "달라졌다" 다.
   */
  async update(id: string, data: Partial<User>): Promise<User> {
    const previousUrl =
      'avatarUrl' in data
        ? ((await this.userRepository.findOne({ where: { id } }))?.avatarUrl ??
          null)
        : null;

    await this.userRepository.update(id, data);
    const updated = await this.userRepository.findOneOrFail({ where: { id } });

    if (previousUrl && previousUrl !== updated.avatarUrl) {
      await this.deletePreviousAvatarObject(id, previousUrl);
    }
    return updated;
  }

  /**
   * 현재 비밀번호 검증 → 강도 검증 → 해시 → 저장. (컨트롤러에서 옮긴 도메인 로직)
   *
   * controller 에 흩어져 있던 bcrypt 검증·강도검증·해시·update 도메인 로직을 service 로
   * 모은다. 세션 회전·감사 기록은 액터 세션 컨텍스트(workspaceId·refresh 쿠키)가 controller
   * 에만 있어 controller 책임으로 남긴다(§Rationale 4.1.B·2.3.C). 본 메서드는 비밀번호
   * 교체만 담당한다.
   *
   * @throws NotFoundException `USER_NOT_FOUND` — 사용자 없음
   * @throws UnauthorizedException `PASSWORD_REQUIRED` — passwordHash 부재(OAuth-only). 비밀번호를
   *   추가하려면 forgot-password → reset-password 경로를 쓴다 (CLE-ACCT-SIGNIN 「비밀번호 재설정」)
   * @throws UnauthorizedException `PASSWORD_INVALID` — 현재 비밀번호 불일치
   *   두 코드의 SoT 는 `PASSWORD_VERIFY_CODES` 다 — 발행처 열거는 그 JSDoc 이 소유한다
   *   (여기서 다시 세면 갈릴 자리를 하나 더 만든다). `PASSWORD_INVALID` 본문은 `AUTH_ERROR_BODIES.passwordInvalid` 를,
   *   `PASSWORD_REQUIRED` 메시지는 이 메서드의 문구를 쓴다.
   * @throws BadRequestException — 새 비밀번호 강도 정책 위반(`validatePasswordStrength`)
   */
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    const user = await this.findById(userId);
    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      });
    }

    if (!user.passwordHash) {
      // OAuth-only 계정 — 재확인할 비밀번호가 **없다**. 불일치와 같은 코드를 쓰면
      // 클라이언트가 두 상황을 구분할 수 없고(FE 에 `hasPassword` 신호가 없다),
      // 사용자는 설정한 적 없는 비밀번호가 "틀렸다" 는 말을 듣는다.
      throw new UnauthorizedException({
        code: PASSWORD_VERIFY_CODES.REQUIRED,
        message:
          'This account has no password. Set one with password reset first.',
      });
    }

    const matches = await comparePassword(currentPassword, user.passwordHash);
    if (!matches) {
      throw new UnauthorizedException({
        ...AUTH_ERROR_BODIES.passwordInvalid,
      });
    }

    validatePasswordStrength(newPassword, 'newPassword');

    const passwordHash = await hashPassword(newPassword);
    await this.update(userId, { passwordHash });
  }

  /**
   * 대소문자를 무시해 이 이메일을 쓰는 계정이 있는지. 가입 중복 확인과 `check-email` 이
   * 쓴다. 대소문자만 다른 계정이 있으면 사용 중으로 본다(CLE-T-SFWX84).
   */
  async emailExists(email: string): Promise<boolean> {
    const count = await this.userRepository
      .createQueryBuilder('u')
      .where('LOWER(u.email) = LOWER(:email)', { email: email.trim() })
      .getCount();
    return count > 0;
  }

  /**
   * 다른 사용자가 해당 이메일을 (대소문자 무시) 사용 중인지. 이메일 변경 흐름의
   * 신규 이메일 중복 검사용 (CLE-ACCT-SIGNIN 「이메일 변경」). 본인(excludeUserId)은 제외.
   */
  async emailTakenByOther(
    email: string,
    excludeUserId: string,
  ): Promise<boolean> {
    const count = await this.userRepository
      .createQueryBuilder('u')
      .where('LOWER(u.email) = LOWER(:email)', { email })
      .andWhere('u.id != :id', { id: excludeUserId })
      .getCount();
    return count > 0;
  }

  /**
   * 로그인 실패 카운터 증가 + 임계 도달 시 잠금. **단일 원자 UPDATE 다.**
   *
   * ## 왜 read-modify-write 가 아니어야 하나
   *
   * 첫 판은 `findOneOrFail` → 필드 수정 → `save(user)` 였다. 그 형태는 두 가지를 깬다:
   *
   * 1. **다른 컬럼을 되돌린다.** `save()` 는 요청 시작 시점 스냅샷 전체를 쓴다. 아바타
   *    업로드가 `avatarUrl` 을 갱신하고 **옛 S3 객체까지 지운 뒤** 이 저장이 커밋되면,
   *    DB 가 **이미 삭제된 객체를 가리키는 옛 URL** 로 되돌아간다. 고아 객체보다 나쁜
   *    상태이고, `updateAvatar` 가 정리 순서를 지켜 막으려던 바로 그 결과다.
   *    (`updateAvatar` 쪽만 컬럼 단위로 바꿨더니 경쟁이 **반대 방향**으로 남았다 —
   *    리뷰 7라운드가 실측 지목.)
   * 2. **자기 자신도 잃는다.** 동시 로그인 실패 둘이 같은 값을 읽으면 카운터가 2 가 아니라
   *    1 이 되어 잠금 임계가 느슨해진다. 보안 카운터가 경쟁에서 지는 것은 그 자체로 결함이다.
   *
   * 증가와 잠금 판정을 한 문장에 두면 둘 다 성립하지 않는다. 자매 메서드
   * `resetLoginAttempts` 는 이미 컬럼 단위 `update()` 였다 — 이쪽만 예외였다.
   *
   * 잠금 시각을 DB `NOW()` 로 잡는 것도 의도다. 앱 서버 시계가 여럿이면
   * `new Date(Date.now() + …)` 는 인스턴스마다 달라진다.
   */
  async incrementLoginAttempts(id: string): Promise<number> {
    const rows = updateReturningRows<{ login_attempts: number }>(
      await this.userRepository.query(
        `UPDATE "user"
            SET login_attempts = login_attempts + 1,
                locked_until = CASE
                  WHEN login_attempts + 1 >= $2 THEN NOW() + ($3 || ' minutes')::interval
                  ELSE locked_until
                END
          WHERE id = $1
        RETURNING login_attempts`,
        [
          id,
          UsersService.LOGIN_LOCK_THRESHOLD,
          UsersService.LOGIN_LOCK_MINUTES,
        ],
      ),
      `incrementLoginAttempts(userId=${id})`,
    );
    if (rows.length === 0) {
      // 종전 `findOneOrFail` 과 같은 계약: 없는 사용자면 던진다.
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      });
    }
    return rows[0].login_attempts;
  }

  async resetLoginAttempts(id: string): Promise<void> {
    await this.userRepository.update(id, {
      loginAttempts: 0,
      lockedUntil: null,
    });
  }

  /**
   * 잠금 만료 판정.
   *
   * **쓰기와 읽기의 시계가 다르다** — `incrementLoginAttempts` 는 `locked_until` 을 DB
   * `NOW()` 로 잡는데(앱 서버가 여럿일 때 인스턴스마다 값이 달라지지 않도록), 여기 비교는
   * 앱 서버 시계를 쓴다. 리뷰 8라운드가 지적한 비대칭이고, **의도적으로 남긴다**:
   *
   * - 영향은 시계 드리프트만큼 잠금이 길거나 짧아지는 것뿐이다. NTP 동기 환경에서 초 단위고,
   *   잠금은 10분이다.
   * - 없애려면 판정마다 `SELECT NOW()` 를 한 번 더 쳐야 한다 — 모든 로그인 시도가 치르는
   *   비용이고, 막는 것은 초 단위 오차다.
   *
   * 시계가 크게 어긋난 배포에서 잠금 시간이 눈에 띄게 달라지면 그때 DB 기준 판정으로
   * 바꾼다. 그 전까지 이 문단이 "왜 다른가" 의 답이다.
   */
  async isLocked(user: User): Promise<boolean> {
    if (!user.lockedUntil) return false;
    if (new Date() > user.lockedUntil) {
      await this.resetLoginAttempts(user.id);
      return false;
    }
    return true;
  }
}
