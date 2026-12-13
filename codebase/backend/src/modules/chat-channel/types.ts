/**
 * Chat Channel 어댑터의 공통 타입.
 *
 * SoT:
 *   - [spec/conventions/chat-channel-adapter.md] — 어댑터 인터페이스 + 데이터 타입 union
 *   - [spec/5-system/15-chat-channel.md] — 시스템 동작·lifecycle·EIA 관계
 *   - [spec/4-nodes/7-trigger/providers/telegram.md] — 텔레그램 구체 명세
 */

import type { PresentationPayload } from '../../shared/conversation-thread/conversation-thread.types';

/**
 * Trigger.config.chatChannel 의 in-memory representation.
 *
 * Breaking change (SUMMARY#26): `botToken`(plaintext) → `botTokenRef`,
 * `secretToken` → `secretTokenRef` (2026-05-22).
 * Breaking change (spec-chat-channel-inbound-signing-rename, 2026-05-24):
 *   `secretTokenRef` → `inboundSigningRef`. Slack/Discord provider 와 단일 슬롯 공유 —
 *   자원 성격·검증 알고리즘은 backend 의 provider 분기 책임.
 * 미배포 전제 — DB 에 기존 plaintext row 없음. read-path fallback 없음
 * (레거시 row 는 webhook 수신 시 botTokenRef=undefined → skip).
 */
export interface ChatChannelConfig {
  /** 어댑터 식별자 (lower-case kebab-case). v1: 'telegram'. spec-only: 'slack' / 'discord'. */
  provider: string;

  /**
   * Secret store reference — `secret://triggers/{id}/bot-token`.
   * setupChannel 이전(최초 생성 시)에는 undefined. rotate-bot-token 엔드포인트가 채운다.
   *
   * @see spec/conventions/secret-store.md §1
   */
  botTokenRef?: string;

  /**
   * Inbound webhook 출처 검증용 자료의 secret store reference.
   * `secret://triggers/{id}/inbound-signing`. provider 무관 단일 슬롯 — 검증 알고리즘은 backend 의
   * provider 분기 책임:
   *   - Telegram: shared secret (server-issued). setupChannel 의 issuedInboundSigning 이 저장되면 채워진다.
   *     `X-Telegram-Bot-Api-Secret-Token` 헤더 동일성 검증.
   *   - Slack: HMAC-SHA256 signing secret (provider-issued, 사용자 입력). `X-Slack-Signature` HMAC 검증.
   *   - Discord: ed25519 application public key (provider-issued, 사용자 입력). `X-Signature-Ed25519` verify.
   * 미설정 시 webhook 인증 skip (legacy / setupChannel 전 trigger).
   *
   * @see spec/conventions/chat-channel-adapter.md §2.3
   * @see spec/conventions/secret-store.md §1
   */
  inboundSigningRef?: string;

  /**
   * setupChannel 결과 캐시 (read-only after creation).
   * `teamId` 는 workspace/team 개념을 가진 provider (Slack workspace, Discord guild) 만 채움.
   * Telegram 등 단일 namespace provider 는 비움.
   */
  botIdentity?: {
    botId: number;
    username: string;
    teamId?: string;
    /** (Discord) §3.1 — `GET /applications/@me` 의 `verify_key`. ed25519 public key (비민감). */
    publicKey?: string;
  };

  uiMapping?: {
    /**
     * Form 입력 표면 선택. default "auto".
     * - "auto": supportsNativeForm provider + 전 필드 modal 수용 타입 + fields ≤ 5 → native modal, 아니면 다단계.
     * - "native_modal": modal 우선 (위 조건 미충족 시 다단계 fallback).
     * - "multi_step": 항상 다단계 (modal 지원 provider 에서도 강제 — opt-out).
     * SoT: spec/conventions/chat-channel-adapter.md §2.3 / §4.1 / R-CCA-8.
     */
    formMode?: 'multi_step' | 'native_modal' | 'auto';
    /**
     * 시각형 노드 출력의 발송 형태. default "auto". 예전 값 "text_only" 는 DTO 가 "text" 로 바꾸고,
     * DB 에 남은 옛 값은 렌더러가 읽을 때 바꾼다.
     * SoT: CLE-CHAT-ADAPTER-RENDER R-CCA-12.
     */
    visualNode?: 'text' | 'photo' | 'auto';
    buttonLayout?: 'auto' | 'vertical' | 'horizontal';
  };

  /** CCH-NF-03 override. default 60. */
  rateLimitPerMinute?: number;

  /**
   * `languageHints` 미설정 키의 default 문구 locale 선택. default "ko".
   * 어댑터의 lookup 순서: (1) `languageHints[key]` override → (2) 본 locale 의 default
   * 문구 → (3) 'ko' fallback.
   *
   * @see spec/5-system/15-chat-channel.md §4.1 / §4.1.1 (KO/EN default 12 문구 표)
   * @see spec/conventions/chat-channel-adapter.md §2.3
   */
  languageLocale?: 'ko' | 'en';

  /**
   * 봇이 보내는 자체 안내 메시지 i18n.
   *
   * **Breaking change (2026-05-25)**: 이전 단일 키 `executionFailed` (+ `{{code}}` / `{{message}}`
   * placeholder) 는 더 이상 사용되지 않습니다. 기존 DB 의 `executionFailed` 키는 silently ignored
   * 되며, 아래 6 키로 마이그레이션하세요.
   *
   * CCH-ERR-* 6 키 (spec/5-system/15-chat-channel.md §4.1.1):
   *   - `executionFailedThirdParty4xx` — HTTP 4xx 오류 (placeholder: `{statusCode}`)
   *   - `executionFailedThirdParty5xx` — HTTP 5xx 오류 (placeholder: `{statusCode}`)
   *   - `executionFailedThirdParty`    — 기타 외부 서비스 오류
   *   - `executionFailedTimeout`       — 처리 시간 초과
   *   - `executionFailedRateLimit`     — Rate limit 초과
   *   - `executionFailedInternal`      — 내부 서비스 오류 (fallback)
   *
   * 기타 안내 키 (CCH-ERR-* 외):
   *   - `formOpenLabel`  — native modal `form_modal` 버튼 라벨 (§4.1)
   *   - `sessionExpired` — §7.5 rehydration 실패(`RESUME_*`) 시 graceful 세션 만료 안내 (§4.1.1)
   *
   * @deprecated `executionFailed` 단일 키 + `{{code}}`/`{{message}}` placeholder 는 제거됨.
   *   6 키 체계로 마이그레이션 필요. runtime 에서 deprecation 경고 로그 발생.
   * @see spec/5-system/15-chat-channel.md §4.1 / §4.1.1
   */
  /**
   * 채널별 안내 문구 override. 알려진 키(일부): `executionStarted`(`/start` 시작 안내)·
   * `executionRestarted`(`/start` 재시작 안내)·`executionCompleted`·
   * `executionCancelled`·`sessionExpired`·`groupChatRefusal`·`help`·`slashPrefix`·
   * `replyButtonLabel`·`replyModalTitle`·`replyModalLabel`·`formModalTitle`(§3.3 form modal 제목,
   * default `'양식'`)·`commandReceived`(Discord · Slack 슬래시 명령의 수신 응답)·`noActiveExecution`
   * (진행 중인 실행이 없는 대화의 `/cancel` 안내). 미설정 키는 provider default(§4.1.1) fallback.
   */
  languageHints?: Record<string, string>;
}

/** Inbound — 외부 채널 update 를 워크플로우 input 으로 변환한 결과. */
export interface ChannelUpdate {
  /** 어댑터별 conversation 식별자 (텔레그램: chat_id 문자열). */
  conversationKey: string;
  /** 사용자 식별자 (텔레그램: user_id 문자열). */
  channelUserKey: string;
  command: ChannelCommand;
  /** Provider 가 update id 등에서 도출. 텔레그램: update_id. */
  idempotencyKey: string;
  /** ISO8601. */
  receivedAt: string;
  /**
   * (옵션) Slack Interactivity payload 의 `response_url` — 비동기 UI 갱신용
   * (1시간 유효, 5회 한도). ackInteraction 이 replace_original POST 에 사용.
   * 다른 provider 는 미설정. SoT: spec/4-nodes/7-trigger/providers/slack.md §4.2.
   */
  responseUrl?: string;
  /**
   * (옵션) Slack `block_actions` payload 의 `message.blocks`(버튼이 달린 원본 메시지 블록). SOP 확인 카드 ·
   * 선택지 버튼을 누른 뒤 `ackInteraction` 이 카드 문구를 남기고 `actions` 블록만 바꿔 쓰는 데 쓴다.
   * Slack 의 `button_callback` 에서만 채운다.
   * SoT: [이벤트와 데이터 타입 「ChannelUpdate」](CLE-CHAT-ADAPTER-TYPES#channelupdate).
   */
  messageBlocks?: unknown[];
  /** (옵션) Slack `block_actions` 에서 누른 버튼의 글자. `messageBlocks` 와 같은 자리에 쓴다. */
  clickedLabel?: string;
}

export type ChannelCommand =
  | { kind: 'start' }
  | { kind: 'cancel' }
  | { kind: 'text_message'; text: string }
  | {
      kind: 'button_callback';
      callbackData: string;
      callbackQueryId: string;
      /**
       * (옵션) 버튼이 달린 원본 메시지의 external id — provider 가 ack 후 키보드를
       * 제거(중복 클릭 차단)할 때 사용. Telegram = `callback_query.message.message_id`.
       * 미지원/부재 provider 는 미설정 (기존 동작 보존).
       */
      messageId?: string;
    }
  | {
      kind: 'file_upload';
      fileId: string;
      mimeType: string;
      /** (옵션) caller(HooksService.enrichInbound)가 files.info 로 보강 — Slack. */
      filename?: string;
      urlPrivate?: string;
    }
  | { kind: 'contact_share'; phone: string }
  /**
   * §4.1 native modal 게이팅 — "양식 작성하기" 버튼 클릭. 어댑터가 이 시점에만 가용한
   * trigger_id (Slack) / interaction token (Discord) 을 `openContext` 에 담아 반환.
   * HooksService 가 conversation state 의 pendingFormModal 필드로 modal 을 연다.
   * SoT: spec/conventions/chat-channel-adapter.md §4.1.
   */
  | { kind: 'open_form_modal'; openContext: Record<string, string> }
  /**
   * §4.1 native modal 일괄 제출 — Slack view_submission / Discord MODAL_SUBMIT.
   * `fields` = { [fieldName]: rawValue } (parseUpdate 가 pure normalize).
   * SoT: spec/conventions/chat-channel-adapter.md §2.1 / §4.1.
   */
  | { kind: 'form_submission'; fields: Record<string, string> };

/** Outbound — 워크플로우 이벤트를 외부 채널 메시지로 변환한 결과. */
export interface ChannelMessage {
  conversationKey: string;
  body: ChannelMessageBody;
  /** 옵션 — provider 별 reply / threading. */
  replyToExternalId?: string;
}

export type ChannelMessageBody =
  | { kind: 'text'; text: string; chunked?: boolean }
  | { kind: 'buttons'; text: string; buttons: ChannelButton[] }
  | {
      kind: 'form_prompt';
      fieldName: string;
      label: string;
      hint?: KeyboardHint;
    }
  /**
   * §4.1 native modal 경로 — "양식 작성하기" 버튼 메시지. server push 시점엔 trigger_id/
   * interaction token 이 없어 modal 을 즉시 못 열기 때문에, 버튼으로 사용자 클릭을 유도한 뒤
   * 그 시점에 modal 을 연다. `formConfig` = EIA waiting_for_input.context.formConfig 원본
   * (어댑터가 modal view 합성 시 fields shape 으로 읽음).
   * SoT: spec/conventions/chat-channel-adapter.md §2.2 / §4.1.
   */
  | { kind: 'form_modal'; openLabel: string; formConfig: unknown }
  | { kind: 'image'; bytes: Buffer; caption?: string; fallbackText: string }
  | { kind: 'typing' };

export interface ChannelButton {
  /** EIA click_button 의 buttonId. */
  id: string;
  label: string;
  type: 'callback' | 'link';
  /** type=link 일 때만. */
  url?: string;
  /** 옵션 — primary/danger/none 시각. */
  style?: 'primary' | 'danger' | 'none';
}

export type KeyboardHint =
  | 'text'
  | 'number'
  | 'email'
  | 'phone'
  | 'date'
  | 'file_upload'
  | 'share_contact';

/**
 * §4.1 native modal 이 필요로 하는 form 필드 정의 (formConfig.fields[] 의 정규화 shape).
 * Form spec §1 config 의 부분집합 — modal view 합성 + modal 수용 타입 판정에 필요한 필드만.
 * SoT: spec/4-nodes/6-presentation/4-form.md §1 / spec/conventions/chat-channel-adapter.md §2.2.
 */
export interface FormModalField {
  name: string;
  label: string;
  type: string;
  required?: boolean;
  description?: string;
  /** select / radio 의 선택지. */
  options?: Array<{ label: string; value: string }>;
  /** §3.3 — text/textarea 길이 제약 (formConfig field.validation.minLength/maxLength). modal TEXT_INPUT 부여. */
  minLength?: number;
  maxLength?: number;
  /**
   * §6.2 — number 범위 제약 (formConfig field.validation.min/max). **서버측 검증 전용**.
   * chat-channel modal UI hint 에는 미사용 (Discord/Slack modal 은 number range 미지원).
   */
  min?: number;
  max?: number;
  /**
   * §6.2 — custom **regex pattern** (formConfig field.validation.pattern). **서버측 검증 전용**.
   * 정규식 문자열로, transform 노드의 날짜 포맷 `args.pattern` 과는 무관하다. modal UI hint 미사용.
   */
  pattern?: string;
  /**
   * §6.2 / §1 — `type: 'file'` 전용 제약. `extractFormFields` 가 file 필드에 한해
   * 공유 기본값(14종 MIME / 10MB / 50MB / 5)을 주입한다(비-file 필드는 미설정 유지 — Principle 1.1).
   * **서버측 검증 전용**(`validateFileField`). chat-channel modal 은 file 미수용이라 UI hint 미사용.
   */
  allowedMimeTypes?: string[];
  /** §1 — 단일 파일 최대 크기 (MB). */
  maxFileSize?: number;
  /** §1 — 필드 내 전체 파일 합계 최대 크기 (MB). */
  maxTotalSize?: number;
  /** §1 — 필드당 최대 파일 수. */
  maxFiles?: number;
}

/**
 * §4.1 native modal open 파라미터 — HooksService 가 `open_form_modal` command 처리 시
 * conversation state 의 pendingFormModal 필드 + parseUpdate 의 openContext 로 합성.
 */
export interface OpenFormModalParams {
  config: ChatChannelConfig;
  /** parseUpdate 가 추출한 provider 별 토큰 (Slack: { triggerId } / Discord: { interactionId, interactionToken }). */
  openContext: Record<string, string>;
  fields: FormModalField[];
  conversationKey: string;
  nodeId: string;
  /** §3.3 — form modal 제목 (formConfig.title). 미설정 시 어댑터가 languageHints/기본 문구로 fallback. */
  title?: string;
  /**
   * 'form' (기본) — pendingFormModal 의 fields 로 form modal.
   * 'reply' — §5.1(b) AI Multi Turn reply modal (단일 TEXT_INPUT, fields 무시).
   */
  modalKind?: 'form' | 'reply';
}

/**
 * §4.1 native modal open 결과 — provider 비대칭 흡수.
 * - Slack: `views.open` API 호출 후 `httpResponse` undefined (webhook 응답은 일반 ack).
 * - Discord: modal 을 webhook HTTP 응답 body (`{ type: 9, data }`) 로 열어야 하므로 본 필드로 반환
 *   → HooksController 가 res.json 으로 직접 전송.
 */
export interface OpenFormModalResult {
  httpResponse?: unknown;
}

/**
 * §4.1 native modal 제출 처리 결과 — provider 비대칭 HTTP 응답.
 * - Slack view_submission: 성공 시 빈 200, 검증 실패 시 `{ response_action: 'errors', errors }`.
 * - Discord MODAL_SUBMIT: ack (type 4/5) 또는 검증 실패 시 후속 안내.
 */
export interface FormSubmissionResult {
  /** provider 가 webhook 응답 body 로 돌려줄 JSON (Slack response_action / Discord ack). undefined 면 일반 ack. */
  httpResponse?: unknown;
}

/**
 * 프로바이더 요청에 `{ data }` 봉투 없이 200 으로 돌려줄 응답. `body` 가 없으면 빈 본문이다
 * (Slack Interactivity). `ChatChannelAdapter.defaultInteractionResponse` · `handshakeResponse` 가 돌려준다.
 */
export interface InboundInteractionResponse {
  body?: unknown;
}

/**
 * EiaEvent — NotificationDispatcher 의 in-process subscriber 가 받는 5종 union.
 * 실제 SoT 는 [spec/5-system/14-external-interaction-api.md §6] 의 payload shape — 본 타입은
 * 어댑터가 분기하기 위한 형식 union 만 정의. payload 내부는 unknown 으로 두고 어댑터가 spec
 * 본문을 참조해 narrowing.
 */
export type EiaEvent =
  | EiaWaitingForInputEvent
  | EiaAiMessageEvent
  | EiaCompletedEvent
  | EiaFailedEvent
  | EiaCancelledEvent;

/**
 * Routing context fields shared by ALL chat-channel events (EIA outbound 5종 +
 * chat-channel-internal). Dispatcher fan-out · per-trigger registry · seq
 * ordering · timestamp display 가 본 fields 에 의존.
 *
 * 본 base 는 EIA event 와 internal event 가 공유하는 routing layer 의 SoT.
 * EIA-specific identity 는 `EiaEventBase` (본 base 의 alias) 가 표현하고,
 * internal-specific identity 는 `ChatChannelInternalEventBase` (역시 alias) 가
 * 표현해 타입 경계 분리 — 두 도메인의 의미 차이를 명시 (W12 fix, 2026-05-25).
 */
export interface ChatChannelEventBase {
  executionId: string;
  triggerId: string;
  workflowId: string;
  seq: number;
  timestamp: string;
}

/**
 * EIA outbound notification event base (§6). EIA SDK 가 외부 webhook payload 로
 * 받는 5종 이벤트 공통 필드. `ChatChannelEventBase` 의 alias — routing context
 * 가 동일하지만 의미는 "외부 표면" 한정 (외부 SDK consume).
 */
export type EiaEventBase = ChatChannelEventBase;

/**
 * 채팅 채널이 받는 대기 표면 5값의 정본. 엔진 내부 값 그대로다
 * ([인터랙션 타입 레지스트리 「서버 안 소비자: 채팅 채널」](CLE-IX-TYPES#서버-안-소비자-채팅-채널)).
 * 타입은 이 배열에서 파생해서 값을 한 곳에서만 고친다. dispatcher 는 이 배열로 받을 표면을 가른다.
 */
export const CHAT_CHANNEL_WAITING_INTERACTION_TYPES = [
  'form',
  'buttons',
  'ai_conversation',
  'ai_form_render',
  'sop_confirmation',
] as const;

export type ChatChannelWaitingInteractionType =
  (typeof CHAT_CHANNEL_WAITING_INTERACTION_TYPES)[number];

export interface EiaWaitingForInputEvent extends EiaEventBase {
  type: 'execution.waiting_for_input';
  node: {
    id: string;
    type: string;
    /**
     * SoT: [인터랙션 타입 레지스트리 「대기 표면」](CLE-IX-TYPES#대기-표면).
     * 5종 — `ai_form_render` 는 ai-agent 의 render_form blocking 진입, `sop_confirmation` 은 SOP 에이전트
     * 노드의 확인 카드 대기다. 둘 다 `ai_conversation` 의 하위 상태다. 채팅 채널은 서버 안 소비자라 합치지
     * 않고 받는다([인터랙션 타입 레지스트리 「서버 안 소비자: 채팅 채널」](CLE-IX-TYPES#서버-안-소비자-채팅-채널)).
     * `ai_form_render` 는 `ai_conversation` 과 같은 경로로 그리고, `sop_confirmation` 은 확인 카드로 그린다
     * ([채팅 채널 어댑터 규약 「SOP 확인 카드와 선택지」](CLE-CHAT-ADAPTER#sop-확인-카드와-선택지)).
     */
    interactionType: ChatChannelWaitingInteractionType;
  };
  interaction: Record<string, unknown>;
  context: {
    formConfig?: unknown;
    buttonConfig?: unknown;
    conversationConfig?: unknown;
    conversationThread?: unknown;
  };
}

export interface EiaAiMessageEvent extends EiaEventBase {
  type: 'execution.ai_message';
  message: string;
  turnCount: number;
  messages?: unknown[];
  metadata?: unknown;
  // `llmCalls` (raw LLM debug payload) 는 fanout seam 에서 strip 되어 어댑터에
  // 도달하지 않으므로 본 입력 계약에서 제외한다 (WS §4.4 strip-only 결정).
  /**
   * AI Agent `render_*` 표현 도구 호출 turn 에서만 동봉.
   * SoT: [채팅 채널 어댑터 규약 「EiaEvent」](CLE-CHAT-ADAPTER-TYPES#eiaevent)
   *      / [AI 에이전트 노드 출력과 디버그 「표시물 페이로드 운반」](CLE-NODE-AGENT-OUTPUT#표시물-페이로드-운반)
   *      / [EIA 알림 웹훅 「execution.ai_message」](CLE-EIA-NOTIFY-EVENTS#executionai_message).
   *
   * 4종 display-only (`carousel`/`table`/`chart`/`template`) 만 본 필드로 채널 발화 대상.
   * `render_form` (`type === 'form'`) 은 이 필드의 대상이 아니다(채널 네이티브 모달은 따로 다룬다).
   */
  presentations?: PresentationPayload[];
}

export interface EiaCompletedEvent extends EiaEventBase {
  type: 'execution.completed';
  // `status` 는 필수다(CLE-EIA-NOTIFY-EVENTS 「종결 이벤트 필드 집합」). 아래 optional 필드와 달리
  // dispatcher(`toChatChannelEvent`)가 페이로드를 읽지 않고 이벤트 종류에서 값을 정해 싣는다.
  // 그래서 필수로 적어도 확인하지 않은 보장을 주장하지 않는다. failed · cancelled 도 같다.
  status: 'completed';
  // `finalNodeId`/`finalPort` 는 **설계된 적이 없는 필드**라 제거했다 — 미구현이 아니라
  // 엔진에 개념 자체가 없고(emit 0건) 소비처도 없었다. EIA §6 "삭제된 약속" 이 되살리지
  // 않기로 명시한다. 타입에만 남아 있으면 다음 사람이 "구현하면 되는 것" 으로 읽는다.
  // `result` 도 같은 이유로 지웠다. 실행 출력(`result.outputs`) 약속을 거둬서 이 이벤트에
  // 실을 `result` 가 없다(NERV Task CLE-T-34CP7Q,
  // [채팅 채널 어댑터 타입 「EiaEvent」](CLE-CHAT-ADAPTER-TYPES#eiaevent)).
  // EIA §6 — producer 는 **항상** 이 키를 싣고, 값을 모르면 `null` 이다.
  // **그런데 `?` 는 유지한다** — 이 타입은 producer 가 아니라 **consumer 계약**이고,
  // 배포 경계에서 재생되는 레거시 이벤트에는 키가 없다. 필수로 만들면 타입이 현실보다
  // 넓은 보장을 주장한다(실제로 29개 fixture 가 타입 오류를 냈다). 직전 PR 이
  // `error.nodeId` 에서 내린 것과 같은 판단이다 (`09_58_31` cross_spec W1 — 미채택).
  durationMs?: number | null;
}

export interface EiaFailedEvent extends EiaEventBase {
  type: 'execution.failed';
  status: 'failed';
  // EIA §6.4 — `code`·`nodeId` 는 **명시적 `null`** 이 올 수 있다(키 생략이 아니다).
  // `code: string` 이던 것을 #1169 의 계약에 맞춘다.
  error: {
    code: string | null;
    message: string;
    // **optional 을 유지한다.** 리뷰어는 `toTerminalErrorPayload` 가 항상 채우니 `?` 를
    // 빼라고 했는데(`22_55_51` maintainability W6), 이 타입은 **producer 가 아니라
    // consumer 쪽 계약**이다 — 배포 경계에서 재생되는 레거시 이벤트와 dispatcher 의
    // 문자열 흡수 경로는 `nodeId` 를 갖지 않는다. 필수로 만들면 타입이 현실보다 넓은
    // 보장을 주장하게 되고, 실제로 13개 fixture 가 타입 오류를 냈다.
    nodeId?: string | null;
    details?: unknown;
  };
  // EIA §6 — producer 는 **항상** 이 키를 싣고, 값을 모르면 `null` 이다.
  // **그런데 `?` 는 유지한다** — 이 타입은 producer 가 아니라 **consumer 계약**이고,
  // 배포 경계에서 재생되는 레거시 이벤트에는 키가 없다. 필수로 만들면 타입이 현실보다
  // 넓은 보장을 주장한다(실제로 29개 fixture 가 타입 오류를 냈다). 직전 PR 이
  // `error.nodeId` 에서 내린 것과 같은 판단이다 (`09_58_31` cross_spec W1 — 미채택).
  durationMs?: number | null;
}

export interface EiaCancelledEvent extends EiaEventBase {
  type: 'execution.cancelled';
  status: 'cancelled';
  // 발행 타입은 `cancelledBy` 를 필수로 싣는다(CLE-EIA-NOTIFY-EVENTS 「종결 이벤트 필드 집합」).
  // 그래도 여기서는 `?` 를 유지한다. dispatcher 가 타입 없는 WS 페이로드에서 `result ?? {}` 로
  // 이 이벤트를 만들고 값을 검증하지 않으므로, 필수로 두면 확인하지 않은 보장을 타입이 주장한다.
  // 위 `durationMs` 와 같은 판단이다. 이 필드를 읽는 렌더러는 없다.
  result: { cancelledBy?: 'user' | 'system' | 'timeout' };
  /**
   * §7.5 rehydration 실패로 인한 system cancel 의 사유 코드. `RESUME_*`
   * (CHECKPOINT_MISSING / FAILED / INCOMPATIBLE_STATE) 면 어댑터가 generic
   * "취소" 대신 graceful "세션 만료 — 새 대화 시작" 안내를 렌더한다. 사용자
   * cancel 등 일반 취소에는 부재.
   *
   * `message` 는 필수다(CLE-EIA-NOTIFY-EVENTS 「`execution.cancelled` 행동 계약」, NERV Task
   * `CLE-T-M42X2A`). 위 `result` · `durationMs` 는 dispatcher 가 검증하지 않아 `?` 를 남겼지만
   * 이 필드는 dispatcher(`toChatChannelEvent`)가 `code` · `message` 가 둘 다 문자열일 때만 싣는다.
   * 그래서 필수로 적어도 확인하지 않은 보장을 주장하지 않는다.
   */
  error?: { code: string; message: string };
  // EIA §6 — producer 는 **항상** 이 키를 싣고, 값을 모르면 `null` 이다.
  // **그런데 `?` 는 유지한다** — 이 타입은 producer 가 아니라 **consumer 계약**이고,
  // 배포 경계에서 재생되는 레거시 이벤트에는 키가 없다. 필수로 만들면 타입이 현실보다
  // 넓은 보장을 주장한다(실제로 29개 fixture 가 타입 오류를 냈다). 직전 PR 이
  // `error.nodeId` 에서 내린 것과 같은 판단이다 (`09_58_31` cross_spec W1 — 미채택).
  durationMs?: number | null;
}

/**
 * Chat-channel-internal in-process event — EIA outbound 5종 화이트리스트 (§6.1)
 * 외 추가로 chat-channel adapter 가 구독하는 이벤트. 외부 SDK 미노출.
 *
 * SoT:
 *   - [채팅 채널 어댑터 규약 「ChatChannelInternalEvent」](CLE-CHAT-ADAPTER-TYPES#chatchannelinternalevent)
 *   - [채팅 채널 「어댑터 라이프사이클」](CLE-CHAT-CORE#어댑터-라이프사이클)
 *   - [채팅 채널 어댑터 규약 「R-CCA-7」](CLE-CHAT-ADAPTER#r-cca-7-rendernode-시그니처를-union-으로-넓혀-내부-이벤트를-받는다)
 *
 * 구독 소스: R8 의 in-process fan-out 채널 (`WebsocketService.executionEvents$` Subject)
 * — chat-channel `Dispatcher` 가 presentation 노드 한정 sub-filter 로 attach.
 *
 * 현재 단일 variant — `execution.node.completed` (presentation 노드 4종 비-blocking).
 * 추가 variant 가 필요해지면 본 union 에 행 추가.
 */
export type ChatChannelInternalEvent = EiaNodeCompletedEvent;

/**
 * 비-blocking presentation 노드 (`carousel`/`table`/`chart`/`template`) 완료 시
 * chat-channel-internal listener 가 픽업하는 이벤트.
 *
 * `node.type` 은 4종 display-only presentation 한정 — form 제외, AI Agent / LLM /
 * code 등 비-presentation 노드는 sub-filter 가 제외. blocking 진입 케이스
 * (`output.status === 'waiting_for_input'`) 도 사전 제외 — 그 흐름은
 * `execution.waiting_for_input` (interactionType=buttons) 행이 처리.
 */
export interface EiaNodeCompletedEvent extends ChatChannelEventBase {
  type: 'execution.node.completed';
  node: {
    id: string;
    type: 'carousel' | 'table' | 'chart' | 'template';
    label?: string;
  };
  /** NodeHandlerOutput.output — 예: Template `{rendered, ...}`, Carousel `{items, ...}`. */
  output: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

/**
 * 자격 증명 거부를 선언하는 `Error.code` 값 — [spec/conventions/chat-channel-adapter.md §1.1.2] 의 계약.
 *
 * 값은 [spec/5-system/15-chat-channel.md §5.4] 의 API error code 와 **같은 문자열**이다 (호출자가 그대로
 * 응답 `code` 로 쓴다). 이름을 `CREDENTIAL_REJECTED_*` 로 둔 것은 분류 기준이 *"봇 토큰"* 이
 * 아니라 **자격 증명 거부**이기 때문이다 — discord 는 public key 불일치로도 이 코드를 낸다.
 */
export const CREDENTIAL_REJECTED_CODE = 'BOT_TOKEN_INVALID';

/** `CREDENTIAL_REJECTED_CODE` 가 부착된 `Error`. 서브클래스가 아니라 **프로퍼티**다. */
export type CredentialRejectedError = Error & {
  code: typeof CREDENTIAL_REJECTED_CODE;
};

/**
 * 자격 증명 거부 `Error` 생성 — provider 별 신호(Telegram `HTTP 401` · Slack `HTTP 200` +
 * `{ok:false,error:'invalid_auth'}` · Discord `verify_key` 불일치)를 **하나의 `code`** 로
 * 통일한다. 호출자는 `message` 를 파싱하지 않는다 ([spec/conventions/chat-channel-adapter.md §1.1.2]).
 *
 * **왜 `Error` 서브클래스가 아닌가**: spec 이 정한 계약이 `code` **프로퍼티**이고, 판별자를
 * 클래스로 두면 provider 3종이 공통 클래스를 import 해야 한다. 프로퍼티 + 이 팩토리는
 * 문자열 리터럴 3벌을 막으면서 결합을 늘리지 않는다.
 */
export function credentialRejectedError(
  message: string,
): CredentialRejectedError {
  // `as const` 없이는 fresh object literal 의 `code` 가 `string` 으로 widening 되어 선언 타입
  // (`'BOT_TOKEN_INVALID'` 리터럴)에 대입되지 않는다 — `build` 단계가 TS2322 로 잡는다.
  return Object.assign(new Error(message), {
    code: CREDENTIAL_REJECTED_CODE,
  } as const);
}

/**
 * `code` **정확 일치**로만 판별한다 — `code` 라는 프로퍼티 이름은 이 콜스택에서 네 뜻으로
 * 쓰이고, 그중 둘은 우리가 만들지 않은 값이다:
 *
 *   1. 본 계약의 `code` (우리 문자열)
 *   2. Discord 원본 응답의 `app.code` / `res.code` (**숫자**)
 *   3. EIA `event.error.code` (실행 실패 분류 — 별 네임스페이스)
 *   4. **Node/undici 시스템 에러의 `code`** — `ENOTFOUND` / `ECONNREFUSED` / `UND_ERR_*`.
 *      DNS 실패한 `Error` 도 `code` 를 갖는다.
 *
 * 그래서 `if (err.code)` 같은 truthiness 판별은 **네트워크 단절을 "토큰이 잘못됐다" 로
 * 보고**한다. 화이트리스트 정확 일치가 그 오분류를 구조적으로 막는다.
 */
export function isCredentialRejectedError(
  err: unknown,
): err is CredentialRejectedError {
  return (
    err instanceof Error &&
    (err as { code?: unknown }).code === CREDENTIAL_REJECTED_CODE
  );
}

export interface SetupResult {
  registeredAt: string;
  externalHookUrl?: string;
  identity?: Record<string, unknown>;
  /**
   * 어댑터가 setupChannel 동안 발급한 inbound-signing 자료의 일회성 plaintext (server-issued 한정).
   * caller 가 받아 secret store 에 저장 후 `inboundSigningRef` 를 config 에 기록.
   * null/undefined 이면 webhook 검증 자료 미발급 — Slack/Discord 처럼 provider-issued (사용자 입력)
   * 인 경우 본 필드는 항상 비어 있고, 사용자 입력 plaintext 가 직접 caller 의 secret store 로 들어간다.
   */
  issuedInboundSigning?: string;
  /** 어댑터가 setWebhook 결과로 갱신할 botIdentity 등 non-secret 필드. */
  configUpdates?: Partial<ChatChannelConfig>;
}

export interface SendResult {
  externalMsgId: string;
  sentAt: string;
}

/** Adapter interface — 모든 provider 어댑터 구현 의무. */
export interface ChatChannelAdapter {
  readonly provider: string;
  /**
   * provider 가 native form modal (Slack views.open / Discord MODAL) 을 지원하는지.
   * true 면 renderNode 의 form 분기가 modal-eligible form 에 대해 form_modal 메시지를 낸다.
   * false (Telegram) 는 항상 §4.2 다단계.
   * SoT: spec/conventions/chat-channel-adapter.md §1 / R-CCA-8.
   */
  readonly supportsNativeForm: boolean;
  setupChannel(
    config: ChatChannelConfig,
    callbackUrl: string,
  ): Promise<SetupResult>;
  teardownChannel(config: ChatChannelConfig): Promise<void>;
  parseUpdate(
    raw: unknown,
    config: ChatChannelConfig,
  ): Promise<ChannelUpdate | null>;
  /**
   * EIA outbound 이벤트 + chat-channel-internal 이벤트 → 외부 채널 메시지 변환.
   * 입력 union: `EiaEvent` (EIA §6 5종) | `ChatChannelInternalEvent` (chat-channel-internal).
   * 어댑터 구현체는 `event.type` discriminated union 분기로 처리.
   * SoT: [채팅 채널 어댑터 규약 「R-CCA-7」](CLE-CHAT-ADAPTER#r-cca-7-rendernode-시그니처를-union-으로-넓혀-내부-이벤트를-받는다).
   */
  renderNode(
    event: EiaEvent | ChatChannelInternalEvent,
    config: ChatChannelConfig,
  ): Promise<ChannelMessage[]>;
  sendMessage(
    message: ChannelMessage,
    config: ChatChannelConfig,
  ): Promise<SendResult>;
  ackInteraction(
    update: ChannelUpdate,
    config: ChatChannelConfig,
  ): Promise<void>;

  /**
   * control-plane 안내 텍스트(봇 자체 안내 — `HooksService` 가 `renderNode` 를 거치지 않고
   * `sendMessage` 로 직접 발송하는 문구)를 provider 표면에 맞게 escape 한다. `renderNode` 경로는
   * 렌더러가 내부적으로 escape 하지만, control-plane 직접 발송은 그 경로를 우회하므로 발송 직전
   * 이 메서드로 escape 한다 — provider 가 자기 escape 규칙을 소유해 default·operator override
   * 모두 세 provider 에서 올바르게 렌더된다 (telegram MarkdownV2 / slack mrkdwn `<>&` / discord 평문).
   * pure — 외부 호출 없음. SoT: spec/conventions/chat-channel-adapter.md §Adapter Interface.
   */
  escapeControlText(text: string): string;

  /**
   * (옵션) 봇 토큰 재발급의 24시간 유예가 끝난 *이전* 토큰을 외부 provider 측에서 revoke.
   * SoT: [spec/conventions/chat-channel-adapter.md §1] Adapter Interface 의 revokeBotToken?
   * 옵션 메서드. provider 가 revocation API 를 제공하면 구현 (Slack `auth.revoke`),
   * Telegram / Discord 처럼 없으면 미구현 (`undefined`). 호출자는 둘이고, 둘 다 본 메서드
   * 존재 여부를 type-guard 로 확인한 뒤 best-effort 로 부른다.
   * - 유예 종료 정리 작업(`TriggersService.cleanupRotatedChatChannelTokens`)이 v2 에 백업한
   *   직전 토큰을 폐기한다. 재발급 시점에는 그 토큰을 폐기하지 않는다. 유예 중에는 그 토큰으로
   *   처리 중인 요청이 남아 있다(NERV Task `CLE-T-D41BY6`).
   * - 재발급(`rotateBotToken`)이 유예 중 재교체로 v2 에서 덮인 토큰을 폐기한다. 재발급이 성공한
   *   뒤에만 부르고, 덮인 값이 비었거나 지금 토큰 · 새 토큰과 같으면 부르지 않는다
   *   (NERV Task `CLE-T-6ZTPZ8`).
   */
  revokeBotToken?(oldBotToken: string): Promise<void>;

  /**
   * (옵션) parseUpdate 가 pure 계약(§1.1)상 외부 API 를 못 부르므로, 그 직후
   * provider 별 비동기 보강을 수행한다. Slack 은 file_upload command 의
   * mimeType/filename/urlPrivate 를 files.info 1회 호출로 보강 (R-S-7).
   * 미구현 provider 는 update 를 그대로 반환(=호출 안 함). 입력 update 를
   * 변형하지 말고 보강된 새 객체를 반환한다.
   */
  enrichInbound?(
    update: ChannelUpdate,
    config: ChatChannelConfig,
  ): Promise<ChannelUpdate>;

  /**
   * (옵션) 서명 검증을 통과한 인바운드 요청이 프로바이더가 3초 안 `200` 응답을 요구하는 인터랙션이면
   * 그 기본 응답을 돌려준다. Discord 컴포넌트 클릭 · 모달 제출은 `{ type: 6 }`, 슬래시 명령은 본인에게만
   * 보이는 `{ type: 4 }`, Slack Interactivity 는 빈 본문, Slack 슬래시 명령은 본인에게만 보이는
   * `{ response_type: 'ephemeral', text }` 다. 핸드셰이크 · 일반 메시지처럼 `202` 로
   * 답할 요청이면 `undefined` 다. 처리 경로가 따로 정한 응답(모달 열기 · 폼 제출 결과)이 있으면 그
   * 응답이 우선한다. 트리거가 꺼져 있어도 부른다. pure — 외부 호출 없음.
   * `help` 를 뺀 DM 안 슬래시 명령(`cancel` · `start` 포함)의 응답 내용은 `languageHints.commandReceived` 로 찾아야
   * 한다. `HooksService.respondWithCommandNotice` 가 이 키 자리를 `noActiveExecution` · `executionStarted` ·
   * `executionRestarted` 안내로 바꿔 이 메서드를 다시 부르기 때문이다. 다른 키를 쓰면 실행 없는 `/cancel` 안내와
   * `/start` 시작 · 재시작 안내가 사라진다(NERV Task `CLE-T-A78V0M` · `CLE-T-0400J6`).
   * SoT: [채팅 채널 어댑터 규약](CLE-CHAT-ADAPTER), [채팅 채널 「인바운드 HTTP 응답 계약」](CLE-CHAT-CORE).
   */
  defaultInteractionResponse?(
    raw: unknown,
    config: ChatChannelConfig,
  ): InboundInteractionResponse | undefined;

  /**
   * (옵션) 프로바이더가 엔드포인트를 확인하려고 보내는 핸드셰이크 요청이면 그 응답을 돌려준다. Slack
   * url_verification 은 `{ challenge }`, Discord PING 은 `{ type: 1 }` 이다. 핸드셰이크가 아니면 `undefined`
   * 다. HooksService 가 서명 검증과 트리거 활성 검사 뒤, update 처리 전에 부른다. 응답이 있으면 update 를
   * 처리하지 않고 그 응답을 200 으로 보낸다. 핸드셰이크가 없는 프로바이더(Telegram)는 구현하지 않는다.
   * pure — 외부 호출 없음. SoT: [채팅 채널 어댑터 규약](CLE-CHAT-ADAPTER).
   */
  handshakeResponse?(
    raw: unknown,
    config: ChatChannelConfig,
  ): InboundInteractionResponse | undefined;

  /**
   * (옵션) 처리하지 않고 버린 인바운드 update 의 수신 확인. HooksService 가 중복 · 분당 한도 초과 ·
   * 실행 중 · 워크플로우 비활성처럼 `ackInteraction` 을 부르지 않고 끝내는 경로에서 부른다. Telegram 은
   * `callback_query` 면 `answerCallbackQuery` 만 보내고 인라인 키보드는 남긴다(잠시 뒤 다시 누를 수 있게).
   * HTTP 응답이 수신 확인인 프로바이더(Slack · Discord)는 구현하지 않는다. 실패는 호출자가 로그만 남기고
   * 응답을 막지 않는다. 파싱하지 못한 update 에도 부르므로 원본 본문을 받는다.
   */
  ackDroppedUpdate?(raw: unknown, config: ChatChannelConfig): Promise<void>;

  /**
   * (옵션, supportsNativeForm=true 어댑터 한정) §4.1 native modal open.
   * `open_form_modal` command 도착 시 HooksService 가 호출 — Slack 은 views.open API,
   * Discord 는 webhook HTTP 응답 body 로 modal 반환 (OpenFormModalResult.httpResponse).
   * SoT: spec/conventions/chat-channel-adapter.md §4.1.
   */
  openFormModal?(params: OpenFormModalParams): Promise<OpenFormModalResult>;

  /**
   * (옵션, supportsNativeForm=true 어댑터 한정) §4.1 native modal 제출의 provider HTTP 응답 합성.
   * EIA submit_form 호출은 HooksService 가 담당하고, 본 메서드는 provider 가 webhook 응답으로
   * 돌려줘야 하는 ack / 검증 실패 재표시 body 만 합성. validationError 가 있으면 재표시 body.
   * SoT: spec/conventions/chat-channel-adapter.md §4.1 step 5.
   */
  buildFormSubmissionResponse?(params: {
    config: ChatChannelConfig;
    validationError?: { field?: string; message: string };
  }): FormSubmissionResult;
}

/**
 * §4.1 native form modal 을 지원하는 어댑터 (Slack / Discord) 의 narrowed 인터페이스.
 * base `ChatChannelAdapter` 에서 옵션(`?`)인 `openFormModal` / `buildFormSubmissionResponse`
 * 를 필수로 좁히고, `supportsNativeForm` 을 `true` literal 로 고정. 호출 측은
 * `isNativeFormAdapter` type guard 로 narrowing 한 뒤 `?.` / `&&` 없이 직접 호출.
 * SoT: spec/conventions/chat-channel-adapter.md §4.1.
 */
export interface NativeFormAdapter extends ChatChannelAdapter {
  readonly supportsNativeForm: true;
  openFormModal(params: OpenFormModalParams): Promise<OpenFormModalResult>;
  buildFormSubmissionResponse(params: {
    config: ChatChannelConfig;
    validationError?: { field?: string; message: string };
  }): FormSubmissionResult;
}

/**
 * 런타임 type guard — 어댑터가 native form modal 경로를 지원하는지 (`supportsNativeForm===true`
 * + 두 옵션 메서드 모두 구현) 확인. true 면 `NativeFormAdapter` 로 narrowing.
 */
export function isNativeFormAdapter(
  adapter: ChatChannelAdapter,
): adapter is NativeFormAdapter {
  return (
    adapter.supportsNativeForm === true &&
    typeof adapter.openFormModal === 'function' &&
    typeof adapter.buildFormSubmissionResponse === 'function'
  );
}

/** Redis ChannelConversation 레코드 — CLE-CHAT-DATA 「채널 대화 상태」(CLE-CHAT-DATA-STORE). */
export interface ChannelConversationState {
  /** 활성 execution. terminal 후 null. */
  executionId: string | null;
  /** Conversation thread id. v1 은 항상 'default'. */
  threadId: string;
  /** 채널 사용자 식별자 (텔레그램: user_id). */
  channelUserKey: string;
  /** ISO8601 — conversation 시작 시각. */
  startedAt: string;
  /** ISO8601 — 마지막 update 도착 시각. */
  lastUpdateAt: string;
  /**
   * Form 다단계 시퀀스 상태 (Phase 4 에서 사용 — Phase 1 에서는 미정의 유지).
   * `currentFieldIdx` 와 `partialFormData` 는 server-side validation 실패 시 복원에 사용.
   */
  formState?: {
    nodeId: string;
    currentFieldIdx: number;
    partialFormData: Record<string, unknown>;
  };
  /**
   * §4.1 native modal 진행 상태 — dispatcher 가 form_modal 메시지를 낼 때 저장.
   * 사용자가 "양식 작성하기" 버튼 클릭 (open_form_modal) 시 modal view 합성에, modal 제출
   * (form_submission) 시 submit_form 의 nodeId 에 사용. multi_step 경로는 본 필드 미사용 (formState 사용).
   * SoT: spec/conventions/chat-channel-adapter.md §4.1.
   */
  pendingFormModal?: {
    nodeId: string;
    fields: FormModalField[];
    /** §3.3 — formConfig.title (modal 제목). 미설정 시 어댑터 fallback. */
    title?: string;
  };
}
