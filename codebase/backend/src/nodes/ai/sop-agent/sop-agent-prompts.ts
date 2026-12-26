import type {
  SopCardDecision,
  SopChoicePrompt,
  SopConfirmCard,
  SopRunnerState,
  SopValueSource,
} from '../../../modules/sop/runner';

/**
 * SOP 에이전트 노드가 대기할 때 보이는 확인 카드와 선택지([확인 카드와 선택지 「확인 카드」 · 「선택지」](CLE-NODE-SOP-CARD#확인-카드)).
 *
 * 핸들러는 턴 결과의 카드 · 선택지를 이 모양으로 바꿔 재개 상태(`_resumeState`)의 두 키에 싣는다. 엔진이 대기 이벤트의
 * `nodeOutput.conversationConfig` 와 노드 실행 출력의 `conversationConfig` 로 옮긴다. 다음 턴에는 엔진이 직전 대기 출력에서
 * 같은 키로 되돌려 넣는다. 재개 체크포인트에는 넣지 않는다(체크포인트 필드는 스펙이 정한다).
 */

/** 확인 카드 대기의 대기 표면. 외부 표면(EIA 상태 조회 · SSE · 알림 웹훅)에서는 `ai_conversation` 으로 합친다. */
export const SOP_CONFIRMATION_INTERACTION_TYPE = 'sop_confirmation' as const;

/** 재개 상태와 `conversationConfig` 에서 카드를 싣는 키 */
export const SOP_PENDING_CONFIRMATIONS_KEY = 'pendingConfirmations' as const;
/** 재개 상태와 `conversationConfig` 에서 선택지를 싣는 키 */
export const SOP_PENDING_CHOICES_KEY = 'pendingChoices' as const;

/**
 * 핸들러 반환의 최상위 내부 필드. 재개 입력으로 턴을 돌리지 않고 지금 대기를 그대로 둔 대기 출력에만 `true` 로 싣는다
 * (보류 카드가 없는 카드 응답, 형식이 맞지 않는 카드 응답). 이런 재개에는 응답이 없어서 엔진은 `execution.ai_message` 를
 * 보내지 않고 같은 대기만 새 `execution.waiting_for_input` 으로 다시 보낸다([응답](CLE-NODE-SOP-CARD#응답)). 엔진의 출력
 * 정규화(`adaptHandlerReturn`)는 모르는 최상위 필드를 버리므로 노드 출력 · 캐시 · DB 에 남지 않는다.
 */
export const SOP_TURN_SKIPPED_FIELD = '_sopTurnSkipped';

/**
 * 핸들러 반환의 최상위 내부 필드. 승인 요청의 결정을 받았지만 고객에게 알릴 글이 없는 턴에만 `true` 로 싣는다(이미 끝난 요청
 * 건에 온 결정). 엔진은 `execution.ai_message` 를 보내지 않는다. 상태 · 턴 번호 · 추적은 보통 턴처럼 저장한다.
 */
export const SOP_NO_REPLY_FIELD = '_sopNoReply';

export interface SopPendingConfirmationValue {
  name: string;
  label: string;
  value: unknown;
  source: string;
  /** `llm-composed` · `user-classified` */
  aiGenerated: boolean;
  /** 의미 검증에서 떨어진 글 */
  needsCheck: boolean;
  editable: boolean;
}

export interface SopPendingConfirmation {
  caseId: string;
  /** 보류 action ID. 응답 `formData` 의 `actionId` */
  actionId: string;
  /** 카드를 만든 승인 버전 */
  version: number;
  procedureName: string;
  actionKind: 'create' | 'update' | 'delete';
  level: 'confirm' | 'approve';
  /** 수준을 올린 이유. 올리지 않았으면 키가 없다 */
  raisedBy?: string;
  /** null 이면 요약 없음 표시 */
  summary: string | null;
  values: SopPendingConfirmationValue[];
  /**
   * 고객이 고를 수 있는 결정. 담당자의 승인을 기다리는 카드에만 있고 취소만 싣는다. 없으면 셋 다 받는다
   * (CLE-NODE-SOP-CARD 「확인 카드」).
   */
  allowedDecisions?: SopCardDecision[];
}

export interface SopPendingChoice {
  caseId: string;
  options: Array<{ procedureId: string; label: string }>;
}

export interface SopPendingPrompts {
  pendingConfirmations: SopPendingConfirmation[];
  pendingChoices: SopPendingChoice[];
}

export const EMPTY_SOP_PROMPTS: Readonly<SopPendingPrompts> = Object.freeze({
  pendingConfirmations: [],
  pendingChoices: [],
});

/** 고객이 카드에서 고칠 수 있는 값의 출처. `api` · `previous-output` 값은 고칠 수 없다. */
const EDITABLE_SOURCES: ReadonlySet<SopValueSource> = new Set<SopValueSource>([
  'user',
  'user-classified',
  'llm-composed',
  'default',
]);

/**
 * 턴 결과의 확인 카드를 대기 출력 모양으로 바꾼다. 카드 순서(요청 건을 만든 순서)를 그대로 둔다. 노드는 값을 더하거나
 * 고치지 않는다.
 *
 * 읽기(`read`) 카드는 싣지 않는다. 턴 처리는 쓰기 action 에만 카드를 만들어서 실제로는 생기지 않는다. 카드 모양의
 * `actionKind` 가 쓰기 세 값만 받기 때문에 걸러 둔다.
 */
export function toPendingConfirmations(
  cards: readonly SopConfirmCard[],
): SopPendingConfirmation[] {
  const out: SopPendingConfirmation[] = [];
  for (const card of cards) {
    if (card.effect === 'read') continue;
    out.push({
      caseId: card.caseId,
      actionId: card.actionId,
      version: card.version,
      procedureName: card.procedureLabel,
      actionKind: card.effect,
      level: card.level,
      ...(card.raisedBy !== null ? { raisedBy: card.raisedBy } : {}),
      summary: card.summary,
      values: Object.entries(card.params).map(([name, param]) => ({
        name,
        label: param.label,
        value: param.value,
        source: param.source,
        aiGenerated: param.aiGenerated,
        needsCheck: param.needsReview,
        editable: EDITABLE_SOURCES.has(param.source),
      })),
      ...(card.allowedDecisions
        ? { allowedDecisions: [...card.allowedDecisions] }
        : {}),
    });
  }
  return out;
}

/** 턴 결과의 선택지를 대기 출력 모양으로 바꾼다. */
export function toPendingChoices(
  choices: readonly SopChoicePrompt[],
): SopPendingChoice[] {
  return choices.map((choice) => ({
    caseId: choice.caseId,
    options: choice.options.map((option) => ({
      procedureId: option.procedureId,
      label: option.label,
    })),
  }));
}

/**
 * 재개 상태에서 직전 대기에 보인 카드 · 선택지를 읽는다. 키가 없거나 모양이 맞지 않는 항목은 버린다. 엔진이 직전 대기
 * 출력에서 되돌려 넣은 값이라 출처는 서버지만, 저장된 행을 읽는 값이므로 모양을 다시 본다.
 */
export function readPendingPrompts(
  source: Record<string, unknown>,
): SopPendingPrompts {
  const confirmations = source[SOP_PENDING_CONFIRMATIONS_KEY];
  const choices = source[SOP_PENDING_CHOICES_KEY];
  return {
    pendingConfirmations: Array.isArray(confirmations)
      ? (confirmations as unknown[]).filter(isPendingConfirmation)
      : [],
    pendingChoices: Array.isArray(choices)
      ? (choices as unknown[]).filter(isPendingChoice)
      : [],
  };
}

/**
 * 카드를 보이고 있는 요청 건이 있는가. 카드 응답은 이 요청 건이 있을 때만 턴을 돌린다. 담당자의 승인을 기다리는 요청 건도
 * 고객이 카드에서 취소할 수 있다.
 */
export function hasPendingConfirmation(state: SopRunnerState): boolean {
  return state.cases.some(
    (item) =>
      (item.status === 'awaiting_confirm' ||
        item.status === 'awaiting_approval') &&
      item.pendingAction !== null,
  );
}

/**
 * 메시지 원문을 보여 준 선택지와 견준다([선택지](CLE-NODE-SOP-CARD#선택지)). 앞뒤 공백을 지운 값이 선택지 문구 하나와
 * 같으면 그 요청 건과 절차를 돌려준다. 같은 문구가 두 요청 건에 있거나 맞는 문구가 없으면 null 이고, 노드는 메시지로
 * 넘긴다.
 */
export function matchChoice(
  text: string,
  choices: readonly SopPendingChoice[],
): { caseId: string; procedureId: string } | null {
  const needle = text.trim();
  if (needle === '') return null;
  const matched = new Map<string, string>();
  for (const choice of choices) {
    for (const option of choice.options) {
      if (option.label !== needle) continue;
      const seen = matched.get(choice.caseId);
      // 한 요청 건 안에서 문구가 겹치면 어느 절차인지 정할 수 없다.
      if (seen !== undefined && seen !== option.procedureId) return null;
      matched.set(choice.caseId, option.procedureId);
    }
  }
  if (matched.size !== 1) return null;
  const [[caseId, procedureId]] = Array.from(matched.entries());
  return { caseId, procedureId };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPendingConfirmation(
  value: unknown,
): value is SopPendingConfirmation {
  return (
    isRecord(value) &&
    typeof value.caseId === 'string' &&
    typeof value.actionId === 'string' &&
    typeof value.version === 'number' &&
    Array.isArray(value.values)
  );
}

function isPendingChoice(value: unknown): value is SopPendingChoice {
  return (
    isRecord(value) &&
    typeof value.caseId === 'string' &&
    Array.isArray(value.options) &&
    (value.options as unknown[]).every(
      (option) =>
        isRecord(option) &&
        typeof option.procedureId === 'string' &&
        typeof option.label === 'string',
    )
  );
}
