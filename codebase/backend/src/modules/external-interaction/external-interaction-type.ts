import type { WaitingInteractionType } from '../execution-engine/execution-engine.service';
import type { ExecutionChannelEvent } from '../websocket/websocket-events.types';

/**
 * 외부 경로(EIA 상태 조회 · SSE · 알림 웹훅)의 대기 표면 합침.
 *
 * 엔진은 대기 표면 값을 다섯 개 쓴다. 외부로는 세 값(`form`·`buttons`·`ai_conversation`)만 내보낸다
 * ([인터랙션 타입 레지스트리 「엔진 다섯 값과 외부 세 값」](CLE-IX-TYPES)). 여기서 `ai_conversation` 으로 합치는 값은
 * 둘이다. 그릴 내용은 `nodeOutput.conversationConfig` 에 그대로 남으므로 값만 바꾼다.
 *
 * - `sop_confirmation`: SOP 에이전트 노드의 확인 카드 대기(`pendingConfirmations` · `pendingChoices`.
 *   [SOP 에이전트 노드 「표면별 표시와 응답」](CLE-NODE-SOP-CARD))
 * - `ai_form_render`: AI 에이전트가 `render_form` 으로 띄운 폼 대기(`pendingFormToolCall`)
 *
 * 내부 WebSocket(에디터)과 채팅 채널 디스패처는 이 함수를 거치지 않고 다섯 값을 받는다.
 */
const MERGED_INTO_AI_CONVERSATION: ReadonlySet<WaitingInteractionType> =
  new Set<WaitingInteractionType>(['sop_confirmation', 'ai_form_render']);

const AI_CONVERSATION: WaitingInteractionType = 'ai_conversation';

const AI_FORM_RENDER: WaitingInteractionType = 'ai_form_render';

const WAITING_FOR_INPUT_EVENT = 'execution.waiting_for_input';

function isMerged(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    MERGED_INTO_AI_CONVERSATION.has(value as WaitingInteractionType)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 노드 출력의 `interactionType` · `meta.interactionType` 을 외부 값으로 바꾼 사본을 만든다. 바꿀 것이 없으면 받은
 * 객체를 그대로 돌려준다. 원본은 바꾸지 않는다.
 *
 * 값만 바꾸고 키는 빼지 않는다. 외부에 보내지 않을 키는 `narrowExternalNodeOutput` 이 먼저 뺀다.
 */
export function toExternalNodeOutput(
  nodeOutput: Record<string, unknown>,
): Record<string, unknown> {
  const meta = nodeOutput.meta;
  const topMerged = isMerged(nodeOutput.interactionType);
  const metaMerged = isRecord(meta) && isMerged(meta.interactionType);
  if (!topMerged && !metaMerged) return nodeOutput;
  return {
    ...nodeOutput,
    ...(topMerged ? { interactionType: AI_CONVERSATION } : {}),
    ...(metaMerged
      ? { meta: { ...meta, interactionType: AI_CONVERSATION } }
      : {}),
  };
}

/**
 * `execution.waiting_for_input` 이벤트의 최상위 `interactionType` 과 `nodeOutput` 안의 값을 외부 값으로 바꾼 사본을
 * 만든다. 다른 이벤트나 바꿀 것이 없는 이벤트는 받은 객체를 그대로 돌려준다.
 *
 * 같은 이벤트 객체를 내부 소비자(채팅 채널 디스패처)도 받으므로 원본을 바꾸지 않는다.
 */
export function toExternalWaitingEvent(
  event: ExecutionChannelEvent,
): ExecutionChannelEvent {
  if (event.eventType !== WAITING_FOR_INPUT_EVENT) return event;
  const payload = event.payload;
  const nodeOutput = payload.nodeOutput;
  const externalNodeOutput = isRecord(nodeOutput)
    ? toExternalNodeOutput(nodeOutput)
    : nodeOutput;
  const topMerged = isMerged(payload.interactionType);
  if (!topMerged && externalNodeOutput === nodeOutput) return event;
  return {
    ...event,
    payload: {
      ...payload,
      ...(topMerged ? { interactionType: AI_CONVERSATION } : {}),
      ...(externalNodeOutput !== nodeOutput
        ? { nodeOutput: externalNodeOutput }
        : {}),
    },
  };
}

/**
 * 저장 출력으로 만든 대기 응답에 AI 가 띄운 폼을 이벤트와 같은 자리(`conversationConfig.pendingFormToolCall`)로
 * 싣는다. 대기 이벤트에는 엔진이 이 필드를 싣지만 저장 출력의 폼은 `output.interaction` 에만 있다. 상태 조회로
 * 화면을 되살리는 클라이언트가 이벤트와 같은 필드를 읽게 한다.
 *
 * 받은 출력에 이미 있는 값 가운데 이벤트에 싣는 둘(`toolCallId` · `formConfig`)만 옮긴다. 가림과 좁히기를 거친
 * 출력을 받아야 한다. 폼을 기다리지 않으면(재개 뒤에는 `output.interaction` 이 고객 입력으로 바뀐다) 받은 객체를
 * 그대로 돌려준다.
 */
export function withPendingFormToolCall(
  nodeOutput: Record<string, unknown>,
): Record<string, unknown> {
  const { output, conversationConfig } = nodeOutput;
  const interaction = isRecord(output) ? output.interaction : undefined;
  if (!isRecord(interaction) || interaction.type !== AI_FORM_RENDER) {
    return nodeOutput;
  }
  const data = interaction.data;
  if (!isRecord(data) || !isRecord(data.formConfig)) return nodeOutput;
  return {
    ...nodeOutput,
    conversationConfig: {
      ...(isRecord(conversationConfig) ? conversationConfig : {}),
      pendingFormToolCall: {
        toolCallId: data.toolCallId,
        formConfig: data.formConfig,
      },
    },
  };
}
