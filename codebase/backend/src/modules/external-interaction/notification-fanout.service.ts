import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Trigger } from '../triggers/entities/trigger.entity';
import { WebsocketService } from '../websocket/websocket.service';
import type { ExecutionChannelEvent } from '../websocket/websocket-events.types';
import { NotificationDispatcher } from './notification-dispatcher.service';
import { notificationAttemptsFromRetry } from './notification-dispatcher.types';
import { InteractionTokenService } from './interaction-token.service';
import {
  buildInteractionBlock,
  expectedCommandsFor,
  type NotificationInteractionBlock,
} from './interaction-block';
import { toExternalWaitingEvent } from './external-interaction-type';

const TERMINAL_EVENTS = new Set<string>([
  'execution.completed',
  'execution.failed',
  'execution.cancelled',
]);

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const FANOUT_EVENTS = new Set<string>([
  'execution.waiting_for_input',
  'execution.completed',
  'execution.failed',
  'execution.cancelled',
  'execution.ai_message',
]);

/**
 * [Spec EIA §6 / §R10] — WebsocketService 의 executionEvents$ 를 구독해서:
 *
 * 1. terminal event (`completed/failed/cancelled`) 시 [Spec EIA §3.3 EIA-AU-04] 에 따라 해당
 *    execution 의 iext jti 를 즉시 blacklist (`revokeAllForExecution`). V060 의 execution_token
 *    테이블 + jti 추적으로 v1 의 "exp 자연 무효화" 잔여 위험 해소. **outbound notification config
 *    유무와 독립** — interaction-only 트리거도 종료 시 토큰 무효화 의무를 진다.
 * 2. fanout 대상 event 가 들어오면 trigger 조회 → notification config 가 본 event 를 구독 중이면
 *    NotificationDispatcher 로 enqueue (after-commit hook 역할).
 *
 * 본 service 는 ExecutionEngine 외부에 위치해 R10 (단일 sink) 유지. ExecutionEngine 은 여전히
 * WebsocketService.emit 만 호출.
 *
 * 이벤트마다 처리를 기다리지 않고 띄우므로 처리 중 실패는 여기서 받아 경고 로그로 남기고 그 알림은 버린다
 * (CLE-T-AB21M6, CLE-EIA-DATA 「알림 웹훅 발송」 적재 실패). 받지 않은 거부는 Node 26 프로세스를 끝낸다.
 */
@Injectable()
export class NotificationFanout implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationFanout.name);
  private subscription: { unsubscribe: () => void } | null = null;

  constructor(
    private readonly websocketService: WebsocketService,
    private readonly dispatcher: NotificationDispatcher,
    @InjectRepository(Trigger)
    private readonly triggerRepository: Repository<Trigger>,
    // terminal event 시 iext jti 즉시 blacklist (EIA-AU-04). Redis/Repo 미가용 시 fail-open.
    private readonly tokenService: InteractionTokenService,
  ) {}

  onModuleInit(): void {
    this.subscription = this.websocketService.executionEvents$.subscribe({
      next: (event) => {
        // 트리거 조회 · 큐 적재 실패는 `handle` · dispatcher 가 받는다. 여기서는 그 밖의 예외를 한 번 더 받는다.
        this.handle(event).catch((err: unknown) => {
          this.logger.warn(
            `NotificationFanout: ${event.eventType} 처리 실패 — 알림을 버린다 (executionId=${event.executionId}): ${errorMessage(err)}`,
          );
        });
      },
      error: (err) =>
        this.logger.error(
          `NotificationFanout subscription error: ${err instanceof Error ? err.message : String(err)}`,
        ),
    });
  }

  onModuleDestroy(): void {
    if (this.subscription) {
      this.subscription.unsubscribe();
      this.subscription = null;
    }
  }

  private async handle(received: ExecutionChannelEvent): Promise<void> {
    if (!FANOUT_EVENTS.has(received.eventType)) return;
    // 외부로 나가는 대기 표면은 세 값이다. SOP 확인 카드 대기는 `ai_conversation` 으로 합친 사본을 보낸다.
    // `expectedCommands` 도 합친 값으로 정한다(CLE-EIA-NOTIFY-EVENTS).
    const event = toExternalWaitingEvent(received);
    // [Spec EIA §3.3 EIA-AU-04] terminal event 시 해당 execution 의 iext jti 를 즉시 blacklist.
    // spec 은 종료 시 토큰을 **무조건** invalidate 하도록 요구하므로 (triggerId / notification
    // config 조건 없음), 아래 notification fanout 게이트의 early return 보다 반드시 먼저, 그리고
    // triggerId 유무와 독립적으로 수행한다. iext 토큰을 발급하지 않은 execution (수동 실행 등) 은
    // revokeAllForExecution 가 단일 인덱스 lookup 후 no-op 으로 끝난다 (execution_token 0건).
    if (TERMINAL_EVENTS.has(event.eventType)) {
      try {
        await this.tokenService.revokeAllForExecution(event.executionId);
      } catch (err) {
        this.logger.warn(
          `NotificationFanout: revokeAllForExecution 실패 — fail-open: ${errorMessage(err)}`,
        );
      }
    }
    // --- 이하 outbound notification fanout — notification config 가 본 event 를 구독 중일 때만. ---
    // execution 의 trigger 조회 — 효율을 위해 payload 에서 workflow / trigger id 가 있으면 활용.
    const triggerId =
      (event.payload as { triggerId?: unknown }).triggerId ?? null;
    if (typeof triggerId !== 'string' || triggerId.length === 0) {
      // webhook 이 시작한 execution 만 trigger 가 알려진다. notification fanout 도 그 경우에만.
      // payload 에 triggerId 가 없으면 DB lookup 까지 가는 것보다 silent skip 이 안전.
      // 수동 실행은 정상적으로 여기 도달 — 매번 warn 하면 noise. PR #314 의 routing
      // context 미등록 시 webhook 발화 execution 도 여기 막힘 → debug 로 가시화.
      this.logger.debug(
        `event ${event.eventType} skipped — payload.triggerId 없음 (수동 실행 또는 routing context 미등록)`,
      );
      return;
    }
    let trigger: Trigger | null;
    try {
      trigger = await this.triggerRepository.findOne({
        where: { id: triggerId },
        select: { id: true, workspaceId: true, workflowId: true, config: true },
      });
    } catch (err) {
      // DB 장애 등으로 트리거를 다시 읽지 못하면 그 알림은 버린다. 다시 적재하지 않는다(CLE-T-AB21M6).
      this.logger.warn(
        `NotificationFanout: 트리거 조회 실패 — ${event.eventType} 알림을 버린다 (triggerId=${triggerId}, executionId=${event.executionId}): ${errorMessage(err)}`,
      );
      return;
    }
    if (!trigger) return;
    const notificationCfg = (trigger.config as { notification?: unknown })
      .notification;
    if (!notificationCfg || typeof notificationCfg !== 'object') return;
    const subscribed = Array.isArray(
      (notificationCfg as { events?: unknown }).events,
    )
      ? (notificationCfg as { events: unknown[] }).events.includes(
          event.eventType,
        )
      : false;
    if (!subscribed) return;
    const interaction =
      event.eventType === 'execution.waiting_for_input'
        ? await this.buildNotificationInteraction(trigger, event)
        : null;
    await this.dispatcher.enqueue(
      {
        triggerId: trigger.id,
        eventType: event.eventType,
        executionId: event.executionId,
        workflowId: trigger.workflowId,
        eventBody: {
          type: event.eventType,
          executionId: event.executionId,
          triggerId: trigger.id,
          workflowId: trigger.workflowId,
          seq: event.seq,
          // 블록은 새 객체에만 붙인다. 같은 이벤트 객체를 SSE 어댑터도 받으므로 원본을 바꾸지 않는다.
          payload: interaction
            ? { ...event.payload, interaction }
            : event.payload,
          timestamp: new Date().toISOString(),
        },
      },
      // 사용자가 저장한 `retry.maxAttempts` 를 총 시도 횟수로 넘긴다(NERV Task `CLE-T-M6PERB`). 종전엔 넘기지
      // 않아 dispatcher 기본값 5 로 고정됐다.
      {
        attempts: notificationAttemptsFromRetry(
          (notificationCfg as { retry?: unknown }).retry,
        ),
      },
    );
  }

  /**
   * `execution.waiting_for_input` 알림의 `interaction` 블록(REQ-EIANOTI-033). 202 응답과 같은 빌더를 쓰고
   * `expectedCommands` 를 더한다. 받은 봉투는 emit 단계에서 이미 마스킹을 거쳤으므로 블록은 그 뒤에 붙고
   * `token` 은 가려지지 않는다. 토큰 발급이 실패하면 경고만 남기고 블록 없이 보낸다. 알림 자체를 버리지 않는다.
   */
  private async buildNotificationInteraction(
    trigger: Trigger,
    event: ExecutionChannelEvent,
  ): Promise<NotificationInteractionBlock | null> {
    try {
      const block = await buildInteractionBlock(
        trigger.config,
        event.executionId,
        this.tokenService,
      );
      if (!block) return null;
      return {
        ...block,
        expectedCommands: expectedCommandsFor(
          (event.payload as { interactionType?: unknown }).interactionType,
        ),
      };
    } catch (err) {
      this.logger.warn(
        `NotificationFanout: interaction 토큰 발급 실패 — 블록 없이 알림을 보낸다 (triggerId=${trigger.id}, executionId=${event.executionId}): ${errorMessage(err)}`,
      );
      return null;
    }
  }
}
