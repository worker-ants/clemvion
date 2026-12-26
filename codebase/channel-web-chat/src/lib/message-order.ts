// 이벤트로 온 메시지와 대화 스레드 스냅샷을 한 대화로 합치는 순수 함수. SoT: CLE-WEBCHAT-WIDGET-STATE 「대화를 합치는 규칙」.
//
// 메시지가 오는 길이 셋이다.
// - 대화 스레드 스냅샷(`waiting_for_input` · 상태 조회): 고객 메시지와 AI 답이 서버 시각과 함께 있다.
// - `execution.ai_message`: AI 답 한 건. 같은 답이 다음 스냅샷에도 들어간다.
// - `execution.message`: 표시 노드(버튼 없는 템플릿 · 캐러셀 · 표 · 차트)의 결과. 스냅샷에 없다.
//
// 새로고침하면 스냅샷을 먼저 그리고 그 뒤 버퍼에 남은 이벤트가 처음부터 다시 온다. 그래서 이미 그린 답과 순서가
// 앞선 표시물을 서버 시각으로 가려낸다. 시각은 모두 서버가 적은 값이라 브라우저 시계와 견주지 않는다.

import { stripUserInputMarkers, type DisplayMessage } from "./conversation";
import { classifyPresentation, toTemplate } from "./presentation";

/** 이벤트 한 건의 출처와 서버 시각. */
export interface EventOrigin {
  nodeId?: string;
  /** 서버가 이벤트를 낸 시각(epoch ms). */
  at?: number;
}

/** 대화 스레드에서 온 메시지인지. 이벤트와 낙관적 말풍선은 `live` 다. */
function isFromThread(message: DisplayMessage): boolean {
  return message.source !== "live";
}

function newestAt(messages: DisplayMessage[]): number | undefined {
  let newest: number | undefined;
  for (const { at } of messages) {
    if (at !== undefined && (newest === undefined || at > newest)) newest = at;
  }
  return newest;
}

/** 이미 받은 대화 스레드의 마지막 항목보다 앞선 시각인지. 어느 한쪽 시각을 모르면 앞섰다고 하지 않는다. */
export function isBeforeThread(messages: DisplayMessage[], at: number | undefined): boolean {
  const newest = newestAt(messages.filter(isFromThread));
  return at !== undefined && newest !== undefined && at < newest;
}

function isSameEvent(message: DisplayMessage, event: EventOrigin): boolean {
  return !isFromThread(message) && event.at !== undefined && message.at === event.at && message.nodeId === event.nodeId;
}

/**
 * 다시 온 `execution.ai_message` 가 이미 화면에 있는 답인지.
 *
 * 답은 스레드에 쌓은 뒤 이벤트로 나가서 이벤트 시각이 스레드 항목보다 조금 늦다. 그래서 마지막 답은 시각만으로
 * 가려낼 수 없고, 노드와 글이 같은지 함께 본다. 고객이 새 메시지를 보냈으면 마지막 메시지가 그 말풍선이라
 * 같은 글의 새 답을 지우지 않는다.
 */
export function isAnswerShown(messages: DisplayMessage[], answer: EventOrigin & { text: string }): boolean {
  if (answer.at === undefined) return false;
  if (messages.some((m) => !m.displayOnly && isSameEvent(m, answer))) return true;
  if (isBeforeThread(messages, answer.at)) return true;
  const last = messages.filter((m) => !m.displayOnly).at(-1);
  return (
    last !== undefined &&
    isFromThread(last) &&
    last.role === "assistant" &&
    last.nodeId !== undefined &&
    last.nodeId === answer.nodeId &&
    last.text === stripUserInputMarkers(answer.text)
  );
}

/** 스레드 메시지에 시각이 하나라도 없으면 표시물이 어디에 들어갈지 정할 수 없다. */
function hasUnknownOrder(messages: DisplayMessage[]): boolean {
  return messages.some((m) => isFromThread(m) && m.at === undefined);
}

const comparableText = (text: string) => stripUserInputMarkers(text).trim();

/**
 * 바로 앞 AI 답을 그대로 넣은 템플릿인지. `before` 는 템플릿이 들어갈 자리보다 앞선 메시지다.
 *
 * 채팅 채널은 단일 턴 AI 에이전트의 답을 보이지 않아 그 답을 템플릿에 넣어 보인다. 웹채팅에는 답이 스레드로도
 * 오므로 둘 다 그리면 같은 말이 두 번 보인다. 답과 템플릿 사이의 다른 표시물은 건너뛰고, 고객 메시지가 있으면 앞의
 * 답은 다른 질문의 것이라 그린다.
 */
function repeatsAnswer(display: DisplayMessage, before: DisplayMessage[]): boolean {
  const [presentation, ...rest] = display.presentations ?? [];
  if (rest.length > 0 || classifyPresentation(presentation) !== "template") return false;
  const last = before.filter((m) => !m.displayOnly).at(-1);
  return last?.role === "assistant" && comparableText(last.text) === comparableText(toTemplate(presentation).rendered);
}

/** `index` 자리에 넣는다. 바로 앞 답을 되풀이하는 템플릿이면 `messages` 를 그대로 돌려준다. */
function insertAt(messages: DisplayMessage[], index: number, display: DisplayMessage): DisplayMessage[] {
  const before = messages.slice(0, index);
  return repeatsAnswer(display, before) ? messages : [...before, display, ...messages.slice(index)];
}

/**
 * 시각이 같거나 앞선 마지막 메시지 바로 뒤에 넣는다. 앞선 메시지가 없으면 맨 앞이다. 시각이 없는 표시물은 자리를
 * 정할 수 없어 뺀다.
 */
function insertByTime(messages: DisplayMessage[], display: DisplayMessage): DisplayMessage[] {
  const { at } = display;
  if (at === undefined) return messages;
  const index = messages.reduce((after, m, i) => (m.at !== undefined && m.at <= at ? i + 1 : after), 0);
  return insertAt(messages, index, display);
}

/**
 * 표시 노드 결과를 대화에 넣는다. 같은 이벤트가 다시 왔거나 순서를 알 수 없거나 바로 앞 답을 되풀이하는 템플릿이면
 * `messages` 를 그대로 돌려준다.
 *
 * 받은 메시지 가운데 가장 늦은 것이면 맨 끝에 붙인다. 시각이 없는 낙관적 말풍선도 그 앞에 둔다. 그보다 앞선
 * 시각이면 재전송된 것이라 제 순서에 끼운다.
 */
export function addDisplayMessage(messages: DisplayMessage[], display: DisplayMessage): DisplayMessage[] {
  if (messages.some((m) => m.displayOnly && isSameEvent(m, display))) return messages;
  if (hasUnknownOrder(messages)) return messages;
  const newest = newestAt(messages);
  if (display.at === undefined || newest === undefined || display.at >= newest) {
    return insertAt(messages, messages.length, display);
  }
  return insertByTime(messages, display);
}

/**
 * 화면의 메시지와 대화 스레드 스냅샷을 합친다.
 *
 * 말한 메시지(고객 메시지 · AI 답)는 둘 가운데 하나를 통째로 고른다. 스냅샷이 같거나 길면 스냅샷이다. 짧으면
 * 스냅샷에 아직 없는 메시지가 화면에 있는 것이라 화면을 그대로 둔다(스레드에 쌓지 않게 설정한 노드의 답이 그렇다).
 * 표시물은 스냅샷에 없으므로 길이에 넣지 않고, 스냅샷을 골랐으면 시각에 맞춰 다시 끼운다.
 */
export function mergeMessages(local: DisplayMessage[], snapshot: DisplayMessage[]): DisplayMessage[] {
  const displays = local.filter((m) => m.displayOnly);
  if (snapshot.length < local.length - displays.length) return local;
  if (displays.length === 0 || hasUnknownOrder(snapshot)) return snapshot;
  return displays.reduce(insertByTime, snapshot);
}
