import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptionalNonNull } from '../../../common/utils/optional-non-null';
import {
  WEBCHAT_IDENTITY_MODES,
  type WebChatIdentityMode,
} from '../webchat-identity-secret';

// 근거:
//   - [웹채팅 고객 식별 「회원 ID 출처」](CLE-WEBCHAT-IDENTITY#회원-id-출처)
//   - [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치 「고객 식별 시크릿」](CLE-WEBCHAT-IDENTITY-SECRET#고객-식별-시크릿)
//   - [트리거 관리 — API 와 PATCH 계약 「PATCH 본문 계약」](CLE-TRIG-MANAGE-API#patch-본문-계약)
//
// 소속 검사(REQ-WCIDENT-035)는 `TriggersService` 가 저장 전에 한다. 내부 서사를 `//` 에 두는 이유: JSDoc 은 공개 OpenAPI
// `description` 으로 나간다(`trigger-secret-issue-response.dto.ts` 머리 주석과 같다).
/** 서명한 `userId` 가 어느 쇼핑몰의 회원 ID 인지. 같은 워크스페이스의 조직 Cafe24 통합만 받는다. */
export class WebChatMemberSourceDto {
  /** 회원 ID 를 발급한 서비스. 지금은 Cafe24 하나다. */
  @ApiProperty({ enum: ['cafe24'], example: 'cafe24' })
  @IsIn(['cafe24'])
  service: 'cafe24';

  /** 회원 ID 출처 통합. 같은 워크스페이스의 조직(`organization`) Cafe24 통합이어야 한다. */
  @ApiProperty({
    format: 'uuid',
    description:
      '같은 워크스페이스의 조직 Cafe24 통합 id. 아니면 400 VALIDATION_ERROR(field interaction.identity.memberSource.integrationId).',
  })
  @IsUUID()
  integrationId: string;
}

// 서버 상태 키(`maskedSecret` · `issuedAt` · `previousExpiresAt`)와 그 밖의 키는 전역 검증 파이프(`forbidNonWhitelisted`)가
// 400 으로 거부한다. PATCH 병합은 REQ-TRIG-064, 시크릿 없는 optional · required 거부는 REQ-WCIDENT-002 다.
/**
 * 트리거 생성 · 수정 요청의 `interaction.identity`. 요청은 `mode` · `memberSource` 만 보낸다.
 * PATCH 는 이 객체를 통째로 바꾸지 않고 저장된 값 위에 합친다.
 */
export class WebChatIdentityConfigDto {
  /** 고객 식별 검증 모드. 고객 식별 시크릿이 없으면 `optional` · `required` 를 400 으로 거부한다. */
  @ApiPropertyOptional({
    enum: WEBCHAT_IDENTITY_MODES,
    example: 'off',
    description:
      '고객 식별 검증 모드. 생략하면 저장된 값을 유지하고 null 은 400 으로 거부한다. 고객 식별 시크릿이 없으면 optional · required 는 400 이다.',
  })
  @IsOptionalNonNull()
  @IsIn(WEBCHAT_IDENTITY_MODES)
  mode?: WebChatIdentityMode;

  /** 회원 ID 출처. `null` 이면 지운다. 모드와 상관없이 저장할 수 있다. */
  @ApiPropertyOptional({
    type: () => WebChatMemberSourceDto,
    nullable: true,
    description:
      '회원 ID 출처. 생략하면 저장된 값을 유지하고 null 이면 지운다. 모드가 off 여도 저장할 수 있다.',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => WebChatMemberSourceDto)
  memberSource?: WebChatMemberSourceDto | null;
}

// 근거: [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치 「API」](CLE-WEBCHAT-IDENTITY-SECRET#api)
/** `POST /api/triggers/:id/identity/rotate-secret` 요청 본문. 본문을 비워도 된다. */
export class WebChatIdentityRotateSecretRequestDto {
  /** 직전 시크릿을 바로 지울지. 기본은 `false`(24시간 유예)다. 첫 발급이면 무시한다. */
  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description:
      '직전 시크릿을 바로 지울지. 생략하거나 false 면 직전 시크릿을 24시간 동안 검증에 함께 쓴다. 시크릿이 없던 인스턴스의 첫 발급이면 무시한다.',
  })
  @IsOptional()
  @IsBoolean()
  revokePrevious?: boolean;
}
