/**
 * 보강함의 값 집합과 상한. 근거: NERV `CLE-SOP-INBOX` 「상태 전이」 · 「판정」 · 「API」.
 */

export const SOP_INBOX_STATUSES = [
  'new',
  'reviewing',
  'resolved',
  'dismissed',
] as const;
export type SopInboxStatus = (typeof SOP_INBOX_STATUSES)[number];

/** 사람이 고를 수 있는 상태. `resolved` 는 다시 분류만 정한다. */
export const SOP_INBOX_EDITABLE_STATUSES = [
  'new',
  'reviewing',
  'dismissed',
] as const;
export type SopInboxEditableStatus =
  (typeof SOP_INBOX_EDITABLE_STATUSES)[number];

/** 아직 처리하지 않은 상태. 목록의 기본 조건이고 다시 분류할 수 있는 상태다. */
export const SOP_INBOX_OPEN_STATUSES = ['new', 'reviewing'] as const;

export function isOpenInboxStatus(status: SopInboxStatus): boolean {
  return (SOP_INBOX_OPEN_STATUSES as readonly string[]).includes(status);
}

export const SOP_INBOX_STATUS_FILTERS = [
  'open',
  'resolved',
  'dismissed',
  'all',
] as const;
export type SopInboxStatusFilter = (typeof SOP_INBOX_STATUS_FILTERS)[number];

/** 항목의 종류. `unmatched` 이벤트의 `kind` 와 같다. */
export const SOP_INBOX_KINDS = ['concept', 'procedure'] as const;
export type SopInboxKind = (typeof SOP_INBOX_KINDS)[number];

/** 원문이 얼마나 남아 있는가. `cut` 은 저장 상한에서 뒷부분이 잘린 글이다. */
export const SOP_INBOX_TEXT_STATES = ['full', 'cut', 'missing'] as const;
export type SopInboxTextState = (typeof SOP_INBOX_TEXT_STATES)[number];

/** 판정한 다시 분류 결과. 실패는 판정이 아니라서 넣지 않는다. */
export const SOP_INBOX_RESULTS = [
  'procedure_found',
  'undecided',
  'concept_only',
  'none',
  'human',
  'end',
] as const;
export type SopInboxResult = (typeof SOP_INBOX_RESULTS)[number];

/** `sop_inbox_item.result` 에 있을 수 있는 값. `failed` 는 실패도 결과로 적던 때의 행에만 있다. */
export type SopInboxResultColumn = SopInboxResult | 'failed';

/** 다시 분류 요청의 응답에 싣는 결과. `failed` 는 이유만 저장하고 `skipped` 는 저장하지 않는다. */
export const SOP_INBOX_OUTCOMES = [
  ...SOP_INBOX_RESULTS,
  'failed',
  'skipped',
] as const;
export type SopInboxOutcome = (typeof SOP_INBOX_OUTCOMES)[number];

/** 절차집이 메시지를 받았다고 보는 결과. 이 결과만 상태를 `resolved` 로 바꾼다. */
export const SOP_INBOX_RESOLVING_RESULTS: readonly SopInboxResult[] = [
  'procedure_found',
  'undecided',
];

export const SOP_INBOX_FAILURE_REASONS = [
  'provider_error',
  'invalid_answer',
  'narrow_failed',
  'model_unavailable',
  'time_limit',
] as const;
export type SopInboxFailureReason = (typeof SOP_INBOX_FAILURE_REASONS)[number];

export const SOP_INBOX_SKIP_REASONS = [
  'not_found',
  'not_open',
  'in_progress',
  'no_input',
] as const;
export type SopInboxSkipReason = (typeof SOP_INBOX_SKIP_REASONS)[number];

export const SOP_INBOX_OUTCOME_REASONS = [
  ...SOP_INBOX_FAILURE_REASONS,
  ...SOP_INBOX_SKIP_REASONS,
] as const;

/** 상태 변경에서 항목을 건너뛴 이유 */
export const SOP_INBOX_CHANGE_SKIP_REASONS = [
  'not_found',
  'status_changed',
] as const;
export type SopInboxChangeSkipReason =
  (typeof SOP_INBOX_CHANGE_SKIP_REASONS)[number];

export const SOP_INBOX_SIMILARITY_STATES = [
  'ready',
  'pending',
  'unavailable',
] as const;
export type SopInboxSimilarityState =
  (typeof SOP_INBOX_SIMILARITY_STATES)[number];

export const SOP_INBOX_EMBED_STATES = [
  'done',
  'unavailable',
  'failed',
] as const;
export type SopInboxEmbedState = (typeof SOP_INBOX_EMBED_STATES)[number];

/** 목록 한 번에 읽는 항목 수. 상태 변경 한 번의 상한이기도 하다. */
export const SOP_INBOX_LIST_LIMIT = 300;
/** 임베딩 계산 한 번의 상한 */
export const SOP_INBOX_EMBED_LIMIT = 100;
/** 다시 분류 한 번의 상한 */
export const SOP_INBOX_RECLASSIFY_LIMIT = 20;
export const SOP_INBOX_DISMISS_REASON_MAX = 500;

/**
 * 같은 묶음으로 보는 코사인 유사도의 기준값. agent-demo 에서 가져온 출발점이고 한국어 고객 발화로 재서 정한 값이 아니다.
 */
export const SOP_INBOX_SIMILARITY_THRESHOLD = 0.75;
