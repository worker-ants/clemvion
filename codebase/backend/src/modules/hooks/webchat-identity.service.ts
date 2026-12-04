import { createHmac, timingSafeEqual } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Integration } from '../integrations/entities/integration.entity';
import { SecretResolverService } from '../secret-store/secret-resolver.service';
import type { Trigger } from '../triggers/entities/trigger.entity';
import {
  identityPreviousSigningSecretRef,
  identitySigningSecretRef,
  isWebChatInstance,
  type WebChatIdentityMode,
} from '../triggers/webchat-identity-secret';
import type {
  TriggerIdentity,
  TriggerIdentityFailureReason,
  TriggerIdentitySource,
} from '../../nodes/core/trigger-identity';

// 근거: [웹채팅 고객 식별 「서명 규격」 · 「검증」 · 「트리거 출력 identity」](CLE-WEBCHAT-IDENTITY#검증)
//
// 웹채팅 시작 요청의 `body.identity` 서명을 검증해 실행 입력 최상위 `identity` 를 만든다. 순수 함수(형식 · 서명 ·
// 시각 판정)와 저장소를 읽는 서비스(시크릿 · 회원 ID 출처)로 나눈다. 시작 한도와 본문 크기 한도는 컨트롤러 가드가
// 처리기보다 먼저 적용하므로 검증에 실패하는 요청도 한도에 센다(REQ-WCIDENT-013).

/** 서명이 맞아도 이보다 오래된 `issuedAt` 은 `expired` 다(초, REQ-WCIDENT-018). */
export const WEBCHAT_IDENTITY_MAX_AGE_SECONDS = 86_400;
/** 서버 시각보다 이만큼 넘게 앞선 `issuedAt` 은 `future` 다(초, REQ-WCIDENT-019). */
export const WEBCHAT_IDENTITY_MAX_FUTURE_SECONDS = 300;
/** `userId` 의 최대 길이(코드 포인트). */
export const WEBCHAT_IDENTITY_USER_ID_MAX_LENGTH = 128;

const SIGNATURE_PATTERN = /^[0-9a-f]{64}$/i;
const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 형식 검사를 통과한 서명 묶음. */
export interface SignedWebChatIdentity {
  userId: string;
  issuedAt: number;
  signature: string;
}

export type ParsedWebChatIdentity =
  | ({ ok: true } & SignedWebChatIdentity)
  | { ok: false; reason: 'missing' | 'malformed' };

/**
 * `body.identity` 를 서명 규격의 형식으로 읽는다(REQ-WCIDENT-015). 서명은 계산하지 않는다.
 *
 * - 없거나 `null` 이면 `missing`.
 * - 객체가 아니거나 세 값 가운데 하나라도 규격과 다르면 `malformed`. `issuedAt` 은 JSON 숫자(음이 아닌 정수)만 받는다.
 *   그 밖의 키는 보지 않는다.
 */
export function parseSignedWebChatIdentity(
  value: unknown,
): ParsedWebChatIdentity {
  if (value === undefined || value === null) {
    return { ok: false, reason: 'missing' };
  }
  if (!isPlainRecord(value)) return { ok: false, reason: 'malformed' };
  const { userId, issuedAt, signature } = value;
  if (typeof userId !== 'string') return { ok: false, reason: 'malformed' };
  const length = [...userId].length;
  if (
    length < 1 ||
    length > WEBCHAT_IDENTITY_USER_ID_MAX_LENGTH ||
    CONTROL_CHARACTER_PATTERN.test(userId)
  ) {
    return { ok: false, reason: 'malformed' };
  }
  if (
    typeof issuedAt !== 'number' ||
    !Number.isSafeInteger(issuedAt) ||
    issuedAt < 0
  ) {
    return { ok: false, reason: 'malformed' };
  }
  if (typeof signature !== 'string' || !SIGNATURE_PATTERN.test(signature)) {
    return { ok: false, reason: 'malformed' };
  }
  return { ok: true, userId, issuedAt, signature };
}

/** `v1.{userId}.{issuedAt}` 의 HMAC-SHA256 을 hex 로 낸다. 키는 시크릿 문자열 전체(`wci_` 접두 포함)다. */
export function signWebChatIdentity(
  secret: string,
  userId: string,
  issuedAt: number,
): string {
  return createHmac('sha256', secret)
    .update(`v1.${userId}.${issuedAt}`, 'utf8')
    .digest('hex');
}

/**
 * 받은 서명(hex 64자, 대소문자 무관)이 이 시크릿의 서명과 같은가. 32바이트로 풀어 상수 시간으로 비교한다
 * (`crypto.timingSafeEqual`, REQ-WCIDENT-016). 형식은 {@link parseSignedWebChatIdentity} 가 이미 봤다.
 */
export function webChatIdentitySignatureMatches(
  secret: string,
  identity: SignedWebChatIdentity,
): boolean {
  const expected = Buffer.from(
    signWebChatIdentity(secret, identity.userId, identity.issuedAt),
    'hex',
  );
  const received = Buffer.from(identity.signature, 'hex');
  return (
    received.length === expected.length && timingSafeEqual(expected, received)
  );
}

/**
 * 서명이 맞은 뒤 `issuedAt` 을 서버 시각과 견준다(REQ-WCIDENT-018 · 019). 경계값(정확히 86,400초 전 · 300초 뒤)은
 * 받는다. 통과하면 `null` 이다.
 */
export function webChatIdentityTimeReason(
  issuedAt: number,
  nowMs: number,
): 'expired' | 'future' | null {
  const nowSeconds = Math.floor(nowMs / 1000);
  if (nowSeconds - issuedAt > WEBCHAT_IDENTITY_MAX_AGE_SECONDS) {
    return 'expired';
  }
  if (issuedAt - nowSeconds > WEBCHAT_IDENTITY_MAX_FUTURE_SECONDS) {
    return 'future';
  }
  return null;
}

/** 검증하지 않았거나 실패한 `identity`(REQ-WCIDENT-014 · 021). */
export function unverifiedTriggerIdentity(
  reason: TriggerIdentityFailureReason,
): TriggerIdentity {
  return { userId: null, verified: false, method: null, source: null, reason };
}

/** `config.interaction.identity` 를 읽는다. 없거나 객체가 아니면 빈 객체다. */
function readStoredIdentity(
  config: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const interaction = config?.interaction;
  if (!isPlainRecord(interaction)) return {};
  return isPlainRecord(interaction.identity) ? interaction.identity : {};
}

/**
 * 인스턴스의 검증 모드. 값이 없으면 `off` 다(REQ-WCIDENT-001). 저장 경로(트리거 PATCH DTO)가 세 값만 받으므로 그 밖의
 * 값은 오지 않는다. 오면 검증을 켜지 않은 것으로 본다.
 */
export function readWebChatIdentityMode(
  config: Record<string, unknown> | null | undefined,
): WebChatIdentityMode {
  const mode = readStoredIdentity(config).mode;
  return mode === 'optional' || mode === 'required' ? mode : 'off';
}

/**
 * 이 시작 요청을 고객 식별로 검증하는가. 웹채팅 인스턴스(인터랙션을 켠 웹훅)이면서 공개 웹훅(`authConfigId` 없음)일 때다.
 * 인증 웹훅은 서버 간 경로라 웹채팅 경로가 아니고 그 실행에는 `identity` 가 없다(「트리거 출력 identity」). 임베드 설정
 * 조회가 인증 웹훅을 빼는 것과 같은 기준이다.
 */
export function isWebChatIdentityTarget(
  trigger: Pick<Trigger, 'type' | 'config' | 'authConfigId'>,
): boolean {
  return isWebChatInstance(trigger) && !trigger.authConfigId;
}

/** {@link WebChatIdentityService.verifyStart} 의 결과. */
export interface WebChatIdentityVerification {
  mode: WebChatIdentityMode;
  identity: TriggerIdentity;
}

type SignatureOutcome = 'matched' | 'bad_signature' | 'secret_unavailable';

@Injectable()
export class WebChatIdentityService {
  private readonly logger = new Logger(WebChatIdentityService.name);

  constructor(
    private readonly secrets: SecretResolverService,
    @InjectRepository(Integration)
    private readonly integrationRepository: Repository<Integration>,
  ) {}

  /**
   * 웹채팅 시작 요청을 검증해 실행 입력 `identity` 를 만든다(스펙 「검증 순서」 2 ~ 6). 모드 `required` 의 실패를
   * 401 로 바꾸는 일과 `body.identity` 를 지우는 일은 호출부(`HooksService`)가 한다.
   *
   * 실패는 트리거 ID 와 사유만 로그로 남긴다. `secret_unavailable` 은 `error`, 나머지는 `warn` 이다. 서명 값 · 시크릿 ·
   * `userId` 는 남기지 않는다(REQ-WCIDENT-024). 모드 `off` 의 `disabled` 는 검증하지 않은 것이라 남기지 않는다.
   *
   * @param nowMs 서버 시각(밀리초). 테스트가 시각을 고정할 때 쓴다.
   */
  async verifyStart(
    trigger: Pick<Trigger, 'id' | 'workspaceId' | 'config'>,
    body: unknown,
    nowMs: number = Date.now(),
  ): Promise<WebChatIdentityVerification> {
    const mode = readWebChatIdentityMode(trigger.config);
    if (mode === 'off') {
      return { mode, identity: unverifiedTriggerIdentity('disabled') };
    }
    const parsed = parseSignedWebChatIdentity(
      isPlainRecord(body) ? body.identity : undefined,
    );
    if (!parsed.ok) return this.fail(trigger, mode, parsed.reason);

    const signature = await this.matchSignature(trigger, parsed, nowMs);
    if (signature !== 'matched') return this.fail(trigger, mode, signature);

    const timeReason = webChatIdentityTimeReason(parsed.issuedAt, nowMs);
    if (timeReason) return this.fail(trigger, mode, timeReason);

    const source = await this.resolveSource(trigger);
    return {
      mode,
      identity: {
        userId: parsed.userId,
        verified: true,
        method: 'hmac',
        source,
      },
    };
  }

  private fail(
    trigger: Pick<Trigger, 'id'>,
    mode: WebChatIdentityMode,
    reason: Exclude<TriggerIdentityFailureReason, 'disabled'>,
  ): WebChatIdentityVerification {
    const message = `웹채팅 고객 식별 검증 실패: trigger=${trigger.id} mode=${mode} reason=${reason}`;
    if (reason === 'secret_unavailable') {
      this.logger.error(message);
    } else {
      this.logger.warn(message);
    }
    return { mode, identity: unverifiedTriggerIdentity(reason) };
  }

  /**
   * 현재 시크릿, 그다음 유예 중인 직전 시크릿으로 서명을 견준다(REQ-WCIDENT-006 · 016). 하나라도 맞으면 `matched` 다.
   * 맞는 것이 없고 읽지 못한 시크릿이 있으면 그 시크릿으로 서명했을 수 있어 `secret_unavailable`(REQ-WCIDENT-017),
   * 모두 읽었으면 `bad_signature` 다.
   */
  private async matchSignature(
    trigger: Pick<Trigger, 'id' | 'config'>,
    identity: SignedWebChatIdentity,
    nowMs: number,
  ): Promise<SignatureOutcome> {
    const refs = [identitySigningSecretRef(trigger.id)];
    if (this.previousSecretInGrace(trigger.config, nowMs)) {
      refs.push(identityPreviousSigningSecretRef(trigger.id));
    }
    let unreadable = false;
    for (const ref of refs) {
      const secret = await this.readSecret(trigger.id, ref);
      if (secret === null) {
        unreadable = true;
        continue;
      }
      if (webChatIdentitySignatureMatches(secret, identity)) return 'matched';
    }
    return unreadable ? 'secret_unavailable' : 'bad_signature';
  }

  /** 직전 시크릿의 유예가 아직 남았는가. `previousExpiresAt` 이 지금보다 뒤인 ISO 시각이면 남았다. */
  private previousSecretInGrace(
    config: Record<string, unknown> | null | undefined,
    nowMs: number,
  ): boolean {
    const expiresAt = readStoredIdentity(config).previousExpiresAt;
    if (typeof expiresAt !== 'string') return false;
    const expiresAtMs = Date.parse(expiresAt);
    return Number.isFinite(expiresAtMs) && expiresAtMs > nowMs;
  }

  /** 시크릿을 읽는다. 없거나(`NotFoundException`) 복호화에 실패하면 `null` 이고 원인은 시크릿 값 없이 남긴다. */
  private async readSecret(
    triggerId: string,
    ref: string,
  ): Promise<string | null> {
    try {
      return await this.secrets.resolve(ref);
    } catch (err) {
      this.logger.error(
        `웹채팅 고객 식별 시크릿을 읽지 못했다: trigger=${triggerId} ref=${ref} cause=${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * 회원 ID 출처(`memberSource`)의 Cafe24 쇼핑몰 ID 로 `source` 를 만든다(REQ-WCIDENT-036). 출처가 없거나, 통합이
   * 없거나(지워짐), 같은 워크스페이스의 조직 Cafe24 통합이 아니거나, 쇼핑몰 ID 가 비었거나, 읽다 실패하면 `null`
   * 이고 검증 성공은 그대로다. 저장할 때와 같은 조건(`assertMemberSourceInWorkspace`)으로 찾고 자격 증명은 풀지 않는다.
   */
  private async resolveSource(
    trigger: Pick<Trigger, 'id' | 'workspaceId' | 'config'>,
  ): Promise<TriggerIdentitySource | null> {
    const memberSource = readStoredIdentity(trigger.config).memberSource;
    if (
      !isPlainRecord(memberSource) ||
      memberSource.service !== 'cafe24' ||
      typeof memberSource.integrationId !== 'string' ||
      memberSource.integrationId.length === 0
    ) {
      return null;
    }
    try {
      const integration = await this.integrationRepository.findOne({
        where: {
          id: memberSource.integrationId,
          workspaceId: trigger.workspaceId,
          serviceType: 'cafe24',
          scope: 'organization',
        },
        select: { id: true, mallId: true },
      });
      const mallId = integration?.mallId;
      return typeof mallId === 'string' && mallId.length > 0
        ? { service: 'cafe24', mallId }
        : null;
    } catch (err) {
      this.logger.warn(
        `웹채팅 고객 식별 회원 ID 출처를 읽지 못해 source 를 비운다: trigger=${trigger.id} cause=${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }
}
