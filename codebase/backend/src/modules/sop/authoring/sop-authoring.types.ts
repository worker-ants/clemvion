/** 작성 실행과 제안의 모양. 근거: NERV `CLE-SOP-AUTHOR` 「데이터 모델」, `CLE-SOP-AUTHOR-PROPOSAL` 「제안의 모양」. */

export const SOP_AUTHORING_RUN_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
] as const;
export type SopAuthoringRunStatus = (typeof SOP_AUTHORING_RUN_STATUSES)[number];

export const SOP_AUTHORING_FAILURE_REASONS = [
  'source_expired',
  'model_error',
  'timeout',
  'interrupted',
  'internal_error',
] as const;
export type SopAuthoringFailureReason =
  (typeof SOP_AUTHORING_FAILURE_REASONS)[number];

export const SOP_AUTHORING_SOURCE_KINDS = ['text', 'md', 'txt', 'pdf'] as const;
export type SopAuthoringSourceKind =
  (typeof SOP_AUTHORING_SOURCE_KINDS)[number];

export const SOP_AUTHORING_PHASES = [
  'outlining',
  'filling',
  'assembling',
] as const;
export type SopAuthoringPhase = (typeof SOP_AUTHORING_PHASES)[number];

/** 지금 단계와 그 단계에서 마친 수 */
export interface SopAuthoringProgress {
  phase: SopAuthoringPhase | null;
  done: number;
  total: number;
}

export interface SopAuthoringUsage {
  input: number;
  output: number;
}

/** PDF 쪽 하나의 글이 원문에서 시작하는 자리 */
export interface SopAuthoringPageStart {
  page: number;
  start: number;
}

/** 모델에 물을 원문. DB 에 저장하지 않고 Redis 에 잠깐만 둔다. */
export interface SopAuthoringSourceText {
  text: string;
  /** PDF 가 아니면 빈 배열 */
  pages: SopAuthoringPageStart[];
}

/** 받은 글이나 파일을 읽은 결과 */
export interface SopAuthoringSource extends SopAuthoringSourceText {
  kind: SopAuthoringSourceKind;
  /** 올린 파일의 이름. 붙여 넣은 글이면 null */
  name: string | null;
  chars: number;
}

/* ─────────── 제안 ─────────── */

/** 제안에 놓는 순서이기도 하다. */
export const SOP_AUTHORING_ITEM_KINDS = [
  'procedure',
  'concept',
  'guide',
] as const;
export type SopAuthoringItemKind = (typeof SOP_AUTHORING_ITEM_KINDS)[number];

export const SOP_AUTHORING_PROBLEM_CODES = [
  'SOP_AUTHORING_EVIDENCE_NOT_FOUND',
  'SOP_AUTHORING_NUMBER_NOT_IN_EVIDENCE',
  'SOP_AUTHORING_ITEM_NOT_FILLED',
  'SOP_AUTHORING_ITEM_INVALID',
] as const;
export type SopAuthoringProblemCode =
  (typeof SOP_AUTHORING_PROBLEM_CODES)[number];

/** 고를 수 없는 이유. 화면은 `code` 로 문장을 고른다. */
export interface SopAuthoringProblem {
  code: SopAuthoringProblemCode;
  params: { numbers?: string[] };
}

/** 원문에서 잘라 낸 근거 문장 */
export interface SopAuthoringEvidence {
  text: string;
  /** 절 제목. 없으면 null */
  section: string | null;
  /** PDF 의 쪽. PDF 가 아니면 null */
  page: number | null;
}

export interface SopAuthoringItem {
  /** 작성 실행 안에서 항목을 가리키는 값 */
  key: string;
  kind: SopAuthoringItemKind;
  /** 정의 형식의 절차 · 인스턴스 · 안내 문서. 다른 제안 항목을 가리키는 칸은 비운다. */
  definition: Record<string, unknown>;
  /** 절차가 이을 제안 개념의 `key` */
  conceptKeys: string[];
  /** 절차에 넣을 제안 안내 문서의 `key` */
  guideKeys: string[];
  /** 절차가 이을, 저장된 초안의 개념 ID */
  existingConceptIds: string[];
  evidence: SopAuthoringEvidence[];
  /** 원문에서 찾지 못해 버린 인용문의 수 */
  droppedQuoteCount: number;
  /** 안내 문서에서 길이 때문에 뺀 문장이 있는가 */
  truncated: boolean;
  /** 비어 있어야 고를 수 있다. */
  problems: SopAuthoringProblem[];
}

/** 절차집에 맞는 계약이 없는 도구 */
export interface SopAuthoringNeededTool {
  name: string;
  purpose: string;
  itemKeys: string[];
}

/** 후보를 뽑지 못한 조각의 자리 */
export interface SopAuthoringUnreadPart {
  section: string | null;
  page: number | null;
}

export interface SopAuthoringProposal {
  items: SopAuthoringItem[];
  neededTools: SopAuthoringNeededTool[];
  /** 상한을 넘어 뺀 후보의 수 */
  droppedItemCount: number;
  unreadParts: SopAuthoringUnreadPart[];
}
