import type {
  ChannelButton,
  ChannelMessage,
  ChatChannelConfig,
  ChatChannelInternalEvent,
  EiaEvent,
} from '../../types';
import type { PresentationPayload } from '../../../../shared/conversation-thread/conversation-thread.types';
import { classifyExecutionFailure } from '../../shared/execution-failure-classifier';
import {
  resolveLanguageHint,
  applyPlaceholders,
  resolveFormOpenLabel,
  readLanguageHintOverride,
} from '../../shared/language-hint-defaults';
import { decideFormMode, extractFormFields } from '../../shared/form-mode';
import { findChunkEnd } from '../text-chunk-boundary';
import { renderSopPrompts } from '../../shared/sop-card';
import { joinFencedChunks, splitKeepingCodeFences } from '../code-fence-chunk';

/**
 * Slack mrkdwn / Block Kit renderer (pure, side-effect free).
 *
 * Spec [providers/slack §5] / [conventions chat-channel-adapter §3]:
 *   - 5.1 ai_message → text (mrkdwn, 3500자 분할)
 *   - 5.2 waiting_for_input(buttons) → buttons
 *   - 5.3 waiting_for_input(form) → form_prompt (다단계 — 첫 필드만)
 *   - 5.4 waiting_for_input + visual node → text fallback (v1)
 *   - 5.5 typing → no-op (Slack Web API 미지원, R-S-5)
 *   - completed / failed / cancelled → text (languageHints 또는 default)
 *
 * Slack mrkdwn escape: `<`, `>`, `&` 만 (Slack 권장 — `&` → `&amp;` 등).
 * Template 본문과 `execution.ai_message` 본문은 이 escape 를 거쳐 보낸다. `{{ }}` 로 들어온 사용자 입력의
 * `<!channel>` · `<!here>` · `<@U…>` 가 알림을 울리지 않게 하려는 것이다(REQ-SLACK-018, NERV Task
 * `CLE-T-FQTQ7K`). 작성자가 넣은 멘션 · `<url|라벨>` 링크도 글자로 보이는 대가를 받아들였다.
 * ChannelMessage.conversationKey 는 dispatcher 가 보정하므로 본 renderer 는 빈 string 으로 채움
 * (Telegram renderer 와 동일 패턴).
 */

const SLACK_TEXT_LIMIT = 3500;
/**
 * SOP 확인 카드 문구의 조각 한도. 버튼을 다는 메시지는 문구를 `section` 블록에 싣고 그 블록의 글자 한도가
 * 3000자라 카드 문구만 3000자로 나눈다([Slack 어댑터 — 발송 「SOP 확인 카드와 선택지」](CLE-CHAT-SLACK-OUTBOUND#sop-확인-카드와-선택지)).
 */
const SLACK_SOP_CARD_TEXT_LIMIT = 3000;
/** Slack 버튼 글자(`plain_text`) 한도. */
const SLACK_BUTTON_LABEL_LIMIT = 75;
/** Slack 버튼 `value` 한도. */
const SLACK_BUTTON_VALUE_LIMIT = 2000;
const CONTINUED_SUFFIX = '\n_(continued…)_';

/** Slack mrkdwn escape — <, >, & 만 escape. */
export function escapeSlackMrkdwn(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function renderSlackEvent(
  event: EiaEvent | ChatChannelInternalEvent,
  config: ChatChannelConfig,
): ChannelMessage[] {
  switch (event.type) {
    case 'execution.ai_message':
      return renderAiMessage(event, config);
    case 'execution.completed':
      return [
        textMessage(
          readLanguageHintOverride(
            config.languageHints,
            'executionCompleted',
          ) ?? '워크플로우가 완료되었습니다.',
        ),
      ];
    case 'execution.failed':
      return [textMessage(renderFailedMessage(event, config))];
    case 'execution.cancelled':
      return [
        textMessage(
          readLanguageHintOverride(
            config.languageHints,
            'executionCancelled',
          ) ?? '워크플로우가 취소되었습니다.',
        ),
      ];
    case 'execution.waiting_for_input':
      return renderWaitingForInput(event, config);
    case 'execution.node.completed':
      return renderNodeCompleted(event, config);
    default:
      return [];
  }
}

/**
 * CCH-MP-01 보강 (2026-05-25): AI Multi Turn 의 `execution.ai_message` 가 응답
 * 텍스트 다음에 `presentations?: PresentationPayload[]` (AI Agent `render_*` 도구
 * 호출 turn) 를 sequential 발송한다. `Promise.all` 금지 — provider rate limit +
 * 표시 순서 보장.
 *
 * SoT: spec/conventions/chat-channel-adapter.md §3 매핑 표 `execution.ai_message`
 *      행. CLE-CHAT-CORE-RENDER R-CC-16 · CLE-CHAT-ADAPTER-RENDER R-CCA-13
 *      (chat-channel-form-template-render-fix).
 */
function renderAiMessage(
  event: Extract<EiaEvent, { type: 'execution.ai_message' }>,
  config: ChatChannelConfig,
): ChannelMessage[] {
  const out: ChannelMessage[] = [
    ...chunkText(escapeSlackMrkdwn(event.message)),
  ];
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
 * → Slack 메시지로 변환. v1 fallback 정책은 CCH-MP-04 (Slack §5.4) 와 동일.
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
 * 두 진입 경로:
 *   1. `execution.node.completed` (CCH-MP-06) — handler structured `{config, output}` shape
 *   2. `execution.ai_message.presentations[]` (CCH-MP-01 보강) — `{payload: {...}}` wrapped
 *
 * `type === 'form'` 은 별 plan `chat-channel-form-native-modal` v2 가 native
 * modal 로 격상하기 전까지 v1 임시 skip — Slack 도 텔레그램과 달리 v1 fallback
 * text 도입 안 함 (별도 결정).
 *
 * v1 fallback 정책 재사용 (CCH-MP-04 §5.4): `nodeOutput` shape 으로 변환해
 * 기존 `renderVisualFallback` (mrkdwn 텍스트) 사용.
 */
function renderPresentationPayload(
  presentation: PresentationPayload,
  config: ChatChannelConfig,
): ChannelMessage[] {
  // 회귀 ④ fix (사용자 보고 2026-05-25): render_form 도 v1 임시 fallback 발화.
  // SoT: spec/conventions/chat-channel-adapter.md §3.
  if (presentation.type === 'form') {
    return renderFormFallback(presentation.payload);
  }
  return renderPresentationByType(
    presentation.type,
    { payload: presentation.payload },
    config,
  );
}

/**
 * 회귀 ⑤ (사용자 보고 2026-05-25): handler structured return shape 처리.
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

function extractVisualPayload(
  type: 'carousel' | 'table' | 'chart',
  nodeOutput: Record<string, unknown>,
): unknown {
  const keys =
    type === 'carousel' ? ['items'] : type === 'table' ? ['rows'] : ['series'];
  const hasArrayKey = (v: unknown): boolean => {
    if (!v || typeof v !== 'object') return false;
    const obj = v as Record<string, unknown>;
    return keys.some((k) => Array.isArray(obj[k]));
  };
  const candidates: unknown[] = [
    nodeOutput.payload,
    nodeOutput.output,
    nodeOutput.config,
    nodeOutput,
  ];
  return candidates.find(hasArrayKey) ?? nodeOutput.payload ?? nodeOutput;
}

/**
 * presentation 4종 (`template`/`carousel`/`table`/`chart`) 별 분기 — Slack v1
 * fallback (mrkdwn 텍스트) 함수 재사용. 세 진입점 공유 (renderNodeCompleted /
 * renderPresentationPayload). handler structured return shape (회귀 ⑤, PR #329)
 * 보강은 위 `extractRendered`/`extractVisualPayload` 가 처리.
 *
 * SoT: spec/conventions/chat-channel-adapter.md §3 매핑 표 + §R-CCA-7.
 */
function renderPresentationByType(
  type: 'carousel' | 'table' | 'chart' | 'template',
  nodeOutput: Record<string, unknown>,
  _config: ChatChannelConfig,
): ChannelMessage[] {
  if (type === 'template') {
    const rendered = extractRendered(nodeOutput);
    if (rendered === null) return [];
    // 멘션 무력화(NERV Task `CLE-T-FQTQ7K`). 위 헤더 주석 참조.
    return chunkText(escapeSlackMrkdwn(rendered));
  }
  const payload = extractVisualPayload(type, nodeOutput);
  const text = renderVisualFallback(type, payload);
  if (!text) return [];
  return chunkText(text);
}

/**
 * 회귀 ④ (사용자 보고 2026-05-25): AI Agent `render_form` v1 임시 fallback.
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
  return chunkText(lines.join('\n'));
}

function renderWaitingForInput(
  event: Extract<EiaEvent, { type: 'execution.waiting_for_input' }>,
  config: ChatChannelConfig,
): ChannelMessage[] {
  const interactionType = event.node?.interactionType;
  // ai_conversation / ai_form_render 대기는 응답 본문을 다시 보내지 않는다(R-CCA-6). 직전 ai_message 가
  // 본문을 보냈고 conversationConfig.message 는 화면 동기화용 사본이다. SOP 확인 카드 · 선택지가 실려
  // 있으면 그것만 보낸다(CLE-CHAT-ADAPTER 「SOP 확인 카드와 선택지」).
  if (
    interactionType === 'sop_confirmation' ||
    interactionType === 'ai_conversation'
  ) {
    return renderSopPrompts(
      interactionType,
      event.context?.conversationConfig,
      config,
      {
        escape: escapeSlackMrkdwn,
        chunk: (text) => chunkText(text, SLACK_SOP_CARD_TEXT_LIMIT),
        callbackLimit: { max: SLACK_BUTTON_VALUE_LIMIT, unit: 'chars' },
        buttonLabelLimit: SLACK_BUTTON_LABEL_LIMIT,
      },
    );
  }
  if (interactionType === 'ai_form_render') {
    return [];
  }
  if (interactionType === 'buttons') {
    return renderButtons(event, config);
  }
  if (interactionType === 'form') {
    // §4.1 native modal 게이팅 — Slack 은 file 외 전 필드 modal 수용 (providers/slack §5.3).
    const fields = extractFormFields(event.context?.formConfig);
    const mode = decideFormMode({
      formMode: config.uiMapping?.formMode,
      supportsNativeForm: true,
      fields,
      isFieldModalCompatible: (f) => f.type !== 'file',
    });
    if (mode === 'native_modal') {
      return [
        {
          conversationKey: '',
          body: {
            kind: 'form_modal',
            openLabel: resolveFormOpenLabel(
              config.languageHints,
              config.languageLocale,
            ),
            formConfig: event.context?.formConfig,
          },
        },
      ];
    }
    return renderFormFirstField(event);
  }
  return [];
}

function renderButtons(
  event: Extract<EiaEvent, { type: 'execution.waiting_for_input' }>,
  config: ChatChannelConfig,
): ChannelMessage[] {
  const buttonConfig = event.context?.buttonConfig as
    | {
        prompt?: string;
        buttons?: Array<{
          id?: string;
          label?: string;
          style?: 'primary' | 'danger' | 'none';
          type?: 'callback' | 'link';
          url?: string;
        }>;
        nodeOutput?: { nodeType?: string; payload?: unknown };
      }
    | undefined;
  if (!buttonConfig?.buttons || buttonConfig.buttons.length === 0) return [];

  const messages: ChannelMessage[] = [];
  // 시각형 nodeOutput → v1 = mrkdwn text fallback (Spec §5.4).
  const visualType = buttonConfig.nodeOutput?.nodeType;
  if (
    visualType === 'chart' ||
    visualType === 'table' ||
    visualType === 'carousel'
  ) {
    const visualText = renderVisualFallback(
      visualType,
      buttonConfig.nodeOutput?.payload,
    );
    if (visualText.length > 0) messages.push(textMessage(visualText));
  }

  const buttons: ChannelButton[] = buttonConfig.buttons
    .filter((b) => typeof b.id === 'string' && typeof b.label === 'string')
    .map((b) => ({
      id: b.id!,
      label: b.label!,
      type: b.type ?? 'callback',
      url: b.url,
      style: b.style ?? 'none',
    }));
  messages.push({
    conversationKey: '',
    body: {
      kind: 'buttons',
      text: buttonConfig.prompt ?? '선택해 주세요',
      buttons,
    },
  });
  void config;
  return messages;
}

function renderFormFirstField(
  event: Extract<EiaEvent, { type: 'execution.waiting_for_input' }>,
): ChannelMessage[] {
  const formConfig = event.context?.formConfig as
    | {
        fields?: Array<{
          name?: string;
          label?: string;
          type?: string;
          required?: boolean;
          description?: string;
        }>;
      }
    | undefined;
  const first = formConfig?.fields?.[0];
  if (!first?.name || !first.label) return [];
  return [
    {
      conversationKey: '',
      body: {
        kind: 'form_prompt',
        fieldName: first.name,
        label: `${first.label}${first.required ? ' *' : ''}${
          first.description ? `\n${first.description}` : ''
        }`,
        hint: mapFieldTypeToHint(first.type),
      },
    },
  ];
}

function mapFieldTypeToHint(
  type: string | undefined,
):
  | 'text'
  | 'number'
  | 'email'
  | 'phone'
  | 'date'
  | 'file_upload'
  | 'share_contact'
  | undefined {
  switch (type) {
    case 'number':
      return 'number';
    case 'email':
      return 'email';
    case 'date':
      return 'date';
    case 'file':
      return 'file_upload';
    case 'text':
    case 'textarea':
      return 'text';
    default:
      return undefined;
  }
}

function renderVisualFallback(nodeType: string, payload: unknown): string {
  if (nodeType === 'chart') {
    const p = payload as
      { title?: string; series?: number[]; labels?: string[] } | undefined;
    if (!p) return '';
    const title =
      typeof p.title === 'string' ? `*${escapeSlackMrkdwn(p.title)}*\n` : '';
    const lines: string[] = [];
    const labels = Array.isArray(p.labels) ? p.labels : [];
    const series = Array.isArray(p.series) ? p.series : [];
    const max = Math.max(0, ...series.filter((n) => typeof n === 'number'));
    series.slice(0, 20).forEach((v, i) => {
      const label = labels[i] ?? `#${i + 1}`;
      const barWidth = max > 0 ? Math.round((Number(v) / max) * 24) : 0;
      lines.push(
        `${String(label).slice(0, 10).padEnd(10)} | ${'█'.repeat(barWidth)} ${v}`,
      );
    });
    return `${title}\`\`\`\n${lines.join('\n')}\n\`\`\``;
  }
  if (nodeType === 'table') {
    const p = payload as
      { rows?: Array<Record<string, unknown>>; columns?: string[] } | undefined;
    if (!p?.rows || !p.columns) return '';
    const cols = p.columns.slice(0, 6);
    const header = cols.join(' | ');
    const rows = p.rows
      .slice(0, 20)
      .map((r) => cols.map((c) => stringifyCell(r[c]).slice(0, 16)).join(' | '))
      .join('\n');
    return `\`\`\`\n${header}\n${'-'.repeat(header.length)}\n${rows}\n\`\`\``;
  }
  if (nodeType === 'carousel') {
    const p = payload as
      { items?: Array<{ title?: string; description?: string }> } | undefined;
    if (!p?.items) return '';
    return p.items
      .slice(0, 10)
      .map(
        (it, i) =>
          `*${i + 1}. ${escapeSlackMrkdwn(it.title ?? '')}*\n${
            it.description ? escapeSlackMrkdwn(it.description) : ''
          }`,
      )
      .join('\n\n');
  }
  return '';
}

/**
 * Spec [providers/slack §5.6] / CCH-ERR-01~03 — Execution Failed.
 *
 * Breaking change (2026-05-25): 이전 구현은 `{{code}}` / `{{message}}` placeholder 로
 * `error.code` / `error.message` 원문을 사용자에게 노출했다 — CCH-ERR-03 위반 (내부
 * 인프라 정보 / 노드 핸들러 stack 누설 위험). 본 함수는 분류 helper 결과의 generic
 * i18n 문구만 사용 + `{statusCode}` placeholder 1종만 허용.
 *
 * Slack mrkdwn 무사용 — plain text 만 (blocks 미부여, thread_ts 미부여).
 */
function renderFailedMessage(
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

/**
 * `limit`(기본 3500자, SOP 카드 문구는 3000자)을 넘는 본문을 나눈다. 마지막이 아닌 조각 끝에는
 * `CONTINUED_SUFFIX` 를 붙이고 접미사는 한도 밖이다(메시지는 4000자 안). 조각 경계가 열린 코드 블록 안이면 닫고 다시 여는 표식을
 * 3500자 안에 넣는다(NERV Task `CLE-T-RYXCFX`).
 */
function chunkText(
  text: string,
  limit: number = SLACK_TEXT_LIMIT,
): ChannelMessage[] {
  if (text.length <= limit) return [textMessage(text)];
  const chunks = splitKeepingCodeFences(text, {
    lastLimit: limit,
    midLimit: limit,
    pickEnd: chunkEnd,
  });
  return joinFencedChunks(chunks, CONTINUED_SUFFIX).map((text) => ({
    conversationKey: '',
    body: {
      kind: 'text',
      text,
      chunked: true,
    } as const,
  }));
}

/** escape 엔티티. 조각 경계가 이 가운데를 지나면 엔티티 앞에서 자른다. */
const SLACK_ENTITY = /^&(?:amp|lt|gt);/;
/** 가장 긴 escape 엔티티 `&amp;` 의 길이. */
const SLACK_ENTITY_MAX_LENGTH = '&amp;'.length;
/**
 * 경계를 넘을 수 있는 `&` 를 찾는 구간 길이. 엔티티가 경계를 넘으려면 `&` 가 경계 앞
 * `SLACK_ENTITY_MAX_LENGTH - 1` 글자 안에 있어야 한다.
 */
const SLACK_ENTITY_LOOKBACK = SLACK_ENTITY_MAX_LENGTH - 1;

/**
 * `start` 에서 시작하는 조각의 끝 위치. `maxLength` 글자 안의 줄바꿈 · 공백 경계를 {@link findChunkEnd} 로 고른다
 * (NERV Task `CLE-T-ZEWGJP`). 경계가 없어 고정 길이로 자른 자리가 escape 결과(`&amp;` `&lt;` `&gt;`)의
 * 가운데를 지나면 그 엔티티 앞으로 당긴다. 잘린 엔티티는 Slack 에서 `&l` · `t;` 같은 글자로 보인다.
 * 엔티티 안에는 공백이 없어서 줄바꿈 · 공백 경계는 엔티티를 자르지 않는다.
 */
function chunkEnd(text: string, start: number, maxLength: number): number {
  const end = findChunkEnd(text, start, maxLength);
  if (end >= text.length) return text.length;
  const windowStart = Math.max(start + 1, end - SLACK_ENTITY_LOOKBACK);
  const offset = text.slice(windowStart, end).lastIndexOf('&');
  if (offset < 0) return end;
  const amp = windowStart + offset;
  const entity = SLACK_ENTITY.exec(
    text.slice(amp, amp + SLACK_ENTITY_MAX_LENGTH),
  );
  return entity && amp + entity[0].length > end ? amp : end;
}

function textMessage(text: string): ChannelMessage {
  return {
    conversationKey: '',
    body: { kind: 'text', text },
  };
}

function stringifyCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  // object / array — JSON 직렬화 (테이블 cell 의 비-스칼라 값 fallback).
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}
