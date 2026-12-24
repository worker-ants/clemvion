import { randomBytes } from 'crypto';
import type { Trigger } from './entities/trigger.entity';
import { isPlainRecord } from '../../common/utils/plain-record';
import { buildSecretRef } from '../secret-store/secret-ref';

// 근거: [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치 「고객 식별 시크릿」](CLE-WEBCHAT-IDENTITY-SECRET#고객-식별-시크릿),
//       [트리거 관리 「PATCH 본문 계약」](CLE-TRIG-MANAGE#patch-본문-계약) REQ-TRIG-064
//
// 웹채팅 고객 식별 시크릿과 `config.interaction.identity` 를 다루는 순수 함수다. 잠금 · 시크릿 저장소 쓰기는
// `WebChatIdentitySecretService` 가, PATCH 합치기를 부르는 자리는 `TriggersService` 가 맡는다.

/** 고객 식별 검증 모드. 값이 없으면 `off` 로 본다(REQ-WCIDENT-001). */
export const WEBCHAT_IDENTITY_MODES = ['off', 'optional', 'required'] as const;
export type WebChatIdentityMode = (typeof WEBCHAT_IDENTITY_MODES)[number];

/** 교체한 뒤 직전 시크릿을 검증에 함께 쓰는 기간(REQ-WCIDENT-006). EIA 알림 서명 시크릿의 유예와 같다. */
export const WEBCHAT_IDENTITY_SECRET_GRACE_MS = 24 * 60 * 60 * 1000;

/** 요청 본문이 쓰는 키. 그 밖의 키는 요청 DTO 가 400 으로 거부한다. */
const REQUEST_KEYS = ['mode', 'memberSource'] as const;

/** 서버가 쓰는 시크릿 상태 키. 요청 본문으로 받지 않고 늘 저장된 행의 값을 이어받는다(REQ-WCIDENT-010). */
const SERVER_KEYS = ['maskedSecret', 'issuedAt', 'previousExpiresAt'] as const;

/**
 * `config.interaction.identity` 에 저장하고 응답에 싣는 다섯 키. 평문과 시크릿 참조는 여기에 없다 — 참조는 트리거 id 로
 * 다시 만든다({@link identitySigningSecretRef}).
 */
export const WEBCHAT_IDENTITY_STORED_KEYS: readonly string[] = [
  ...REQUEST_KEYS,
  ...SERVER_KEYS,
];

/** 서버가 만드는 고객 식별 시크릿(`wci_<64hex>`). 첫 발급과 교체가 같은 모양을 쓴다(REQ-WCIDENT-004). */
export function newWebChatIdentitySecret(): string {
  return `wci_${randomBytes(32).toString('hex')}`;
}

/** 응답 · 화면에 보이는 모양(`***<끝 4자>`, REQ-WCIDENT-005). */
export function maskWebChatIdentitySecret(secret: string): string {
  return `***${secret.slice(-4)}`;
}

/** 현재 시크릿의 참조(`secret://triggers/<triggerId>/identity-signing`). 이 참조를 만드는 곳은 여기 하나다. */
export function identitySigningSecretRef(triggerId: string): string {
  return buildSecretRef({
    scope: 'triggers',
    resourceId: triggerId,
    name: 'identity-signing',
  });
}

/** 교체 유예 중인 직전 시크릿의 참조(`…/identity-signing.v2`). */
export function identityPreviousSigningSecretRef(triggerId: string): string {
  return buildSecretRef({
    scope: 'triggers',
    resourceId: triggerId,
    name: 'identity-signing.v2',
  });
}

/**
 * 웹채팅 인스턴스인가 — 인터랙션을 켠 웹훅 트리거다([웹채팅 운영 콘솔 「웹채팅 인스턴스 모델」](CLE-WEBCHAT-CONSOLE)).
 * 고객 식별 시크릿 발급 · 교체는 이 트리거에만 한다.
 */
export function isWebChatInstance(trigger: {
  type: string;
  config?: Record<string, unknown> | null;
}): boolean {
  if (trigger.type !== 'webhook') return false;
  const interaction = trigger.config?.interaction;
  return isPlainRecord(interaction) && interaction.enabled === true;
}

/** 저장된 `identity` 에서 다섯 키만 남긴다. 객체가 아니면 `undefined` 다. 응답 정화와 합치기의 기준이 같다. */
export function pickStoredWebChatIdentity(
  value: unknown,
): Record<string, unknown> | undefined {
  if (!isPlainRecord(value)) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of WEBCHAT_IDENTITY_STORED_KEYS) {
    if (key in value) out[key] = value[key];
  }
  return out;
}

/** `config.interaction.identity` 를 읽는다. 없거나 객체가 아니면 빈 객체다. */
export function readStoredIdentity(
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

/** 현재 시크릿이 있는가 — `issuedAt` 이 있으면 있다(스펙 「고객 식별 시크릿」 표). */
export function hasWebChatIdentitySecret(identity: unknown): boolean {
  return isPlainRecord(identity) && typeof identity.issuedAt === 'string';
}

/**
 * 트리거 PATCH · 생성의 `interaction.identity` 를 저장된 행의 값 위에 합친다(REQ-TRIG-064).
 *
 * | 요청 `identity` | 결과 |
 * |---|---|
 * | 키 없음(`undefined`) | 행의 값 그대로 |
 * | 객체 | `mode` 가 있으면 바꾼다. `memberSource` 가 객체면 바꾸고 `null` 이면 지운다. 없는 키는 행의 값 |
 *
 * 서버 상태 키(`maskedSecret` · `issuedAt` · `previousExpiresAt`)는 어느 경우에도 행의 값이다. 요청 DTO 가 그 키를
 * 거부하지만 여기서도 요청 쪽 값을 읽지 않는다. `identity: null` 은 요청 DTO 가 400 으로 거부하므로 여기에 오지 않는다.
 *
 * @param stored 잠금 안에서 다시 읽은 행의 `config.interaction.identity`(생성은 INSERT 한 행).
 * @returns 남는 키가 없으면 `undefined` — 빈 객체를 저장하지 않는다.
 */
export function mergeWebChatIdentity(
  stored: unknown,
  requested: unknown,
): Record<string, unknown> | undefined {
  const next = pickStoredWebChatIdentity(stored) ?? {};
  if (isPlainRecord(requested)) {
    if (requested.mode !== undefined) next.mode = requested.mode;
    if (requested.memberSource === null) {
      delete next.memberSource;
    } else if (isPlainRecord(requested.memberSource)) {
      next.memberSource = {
        service: requested.memberSource.service,
        integrationId: requested.memberSource.integrationId,
      };
    }
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * 요청이 시크릿 없이 `optional` · `required` 를 정하려 하는가(REQ-WCIDENT-002). 그러면 호출부가 400 으로 거부한다.
 *
 * 요청이 정한 `mode` 만 본다. 시크릿 유무는 합친 결과(서버 상태 키는 행의 값)로 본다.
 */
export function requestedModeNeedsSecret(
  requested: unknown,
  merged: unknown,
): boolean {
  if (!isPlainRecord(requested)) return false;
  if (requested.mode !== 'optional' && requested.mode !== 'required') {
    return false;
  }
  return !hasWebChatIdentitySecret(merged);
}

/** {@link planWebChatIdentityRotation} 의 결과. */
export interface WebChatIdentityRotationPlan {
  /** 시크릿이 없던 인스턴스의 첫 발급인가. 감사 `details.firstIssue` 다. */
  readonly firstIssue: boolean;
  /** 직전 시크릿을 바로 지웠는가. 감사 `details.revokePrevious` 다. 첫 발급이면 지울 직전 시크릿이 없어 `false` 다. */
  readonly revokePrevious: boolean;
  /** 현재 시크릿 값을 직전 참조(`.v2`)로 옮기는가. 아니면 직전 참조의 값을 지운다. */
  readonly keepPrevious: boolean;
  /** 교체 뒤 `config.interaction.identity`. 평문은 없다. */
  readonly identity: Record<string, unknown>;
}

/**
 * 발급 · 교체가 무엇을 할지 정한다(REQ-WCIDENT-003 · 006 · 007 · 008).
 *
 * | 저장된 시크릿 | `revokePrevious` | 직전 시크릿 | `previousExpiresAt` |
 * |---|---|---|---|
 * | 없음(첫 발급) | 무시 | 두지 않는다(남은 값은 지운다) | `null` |
 * | 있음 | `false` | 현재 값을 옮기고 그 전 직전 값은 덮는다 | 지금 + 24시간 |
 * | 있음 | `true` | 지운다 | `null` |
 *
 * 현재 시크릿 값을 읽지 못했으면(`currentAvailable` 이 `false`) 옮길 값이 없어 직전 시크릿 없이 교체한다.
 *
 * @param input.stored 잠금 안에서 다시 읽은 행의 `config.interaction.identity`.
 * @param input.secret 새 평문. 결과에는 마스킹 값만 싣는다.
 */
export function planWebChatIdentityRotation(input: {
  stored: unknown;
  secret: string;
  revokePrevious: boolean;
  currentAvailable: boolean;
  now: Date;
}): WebChatIdentityRotationPlan {
  const firstIssue = !hasWebChatIdentitySecret(input.stored);
  const revokePrevious = !firstIssue && input.revokePrevious;
  const keepPrevious = !firstIssue && !revokePrevious && input.currentAvailable;
  const identity: Record<string, unknown> = {
    ...(pickStoredWebChatIdentity(input.stored) ?? {}),
    maskedSecret: maskWebChatIdentitySecret(input.secret),
    issuedAt: input.now.toISOString(),
    previousExpiresAt: keepPrevious
      ? new Date(
          input.now.getTime() + WEBCHAT_IDENTITY_SECRET_GRACE_MS,
        ).toISOString()
      : null,
  };
  return { firstIssue, revokePrevious, keepPrevious, identity };
}
