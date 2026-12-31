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
import { toTerminalErrorPayload } from '../../shared/utils/terminal-error-payload';
import { usedDefaultOutput } from '../../shared/utils/used-default-output';
import { ChannelAdapterRegistry } from './channel-adapter.registry';
import { ChannelListenerRegistry } from './channel-listener.registry';
import { ChannelConversationService } from './channel-conversation.service';
import { readTriggerChatChannelConfig } from './chat-channel-secret-refs';
import {
  ChannelMessage,
  ChatChannelAdapter,
  ChatChannelInternalEvent,
  EiaAiMessageEvent,
  EiaCancelledEvent,
  EiaEvent,
  EiaFailedEvent,
  EiaWaitingForInputEvent,
  CHAT_CHANNEL_WAITING_INTERACTION_TYPES,
  type ChatChannelWaitingInteractionType,
} from './types';
import { extractFormFields, extractFormTitle } from './shared/form-mode';
import { PRESENTATION_NODE_TYPES } from '../../common/constants/presentation';

/** 채팅 채널이 받는 대기 표면. 정본은 `types.ts` 의 {@link CHAT_CHANNEL_WAITING_INTERACTION_TYPES} 다. */
const WAITING_INTERACTION_TYPES: ReadonlyArray<ChatChannelWaitingInteractionType> =
  CHAT_CHANNEL_WAITING_INTERACTION_TYPES;

const SUBSCRIBED_EVENTS = new Set<string>([
  'execution.waiting_for_input',
  'execution.ai_message',
  'execution.completed',
  'execution.failed',
  'execution.cancelled',
  // chat-channel-internal — EIA §6.1 outbound 화이트리스트 외 추가 구독.
  // SoT: spec/5-system/15-chat-channel.md §3.1 CCH-AD-07 + spec/conventions/chat-channel-adapter.md §1.3.
  // presentation 노드 (`carousel`/`table`/`chart`/`template`) 비-blocking 완료만
  // 발화 — `toChatChannelEvent` 의 sub-filter 가 sub-set 한정 (다른 노드는 null 반환).
  'execution.node.completed',
]);

/**
 * Chat Channel 어댑터의 outbound subscription.
 *
 * Spec §3.1 / §3.2 / CCH-AD-05:
 *   - WebsocketService.executionEvents$ 를 `onModuleInit` 에서 subscribe
 *     (기존 NotificationFanout / SseAdapter 와 동일 패턴 — R10 단일 sink 유지)
 *   - 5종 event 도착 시 → trigger 조회 → config.chatChannel 가 있으면 → registry.get(provider)
 *     → adapter.renderNode(event) → adapter.sendMessage() 호출
 *   - 실패 시 trigger 의 chat_channel_health = 'degraded' 갱신 (자동 비활성화 X — CCH-SE-01)
 *
 * Spec 본문은 "NotificationDispatcher 의 in-process EventEmitter" 표현을 사용하나 실제 SoT 는
 * WebsocketService.executionEvents$ Subject — 같은 facade 계층, R10 정합.
 */
@Injectable()
export class ChatChannelDispatcher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ChatChannelDispatcher.name);
  private subscription: { unsubscribe: () => void } | null = null;

  constructor(
    private readonly websocketService: WebsocketService,
    private readonly registry: ChannelAdapterRegistry,
    private readonly listenerRegistry: ChannelListenerRegistry,
    private readonly conversationService: ChannelConversationService,
    @InjectRepository(Trigger)
    private readonly triggerRepository: Repository<Trigger>,
  ) {}

  onModuleInit(): void {
    this.subscription = this.websocketService.executionEvents$.subscribe({
      next: (event) => void this.handle(event),
      error: (err) =>
        this.logger.error(
          `ChatChannelDispatcher subscription error: ${err instanceof Error ? err.message : String(err)}`,
        ),
    });
    // 부트 시점 진단 log — production log 에 1회 찍힘. 사용자가 outbound 누락
    // 원인을 추적할 때 본 log 가 보이는지로 dispatcher subscription 확립 여부를
    // 1차 확인. 안 보이면 dispatcher instance 자체가 인스턴스화 안 된 것 (module
    // 등록 오류). 보이는데 handle() 의 후속 warn 들이 안 보이면 emit 가 dispatcher
    // 에 도달 안 함 (WebsocketService Subject 분리 또는 emit 자체 누락).
    this.logger.log(
      `subscribed to WebsocketService.executionEvents$ (waiting for ${[...SUBSCRIBED_EVENTS].join(', ')})`,
    );
  }

  onModuleDestroy(): void {
    if (this.subscription) {
      this.subscription.unsubscribe();
      this.subscription = null;
    }
  }

  private async handle(event: ExecutionChannelEvent): Promise<void> {
    if (!SUBSCRIBED_EVENTS.has(event.eventType)) return;
    // 진단 log — handle() 에 SUBSCRIBED_EVENTS 매치 event 가 도달했음을 확인. 본
    // log 가 안 보이면 emit 가 dispatcher 에 도달 안 함 (WebsocketService Subject
    // 분리 또는 module DI 이슈). production 'log' level 이라 noise 최소화 위해
    // event type + executionId 만.
    this.logger.log(
      `handle event ${event.eventType} (executionId=${event.executionId})`,
    );
    const triggerId = (event.payload as { triggerId?: unknown }).triggerId;
    if (typeof triggerId !== 'string' || triggerId.length === 0) {
      // Trigger id 가 없는 execution (수동 실행 등) 은 채널 대상 아님. silent OK —
      // 수동 실행 emit 마다 warn 찍으면 noise. PR #314 의 routing context 등록이
      // 안 됐다면 webhook 발화 execution 도 여기서 막힘 — 다음 if 가드들의 warn 으로는
      // 식별 안 되므로 debug 로 가시화 (production log level 상승 시 보임).
      this.logger.debug(
        `event ${event.eventType} skipped — payload.triggerId 없음 (수동 실행 또는 routing context 미등록)`,
      );
      return;
    }
    // [Spec R8 v1 적용 (2026-05-24)] per-trigger listener registry 사전 가드.
    // 미등록 trigger 의 event 는 DB 를 읽지 않고 건너뛴다(DB round-trip 절감 + trigger 삭제 후
    // race event 의 비활성 trigger 메시지 발송 위험 사전 차단). 채팅 채널 실행을 건너뛸 때는 아래처럼
    // warn 을 남기고, 채팅 채널이 아닌 실행은 debug 로 건너뛴다.
    // registry 가 비어있는 race window (process restart 직후) 는 `ChannelListenerRestorer` 가
    // 부팅 때 일괄 복원하므로 의미 있는 갭이 거의 없음.
    //
    // **회귀 신호** (2026-05-25): `routing.chatChannel` 이 있는 채팅 채널 실행인데 registry 에
    // 미등록 ⇒ 등록 경로(생성 · `chatChannel` PATCH 의 잠금 안 재기록 커밋 뒤, 켠 PATCH, 부팅과
    // listener 재구독 때의 일괄 복원) 중 하나가 빠졌거나, 다른 인스턴스의 알림을 아직 받지 못했다.
    // 켠 PATCH 의 등록은 NERV Task `CLE-T-PXTGVQ` 가 더했다([채팅 채널 「어댑터 라이프사이클」](CLE-CHAT-CORE#어댑터-라이프사이클) REQ-CHAT-070).
    // logger.warn 으로 즉시 운영 가시화 (이전엔 silent skip 이라 PR #314 적용 후에도
    // outbound 안 가는 원인을 production log 로 식별 불가했던 회귀를 차단).
    if (!this.listenerRegistry.has(triggerId)) {
      // 채팅 채널이 아닌 트리거(일반 웹훅 · 스케줄)로 시작한 실행도 `payload.triggerId` 를 갖는다.
      // `routing.chatChannel` 은 채팅 채널로 시작한 실행에만 붙으므로 그것이 없으면 대상이 아니다.
      // 아래 warn 은 R-CC-30 재검토 조건(전파 메시지 유실)의 관찰 수단이라 이런 실행으로 채우지
      // 않는다(NERV Task `CLE-T-0VHD0T`).
      if (!event.routing?.chatChannel) {
        this.logger.debug(
          `event ${event.eventType} (trigger=${triggerId}) skipped — 채팅 채널 실행이 아니다(routing.chatChannel 없음)`,
        );
        return;
      }
      this.logger.warn(
        `event ${event.eventType} (trigger=${triggerId}) — listenerRegistry miss. ` +
          `등록 경로 누락 또는 다른 인스턴스의 등록 알림 미수신 가능. ` +
          `즉각 영향: outbound 메시지 발송 안 됨.`,
      );
      return;
    }
    const trigger = await this.triggerRepository.findOne({
      where: { id: triggerId },
      select: {
        id: true,
        workspaceId: true,
        workflowId: true,
        config: true,
        chatChannelHealth: true,
      },
    });
    if (!trigger) {
      this.logger.warn(
        `event ${event.eventType} (trigger=${triggerId}) — DB lookup 실패 (trigger 삭제됨?). outbound skip.`,
      );
      return;
    }
    // 저장된 시크릿 참조는 이 트리거의 참조로 맞춘 뒤 쓴다(NERV Task `CLE-T-XYR067`).
    const chatChannelCfg = readTriggerChatChannelConfig(
      trigger,
      this.logger,
      'ChatChannelDispatcher',
    );
    if (!chatChannelCfg) {
      // listener registry 에는 있는데 config 에 chatChannel 없음 — 트리거가 chatChannel
      // 제거된 채 listener 가 stale 일 가능성.
      this.logger.warn(
        `event ${event.eventType} (trigger=${triggerId}) — trigger.config.chatChannel 없음 (registry stale 가능). outbound skip.`,
      );
      return;
    }

    let adapter: ChatChannelAdapter;
    try {
      adapter = this.registry.get(chatChannelCfg.provider);
    } catch (err) {
      this.logger.warn(
        `ChatChannelDispatcher: provider "${chatChannelCfg.provider}" 미등록 — event ${event.eventType} skip`,
      );
      void err;
      return;
    }

    // execution 의 conversation 매핑 — 이벤트의 `routing.chatChannel` 에 conversationKey 가 있어야
    // 함 (HooksService 가 execute() 시 input.chatChannel.conversationKey 로 주입 → WebsocketService 의
    // routing context registry → fanout 이벤트의 `routing` 에 자동 첨부 [PR #314]). payload 에는
    // 싣지 않는다 — SSE · 알림 웹훅이 payload 를 외부로 내보내기 때문이다 (CLE-API-EGRESS-PIPELINE §6).
    const conversationKey = readConversationKey(event.routing);
    if (!conversationKey) {
      // **회귀 신호** (2026-05-25): trigger 가 chatChannel cfg 까지 가졌는데 이벤트에
      // conversationKey 없음 ⇒ PR #314 의 routing context 첨부가 작동 안 함.
      // 가능 원인: (a) ExecutionEngine 이 register 호출 안 함, (b) WebsocketService 가
      // 이벤트에 routing 을 붙이지 않음, (c) sanitize 가 conversationKey 제거.
      // logger.warn 으로 즉시 가시화.
      this.logger.warn(
        `event ${event.eventType} (trigger=${triggerId}, provider=${chatChannelCfg.provider}) — ` +
          `event.routing.chatChannel.conversationKey 없음. routing context 미첨부 회귀 신호. outbound skip.`,
      );
      return;
    }

    const channelEvent = toChatChannelEvent(event);
    if (!channelEvent) {
      // W13 (2026-05-25) — sub-filter 에 의한 정상 null (비-presentation 노드의
      // `execution.node.completed`, blocking 케이스 등) 은 debug 로 격하해 운영
      // log 노이즈 감소. 다른 eventType 의 null 은 에러성 (예: ai_message message
      // 가 string 아님) 이므로 warn 유지 — payload key dump 로 어떤 field 가
      // 빠졌는지 식별.
      const isSubFilterNull = event.eventType === 'execution.node.completed';
      // tsconfig 의 `strictBindCallApply: false` 탓에 오버로드된 `logger.debug`/`warn` 의
      // `.bind` 는 `any` 를 돌려준다. 단언으로 실제 형태를 되돌린다 — 단언 자체는 소거되고
      // emit 차이는 이 괄호 한 쌍뿐이다(실측). 화살표로 감싸는 대안은 클로저가 하나 늘어
      // 진짜 런타임 변경이 되므로 택하지 않았다.
      const logFn = (
        isSubFilterNull
          ? this.logger.debug.bind(this.logger)
          : this.logger.warn.bind(this.logger)
      ) as (message: string) => void;
      logFn(
        `event ${event.eventType} (trigger=${triggerId}) — toChatChannelEvent null` +
          (isSubFilterNull
            ? ' (sub-filter — presentation 노드 외 또는 blocking 케이스, 정상)'
            : `. payload keys=[${Object.keys(event.payload).join(',')}]. outbound skip.`),
      );
      return;
    }
    this.logger.debug(
      `toChatChannelEvent ok: ${channelEvent.type} (executionId=${event.executionId})`,
    );

    let messages: ChannelMessage[];
    try {
      messages = await adapter.renderNode(channelEvent, chatChannelCfg);
    } catch (err) {
      this.logger.error(
        `ChatChannelDispatcher.renderNode 실패 (trigger=${trigger.id}, event=${event.eventType}): ${err instanceof Error ? err.message : String(err)}`,
      );
      await this.markDegraded(trigger.id, err);
      return;
    }

    // §4.1 native modal 게이팅 — waiting_for_input(form) 도착 시 renderer 가 form_modal
    // (native modal 버튼) 을 냈으면 pendingFormModal 을 persist (다단계 formState 미사용),
    // form_prompt (다단계) 를 냈으면 기존 formState 초기화. renderNode 결과를 보고 분기해야
    // mode 결정 (provider 별 modal 수용 타입 판정) 을 renderer 와 dispatcher 가 이중으로
    // 하지 않는다. SoT: spec/conventions/chat-channel-adapter.md §4.1.
    if (
      channelEvent.type === 'execution.waiting_for_input' &&
      channelEvent.node.interactionType === 'form'
    ) {
      // 대화가 이 실행을 가리킬 때만 compare-and-set 으로 고친다. `/start` 나 `/cancel` 이 이 실행을 끊고
      // 대화를 다른 실행에 잇거나 비웠는데 이 실행의 폼 이벤트가 늦게 왔으면(읽은 뒤 쓰기 전에 끼어든
      // 경우 포함) 그 상태는 다른 실행의 것이라 덮어쓰지 않는다(NERV Task `CLE-T-V4WVF2` · `CLE-T-CVJXDE`).
      const modalMsg = messages.find((m) => m.body.kind === 'form_modal');
      const nodeId = channelEvent.node.id;
      const updated = await this.conversationService.updateIfExecutionMatches(
        trigger.id,
        conversationKey,
        event.executionId,
        (state) => {
          if (modalMsg) {
            const modalFormConfig = (modalMsg.body as { formConfig: unknown })
              .formConfig;
            // §3.3 — formConfig.title (또는 nodeOutput config.title) → modal 제목.
            const modalTitle = extractFormTitle(modalFormConfig);
            state.pendingFormModal = {
              nodeId,
              fields: extractFormFields(modalFormConfig),
              ...(modalTitle ? { title: modalTitle } : {}),
            };
            state.formState = undefined;
          } else {
            // Clear any stale pendingFormModal to maintain mutual exclusivity with formState.
            // Without this, a previous pendingFormModal could persist alongside formState,
            // causing hooks.service form_submission to use the wrong nodeId.
            state.pendingFormModal = undefined;
            state.formState = {
              nodeId,
              currentFieldIdx: 0,
              partialFormData: {},
            };
          }
        },
      );
      if (!updated) {
        this.logger.debug(
          `form 대기 상태 갱신 생략 — 대화가 없거나 다른 실행을 가리킨다 (event=${event.executionId}, trigger=${trigger.id})`,
        );
      }
    }

    // **결정적 진단** (2026-05-25): renderNode 결과 messages 의 개수와 종류 log.
    // 빈 배열이면 sendMessage 호출 0회 = 사용자에게 메시지 안 감. messages.length=N
    // 인데도 telegram 도착 안 하면 sendMessage 가 silent 성공 (telegram API 200
    // 인데 drop) 시나리오.
    this.logger.log(
      `renderNode → ${messages.length} message(s) (event=${event.eventType}, kinds=[${messages.map((m) => m.body.kind).join(',')}])`,
    );

    // healthy 승격 판정에 쓴다(NERV Task `CLE-T-GNQWEF`).
    let sentCount = 0;
    let failedCount = 0;
    // conversationKey 가 ChannelMessage 안에 들어가지 않은 경우 보정.
    for (const message of messages) {
      if (!message.conversationKey) message.conversationKey = conversationKey;
      // 빈 text / buttons text body 는 provider API (Telegram 400 "message text is empty"
      // 등) 가 reject — sendMessage 호출 직전 silent skip. renderer 결과의 빈 string 은
      // upstream emit (예: ai_message.message 가 empty) 의 결함으로, 사용자에게 빈 메시지를
      // 보내는 것보다 silent skip + warn 가 안전.
      if (isEmptyTextBody(message.body)) {
        this.logger.warn(
          `sendMessage skip — empty text body (trigger=${trigger.id}, kind=${message.body.kind}, event=${event.eventType})`,
        );
        continue;
      }
      try {
        await adapter.sendMessage(message, chatChannelCfg);
        sentCount += 1;
        this.logger.log(
          `sendMessage ok (trigger=${trigger.id}, kind=${message.body.kind}, conversationKey=${message.conversationKey})`,
        );
      } catch (err) {
        this.logger.error(
          `ChatChannelDispatcher.sendMessage 실패 (trigger=${trigger.id}): ${err instanceof Error ? err.message : String(err)}`,
        );
        failedCount += 1;
        await this.markDegraded(trigger.id, err);
        // 시퀀스 안 한 메시지 실패해도 나머지 시도 (best-effort).
      }
    }

    // terminal event 면 conversation 의 activeExecution 비우기. 대화가 아직 이 실행을 가리킬 때만
    // 비운다. /start 가 이 실행을 취소하고 새 실행을 이은 뒤 이 이벤트가 늦게 올 수 있다
    // (NERV Task `CLE-T-V4WVF2`).
    if (
      event.eventType === 'execution.completed' ||
      event.eventType === 'execution.failed' ||
      event.eventType === 'execution.cancelled'
    ) {
      await this.conversationService.clearExecutionIdIfMatches(
        trigger.id,
        conversationKey,
        event.executionId,
      );
    }

    // 이 디스패치에서 보낸 메시지가 있고 실패가 없을 때만 'healthy' 로 올린다. 시작 때 읽은
    // 건강도만 보면 같은 디스패치의 markDegraded 를 덮어 실패 원인(last_error)이 바로 지워지고,
    // 보낸 것이 없어도 올라간다(NERV Task `CLE-T-GNQWEF`). 다른 디스패치의 실패와는 마지막
    // 쓰기가 이긴다([채팅 채널 데이터와 흐름 「채널 건강도」](CLE-CHAT-DATA-STORE#채널-건강도)).
    if (
      sentCount > 0 &&
      failedCount === 0 &&
      trigger.chatChannelHealth !== 'healthy'
    ) {
      await this.triggerRepository.update(
        { id: trigger.id },
        {
          chatChannelHealth: 'healthy',
          chatChannelLastError: null,
        },
      );
    }
  }

  private async markDegraded(triggerId: string, err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    try {
      await this.triggerRepository.update(
        { id: triggerId },
        {
          chatChannelHealth: 'degraded',
          chatChannelLastError: message.slice(0, 1024),
        },
      );
    } catch (updateErr) {
      this.logger.warn(
        `markDegraded 자체 실패: ${updateErr instanceof Error ? updateErr.message : String(updateErr)}`,
      );
    }
  }
}

/**
 * sendMessage 호출 전 빈 text body guard.
 *
 * upstream emit (예: ai_message.message 가 empty string) 의 결함으로 renderer 가 빈 text 를
 * 반환하면 provider API 가 400 ("message text is empty" — Telegram Bot API documented) 으로
 * reject. 사용자에게 빈 메시지를 보내는 것보다 silent skip + warn 가 안전 (CCH-SE-01 의 retry
 * backoff 도 호출되지 않아 자원 절약).
 *
 * text / buttons body 의 사용자-visible text 필드가 trim 후 비었으면 true. 다른 body kind
 * (image / form_prompt / typing) 는 자체 content 가 다른 자원이라 본 guard 비대상.
 */
export function isEmptyTextBody(body: ChannelMessage['body']): boolean {
  if (body.kind === 'text') return body.text.trim().length === 0;
  if (body.kind === 'buttons') return body.text.trim().length === 0;
  return false;
}

/**
 * fanout 이벤트의 `routing.chatChannel` 에서 conversationKey 추출 (CLE-API-EGRESS-PIPELINE §6).
 * payload 의 같은 이름 필드는 보지 않는다.
 */
function readConversationKey(
  routing: ExecutionChannelEvent['routing'],
): string | null {
  const key: unknown = routing?.chatChannel?.conversationKey;
  return typeof key === 'string' && key.length > 0 ? key : null;
}

/**
 * ExecutionChannelEvent (WebsocketService) → EiaEvent | ChatChannelInternalEvent
 * (어댑터 입력) 변환.
 *
 * 반환 union 의 후자 (ChatChannelInternalEvent) 는 EIA outbound §6.1 화이트리스트
 * 5종 외 — chat-channel-internal 한정 listener 전용. SoT: spec/conventions/chat-channel-adapter.md §1.3.
 *
 * **함수명 (2026-05-25 rename)**: 옛 `toEiaEvent` 가 EIA outbound 5종만 반환하는
 * 인상을 줘 chat-channel-internal variant 추가 후 의미 경계가 모호해졌다 (W3).
 * `toChatChannelEvent` 가 EIA + internal 모두를 포함하는 어댑터 입력 union 임을
 * 명확히 표현. 옛 이름은 deprecated alias 로 짧게 유지 — 후속 PR 에서 제거.
 */
export function toChatChannelEvent(
  event: ExecutionChannelEvent,
): EiaEvent | ChatChannelInternalEvent | null {
  const baseExtract = (
    field: 'triggerId' | 'workflowId',
  ): string | undefined => {
    const v = event.payload[field];
    return typeof v === 'string' ? v : undefined;
  };
  const triggerId = baseExtract('triggerId');
  const workflowId = baseExtract('workflowId');
  if (!triggerId || !workflowId) return null;
  const base = {
    executionId: event.executionId,
    triggerId,
    workflowId,
    seq: event.seq,
    timestamp:
      typeof (event.payload as { timestamp?: unknown }).timestamp === 'string'
        ? (event.payload as { timestamp: string }).timestamp
        : new Date().toISOString(),
  };
  switch (event.eventType) {
    case 'execution.waiting_for_input': {
      // WS protocol (Spec 5-system/6-websocket-protocol §4.4) emits a flat
      // shape — `{ waitingNodeId, waitingNodeType, interactionType,
      // conversationThread, buttonConfig?, nodeOutput? }` — while the EIA
      // spec (§6.2) and the chat-channel renderer (EiaWaitingForInputEvent)
      // expect the nested `{ node, interaction, context }` shape. Translate
      // here so the in-process subscription path (dispatcher → renderer)
      // works without the outbound webhook re-encoding the same payload.
      const p = event.payload as {
        waitingNodeId?: unknown;
        waitingNodeType?: unknown;
        interactionType?: unknown;
        conversationThread?: unknown;
        buttonConfig?: unknown;
        nodeOutput?: {
          config?: unknown;
          conversationConfig?: unknown;
          formConfig?: unknown;
        };
        // Back-compat: outbound webhook re-publishes already provide the
        // nested shape directly. If present, prefer them verbatim.
        node?: unknown;
        interaction?: Record<string, unknown>;
        context?: {
          formConfig?: unknown;
          buttonConfig?: unknown;
          conversationConfig?: unknown;
          conversationThread?: unknown;
        };
      };
      if (p.node && typeof p.node === 'object') {
        return {
          ...base,
          type: 'execution.waiting_for_input',
          node: p.node as EiaWaitingForInputEvent['node'],
          interaction: p.interaction ?? {},
          context: p.context ?? {},
        };
      }
      const nodeId =
        typeof p.waitingNodeId === 'string' ? p.waitingNodeId : undefined;
      const nodeType =
        typeof p.waitingNodeType === 'string' ? p.waitingNodeType : undefined;
      // 대기 표면은 엔진 내부 5값이다([인터랙션 타입 레지스트리 「서버 안 소비자: 채팅 채널」](CLE-IX-TYPES#서버-안-소비자-채팅-채널)).
      // 채팅 채널은 합치지 않고 받는다. ai_form_render 는 renderer 가 ai_conversation 과 같은 경로로 처리하고,
      // sop_confirmation 은 SOP 확인 카드로 그린다([채팅 채널 어댑터 규약 「SOP 확인 카드와 선택지」](CLE-CHAT-ADAPTER#sop-확인-카드와-선택지)).
      const interactionType = WAITING_INTERACTION_TYPES.find(
        (t) => t === p.interactionType,
      );
      if (!nodeId || !nodeType || !interactionType) return null;
      // form nodeOutput shape: form handler stores `{ status, interactionType,
      // config: { fields:[...] }, ... }` (Spec 4-nodes form §3) — `config` is
      // the formConfig itself. ai_conversation nodeOutput carries
      // `conversationConfig` explicitly (execution-engine L2261). buttons
      // emit places `buttonConfig` top-level (execution-engine L3042).
      const formConfig =
        p.nodeOutput?.formConfig ?? p.nodeOutput?.config ?? undefined;
      return {
        ...base,
        type: 'execution.waiting_for_input',
        node: { id: nodeId, type: nodeType, interactionType },
        interaction: {},
        context: {
          formConfig,
          buttonConfig: p.buttonConfig,
          conversationConfig: p.nodeOutput?.conversationConfig,
          conversationThread: p.conversationThread,
        },
      };
    }
    case 'execution.ai_message': {
      const message = (event.payload as { message?: unknown }).message;
      if (typeof message !== 'string') return null;
      const turnCount = (event.payload as { turnCount?: unknown }).turnCount;
      // 2026-05-25 — CCH-MP-01 보강: `presentations?` 필드 추출 (AI Agent
      // `render_*` 도구 호출 turn 의 sequential 발송 — SoT EIA §6.5 /
      // chat-channel-adapter §1.2). 미추출 시 chat-channel renderer 가
      // 봐도 event.presentations 가 undefined 라 회귀 ② 가 동작 안 함.
      const rawPresentations = (event.payload as { presentations?: unknown })
        .presentations;
      const presentations = Array.isArray(rawPresentations)
        ? (rawPresentations as EiaAiMessageEvent['presentations'])
        : undefined;
      return {
        ...base,
        type: 'execution.ai_message',
        message,
        turnCount: typeof turnCount === 'number' ? turnCount : 0,
        messages: (event.payload as { messages?: unknown[] }).messages,
        metadata: (event.payload as { metadata?: unknown }).metadata,
        // `llmCalls` 는 fanout seam 에서 strip 되어 외부 수신자(본 dispatcher 포함)
        // 에 도달하지 않는다 (WS §4.4 strip-only). 채널 변환은 message/presentations
        // 만 사용하므로 더 이상 복사하지 않는다.
        ...(presentations !== undefined ? { presentations } : {}),
      };
    }
    case 'execution.completed': {
      return {
        ...base,
        type: 'execution.completed',
        status: 'completed',
        durationMs: (event.payload as { durationMs?: number | null })
          .durationMs,
      };
    }
    case 'execution.failed': {
      // **엔진은 이제 전 경로에서 §6.4 object 를 emit 한다** (`toTerminalErrorPayload`,
      // 2026-08-14). 아래 string 분기는 그 이전에 큐/버퍼에 적재된 이벤트만을 위한
      // **레거시 흡수 경로**로 남긴다 — 배포 경계에서 재생될 수 있다.
      //
      // 종전 주석은 후속 작업으로 `spec-update-execution-failed-payload-shape` 라는 plan 을
      // 가리켰는데 **그 이름의 plan 은 존재한 적이 없다**(`git log --diff-filter=A` 0건;
      // 문자열의 최초 등장이 이 주석 자신이다). 인용한 라인 번호 두 개도 지금은 전혀 다른
      // 코드를 가리킨다. 없는 문서를 가리키는 포인터는 다음 사람의 조사를 낭비시킨다.
      const errorRaw = (event.payload as { error?: unknown }).error;
      // **producer 와 같은 헬퍼를 쓴다.** 종전엔 여기서 세 분기로 손수 정규화했고, object
      // 분기는 `errorRaw as typeof error` 로 **캐스팅**해 필드별 타입가드를 통째로
      // 우회했다 — 캐스팅은 검증이 아니다(이 브랜치가 프런트엔드에서 같은 실수로
      // 렌더 크래시를 냈다). 문자열·부재 흡수도 헬퍼가 이미 담당한다
      // (`22_55_51`/`23_17_57` maintainability W3).
      const error: EiaFailedEvent['error'] = toTerminalErrorPayload(
        errorRaw,
      ) ?? {
        code: null,
        message: 'unknown error',
        nodeId: null,
      };
      // `code: null` 은 [CCH-ERR-04] 가 `executionFailedInternal` 로 흡수한다.
      //
      // 종전엔 여기서 `'INTERNAL_ERROR'` 를 지어냈다. **그 코드는 분류기에 존재하지 않는다**
      // (`execution-failure-classifier.ts` 전수 0건). 분류 결과도, unknown warn 이 찍히는
      // 것도 `null`(→ `code ?? ''`)과 **동일하다** — 바뀌는 것은 warn 이 뭐라고 말하느냐다.
      // `code: "INTERNAL_ERROR"` 는 "엔진이 보낸 코드를 우리가 모른다" 로 읽혀 다음 조사자를
      // 그 코드의 출처를 찾아 헤매게 만든다(존재하지 않으므로 찾지 못한다). `code: ""` 는
      // "코드가 없었다" 를 정직하게 말한다. §6.4 의 `code: … | null` 계약과도 맞는다.
      return {
        ...base,
        type: 'execution.failed',
        status: 'failed',
        error,
        durationMs: (event.payload as { durationMs?: number | null })
          .durationMs,
      };
    }
    case 'execution.cancelled': {
      // §7.5 / 방안 D — rehydration 실패 system cancel 은 payload.error.code 에
      // `RESUME_*` 를 싣는다. 어댑터가 graceful "세션 만료" 안내로 분기하도록 전달.
      // 시스템 취소의 `error` 는 `{ code, message }` 이고 둘 다 문자열이다(CLE-EIA-NOTIFY-EVENTS,
      // NERV Task `CLE-T-M42X2A`). 모양이 다르면 싣지 않고 경고한다. 빠지면 렌더러는 일반 취소
      // 안내로 간다. 객체가 아닌 값(옛 문자열 등)은 지금처럼 조용히 버린다.
      const errRaw = (event.payload as { error?: unknown }).error;
      let error: EiaCancelledEvent['error'];
      if (errRaw && typeof errRaw === 'object') {
        const { code, message } = errRaw as {
          code?: unknown;
          message?: unknown;
        };
        if (typeof code === 'string' && typeof message === 'string') {
          error = { code, message };
        } else {
          Logger.warn(
            `execution.cancelled 의 error 가 { code, message } 문자열 모양이 아니라 싣지 않는다 ` +
              `(execution=${event.executionId})`,
            ChatChannelDispatcher.name,
          );
        }
      }
      return {
        ...base,
        type: 'execution.cancelled',
        status: 'cancelled',
        result: (event.payload as { result?: unknown }).result ?? {},
        ...(error ? { error } : {}),
        durationMs: (event.payload as { durationMs?: number | null })
          .durationMs,
      };
    }
    case 'execution.node.completed': {
      // chat-channel-internal — CCH-AD-07 / CCH-MP-06 / R-CCA-7.
      // presentation 노드 4종 한정 sub-filter + blocking 케이스 사전 제외.
      // SoT: spec/conventions/chat-channel-adapter.md §1.3 / §3.
      const p = event.payload as {
        nodeId?: unknown;
        nodeType?: unknown;
        nodeLabel?: unknown;
        output?: unknown;
        error?: unknown;
        meta?: unknown;
      };
      const nodeId = typeof p.nodeId === 'string' ? p.nodeId : undefined;
      const nodeType = typeof p.nodeType === 'string' ? p.nodeType : undefined;
      if (!nodeId || !nodeType) return null;
      // 기본 출력으로 끝난 노드. 출력이 표시 내용이 아니라 다음 노드에 넘길 값이라 보내지 않는다.
      if (usedDefaultOutput(p)) return null;
      // presentation 노드 4종 외 — sub-filter 제외 (AI Agent / LLM / code 등).
      if (!PRESENTATION_NODE_TYPES.has(nodeType)) return null;
      // blocking 케이스 사전 제외 — `execution.waiting_for_input` (interactionType=buttons)
      // 흐름이 별도 처리 (중복 발송 방지).
      const output = (p.output ?? {}) as Record<string, unknown>;
      if (output.status === 'waiting_for_input') return null;
      const nodeLabel =
        typeof p.nodeLabel === 'string' ? p.nodeLabel : undefined;
      return {
        ...base,
        type: 'execution.node.completed',
        node: {
          id: nodeId,
          type: nodeType as 'carousel' | 'table' | 'chart' | 'template',
          ...(nodeLabel !== undefined ? { label: nodeLabel } : {}),
        },
        output,
        meta:
          p.meta && typeof p.meta === 'object'
            ? (p.meta as Record<string, unknown>)
            : undefined,
      };
    }
    default:
      return null;
  }
}
