/**
 * SOP 에이전트 노드의 확인 카드 · 선택지를 채팅 채널 메시지로 바꾸는 공용 규칙.
 *
 * SoT: [채팅 채널 어댑터 규약 「SOP 확인 카드와 선택지」](CLE-CHAT-ADAPTER#sop-확인-카드와-선택지),
 * 카드 · 선택지의 모양은 [SOP 에이전트 노드 — 확인 카드와 선택지](CLE-NODE-SOP-CARD#확인-카드) 다.
 *
 * - 입력(`conversationConfig.pendingConfirmations` · `pendingChoices`)은 `unknown` 이라 모양이 맞는 항목만 받는다
 *   (채널 어댑터는 노드 타입을 import 하지 않는다, R3).
 * - 버튼의 콜백 데이터는 `sc:<c|x>:<version>:<caseId>:<actionId>` · `sp:<caseId>:<procedureId>` 다. 프로바이더 한도에
 *   들지 않거나 되읽을 수 없는 콜백 데이터는 싣지 않고 그 카드 · 선택지를 버튼 없이 그린다. 키를 줄이거나 순번으로
 *   바꿔 싣지 않는다(R-CCA-18).
 * - 프로바이더별 escape · 긴 본문 나누기 · 버튼 글자 한도는 렌더러가 {@link SopRenderOptions} 로 넘긴다. 이 모듈은
 *   순수 함수만 둔다.
 */
import type {
  ChannelButton,
  ChannelMessage,
  ChatChannelConfig,
} from '../types';
import {
  resolveSopText,
  SOP_TEXT_KEYS,
  type SopTextKey,
} from './language-hint-defaults';

/** 확인 카드 버튼의 콜백 데이터 접두. */
export const SOP_CARD_CALLBACK_PREFIX = 'sc:';
/** 선택지 버튼의 콜백 데이터 접두. */
export const SOP_CHOICE_CALLBACK_PREFIX = 'sp:';

/** 카드 응답의 결정. 채팅 채널 1단계에는 수정 버튼이 없다. */
export type SopCardDecision = 'confirm' | 'cancel';

const DECISION_CODES: Record<SopCardDecision, 'c' | 'x'> = {
  confirm: 'c',
  cancel: 'x',
};

/** 채널에 버튼이 있는 결정. 버튼을 다는 순서다. */
const CHANNEL_DECISIONS: readonly SopCardDecision[] = ['confirm', 'cancel'];

/** 카드의 `allowedDecisions` 에 올 수 있는 값. 채널은 수정을 받지 않지만 모르는 값과 구분한다. */
const KNOWN_DECISIONS: readonly string[] = ['confirm', 'modify', 'cancel'];

/** 카드 값 한 줄. */
export interface SopCardValue {
  label: string;
  value: unknown;
  aiGenerated: boolean;
  needsCheck: boolean;
}

/** 확인 카드 하나. 채널이 그리고 응답하는 데 쓰는 필드만 둔다. */
export interface SopCard {
  caseId: string;
  actionId: string;
  version: number;
  procedureName: string;
  level: 'confirm' | 'approve';
  /** null 이면 `sopNoSummary` 를 보인다. */
  summary: string | null;
  values: SopCardValue[];
  /** 이 카드에 달 버튼. 승인을 기다리는 카드는 `cancel` 하나다. 대기 출력에 없으면 확정 · 취소다. */
  allowedDecisions: SopCardDecision[];
}

/** 선택지 후보 하나. */
export interface SopChoiceOption {
  procedureId: string;
  label: string;
}

/** 요청 건 하나의 선택지. */
export interface SopChoice {
  caseId: string;
  options: SopChoiceOption[];
}

/** 되읽은 콜백 데이터. */
export type SopCallback =
  | {
      kind: 'card';
      decision: SopCardDecision;
      version: number;
      caseId: string;
      actionId: string;
    }
  | { kind: 'choice'; caseId: string; procedureId: string };

/**
 * 프로바이더의 콜백 자리 한도. Telegram `callback_data` 는 UTF-8 64바이트, Slack 버튼 `value` 는 2000자,
 * Discord `custom_id` 는 100자다.
 */
export interface SopCallbackLimit {
  readonly max: number;
  readonly unit: 'utf8_bytes' | 'chars';
}

/** 렌더러가 넘기는 프로바이더별 규칙. */
export interface SopRenderOptions {
  /** 프로바이더 본문 escape. 카드 문구 · 안내 문구에 쓴다. 버튼 글자에는 쓰지 않는다. */
  escape: (text: string) => string;
  /** escape 한 본문을 프로바이더의 긴 본문 나누기 규칙으로 나눠 text 메시지로 돌려준다. */
  chunk: (escapedText: string) => ChannelMessage[];
  /** 콜백 자리 한도. */
  callbackLimit: SopCallbackLimit;
  /** 버튼 글자 한도(글자 수). 넘으면 줄여 보인다. 없으면 그대로 둔다. */
  buttonLabelLimit?: number;
  /**
   * 메시지 하나에 달 수 있는 선택지 버튼 수. 넘으면 같은 안내 문구로 메시지를 나눈다(Discord 25개). 없으면 한
   * 메시지에 모두 단다.
   */
  maxButtonsPerMessage?: number;
}

/** SOP 고정 문구 아홉 개를 설정의 덮어쓰기 · locale 로 푼 값. */
export type SopTexts = Record<SopTextKey, string>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function listOf(conversationConfig: unknown, key: string): unknown[] {
  if (!isRecord(conversationConfig)) return [];
  const raw = conversationConfig[key];
  return Array.isArray(raw) ? raw : [];
}

function parseValue(raw: unknown): SopCardValue | null {
  if (!isRecord(raw) || typeof raw.name !== 'string') return null;
  return {
    label:
      typeof raw.label === 'string' && raw.label !== '' ? raw.label : raw.name,
    value: raw.value,
    aiGenerated: raw.aiGenerated === true,
    needsCheck: raw.needsCheck === true,
  };
}

/**
 * 카드가 받는 응답 가운데 채널에 버튼이 있는 것만 고른다. 모르는 값은 버린다. 아는 값이 하나도 남지 않으면 필드가 없는
 * 카드로 본다. 버튼이 하나도 없는 카드에는 고객이 답할 수 없기 때문이다. 받지 않는 응답은 노드가 다시 거른다.
 */
function parseAllowedDecisions(raw: unknown): SopCardDecision[] {
  if (!Array.isArray(raw) || !KNOWN_DECISIONS.some((d) => raw.includes(d))) {
    return [...CHANNEL_DECISIONS];
  }
  return CHANNEL_DECISIONS.filter((d) => raw.includes(d));
}

function parseCard(raw: unknown): SopCard | null {
  if (!isRecord(raw)) return null;
  const { caseId, actionId, version } = raw;
  if (typeof caseId !== 'string' || typeof actionId !== 'string') return null;
  if (typeof version !== 'number' || !Number.isFinite(version)) return null;
  const summary =
    typeof raw.summary === 'string' && raw.summary.trim() !== ''
      ? raw.summary
      : null;
  return {
    caseId,
    actionId,
    version,
    procedureName:
      typeof raw.procedureName === 'string' ? raw.procedureName : '',
    level: raw.level === 'approve' ? 'approve' : 'confirm',
    summary,
    values: Array.isArray(raw.values)
      ? raw.values.map(parseValue).filter((v): v is SopCardValue => v !== null)
      : [],
    allowedDecisions: parseAllowedDecisions(raw.allowedDecisions),
  };
}

function parseChoice(raw: unknown): SopChoice | null {
  if (!isRecord(raw) || typeof raw.caseId !== 'string') return null;
  if (!Array.isArray(raw.options)) return null;
  const seen = new Set<string>();
  const options: SopChoiceOption[] = [];
  for (const o of raw.options) {
    if (
      !isRecord(o) ||
      typeof o.procedureId !== 'string' ||
      typeof o.label !== 'string' ||
      o.label.trim() === '' ||
      seen.has(o.procedureId)
    ) {
      continue;
    }
    // 같은 절차가 두 번 오면 콜백 데이터가 겹친다(Discord custom_id 는 한 메시지 안에서 달라야 한다). 처음 것만 둔다.
    seen.add(o.procedureId);
    options.push({ procedureId: o.procedureId, label: o.label });
  }
  return options.length > 0 ? { caseId: raw.caseId, options } : null;
}

/** `conversationConfig.pendingConfirmations` 의 카드를 실린 순서대로 돌려준다. 모양이 틀린 카드는 뺀다. */
export function readSopCards(conversationConfig: unknown): SopCard[] {
  return listOf(conversationConfig, 'pendingConfirmations')
    .map(parseCard)
    .filter((c): c is SopCard => c !== null);
}

/** `conversationConfig.pendingChoices` 의 선택지를 실린 순서대로 돌려준다. 문구가 빈 후보는 뺀다. */
export function readSopChoices(conversationConfig: unknown): SopChoice[] {
  return listOf(conversationConfig, 'pendingChoices')
    .map(parseChoice)
    .filter((c): c is SopChoice => c !== null);
}

/**
 * 지금 대기가 확인 카드를 싣고 있는지 본다. `pendingConfirmations` 가 배열이면 true 다(빈 배열도 포함).
 * 카드 키(요청 건 · 보류 action · 버전)를 대조하지 않는다. 옛 카드의 응답은 노드가 걸러 지금 카드를 다시 보낸다
 * ([채팅 채널 어댑터 규약 「카드 응답」](CLE-CHAT-ADAPTER#카드-응답)).
 */
export function hasSopCardList(conversationConfig: unknown): boolean {
  return (
    isRecord(conversationConfig) &&
    Array.isArray(conversationConfig.pendingConfirmations)
  );
}

/**
 * 지금 대기의 `pendingChoices` 에서 같은 요청 건 · 절차의 선택지 문구를 찾는다. 없으면 null 이다.
 * 선택지 버튼을 누르면 이 문구를 보통 메시지로 보낸다([채팅 채널 어댑터 규약 「선택지」](CLE-CHAT-ADAPTER#선택지)).
 */
export function findSopChoiceLabel(
  conversationConfig: unknown,
  caseId: string,
  procedureId: string,
): string | null {
  for (const choice of readSopChoices(conversationConfig)) {
    if (choice.caseId !== caseId) continue;
    const option = choice.options.find((o) => o.procedureId === procedureId);
    if (option) return option.label;
  }
  return null;
}

/** 확인 카드 버튼의 콜백 데이터 `sc:<c|x>:<version>:<caseId>:<actionId>`. */
export function sopCardCallbackData(
  card: Pick<SopCard, 'caseId' | 'actionId' | 'version'>,
  decision: SopCardDecision,
): string {
  return `${SOP_CARD_CALLBACK_PREFIX}${DECISION_CODES[decision]}:${card.version}:${card.caseId}:${card.actionId}`;
}

/** 선택지 버튼의 콜백 데이터 `sp:<caseId>:<procedureId>`. */
export function sopChoiceCallbackData(
  caseId: string,
  procedureId: string,
): string {
  return `${SOP_CHOICE_CALLBACK_PREFIX}${caseId}:${procedureId}`;
}

/** 콜백 데이터가 SOP 카드 · 선택지 것인지 접두로 가른다. 형식이 맞는지는 {@link parseSopCallbackData} 가 본다. */
export function isSopCallbackData(data: string): boolean {
  return (
    data.startsWith(SOP_CARD_CALLBACK_PREFIX) ||
    data.startsWith(SOP_CHOICE_CALLBACK_PREFIX)
  );
}

// 요청 건 ID · 보류 action ID 는 `:` 를 담지 않는다([A-Za-z0-9_-], CLE-SOP-TURN-CASE 「ID 형식」). 절차 ID 는
// ASCII 인쇄 가능 문자라 `:` 를 담을 수 있어 마지막 자리에 두고 나머지를 모두 받는다.
const CARD_CALLBACK = /^sc:([cx]):(0|[1-9][0-9]*):([^:]+):([^:]+)$/;
const CHOICE_CALLBACK = /^sp:([^:]+):([\s\S]+)$/;

/** 콜백 데이터를 되읽는다. SOP 콜백이 아니거나 형식이 틀리면 null 이다. */
export function parseSopCallbackData(data: string): SopCallback | null {
  const card = CARD_CALLBACK.exec(data);
  if (card) {
    const version = Number(card[2]);
    if (!Number.isSafeInteger(version)) return null;
    return {
      kind: 'card',
      decision: card[1] === 'c' ? 'confirm' : 'cancel',
      version,
      caseId: card[3],
      actionId: card[4],
    };
  }
  const choice = CHOICE_CALLBACK.exec(data);
  if (choice) {
    return { kind: 'choice', caseId: choice[1], procedureId: choice[2] };
  }
  return null;
}

/** 콜백 데이터 길이를 한도의 단위로 잰다. */
export function sopCallbackDataLength(
  data: string,
  unit: SopCallbackLimit['unit'],
): number {
  return unit === 'utf8_bytes' ? Buffer.byteLength(data, 'utf8') : data.length;
}

/** 되읽은 값을 콜백 데이터로 만든다. */
export function encodeSopCallback(callback: SopCallback): string {
  return callback.kind === 'card'
    ? sopCardCallbackData(callback, callback.decision)
    : sopChoiceCallbackData(callback.caseId, callback.procedureId);
}

function sameCallback(a: SopCallback, b: SopCallback): boolean {
  if (a.kind === 'card' && b.kind === 'card') {
    return (
      a.decision === b.decision &&
      a.version === b.version &&
      a.caseId === b.caseId &&
      a.actionId === b.actionId
    );
  }
  if (a.kind === 'choice' && b.kind === 'choice') {
    return a.caseId === b.caseId && a.procedureId === b.procedureId;
  }
  return false;
}

/**
 * 버튼에 실을 콜백 데이터를 만든다. 한도를 넘거나 되읽었을 때 같은 값이 나오지 않으면 null 이다. 형식을 어긴
 * ID(빈 값, `:` 가 든 요청 건 ID, 정수가 아닌 버전)는 되읽으면 다른 값이 되어 싣지 않는다.
 */
export function carriableSopCallbackData(
  callback: SopCallback,
  limit: SopCallbackLimit,
): string | null {
  const data = encodeSopCallback(callback);
  if (sopCallbackDataLength(data, limit.unit) > limit.max) return null;
  const parsed = parseSopCallbackData(data);
  return parsed !== null && sameCallback(parsed, callback) ? data : null;
}

/** SOP 고정 문구 아홉 개를 푼다(덮어쓰기 → locale 기본값 → ko). */
export function resolveSopTexts(
  config: Pick<ChatChannelConfig, 'languageHints' | 'languageLocale'>,
): SopTexts {
  const texts = {} as SopTexts;
  for (const key of SOP_TEXT_KEYS) {
    texts[key] = resolveSopText(
      key,
      config.languageHints,
      config.languageLocale,
    );
  }
  return texts;
}

/** 카드 값 칸에 보일 글. 문자열은 그대로, 없는 값은 빈 칸, 그 밖은 JSON 이다. */
export function formatSopValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    // 저장한 출력(JSONB)에서 온 값은 직렬화에 실패하지 않는다. 실패하면 `[object Object]` 대신 빈 값으로 둔다.
    return '';
  }
}

/**
 * 카드 문구. 머리(절차 이름, 승인 수준이면 `sopApprovalNotice`) · 요약(없으면 `sopNoSummary`) · 값(한 줄에
 * `label: value`, 표시 문구를 덧붙인다) 순서로 빈 줄을 사이에 둔다. 응답 문장은 `ai_message` 로 이미 나가서
 * 싣지 않는다(R-CCA-6). 확정을 받지 않는 카드는 이미 승인을 요청한 카드라 `sopApprovalNotice` 를 붙이지 않는다.
 * 반환값은 escape 한 문구다.
 */
export function composeSopCardText(
  card: SopCard,
  texts: SopTexts,
  escape: (text: string) => string,
): string {
  const head: string[] = [];
  if (card.procedureName !== '') head.push(escape(card.procedureName));
  if (card.level === 'approve' && card.allowedDecisions.includes('confirm')) {
    head.push(escape(texts.sopApprovalNotice));
  }
  const values = card.values.map((v) => {
    let line = `${escape(v.label)}: ${escape(formatSopValue(v.value))}`;
    if (v.aiGenerated) line += ` ${escape(texts.sopAiGeneratedMark)}`;
    if (v.needsCheck) line += ` ${escape(texts.sopNeedsCheckMark)}`;
    return line;
  });
  return [
    head.join('\n'),
    escape(card.summary ?? texts.sopNoSummary),
    values.join('\n'),
  ]
    .filter((section) => section !== '')
    .join('\n\n');
}

/** 버튼 없이 그리는 선택지 문구. `sopChoicePrompt` 아래에 후보 문구를 한 줄에 하나씩 적는다. escape 한 문구다. */
export function composeSopChoiceListText(
  choice: SopChoice,
  texts: SopTexts,
  escape: (text: string) => string,
): string {
  return [
    escape(texts.sopChoicePrompt),
    ...choice.options.map((o) => escape(o.label)),
  ].join('\n');
}

/** 버튼 글자를 한도(글자 수) 안으로 줄인다. 넘으면 끝을 `…` 로 바꾼다. */
export function truncateSopButtonLabel(label: string, limit?: number): string {
  if (limit === undefined) return label;
  const chars = Array.from(label);
  if (chars.length <= limit) return label;
  return `${chars.slice(0, Math.max(0, limit - 1)).join('')}…`;
}

/** 나눈 본문의 마지막 조각을 버튼 메시지로 바꾼다. 앞 조각은 일반 텍스트 메시지로 둔다. */
function attachButtonsToLast(
  chunks: ChannelMessage[],
  buttons: ChannelButton[],
): ChannelMessage[] {
  const last = chunks[chunks.length - 1];
  if (!last) {
    return [
      { conversationKey: '', body: { kind: 'buttons', text: '', buttons } },
    ];
  }
  const text = last.body.kind === 'text' ? last.body.text : '';
  return [
    ...chunks.slice(0, -1),
    { ...last, body: { kind: 'buttons', text, buttons } },
  ];
}

/** 결정마다 버튼에 쓰는 문구와 모양. */
const DECISION_BUTTONS: Record<
  SopCardDecision,
  { labelKey: SopTextKey; style: ChannelButton['style'] }
> = {
  confirm: { labelKey: 'sopConfirmLabel', style: 'primary' },
  cancel: { labelKey: 'sopCancelLabel', style: 'none' },
};

function renderCard(
  card: SopCard,
  texts: SopTexts,
  opts: SopRenderOptions,
): ChannelMessage[] {
  const text = composeSopCardText(card, texts, opts.escape);
  const buttons: ChannelButton[] = [];
  for (const decision of card.allowedDecisions) {
    const id = carriableSopCallbackData(
      {
        kind: 'card',
        decision,
        caseId: card.caseId,
        actionId: card.actionId,
        version: card.version,
      },
      opts.callbackLimit,
    );
    if (id === null) continue;
    const { labelKey, style } = DECISION_BUTTONS[decision];
    buttons.push({
      id,
      label: truncateSopButtonLabel(texts[labelKey], opts.buttonLabelLimit),
      type: 'callback',
      style,
    });
  }
  // 결정만 다른 콜백 데이터는 길이가 같아서 버튼은 모두 실리거나 하나도 실리지 않는다.
  if (buttons.length === 0) {
    // 버튼을 달 수 없을 때: 같은 문구 끝에 확정할 수 없다는 안내를 붙인다. 고객의 텍스트 답은 확정이 아니다.
    return opts.chunk(`${text}\n\n${opts.escape(texts.sopConfirmUnavailable)}`);
  }
  return attachButtonsToLast(opts.chunk(text), buttons);
}

function renderChoice(
  choice: SopChoice,
  texts: SopTexts,
  opts: SopRenderOptions,
): ChannelMessage[] {
  const ids = choice.options.map((o) =>
    carriableSopCallbackData(
      { kind: 'choice', caseId: choice.caseId, procedureId: o.procedureId },
      opts.callbackLimit,
    ),
  );
  if (ids.some((id) => id === null)) {
    // 버튼을 달 수 없을 때: 고객이 문구를 그대로 쓰면 버튼을 누른 것과 같은 길로 간다.
    return opts.chunk(composeSopChoiceListText(choice, texts, opts.escape));
  }
  const buttons: ChannelButton[] = choice.options.map((o, i) => ({
    id: ids[i] as string,
    label: truncateSopButtonLabel(o.label, opts.buttonLabelLimit),
    type: 'callback',
    style: 'none',
  }));
  const perMessage = opts.maxButtonsPerMessage ?? buttons.length;
  const out: ChannelMessage[] = [];
  for (let i = 0; i < buttons.length; i += perMessage) {
    out.push({
      conversationKey: '',
      body: {
        kind: 'buttons',
        text: opts.escape(texts.sopChoicePrompt),
        buttons: buttons.slice(i, i + perMessage),
      },
    });
  }
  return out;
}

/**
 * 입력 대기의 카드 · 선택지를 메시지로 바꾼다. 카드마다 메시지 하나를 실린 순서대로 먼저 보내고, 요청 건마다
 * 선택지 메시지 하나를 뒤에 보낸다.
 *
 * - `sop_confirmation`: 카드와 선택지. 둘은 한 대기에 함께 실릴 수 있다
 *   ([SOP 에이전트 노드 — 확인 카드와 선택지 「선택지」](CLE-NODE-SOP-CARD#선택지)).
 * - `ai_conversation`: 선택지만. 없으면 R-CCA-6 대로 빈 배열이다.
 * - 그 밖의 대기: 빈 배열.
 */
export function renderSopPrompts(
  interactionType: string | undefined,
  conversationConfig: unknown,
  config: Pick<ChatChannelConfig, 'languageHints' | 'languageLocale'>,
  opts: SopRenderOptions,
): ChannelMessage[] {
  if (
    interactionType !== 'sop_confirmation' &&
    interactionType !== 'ai_conversation'
  ) {
    return [];
  }
  const cards =
    interactionType === 'sop_confirmation'
      ? readSopCards(conversationConfig)
      : [];
  const choices = readSopChoices(conversationConfig);
  if (cards.length === 0 && choices.length === 0) return [];
  const texts = resolveSopTexts(config);
  return [
    ...cards.flatMap((card) => renderCard(card, texts, opts)),
    ...choices.flatMap((choice) => renderChoice(choice, texts, opts)),
  ];
}
