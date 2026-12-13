import {
  ChannelButton,
  ChannelMessage,
  ChatChannelConfig,
  ChatChannelInternalEvent,
  EiaEvent,
} from '../../types';
import { Logger } from '@nestjs/common';
import type { PresentationPayload } from '../../../../shared/conversation-thread/conversation-thread.types';
import { classifyExecutionFailure } from '../../shared/execution-failure-classifier';
import { joinFencedChunks, splitKeepingCodeFences } from '../code-fence-chunk';
import {
  resolveLanguageHint,
  resolveSessionExpiredMessage,
  applyPlaceholders,
  readLanguageHintOverride,
} from '../../shared/language-hint-defaults';
import { renderSopPrompts } from '../../shared/sop-card';

const logger = new Logger('ChatChannelTelegram');

const TELEGRAM_MESSAGE_LIMIT = 4096;
/** inline keyboard 버튼 `callback_data` 한도(UTF-8 바이트). */
const TELEGRAM_CALLBACK_DATA_LIMIT_BYTES = 64;
/**
 * 이어짐 접미사. MarkdownV2 본문에 붙으므로 괄호를 escape 한다. escape 하지 않으면 Telegram 이
 * `400 can't parse entities` 로 조각을 거절한다(NERV Task `CLE-T-V4GYE4`). 보이는 글은 Slack ·
 * Discord 의 `\n_(continued…)_` 와 같다.
 */
const CONTINUED_SUFFIX = '\n_\\(continued…\\)_';

/**
 * Telegram MarkdownV2 escape rule per Bot API docs.
 * Escape: `_ * [ ] ( ) ~ ` > # + - = | { } . !`
 */
const MD_V2_ESCAPE_REGEX = /([_*[\]()~`>#+\-=|{}.!])/g;

export function escapeMarkdownV2(text: string): string {
  return text.replace(MD_V2_ESCAPE_REGEX, '\\$1');
}

/**
 * EiaEvent → ChannelMessage[] 변환 (pure, side-effect free).
 *
 * Spec [providers/telegram §5] / [conventions chat-channel-adapter §3]:
 *   - ai_message → typing + text (chunked if >4096, §5.1 typing indicator 선행)
 *   - completed → text (languageHints.executionCompleted)
 *   - failed → text (사용자 안전 안내)
 *   - cancelled → text (languageHints.executionCancelled 또는 default)
 *   - waiting_for_input(ai_conversation) → text (conversationConfig.message)
 *   - waiting_for_input(buttons) → buttons (Phase 3 에서 구현)
 *   - waiting_for_input(form) → form_prompt (Phase 4 에서 구현)
 *
 * v1 (Phase 2 / PR-A) = text 만. 그 외 분기는 Phase 3/4/5 에서 fill in.
 */
export function renderTelegramMessages(
  event: EiaEvent | ChatChannelInternalEvent,
  config: ChatChannelConfig,
): ChannelMessage[] {
  switch (event.type) {
    case 'execution.ai_message':
      return renderAiMessage(event, config);
    case 'execution.completed':
      return renderText(
        readLanguageHintOverride(config.languageHints, 'executionCompleted') ??
          '워크플로우가 완료되었습니다.',
      );
    case 'execution.failed':
      return renderText(renderFailureMessage(event, config));
    case 'execution.cancelled': {
      // §7.5 / 방안 D — rehydration 실패(`RESUME_*`)로 인한 system cancel 은
      // generic "취소" 대신 graceful "세션 만료 — 새 대화 시작" 안내를 보낸다.
      if (event.error?.code?.startsWith('RESUME_')) {
        return renderText(
          resolveSessionExpiredMessage(
            config.languageHints,
            config.languageLocale,
          ),
        );
      }
      return renderText(
        readLanguageHintOverride(config.languageHints, 'executionCancelled') ??
          '워크플로우가 취소되었습니다.',
      );
    }
    case 'execution.waiting_for_input':
      return renderWaitingForInput(event, config);
    case 'execution.node.completed':
      return renderNodeCompleted(event, config);
    default:
      // discriminated union 새 variant 누락 시 silent skip.
      // Discord/Slack renderer 와 동일 패턴 (W10 — 일관성 fix).
      return [];
  }
}

/**
 * CCH-MP-01 보강 (2026-05-25): AI Multi Turn 의 `execution.ai_message` 가 응답
 * 텍스트 다음에 `presentations?: PresentationPayload[]` (AI Agent `render_*` 도구
 * 호출 turn) 를 sequential 발송한다. `Promise.all` 금지 — provider rate limit +
 * 표시 순서 보장. `form` (interactive) 은 별 plan `chat-channel-form-native-modal`
 * 추적 — 본 룰 처리 대상 아님.
 *
 * SoT: spec/conventions/chat-channel-adapter.md §3 매핑 표 `execution.ai_message` 행.
 */
function renderAiMessage(
  event: Extract<EiaEvent, { type: 'execution.ai_message' }>,
  config: ChatChannelConfig,
): ChannelMessage[] {
  // §5.1 — AI 응답 발화 직전 sendChatAction(typing) 1회 (UX). dispatcher 가 순서대로 발송하며
  // typing 은 5초 자동 만료라 후속 text 발송에 영향 없음. 본문이 비어있으면(빈/공백) typing·text 모두 생략
  // (빈 text 는 Telegram sendMessage 가 거부).
  const hasTextContent =
    typeof event.message === 'string' && event.message.trim().length > 0;
  const out: ChannelMessage[] = hasTextContent
    ? [
        // conversationKey 는 dispatcher 가 보정 (renderText 와 동일 컨벤션).
        { conversationKey: '', body: { kind: 'typing' } },
        ...renderText(event.message),
      ]
    : [];
  const presentations = event.presentations;
  if (Array.isArray(presentations) && presentations.length > 0) {
    for (const p of presentations) {
      out.push(...renderPresentationPayload(p, config));
    }
  }
  return out;
}

/**
 * CCH-MP-06 (2026-05-25): 비-blocking presentation 노드 (`template` body,
 * `carousel`/`table`/`chart` 의 buttons 없음 케이스) 의 `execution.node.completed`
 * → 채널 메시지로 변환. v1 fallback 정책은 CCH-MP-04 (텔레그램 §5.4) 와 동일.
 *
 * SoT: spec/5-system/15-chat-channel.md §3.3 CCH-MP-06,
 *      spec/conventions/chat-channel-adapter.md §3 매핑 표 + §R-CCA-7.
 */
function renderNodeCompleted(
  event: Extract<
    ChatChannelInternalEvent,
    { type: 'execution.node.completed' }
  >,
  config: ChatChannelConfig,
): ChannelMessage[] {
  return renderPresentationByType(event.node.type, event.output, config);
}

/**
 * AI Agent `render_*` 도구가 emit 한 PresentationPayload 1건을 channel 메시지로
 * 변환. payload shape 은 [spec/4-nodes/3-ai/1-ai-agent.md §7.10] 의
 * `PresentationPayload` — `{type, toolCallId, renderedAt, payload, truncation?}`.
 *
 * `type === 'form'` 은 별 plan `chat-channel-form-native-modal` v2 가 native
 * modal/Mini App 으로 격상 — v1 에서는 텔레그램에 native form UI 없으므로 임시
 * fallback 텍스트 (fields 목록 + 답변 안내) 를 발화. 사용자 보고 2026-05-25
 * 회귀 ④ 해소.
 *
 * v1 fallback 정책 재사용 (CCH-MP-04 §5.4): `nodeOutput` shape 으로 변환해
 * 기존 `renderCarouselFallback` / `renderTableFallback` / `renderChartFallback`
 * 사용.
 */
function renderPresentationPayload(
  presentation: PresentationPayload,
  config: ChatChannelConfig,
): ChannelMessage[] {
  if (presentation.type === 'form') {
    return renderFormFallback(presentation.payload);
  }
  return renderPresentationByType(
    presentation.type,
    // PresentationPayload 의 `payload` 는 zod-validated 본문 (`items`/`rows`/`rendered` 등).
    // §5.4 fallback 함수들은 `nodeOutput.payload` shape 을 요구하므로 그대로 wrap.
    { payload: presentation.payload },
    config,
  );
}

/**
 * 회귀 ⑤ (사용자 보고 2026-05-25) — handler structured return shape 처리.
 *
 * Template / Carousel / Chart / Table 핸들러는 `{config: {...}, output: {rendered/items/...}}`
 * 형태로 반환. NodeExecution.outputData 에 그대로 저장 → NODE_COMPLETED emit 의
 * `output` 필드 = 이 객체. chat-channel renderer 는 nodeOutput 의 여러 위치
 * 에서 본문/항목 추출해야 회귀 ⑤ ("(카드가 없습니다.)") 회피.
 *
 * shape 우선순위:
 * 1. `nodeOutput.payload.<field>` — AI Agent `render_*` presentations[i] wrapping (CCH-MP-01 보강)
 * 2. `nodeOutput.output.<field>` — graph 노드 handler structured return shape (CCH-MP-06)
 * 3. `nodeOutput.config.<field>` — Carousel static mode 처럼 config 안에만 보존되는 경우
 * 4. `nodeOutput.<field>` — flat shape (legacy)
 */
function extractRendered(nodeOutput: Record<string, unknown>): string | null {
  const candidates: unknown[] = [
    nodeOutput.rendered,
    (nodeOutput.payload as { rendered?: unknown } | undefined)?.rendered,
    (nodeOutput.output as { rendered?: unknown } | undefined)?.rendered,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.length > 0) return c;
  }
  return null;
}

/**
 * Carousel / Table / Chart 의 nodeOutput 을 fallback 함수가 기대하는
 * `{ payload: {...} }` shape 으로 정규화. structured handler return (`output.{items|rows|series}`)
 * 와 Carousel static mode (`config.items`) 도 처리.
 */
function normalizePresentationNodeOutput(
  type: 'carousel' | 'table' | 'chart',
  nodeOutput: Record<string, unknown>,
): { title?: string; payload?: unknown } {
  const title =
    typeof nodeOutput.title === 'string' ? nodeOutput.title : undefined;
  // 우선순위: payload → output → config → flat top-level
  const payloadFromPayload = nodeOutput.payload;
  const payloadFromOutput = nodeOutput.output;
  const payloadFromConfig = nodeOutput.config;

  // 시각형 노드별 핵심 필드: carousel=items, table=rows/columns, chart=series/labels
  const hasArrayKey = (v: unknown, keys: readonly string[]): boolean => {
    if (!v || typeof v !== 'object') return false;
    const obj = v as Record<string, unknown>;
    return keys.some((k) => Array.isArray(obj[k]));
  };
  const keys =
    type === 'carousel' ? ['items'] : type === 'table' ? ['rows'] : ['series'];

  const picked = [
    payloadFromPayload,
    payloadFromOutput,
    payloadFromConfig,
  ].find((cand) => hasArrayKey(cand, keys));

  return {
    ...(title !== undefined ? { title } : {}),
    payload: picked ?? payloadFromPayload ?? payloadFromOutput ?? nodeOutput,
  };
}

/**
 * presentation 4종 (`template`/`carousel`/`table`/`chart`) 별 분기 — §5.4 v1
 * fallback 함수 재사용. 세 진입점 공유:
 * 1. `execution.node.completed` (CCH-MP-06) — handler structured `{config, output}` shape
 * 2. `execution.ai_message.presentations[]` (CCH-MP-01 보강) — `{payload: {...}}` wrapped
 * 3. (graph) `waiting_for_input.buttonConfig.nodeOutput` — structured 또는 flat shape
 *
 * 회귀 ⑤ fix (사용자 보고 2026-05-25): `extractRendered` / `normalizePresentationNodeOutput`
 * 가 여러 shape (payload/output/config/flat) 에서 본문/항목 추출 — 잘못된 빈
 * fallback ("(카드가 없습니다.)") 회귀 차단.
 */
function renderPresentationByType(
  type: 'carousel' | 'table' | 'chart' | 'template',
  nodeOutput: Record<string, unknown>,
  config: ChatChannelConfig,
): ChannelMessage[] {
  if (type === 'template') {
    const rendered = extractRendered(nodeOutput);
    if (rendered === null) return [];
    return renderText(rendered);
  }
  const normalized = normalizePresentationNodeOutput(type, nodeOutput);
  switch (type) {
    case 'carousel':
      return renderCarouselFallback(normalized, config);
    case 'table':
      return renderTableFallback(normalized, config);
    case 'chart':
      return renderChartFallback(normalized, config);
  }
}

/**
 * 회귀 ④ (사용자 보고 2026-05-25): AI Agent `render_form` 호출 결과 텔레그램
 * 발화 누락 fix. 별 plan `chat-channel-form-native-modal` v2 가 native modal /
 * Mini App 으로 격상하기 전까지 v1 임시 텍스트 fallback — fields 목록 + 답변
 * 안내. 텔레그램에서 form 의 존재 자체를 사용자가 인지할 수 있게 한다.
 *
 * SoT: spec/conventions/chat-channel-adapter.md §3 매핑 표 (2026-05-25 갱신).
 */
function renderFormFallback(
  payload: Record<string, unknown>,
): ChannelMessage[] {
  const fields = Array.isArray(payload?.fields)
    ? (payload.fields as Array<{
        name?: unknown;
        label?: unknown;
        type?: unknown;
        required?: unknown;
      }>)
    : [];
  if (fields.length === 0) return [];
  const lines: string[] = ['📝 입력이 필요해요:'];
  for (const f of fields) {
    const label = typeof f.label === 'string' ? f.label : '';
    const name = typeof f.name === 'string' ? f.name : '';
    const fieldType = typeof f.type === 'string' ? f.type : 'text';
    const required = f.required === true ? ' *' : '';
    const display = label || name;
    if (!display) continue;
    lines.push(`• ${display}${required} (${fieldType})`);
  }
  lines.push('');
  lines.push('답변을 메시지로 보내주세요.');
  return renderText(lines.join('\n'));
}

/**
 * Spec [providers/telegram §5.6] / CCH-ERR-01~03 — Execution Failed.
 *
 * classifier 가 (key, placeholders) 결정 → resolveLanguageHint 로 3-level lookup →
 * applyPlaceholders 로 {statusCode} 치환. MarkdownV2 escape 는 renderText 에서 자동 적용.
 *
 * 민감정보 (error.message, nodeId, executionId, details.url 등) 는 본 함수에서 절대
 * 사용하지 않는다 (CCH-ERR-03 — 입력은 classifier 의 결과만).
 */
function renderFailureMessage(
  event: Extract<EiaEvent, { type: 'execution.failed' }>,
  config: ChatChannelConfig,
): string {
  const { key, placeholders } = classifyExecutionFailure(event);
  const template = resolveLanguageHint(
    key,
    config.languageHints,
    config.languageLocale,
  );
  return applyPlaceholders(template, placeholders);
}

function renderText(rawText: string): ChannelMessage[] {
  return chunkEscaped(escapeMarkdownV2(rawText));
}

/** escape 한 본문을 4096자 한도로 나눠 text 메시지로 만든다. */
function chunkEscaped(escaped: string): ChannelMessage[] {
  const chunks = splitByLimit(escaped, TELEGRAM_MESSAGE_LIMIT);
  return chunks.map((text, idx) => ({
    conversationKey: '', // dispatcher 가 보정
    body: {
      kind: 'text' as const,
      text,
      chunked: chunks.length > 1,
    },
    ...(idx === chunks.length - 1 ? {} : { _continuation: true }),
  }));
}

function renderWaitingForInput(
  event: Extract<EiaEvent, { type: 'execution.waiting_for_input' }>,
  config: ChatChannelConfig,
): ChannelMessage[] {
  switch (event.node.interactionType) {
    // chat channel 안에서 ai_conversation / ai_form_render 의 waiting 은 silent.
    // 이유: ai-agent multi-turn 의 매 turn 마다 (a) `ai_message` event 가 응답 본문을
    // emit 하고 (b) 직후 `waiting_for_input(ai_conversation).conversationConfig.message`
    // 가 같은 본문을 echo (frontend reconcile 용) → chat channel 에 둘 다 발송하면
    // 사용자에게 동일 메시지 2회 도착. messaging app UX 에서 텍스트 입력 자체가
    // default prompt 이므로 awaitingInput 안내도 발송 안 함.
    // SoT: spec/conventions/chat-channel-adapter.md §3 (2026-05-25 갱신).
    // SOP 확인 카드 · 선택지가 실려 있으면 그것만 보낸다(CLE-CHAT-ADAPTER 「SOP 확인 카드와 선택지」).
    case 'sop_confirmation':
    case 'ai_conversation':
      return renderSopPrompts(
        event.node.interactionType,
        event.context.conversationConfig,
        config,
        {
          escape: escapeMarkdownV2,
          chunk: chunkEscaped,
          callbackLimit: {
            max: TELEGRAM_CALLBACK_DATA_LIMIT_BYTES,
            unit: 'utf8_bytes',
          },
        },
      );
    case 'ai_form_render':
      return [];
    case 'buttons':
      return renderButtons(event, config);
    case 'form':
      return renderFormPrompt(event, config);
  }
}

/**
 * Spec [providers/telegram §5.2] / CCH-MP-02 — Button Presentation.
 *
 * `buttonConfig.buttons[]` → `body.kind='buttons'`. dispatcher 가 sendMessage 호출.
 * nodeOutput 이 시각형 (carousel/chart/table) 이면 image 가 먼저 (Phase 5/PR-D 에서 추가).
 */
function renderButtons(
  event: Extract<EiaEvent, { type: 'execution.waiting_for_input' }>,
  config: ChatChannelConfig,
): ChannelMessage[] {
  const buttonConfig = event.context.buttonConfig as
    | {
        buttons?: Array<{
          id?: string;
          label?: string;
          type?: 'callback' | 'link';
          url?: string;
          style?: 'primary' | 'danger' | 'none';
        }>;
        prompt?: string;
        nodeOutput?: { nodeType?: string; rendered?: unknown; title?: string };
      }
    | undefined;
  const rawButtons = Array.isArray(buttonConfig?.buttons)
    ? buttonConfig.buttons
    : [];
  const buttons: ChannelButton[] = rawButtons
    .filter(
      (
        b,
      ): b is {
        id: string;
        label: string;
        type?: 'callback' | 'link';
        url?: string;
        style?: 'primary' | 'danger' | 'none';
      } => typeof b?.id === 'string' && typeof b?.label === 'string',
    )
    .map((b) => ({
      id: b.id,
      label: b.label,
      type: b.type ?? 'callback',
      url: b.url,
      style: b.style,
    }));
  const promptText =
    (typeof buttonConfig?.prompt === 'string' && buttonConfig.prompt.length > 0
      ? buttonConfig.prompt
      : null) ??
    readLanguageHintOverride(config.languageHints, 'buttonPrompt') ??
    '선택해 주세요.';
  const out: ChannelMessage[] = [];

  // 시각형 노드 출력이 있으면 시각 ChannelMessage 시퀀스를 먼저 발송 (텔레그램 §5.4 / CCH-MP-04 v1).
  // [CLE-CHAT-ADAPTER-RENDER R-CCA-12] visualNode enum 분기:
  //   - 'text'     → 시각형 미발송 (carousel imageUrl 도 무시. legacy 'text_only' 는 DTO 단에서 normalize)
  //   - 'photo'    → v1 단계는 SSR 인프라 미도입 → fallback to text + warning 로그 (chat_channel_health 변경 없음)
  //   - 'auto'/미설정 → 노드별 휴리스틱 (chart/table → text, carousel → 카드별 imageUrl 분기)
  const nodeOutput = buttonConfig?.nodeOutput;
  const visualKind = nodeOutput?.nodeType;
  // legacy 'text_only' 가 DB 에 남아있는 경우 read-time normalize (DTO normalize 와 중복 안전망).
  // 타입은 스펙의 세 값이지만 저장값은 옛 값일 수 있어 string 으로 넓혀 읽는다.
  const rawVisualNode: string | undefined = config.uiMapping?.visualNode;
  const visualNode: 'text' | 'photo' | 'auto' =
    rawVisualNode === 'text_only'
      ? 'text'
      : rawVisualNode === 'photo' || rawVisualNode === 'text'
        ? rawVisualNode
        : 'auto';
  if (visualNode === 'photo') {
    // v1 fallback — SSR PNG 인프라 도입 시 별 plan `chat-channel-visual-ssr-png` 의 SSR adapter 로 위임.
    logger.warn(
      `uiMapping.visualNode='photo' is not supported in v1 — falling back to text (nodeType=${visualKind ?? 'none'})`,
    );
  }
  if (visualNode !== 'text' && typeof visualKind === 'string') {
    if (visualKind === 'chart') {
      out.push(...renderChartFallback(nodeOutput, config));
    } else if (visualKind === 'table') {
      out.push(...renderTableFallback(nodeOutput, config));
    } else if (visualKind === 'carousel') {
      out.push(...renderCarouselFallback(nodeOutput, config));
    } else if (
      visualKind === 'template' &&
      typeof (nodeOutput as { rendered?: unknown }).rendered === 'string'
    ) {
      // template plain text fallback — HTML 은 noop (SSR PNG v2 영역).
      out.push(...renderText((nodeOutput as { rendered: string }).rendered));
    } else if (typeof nodeOutput?.title === 'string' && nodeOutput.title) {
      // 미인식 visualKind — title 만 안내.
      out.push(...renderText(nodeOutput.title));
    }
  }

  out.push({
    conversationKey: '',
    body: {
      kind: 'buttons',
      text: escapeMarkdownV2(promptText),
      buttons,
    },
  });
  return out;
}

/**
 * Spec [providers/telegram §5.3] / CCH-MP-03 — Form 다단계 시퀀스.
 *
 * waiting_for_input(form) 도착 시 첫 prompt 만 발행. 후속 필드는 사용자 응답 도착 시 HooksService
 * → dispatcher 가 next field prompt 를 직접 발송 (state 는 ChannelConversation.formState).
 *
 * v1 PR-C: currentFieldIdx 가 event.interaction.currentFieldIdx 로 들어오면 그 위치, 아니면 0.
 */
function renderFormPrompt(
  event: Extract<EiaEvent, { type: 'execution.waiting_for_input' }>,
  config: ChatChannelConfig,
): ChannelMessage[] {
  const formConfig = event.context.formConfig as
    | {
        fields?: Array<{
          name?: string;
          label?: string;
          description?: string;
          type?: string;
          required?: boolean;
        }>;
      }
    | undefined;
  const fields = Array.isArray(formConfig?.fields) ? formConfig.fields : [];
  if (fields.length === 0) {
    return renderText(
      readLanguageHintOverride(
        config.languageHints,
        'unsupportedInteraction',
      ) ?? '폼이 비어 있습니다.',
    );
  }
  const currentIdx =
    typeof (event.interaction as { currentFieldIdx?: unknown })
      .currentFieldIdx === 'number'
      ? ((event.interaction as { currentFieldIdx: number }).currentFieldIdx ??
        0)
      : 0;
  const field = fields[Math.min(currentIdx, fields.length - 1)];
  if (!field?.name || !field?.label) {
    return renderText(
      readLanguageHintOverride(
        config.languageHints,
        'unsupportedInteraction',
      ) ?? '폼 필드가 잘못되었습니다.',
    );
  }
  const required = field.required === true;
  const labelLine = `${field.label}${required ? ' *' : ''}`;
  const descLine = field.description ? `\n${field.description}` : '';
  return [
    {
      conversationKey: '',
      body: {
        kind: 'form_prompt',
        fieldName: field.name,
        label: `${labelLine}${descLine}`,
        hint: keyboardHintForFieldType(field.type),
      },
    },
  ];
}

function keyboardHintForFieldType(
  fieldType: string | undefined,
):
  | 'text'
  | 'number'
  | 'email'
  | 'phone'
  | 'date'
  | 'file_upload'
  | 'share_contact'
  | undefined {
  switch (fieldType) {
    case 'number':
      return 'number';
    case 'email':
      return 'email';
    case 'phone':
      return 'share_contact';
    case 'date':
      return 'date';
    case 'file':
      return 'file_upload';
    case 'text':
    case 'textarea':
    case 'select':
    case 'radio':
    case 'checkbox':
      return 'text';
    default:
      return undefined;
  }
}

/**
 * Telegram 4096자 한계 분할.
 *
 * 단순 size-based — 마지막 chunk 전까지는 CONTINUED_SUFFIX (`\n_\\(continued…\\)_`) 가
 * 본문에 포함. 단어 경계 splitting 은 v1 best-effort — 너무 긴 단일 단어는 그대로 자른다.
 * 조각 경계가 렌더러가 감싼 코드 블록(```) 안이면 닫고 다시 여는 표식도 4096자 안에 넣는다
 * (NERV Task `CLE-T-RYXCFX`). LLM 본문의 ``` 는 escape 되어 표식으로 보지 않는다.
 */
function splitByLimit(text: string, limit: number): string[] {
  if (text.length <= limit) return [text];
  const chunks = splitKeepingCodeFences(text, {
    lastLimit: limit,
    midLimit: limit - CONTINUED_SUFFIX.length,
    pickEnd: pickTelegramCut,
  });
  return joinFencedChunks(chunks, CONTINUED_SUFFIX);
}

/**
 * `cursor` 에서 `maxLength` 글자 뒤 자리부터 뒤로 80자 안의 공백 · 줄바꿈 앞에서 자른다. 없으면 그
 * 자리에서 자른다.
 *
 * Telegram MarkdownV2 escape 가 적용된 텍스트 가정 — `\\.` 같은 escape sequence 의 중간을
 * 자르지 않도록 cut 위치를 한 글자 앞으로 이동.
 */
function pickTelegramCut(
  text: string,
  cursor: number,
  maxLength: number,
): number {
  const naive = cursor + maxLength;
  let cut = naive;
  // 단어 경계 탐색 (뒤로 최대 80자).
  for (let i = naive; i > naive - 80 && i > cursor; i -= 1) {
    const ch = text.charAt(i);
    if (ch === ' ' || ch === '\n') {
      cut = i;
      break;
    }
  }
  // escape sequence 중간 회피 — 자를 자리 바로 앞의 연속 백슬래시가 홀수 개면 마지막 `\` 가 자를 자리의
  // 글자를 escape 하므로 한 글자 앞에서 자른다. 짝수 개면 `\\`(escape 한 백슬래시) 짝이 끝난 자리라 그대로
  // 둔다. 당기면 그 짝을 쪼갠다(NERV Task `CLE-T-ZEWR8V`).
  let backslashes = 0;
  while (
    cut - 1 - backslashes >= cursor &&
    text.charAt(cut - 1 - backslashes) === '\\'
  ) {
    backslashes += 1;
  }
  if (backslashes % 2 === 1) cut -= 1;
  if (cut <= cursor) cut = naive; // fallback — 전혀 자를 곳이 없으면 그냥 자른다.
  return cut;
}

// ----------------------------------------------------------------------------
// Visual fallback renderers (CCH-MP-04 v1 — MarkdownV2 텍스트/monospace 표현)
// ----------------------------------------------------------------------------

const TABLE_ROW_CAP = 20;
const TABLE_CELL_MAX_WIDTH = 16;
const CAROUSEL_CARD_CAP = 10;
const CHART_BAR_WIDTH = 24;

/**
 * MarkdownV2 monospace code block 으로 감싼다. 블록 안에서는 `\` 와 `` ` `` 만 escape 한다(Bot API
 * MarkdownV2 「pre · code 안의 `` ` `` 와 `\` 는 `\` 로 escape」). 백슬래시를 먼저 바꿔야 백틱 앞에 붙인
 * `\` 가 다시 escape 되지 않는다. 열 너비는 escape 전 원문 길이로 맞춘다. Telegram 은 escape 문자를
 * 보여 주지 않는다. escape 한 본문에는 ``` 가 이어 나오지 않으므로 분할이 블록 경계로 잡지 않는다
 * (NERV Task `CLE-T-ZEWR8V`).
 */
function wrapMonospace(text: string): string {
  const escaped = text.replace(/\\/g, '\\\\').replace(/`/g, '\\`');
  return '```\n' + escaped + '\n```';
}

/** 텍스트를 cell width 에 맞춰 padEnd (다국어 문자도 대략 정렬 — surrogate 무시). */
function padCell(value: string, width: number): string {
  if (value.length >= width) return value;
  return value + ' '.repeat(width - value.length);
}

/** 너무 긴 cell 값 truncate. */
function truncateCell(value: string, maxWidth: number): string {
  if (value.length <= maxWidth) return value;
  return value.slice(0, maxWidth - 1) + '…';
}

/**
 * Chart fallback — `nodeOutput.payload.{title, series, labels}` 에서 단일 series 의
 * monospace mini bar chart 생성. 다중 series 는 first series 만 사용 (안내 footer).
 *
 * payload shape (chart node 가 emit 하는 형식, [Spec Chart](../../6-presentation/3-chart.md)):
 *   { title?: string, labels?: string[], series?: Array<{ name?: string, data?: number[] }> }
 */
function renderChartFallback(
  nodeOutput: { title?: string; payload?: unknown } | undefined,
  _config: ChatChannelConfig,
): ChannelMessage[] {
  const payload = (nodeOutput?.payload ?? {}) as {
    title?: string;
    labels?: unknown;
    series?: unknown;
  };
  const title = (
    typeof nodeOutput?.title === 'string' && nodeOutput.title
      ? nodeOutput.title
      : typeof payload.title === 'string' && payload.title
        ? payload.title
        : '차트'
  ).trim();
  const labels: string[] = Array.isArray(payload.labels)
    ? payload.labels.map((l) => String(l ?? ''))
    : [];
  const seriesArr: Array<{ name?: unknown; data?: unknown }> = Array.isArray(
    payload.series,
  )
    ? (payload.series as Array<{ name?: unknown; data?: unknown }>)
    : [];
  const firstSeries = seriesArr[0];
  const data: number[] = Array.isArray(firstSeries?.data)
    ? firstSeries.data
        .map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN))
        .filter((v): v is number => !Number.isNaN(v))
    : [];

  if (data.length === 0) {
    // 데이터 없음 — title 만 안내.
    return renderText(`📊 ${title}`);
  }

  const max = data.reduce((m, v) => (v > m ? v : m), 0);
  const labelWidth = Math.min(
    labels.reduce((w, l) => Math.max(w, l.length), 0) || 6,
    12,
  );
  const valueWidth = data.reduce((w, v) => {
    const s = formatChartValue(v);
    return s.length > w ? s.length : w;
  }, 0);

  const lines: string[] = [];
  for (let i = 0; i < data.length; i += 1) {
    const label = padCell(
      truncateCell(labels[i] ?? `#${i + 1}`, labelWidth),
      labelWidth,
    );
    const value = data[i];
    const barLen =
      max > 0 ? Math.max(1, Math.round((value / max) * CHART_BAR_WIDTH)) : 0;
    const bar = '█'.repeat(barLen);
    const valueStr = padCell(formatChartValue(value), valueWidth);
    lines.push(`${label} ${bar} ${valueStr}`);
  }

  const firstName =
    typeof firstSeries?.name === 'string' && firstSeries.name
      ? firstSeries.name
      : 'series 1';
  const seriesNote =
    seriesArr.length > 1
      ? `\n(전체 ${seriesArr.length}개 시리즈 중 "${firstName}" 만 표시)`
      : '';

  // 코드 블록이 섞여 renderText 를 쓸 수 없으므로 블록 밖의 제목과 안내만 escape 하고 직접 나눈다.
  // escape 를 빼먹으면 괄호 · 마침표 · 하이픈이 든 제목을 Telegram 이 거절한다(NERV Task `CLE-T-YC85SD`).
  const body = `📊 ${escapeMarkdownV2(title)}\n\n${wrapMonospace(lines.join('\n'))}${escapeMarkdownV2(seriesNote)}`;
  return chunkRichText(body);
}

function formatChartValue(v: number): string {
  if (Number.isInteger(v)) return String(v);
  return v.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * Table fallback — `nodeOutput.payload.{rows, columns}` 에서 monospace MarkdownV2 표 생성.
 * row cap 20, cell max width 16, column width 자동 정렬, header separator 추가.
 *
 * payload shape (table node 가 emit, [Spec Table](../../6-presentation/2-table.md)):
 *   { rows: Array<Record<string, unknown>>, columns: Array<{ key: string, label?: string }>,
 *     rowsTruncated?: boolean, rowsTotalCount?: number, title?: string }
 */
function renderTableFallback(
  nodeOutput: { title?: string; payload?: unknown } | undefined,
  _config: ChatChannelConfig,
): ChannelMessage[] {
  const payload = (nodeOutput?.payload ?? {}) as {
    title?: string;
    rows?: unknown;
    columns?: unknown;
    rowsTruncated?: unknown;
    rowsTotalCount?: unknown;
  };
  const title = (
    typeof nodeOutput?.title === 'string' && nodeOutput.title
      ? nodeOutput.title
      : typeof payload.title === 'string' && payload.title
        ? payload.title
        : '표'
  ).trim();
  const rawRows: Array<Record<string, unknown>> = Array.isArray(payload.rows)
    ? (payload.rows as Array<Record<string, unknown>>)
    : [];
  const rawColumns: Array<{ key?: unknown; label?: unknown }> = Array.isArray(
    payload.columns,
  )
    ? (payload.columns as Array<{ key?: unknown; label?: unknown }>)
    : [];
  const columns = rawColumns
    .filter(
      (c): c is { key: string; label?: unknown } =>
        typeof c?.key === 'string' && c.key.length > 0,
    )
    .map((c) => ({
      key: c.key,
      label: typeof c.label === 'string' && c.label ? c.label : c.key,
    }));

  if (columns.length === 0) {
    return renderText(`📋 ${title}\n(열 정보가 없습니다.)`);
  }

  const cappedRows = rawRows.slice(0, TABLE_ROW_CAP);
  const remaining = rawRows.length - cappedRows.length;
  const truncatedFlag =
    payload.rowsTruncated === true ||
    (typeof payload.rowsTotalCount === 'number' &&
      payload.rowsTotalCount > rawRows.length);
  const totalCount =
    typeof payload.rowsTotalCount === 'number'
      ? payload.rowsTotalCount
      : rawRows.length;

  // column 별 width 계산 — max(label, cell 값들) cap to TABLE_CELL_MAX_WIDTH.
  const widths: number[] = columns.map((col) => {
    let w = truncateCell(col.label, TABLE_CELL_MAX_WIDTH).length;
    for (const row of cappedRows) {
      const cell = formatTableCell(row[col.key]);
      const truncated = truncateCell(cell, TABLE_CELL_MAX_WIDTH);
      if (truncated.length > w) w = truncated.length;
    }
    return w;
  });

  const headerLine = columns
    .map((col, i) =>
      padCell(truncateCell(col.label, TABLE_CELL_MAX_WIDTH), widths[i]),
    )
    .join(' │ ');
  const separator = widths.map((w) => '─'.repeat(w)).join('─┼─');
  const dataLines = cappedRows.map((row) =>
    columns
      .map((col, i) => {
        const cell = formatTableCell(row[col.key]);
        return padCell(truncateCell(cell, TABLE_CELL_MAX_WIDTH), widths[i]);
      })
      .join(' │ '),
  );

  const footer =
    remaining > 0
      ? `\n(외 ${remaining}행 — 전체 ${totalCount}행)`
      : truncatedFlag
        ? `\n(상위 ${cappedRows.length}행 표시 — 전체 ${totalCount}행)`
        : '';

  // 차트와 같다. 코드 블록 밖의 제목과 꼬리 문구만 escape 한다(NERV Task `CLE-T-YC85SD`).
  const body = `📋 ${escapeMarkdownV2(title)}\n\n${wrapMonospace([headerLine, separator, ...dataLines].join('\n'))}${escapeMarkdownV2(footer)}`;
  return chunkRichText(body);
}

function formatTableCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '[object]';
  }
}

/**
 * Carousel fallback — `nodeOutput.payload.items[]` 의 카드들을 sequential ChannelMessage 로.
 * 각 카드: imageUrl 있으면 image, 없으면 text. global buttons 는 마지막 카드 후 별 메시지.
 * 카드 cap 10장 — 초과 시 마지막에 "외 N장" 안내.
 *
 * payload shape (carousel node 가 emit, [Spec Carousel](../../6-presentation/1-carousel.md)):
 *   { items: Array<{ title?: string, description?: string, imageUrl?: string, buttons?: ChannelButton[] }>,
 *     title?: string }
 *
 * 텔레그램 sendPhoto 는 image bytes (Buffer) 만 받으므로 imageUrl 은 v1 에서 fetch 하지 않고
 * 텍스트로 URL 표시. v2 에서 fetch + Buffer 변환 추가 가능.
 */
function renderCarouselFallback(
  nodeOutput: { title?: string; payload?: unknown } | undefined,
  _config: ChatChannelConfig,
): ChannelMessage[] {
  const payload = (nodeOutput?.payload ?? {}) as {
    title?: string;
    items?: unknown;
  };
  const title = (
    typeof nodeOutput?.title === 'string' && nodeOutput.title
      ? nodeOutput.title
      : typeof payload.title === 'string' && payload.title
        ? payload.title
        : ''
  ).trim();
  const items: Array<{
    title?: unknown;
    description?: unknown;
    imageUrl?: unknown;
    buttons?: unknown;
  }> = Array.isArray(payload.items)
    ? (payload.items as Array<{
        title?: unknown;
        description?: unknown;
        imageUrl?: unknown;
        buttons?: unknown;
      }>)
    : [];

  const out: ChannelMessage[] = [];

  if (title) {
    out.push(...renderText(`🎴 ${title}`));
  }

  if (items.length === 0) {
    out.push(...renderText('(카드가 없습니다.)'));
    return out;
  }

  const capped = items.slice(0, CAROUSEL_CARD_CAP);
  const remaining = items.length - capped.length;

  for (let i = 0; i < capped.length; i += 1) {
    const item = capped[i];
    const cardTitle =
      typeof item.title === 'string' && item.title
        ? item.title
        : `카드 ${i + 1}`;
    const cardDesc =
      typeof item.description === 'string' && item.description
        ? item.description
        : '';
    const cardImage =
      typeof item.imageUrl === 'string' && item.imageUrl ? item.imageUrl : '';

    const bodyText = [
      `*${escapeMarkdownV2(cardTitle)}*`,
      cardDesc ? escapeMarkdownV2(cardDesc) : '',
      cardImage ? `🖼 ${escapeMarkdownV2(cardImage)}` : '',
    ]
      .filter((s) => s.length > 0)
      .join('\n');

    out.push({
      conversationKey: '',
      body: { kind: 'text' as const, text: bodyText },
    });
  }

  if (remaining > 0) {
    out.push(...renderText(`(외 ${remaining}장 — 전체 ${items.length}장)`));
  }
  return out;
}

/**
 * monospace code block 등 이미 MarkdownV2 형식이 부분적으로 들어간 텍스트의 chunking.
 * `renderText` 와 달리 escape 미적용 (호출자가 책임). chunked 플래그 동일.
 */
function chunkRichText(text: string): ChannelMessage[] {
  const chunks = splitByLimit(text, TELEGRAM_MESSAGE_LIMIT);
  return chunks.map((t) => ({
    conversationKey: '',
    body: {
      kind: 'text' as const,
      text: t,
      chunked: chunks.length > 1,
    },
  }));
}
