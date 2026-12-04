import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { Trigger } from './entities/trigger.entity';
import { acquireTriggerConfigLock } from './trigger-config-lock';
import { SecretResolverService } from '../secret-store/secret-resolver.service';
import {
  hasWebChatIdentitySecret,
  identityPreviousSigningSecretRef,
  identitySigningSecretRef,
  isWebChatInstance,
  newWebChatIdentitySecret,
  planWebChatIdentityRotation,
} from './webchat-identity-secret';

/** {@link WebChatIdentitySecretService.rotate} 가 발급 · 교체를 마쳤을 때의 결과. `secret` 만 평문이다. */
export interface WebChatIdentitySecretRotated {
  readonly kind: 'rotated';
  readonly secret: string;
  readonly maskedSecret: string;
  readonly issuedAt: string;
  readonly previousExpiresAt: string | null;
  /** 감사 `details.firstIssue`. */
  readonly firstIssue: boolean;
  /** 감사 `details.revokePrevious`. 직전 시크릿을 바로 지웠는가. */
  readonly revokePrevious: boolean;
}

/**
 * {@link WebChatIdentitySecretService.rotate} 의 결과.
 *
 * - `absent` — 잠금 안에서 다시 읽은 행이 없거나 `config` 쓰기가 0행이었다. 호출부가 404 로 바꾼다. 시크릿 저장소 쓰기는
 *   롤백되어 남지 않는다.
 * - `not_instance` — 다시 읽은 행이 웹채팅 인스턴스가 아니다(그사이 인터랙션을 껐다). 호출부가 400 으로 바꾼다.
 */
export type WebChatIdentityRotation =
  | WebChatIdentitySecretRotated
  | { readonly kind: 'absent' }
  | { readonly kind: 'not_instance' };

/** 다시 읽은 뒤 `config` 쓰기가 0행이었다. 트랜잭션을 롤백하려고 던지고 바로 잡는다. */
class RowVanishedDuringRotation extends Error {}

/**
 * 웹채팅 고객 식별 시크릿의 발급 · 교체와 해제 뒤 정리를 맡는다.
 *
 * 근거: [웹채팅 고객 식별 — secret 발급과 설치 「고객 식별 시크릿」](CLE-WEBCHAT-IDENTITY-SECRET#고객-식별-시크릿),
 * [「시크릿 교체와 유예」](CLE-WEBCHAT-IDENTITY-SECRET#시크릿-교체와-유예),
 * [트리거 관리 「동시 쓰기 직렬화」](CLE-TRIG-MANAGE#동시-쓰기-직렬화).
 *
 * 저장 · 잠금 방식은 `NotificationSigningSecretService` 를 따른다. 무엇을 할지(첫 발급인지, 직전 시크릿을 남길지,
 * 유예 끝 시각)는 순수 함수 `planWebChatIdentityRotation` 이 정하고 이 서비스는 그 결정을 잠금 안에서 쓴다.
 * 감사 기록과 HTTP 오류로 바꾸는 일은 `TriggersService` 가 한다.
 *
 * | 메서드 | 부르는 자리 | 잠금 |
 * |---|---|---|
 * | `rotate` | `POST /api/triggers/:id/identity/rotate-secret` | 스스로 잡는다 |
 * | `deleteAfterUnset` | `interaction: null` PATCH 의 커밋 뒤 | 스스로 잡는다 |
 *
 * 트리거를 지울 때는 `TriggersService.remove` 의 `secret://triggers/{id}/` prefix 삭제가 두 참조를 함께 지운다.
 *
 * 로그에는 트리거 id 와 오류 메시지만 남긴다. 평문은 어느 로그에도 싣지 않는다.
 */
@Injectable()
export class WebChatIdentitySecretService {
  private readonly logger = new Logger(WebChatIdentitySecretService.name);

  constructor(
    @InjectRepository(Trigger)
    private readonly triggerRepository: Repository<Trigger>,
    private readonly secrets: SecretResolverService,
  ) {}

  /**
   * 고객 식별 시크릿을 발급하거나 교체한다. 시크릿이 없으면 발급하고 있으면 교체한다(REQ-WCIDENT-003).
   *
   * 트리거 설정 잠금을 잡고 행을 다시 읽은 뒤 그 행으로 판정한다. 시크릿 저장소 쓰기와 `config.interaction.identity`
   * 쓰기를 같은 트랜잭션에서 한다. 어느 단계가 실패하면 함께 롤백되어 응답으로 나가지 않은 평문이 저장소에 남지 않는다.
   *
   * | 판정 | 직전 참조(`.v2`) | 기본 참조 |
   * |---|---|---|
   * | 첫 발급 | 지운다(남은 값이 있으면) | 새 값 |
   * | 교체 | 현재 값을 옮긴다(그 전 직전 값은 덮는다) | 새 값 |
   * | 교체 + `revokePrevious` | 지운다 | 새 값 |
   *
   * 교체인데 현재 값이 저장소에 없으면(`NotFoundException`) 옮길 값이 없어 직전 시크릿 없이 교체한다. 복호화 실패 같은
   * 그 밖의 오류는 그대로 던진다. 그때도 `revokePrevious: true` 로 교체하면 현재 값을 읽지 않으므로 복구할 수 있다.
   *
   * @param revokePrevious 직전 시크릿을 바로 지울지. 첫 발급이면 무시한다.
   */
  async rotate(
    triggerId: string,
    workspaceId: string,
    revokePrevious: boolean,
  ): Promise<WebChatIdentityRotation> {
    const secret = newWebChatIdentitySecret();
    const baseRef = identitySigningSecretRef(triggerId);
    const previousRef = identityPreviousSigningSecretRef(triggerId);
    try {
      return await this.triggerRepository.manager.transaction(
        async (m): Promise<WebChatIdentityRotation> => {
          await acquireTriggerConfigLock(m, triggerId);
          const fresh = await m.findOne(Trigger, {
            select: { id: true, type: true, config: true },
            where: { id: triggerId, workspaceId },
          });
          if (!fresh) return { kind: 'absent' };
          if (!isWebChatInstance(fresh)) return { kind: 'not_instance' };
          const config = fresh.config ?? {};
          const interaction = config.interaction as Record<string, unknown>;
          const stored = interaction.identity;

          let current: string | null = null;
          if (hasWebChatIdentitySecret(stored) && !revokePrevious) {
            try {
              current = await this.secrets.resolve(baseRef, m);
            } catch (err) {
              if (!(err instanceof NotFoundException)) throw err;
            }
          }
          const plan = planWebChatIdentityRotation({
            stored,
            secret,
            revokePrevious,
            currentAvailable: current !== null,
            now: new Date(),
          });
          if (plan.keepPrevious && current !== null) {
            await this.secrets.rotate(previousRef, workspaceId, current, m);
          } else {
            await this.secrets.delete(previousRef, m);
          }
          await this.secrets.rotate(baseRef, workspaceId, secret, m);

          // JSONB 라 `QueryDeepPartialEntity` 가 `unknown` 값을 받지 못한다. 캐스트의 근거는 `rewriteTriggerConfigLocked`
          // 의 같은 자리 주석에 있다.
          const { affected } = await m.update(
            Trigger,
            { id: triggerId, workspaceId },
            {
              config: {
                ...config,
                interaction: { ...interaction, identity: plan.identity },
              },
            } as QueryDeepPartialEntity<Trigger>,
          );
          // 워크플로 · 워크스페이스 삭제의 FK CASCADE 는 이 잠금을 잡지 않아 다시 읽은 뒤에도 행이 사라질 수 있다. 그때 던져서
          // 방금 쓴 시크릿까지 롤백한다. 드라이버가 `affected` 를 보고하지 않으면 판정하지 않는다(`rewriteTriggerConfigLocked`).
          if (affected === 0) throw new RowVanishedDuringRotation();
          return {
            kind: 'rotated',
            secret,
            maskedSecret: plan.identity.maskedSecret as string,
            issuedAt: plan.identity.issuedAt as string,
            previousExpiresAt: plan.identity.previousExpiresAt as string | null,
            firstIssue: plan.firstIssue,
            revokePrevious: plan.revokePrevious,
          };
        },
      );
    } catch (err) {
      if (err instanceof RowVanishedDuringRotation) return { kind: 'absent' };
      throw err;
    }
  }

  /**
   * `interaction: null` 로 인터랙션 설정을 지운 PATCH 의 커밋 뒤 두 참조의 값을 지운다(스펙 「고객 식별 시크릿」 마지막 줄).
   *
   * `NotificationSigningSecretService.deleteAfterUnset` 과 같은 규칙이다.
   *
   * - 설정 잠금을 다시 잡고 행을 다시 읽는다. 커밋과 이 정리 사이에 다른 요청이 인터랙션을 다시 켜고 시크릿을 발급했으면
   *   (`issuedAt` 이 있으면) 지우지 않는다. 사용자가 방금 받은 시크릿이 사라지기 때문이다. 행이 없으면(그사이 삭제) 지운다.
   *   삭제 경로도 같은 참조를 prefix 로 지우므로 겹쳐도 무해하다.
   * - 삭제는 이 트랜잭션의 매니저로 한다. 풀 연결을 더 빌리지 않는다.
   * - 실패해도 던지지 않는다. 해제는 이미 커밋됐고 남은 값은 다시 쓰이지 않는다. 다시 발급하면 같은 참조를 덮고 트리거를
   *   지우면 prefix 삭제가 지운다. 그래서 warn 만 남긴다.
   */
  async deleteAfterUnset(triggerId: string): Promise<void> {
    try {
      await this.triggerRepository.manager.transaction(async (m) => {
        await acquireTriggerConfigLock(m, triggerId);
        const fresh = await m.findOne(Trigger, {
          select: { id: true, config: true },
          where: { id: triggerId },
        });
        const interaction = (
          fresh?.config as { interaction?: { identity?: unknown } } | null
        )?.interaction;
        if (hasWebChatIdentitySecret(interaction?.identity)) return;
        await this.secrets.delete(identitySigningSecretRef(triggerId), m);
        await this.secrets.delete(
          identityPreviousSigningSecretRef(triggerId),
          m,
        );
      });
    } catch (err) {
      this.logger.warn(
        `trigger ${triggerId} 의 인터랙션 해제 뒤 고객 식별 시크릿 행을 지우지 못했다 — 다시 발급하면 덮어쓰고 트리거를 지우면 함께 지운다: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
