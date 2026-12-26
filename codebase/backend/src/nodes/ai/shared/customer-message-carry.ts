import { isDeepStrictEqual } from 'node:util';
import type { ConversationTurn } from '../../../shared/conversation-thread/conversation-thread.types';
import {
  CARRIED_OVER_FIELD,
  isCarriedOverTurn,
  type FirstTurnInput,
} from '../../core/first-turn-input';
import type { ExecutionContext } from '../../core/node-handler.interface';
import {
  nonNegativeIntOf,
  previousOutputOf,
  recordOf,
  resultOf,
} from './node-output-fields';

/**
 * 앞 노드가 처리하지 않고 넘긴 고객 메시지를 고른다([이어받는 메시지](CLE-NODE-SOP-CARRY#이어받는-메시지)). SOP 에이전트와
 * 멀티턴 AI 에이전트([고객 메시지 이어받기](CLE-NODE-AGENT-CARRY))가 함께 쓴다.
 *
 * 대화 스레드의 마지막 고객 항목과 실행 맥락의 노드 출력만 본다. 실제 마지막 메시지인지 분명하지 않으면 이어받지 않고
 * 입력 대기에 맡긴다. 이미 답한 메시지로 요청을 다시 처리하는 것보다 고객이 한 번 더 적는 편이 낫다.
 *
 * AI 에이전트 · 정보 추출기 · 텍스트 분류기의 출력 모양을 직접 읽는다. 그 모양이 바뀌면 실제 핸들러 출력으로 판정하는
 * `customer-message-carry.contract.spec.ts` 가 실패한다.
 */

/** 이어받은 고객 메시지. 대화 스레드에서 고객이 보낸 마지막 항목 하나의 번호와 글(자르거나 다듬지 않은 원문)이다. */
export interface CarriedMessage {
  seq: number;
  text: string;
}

export interface CarryOver {
  /** 첫 턴의 입력. SOP 노드가 넘긴 것이면 이어진 범위 밖 메시지를 합친 글이다 */
  input: string;
  carried: CarriedMessage;
}

type Fields = Record<string, unknown>;

/** 모양이 맞는 {@link CarriedMessage} 만 읽는다. */
export function readCarriedMessage(value: unknown): CarriedMessage | null {
  const { seq: rawSeq, text } = recordOf(value) ?? {};
  const seq = nonNegativeIntOf(rawSeq);
  return seq !== null && typeof text === 'string' ? { seq, text } : null;
}

/** 이어받은 메시지를 싣는 `carriedMessage` 필드. 이어받은 적이 없으면 키도 두지 않는다. */
export function carriedMessageField(
  carried: CarriedMessage | null | undefined,
): { carriedMessage?: CarriedMessage } {
  return carried ? { carriedMessage: carried } : {};
}

/**
 * 재개 상태에서 저장할 이어받기 필드만 고른다. 엔진의 재개 체크포인트와 노드의 재시도 상태가 함께 쓴다. 이어받지 않은 노드의
 * 상태에서는 아무 키도 나오지 않는다.
 *
 * - `carriedOver`: 이어받은 메시지로 첫 턴을 돌리는 중이다. 엔진이 첫 턴을 시작할 때 더하고 그 턴이 대기나 포트로 끝나면
 *   핸들러가 뺀다. 그 턴의 크래시 재구동과 에러 뒤 재시도에는 남아 있어 고객 메시지를 다시 쌓지 않는다.
 * - `carriedMessage`: 노드가 끝날 때 출력에 남길 값이다. 끝날 때까지 유지한다.
 */
export function carryStateFields(resumeState: Record<string, unknown>): {
  [CARRIED_OVER_FIELD]?: true;
  carriedMessage?: CarriedMessage;
} {
  return {
    ...(isCarriedOverTurn(resumeState) ? { [CARRIED_OVER_FIELD]: true } : {}),
    ...carriedMessageField(readCarriedMessage(resumeState.carriedMessage)),
  };
}

/** 이어받은 메시지로 도는 첫 턴의 입력. 이어받을 메시지가 없으면 null 이다. */
export function firstTurnInputOf(
  carryOver: CarryOver | null,
): FirstTurnInput | null {
  return (
    carryOver && {
      message: carryOver.input,
      resumeFields: {
        [CARRIED_OVER_FIELD]: true,
        ...carriedMessageField(carryOver.carried),
      },
    }
  );
}

/** 이 노드가 이 실행에서 마지막으로 이어받은 고객 메시지. 앞 방문의 출력에서 읽는다. */
export function carriedMessageBefore(
  context: ExecutionContext,
): CarriedMessage | null {
  const previous = previousOutputOf(context);
  return previous
    ? readCarriedMessage(resultOf(previous)?.carriedMessage)
    : null;
}

/** 이어받을 고객 메시지. 다섯 조건 가운데 하나라도 어긋나면 null 이다. */
export function carryOverOf(context: ExecutionContext): CarryOver | null {
  // 엔진이 만든 맥락에는 둘 다 늘 있다. 핸들러를 직접 부르는 시험은 뺄 수 있다.
  const { conversationThread, structuredOutputCache } =
    context as Partial<ExecutionContext>;
  const turns = conversationThread?.turns ?? [];
  const at = turns.findLastIndex(
    ({ source }) => source === 'ai_user' || source === 'presentation_user',
  );
  const last = turns[at];
  if (last?.source !== 'ai_user') return null;

  const outputs = structuredOutputCache ?? {};
  const input = handedOver(last, recordOf(outputs[last.nodeId]));
  if (input === null || input.trim() === '') return null;
  if (turns.slice(at + 1).some((turn) => isReply(turn, last, outputs))) {
    return null;
  }

  const carried: CarriedMessage = { seq: last.seq, text: last.text };
  for (const [nodeId, value] of Object.entries(outputs)) {
    const output = recordOf(value);
    if (!output) continue;
    if (isDeepStrictEqual(carriedOf(output), carried)) return null;
    if (!conversationKept(nodeId, output, turns)) return null;
  }
  return { input, carried };
}

/**
 * 이어받은 글을 이룬 고객 항목의 번호. 대화 맥락에 같은 글을 두 번 넣지 않으려고 뺄 때 쓴다
 * ([대화 맥락](CLE-NODE-AGENT-CARRY#대화-맥락)).
 *
 * SOP 노드는 범위 밖 메시지를 줄바꿈으로 이어 넘긴다. 마지막 항목부터 거슬러 이어 붙여 넘긴 글과 같아지면 그 항목들이다.
 * SOP 노드가 이어받은 메시지로 시작했으면 앞쪽 항목은 다른 노드의 것이므로 노드는 가리지 않는다. 맞는 항목을 찾지 못하면
 * 마지막 항목만 돌려준다.
 */
export function carriedTurnSeqs(
  context: ExecutionContext,
  { input, carried }: CarryOver,
): number[] {
  const seqs = [carried.seq];
  let joined = carried.text;
  const earlier = (context.conversationThread?.turns ?? []).filter(
    ({ source, seq }) => source === 'ai_user' && seq < carried.seq,
  );
  while (joined !== input) {
    const turn = earlier.pop();
    if (!turn || !input.endsWith(`\n${joined}`)) return [carried.seq];
    joined = `${turn.text}\n${joined}`;
    seqs.unshift(turn.seq);
  }
  return seqs;
}

const carriedOf = (output: Fields): CarriedMessage | null =>
  readCarriedMessage(resultOf(output)?.carriedMessage);

/** 항목을 남긴 노드가 그 메시지를 처리하지 않고 넘겼으면 이어받을 글. 아니면 null 이다. */
function handedOver(
  turn: ConversationTurn,
  output: Fields | null,
): string | null {
  const result = output && resultOf(output);
  if (!result || lastUserText(result) !== turn.text) return null;
  if (turn.nodeType === 'sop_agent') {
    return result.endReason === 'out_of_scope' &&
      typeof result.customerMessage === 'string'
      ? result.customerMessage
      : null;
  }
  return turn.nodeType === 'ai_agent' &&
    result.endReason === 'condition' &&
    isMultiTurnAgent(recordOf(output.config), result)
    ? turn.text
    : null;
}

/**
 * 고객과 대화한 멀티턴 AI 에이전트인가. 단일 턴의 `ai_user` 항목은 작성자가 쓴 프롬프트다.
 *
 * `mode` 를 적지 않은 단일 턴이 조건 포트로 끝나면 설정 에코에 `multi_turn` 으로 남는다. 그래서 한 턴에 끝났고 단일 턴
 * 설정인 `userPrompt` 가 있으면 단일 턴으로 본다. 편집기는 멀티턴으로 바꿀 때 `userPrompt` 를 지운다.
 */
function isMultiTurnAgent(config: Fields | null, result: Fields): boolean {
  if (config?.mode !== 'multi_turn') return false;
  const { userPrompt } = config;
  const hasPrompt = typeof userPrompt === 'string' && userPrompt !== '';
  return !(result.turnCount === 1 && hasPrompt);
}

/** 넘긴 메시지에 다른 노드가 답한 항목인가. 고객에게 보이지 않는 분류 · 추출 결과는 답으로 보지 않는다. */
function isReply(
  turn: ConversationTurn,
  handed: ConversationTurn,
  outputs: Readonly<Record<string, unknown>>,
): boolean {
  if (turn.source !== 'ai_assistant' && turn.source !== 'ai_tool') return false;
  if (turn.nodeId === handed.nodeId) return false;
  if (turn.nodeType === 'text_classifier') return false;
  return !(
    turn.nodeType === 'information_extractor' &&
    recordOf(recordOf(outputs[turn.nodeId])?.config)?.mode === 'single_turn'
  );
}

/**
 * 노드가 고객과 한 대화가 대화 스레드에 남아 있는가. 고객과 대화하지 않은 노드는 참이다. 기록에서 뺀 노드나 저장하기 전에
 * 서버가 죽은 턴이 있으면 스레드의 마지막 고객 항목이 실제 마지막 메시지가 아닐 수 있다.
 */
function conversationKept(
  nodeId: string,
  output: Fields,
  turns: readonly ConversationTurn[],
): boolean {
  const result = resultOf(output);
  if (!result || !(Number(result.turnCount) >= 1)) return true;
  const multiTurn = recordOf(output.config)?.mode === 'multi_turn';

  if ('extracted' in result) {
    // 멀티턴 정보 추출기는 고객 메시지를 쌓지 않고 끝날 때 추출 결과를 하나 쌓는다.
    return (
      !multiTurn ||
      turns.some(
        (turn) =>
          turn.nodeId === nodeId &&
          turn.source === 'ai_assistant' &&
          isDeepStrictEqual(parseJsonOrUndefined(turn.text), result.extracted),
      )
    );
  }
  const isSop = Array.isArray(result.cases);
  if (!isSop && !(multiTurn && Array.isArray(result.messages))) return true;
  const text = threadTextOf(result);
  return (
    text !== null &&
    turns.some((turn) => turn.source === 'ai_user' && turn.text === text)
  );
}

/**
 * 노드가 마지막으로 받은 고객 메시지가 대화 스레드에 남은 글. 이어받은 첫 턴에서 끝난 노드는 고객 메시지를 다시 쌓지
 * 않으므로 앞 노드가 남긴 항목의 글이다. 그 턴의 입력은 합친 글일 수 있다.
 */
function threadTextOf(result: Fields): string | null {
  const texts = userTexts(result);
  const last = texts.at(-1);
  if (last === undefined) return null;
  const carried = readCarriedMessage(result.carriedMessage);
  return carried &&
    texts.length === 1 &&
    (last === carried.text || last.endsWith(`\n${carried.text}`))
    ? carried.text
    : last;
}

const lastUserText = (result: Fields): string | null =>
  userTexts(result).at(-1) ?? null;

/** 노드가 고객에게서 받은 글. 대화 맥락에서 주입한 앞 노드의 메시지는 세지 않는다. */
function userTexts(result: Fields): string[] {
  if (!Array.isArray(result.messages)) return [];
  return (result.messages as unknown[])
    .map(recordOf)
    .filter(
      (message) => message?.role === 'user' && message.source !== 'injected',
    )
    .map((message) => message?.content)
    .filter((content) => typeof content === 'string');
}

function parseJsonOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
