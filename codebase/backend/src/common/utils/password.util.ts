import { BadRequestException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';

/**
 * bcrypt cost factor. 비밀번호 해시의 단일 SoT — auth.service·users.service 등
 * 모든 해시 경로가 `hashPassword` 를 통해 동일 rounds 를 쓴다 (해시 경로를 한 곳으로 모은다).
 */
export const BCRYPT_ROUNDS = 12;

/** 계정 비밀번호의 최소 길이. 프런트 `MIN_ACCOUNT_PASSWORD_LENGTH`(`lib/utils/password.ts`)와 같은 값이다. */
export const MIN_ACCOUNT_PASSWORD_LENGTH = 8;

/**
 * 비밀번호 재확인 입력의 최대 길이. 가입 · 비밀번호 변경은 100자까지 받으므로 저장된 비밀번호는 이보다 짧다.
 * 이 상한은 대조하기 전에 지나치게 긴 입력을 400 으로 거르는 용도다.
 */
export const MAX_PASSWORD_RECHECK_INPUT_LENGTH = 128;

/**
 * 비밀번호 재확인 실패 코드 — **두 조건의 단일 SoT**.
 *
 * `AuthService.verifyPasswordForUser`(2FA 비활성화·WebAuthn 관리 등 민감 동작 재확인)와
 * `UsersService.changePassword`(비밀번호 변경) 가 같은 값을 발행하고,
 * `SessionsService.verifyReauth`(세션 재인증)가 `.INVALID` 만 발행한다 — 그쪽의 미입력은
 * `REAUTH_REQUIRED`(400)로 갈려 status 부터 다르다. 두 곳이 각자
 * 문자열 리터럴을 들고 있던 것이 `INVALID_PASSWORD` drift 의 원인이었다 — 변경 경로만
 * 두 조건을 한 코드로 합쳐 OAuth-only 사용자에게 "현재 비밀번호가 틀렸다" 고 말했다.
 * (은퇴 이력: `spec/conventions/error-codes.md` §5, 등급 B)
 *
 * 헬퍼(`verifyPasswordForUser`) 자체를 공유하지 않는 이유는 **순환 의존이 아니다** —
 * `UsersModule` 은 이미 `forwardRef(() => AuthModule)` 을 import 하고 `UsersController` 가
 * 그 방식으로 `AuthService` 를 주입한다(비밀번호 변경 후 세션 회전, CLE-ACCT-SESSION-TOKEN). 실제 이유는 셋이다:
 *   (a) 그 헬퍼는 `findById` 를 스스로 하는데 `changePassword` 는 이미 `user` 를 들고 있어
 *       재사용하면 **같은 조회가 2회**가 된다,
 *   (b) 그 헬퍼는 `!user` 를 `PASSWORD_REQUIRED` 로 접지만 여기서는 `USER_NOT_FOUND`(404) 유지,
 *   (c) 안내 문구가 흐름마다 다르다(OAuth-only 에게는 비밀번호 추가 경로를 안내한다).
 * 코드는 이 상수가 공유한다. `INVALID` 본문은 `AUTH_ERROR_BODIES.passwordInvalid` 가, `REQUIRED` 메시지는 각 호출부가 갖는다.
 */
export const PASSWORD_VERIFY_CODES = {
  /** 비밀번호 미설정(OAuth-only) 또는 미입력 — 재확인할 대상이 없다. */
  REQUIRED: 'PASSWORD_REQUIRED',
  /** 비밀번호는 있으나 입력이 일치하지 않는다. */
  INVALID: 'PASSWORD_INVALID',
} as const;

/**
 * 평문 비밀번호를 `BCRYPT_ROUNDS` cost 로 해시한다. bcrypt rounds 의 중복 정의를
 * 막기 위한 단일 진입점.
 */
export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

/**
 * 평문 비밀번호가 주어진 bcrypt 해시와 일치하는지 검증한다. `hashPassword` 와
 * 짝을 이루는 단일 진입점으로, 해시 알고리즘 교체 시 변경 범위를 본 모듈로 한정한다.
 */
export function comparePassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

/**
 * 비밀번호 정책: 최소 8자, 영문 대/소문자·숫자·특수문자 중 3종 이상 포함.
 * 정책에 위배되면 `BadRequestException`(VALIDATION_ERROR)을 던진다.
 *
 * `details[]` 원소는 `{ field, message, code }` 세 키를 싣는다 — `2-api-convention.md` §5.3
 * 의 *「`details` 항목이 `field` 를 실으면 `code` 도 싣는다 — 형태 무관」*.
 *
 * @param field `details[].field` 에 실을 요청 필드 이름. 가입은 `password`, 재설정과
 *   비밀번호 변경은 `newPassword` 다. 호출부마다 요청 필드가 달라 기본값을 두지 않는다.
 */
// **`code` 를 `ErrorCode.INVALID_FIELD` 로 안 쓰는 것은 의도다.** canonical 상수는
// `nodes/core/error-codes.ts` 에 있는데 **`common/` 이 `nodes/` 를 import 하는 선례가 0건**
// 이고(실측), 같은 층의 canonical 생산자인 `common/pipes/validation.pipe.ts` 도 리터럴을
// 쓴다. 층을 거슬러 올라가는 대신 리터럴을 유지한다 — 상수를 `common/` 으로 승격하는 것은
// 9개 모듈의 import 경로를 건드리는 별개 작업이라 트래커 항목이다.
// (`modules/triggers/triggers.service.ts` 는 `modules/**` 라 선례가 있어 상수를 쓴다.)
export function validatePasswordStrength(
  password: string,
  field: string,
): void {
  if (password.length < MIN_ACCOUNT_PASSWORD_LENGTH) {
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: `Password must be at least ${MIN_ACCOUNT_PASSWORD_LENGTH} characters`,
      details: [
        {
          field,
          message: `Minimum ${MIN_ACCOUNT_PASSWORD_LENGTH} characters required`,
          code: 'INVALID_FIELD',
        },
      ],
    });
  }

  let typesCount = 0;
  if (/[a-z]/.test(password)) typesCount++;
  if (/[A-Z]/.test(password)) typesCount++;
  if (/[0-9]/.test(password)) typesCount++;
  if (/[^a-zA-Z0-9]/.test(password)) typesCount++;

  if (typesCount < 3) {
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message:
        'Password must contain at least 3 of: lowercase, uppercase, numbers, special characters',
      details: [
        {
          field,
          message: 'Requires 3+ character types',
          code: 'INVALID_FIELD',
        },
      ],
    });
  }
}
