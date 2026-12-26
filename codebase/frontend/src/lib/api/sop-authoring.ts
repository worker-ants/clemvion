import { apiClient } from "./client";
import { unwrap } from "./unwrap";

/**
 * 절차집 작성 어시스턴트 API 클라이언트. 응답 형태는 CLE-SOP-AUTHOR 「API」와 백엔드 `modules/sop/authoring` 을 따른다.
 *
 * 작성 실행은 규정 문서 하나를 읽어 절차 · 개념 · 안내 문서의 제안을 만드는 일이다. 서버는 초안을 바꾸지 않는다. 고른
 * 항목은 화면이 편집 중인 초안에 더한다.
 */

/** 서버 `sop-authoring.config.ts` 의 기본값 · 상수와 같다. 글자 수 상한은 서버 설정으로 바뀔 수 있어 안내에만 쓴다. */
export const SOP_AUTHORING_SOURCE_MAX_CHARS = 30_000;
export const SOP_AUTHORING_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const SOP_AUTHORING_PDF_MAX_PAGES = 50;
export const SOP_AUTHORING_FILE_EXTENSIONS = [".md", ".txt", ".pdf"] as const;

export const SOP_AUTHORING_ERROR_CODES = {
  runInProgress: "SOP_AUTHORING_RUN_IN_PROGRESS",
  sourceEmpty: "SOP_AUTHORING_SOURCE_EMPTY",
  sourceTooLong: "SOP_AUTHORING_SOURCE_TOO_LONG",
  fileUnreadable: "SOP_AUTHORING_FILE_UNREADABLE",
  invalidFileType: "INVALID_FILE_TYPE",
  payloadTooLarge: "PAYLOAD_TOO_LARGE",
  defaultModelMissing: "MODEL_CONFIG_DEFAULT_MISSING",
  modelNotFound: "MODEL_CONFIG_NOT_FOUND",
  notFound: "RESOURCE_NOT_FOUND",
  unavailable: "SERVICE_UNAVAILABLE",
} as const;

export type SopAuthoringRunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type SopAuthoringFailureReason =
  | "source_expired"
  | "model_error"
  | "timeout"
  | "interrupted"
  | "internal_error";
export type SopAuthoringPhase = "outlining" | "filling" | "assembling";

export const SOP_AUTHORING_ITEM_KINDS = ["procedure", "concept", "guide"] as const;
export type SopAuthoringItemKind = (typeof SOP_AUTHORING_ITEM_KINDS)[number];

export type SopAuthoringProblemCode =
  | "SOP_AUTHORING_EVIDENCE_NOT_FOUND"
  | "SOP_AUTHORING_NUMBER_NOT_IN_EVIDENCE"
  | "SOP_AUTHORING_ITEM_NOT_FILLED"
  | "SOP_AUTHORING_ITEM_INVALID";

export interface SopAuthoringProblem {
  code: SopAuthoringProblemCode;
  params: { numbers?: string[] };
}

/** 원문에서 잘라 낸 근거 문장 */
export interface SopAuthoringEvidence {
  text: string;
  section: string | null;
  /** PDF 가 아니면 null */
  page: number | null;
}

export interface SopAuthoringItem {
  key: string;
  kind: SopAuthoringItemKind;
  /** 절차집 정의 형식의 절차 · 인스턴스 · 안내 문서. 다른 제안 항목을 가리키는 칸은 비어 있다. */
  definition: Record<string, unknown>;
  conceptKeys: string[];
  guideKeys: string[];
  /** 저장된 초안의 개념 ID */
  existingConceptIds: string[];
  evidence: SopAuthoringEvidence[];
  droppedQuoteCount: number;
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

export interface SopAuthoringProposal {
  items: SopAuthoringItem[];
  neededTools: SopAuthoringNeededTool[];
  /** 상한을 넘어 뺀 항목의 수 */
  droppedItemCount: number;
  unreadParts: { section: string | null; page: number | null }[];
}

export interface SopAuthoringRunSummary {
  id: string;
  status: SopAuthoringRunStatus;
  failureReason: SopAuthoringFailureReason | null;
  sourceKind: "text" | "md" | "txt" | "pdf";
  /** 붙여 넣은 글이면 null */
  sourceName: string | null;
  sourceChars: number;
  itemCount: number | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface SopAuthoringRun extends SopAuthoringRunSummary {
  cancelRequested: boolean;
  draftRevision: number | null;
  phase: SopAuthoringPhase | null;
  phaseDone: number;
  phaseTotal: number;
  modelConfigId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  startedAt: string | null;
  proposal: SopAuthoringProposal | null;
}

/** 글과 파일 가운데 하나만 보낸다. */
export interface SopAuthoringRunInput {
  source: { text: string } | { file: File };
  /** 주지 않으면 워크스페이스 기본 모델을 쓴다. */
  modelConfigId?: string;
}

/** 절차집 상세 쿼리 키(`["procedure-books", "detail", id]`)와 겹치지 않는다. */
export function sopAuthoringQueryPrefix(bookId: string) {
  return ["procedure-books", "authoring", bookId] as const;
}

const base = (bookId: string) => `/procedure-books/${encodeURIComponent(bookId)}/authoring-runs`;
const runPath = (bookId: string, runId: string) => `${base(bookId)}/${encodeURIComponent(runId)}`;

export const sopAuthoringApi = {
  /** 절차집에 끝나지 않은 작성 실행이 있으면 409 `SOP_AUTHORING_RUN_IN_PROGRESS` 다. */
  async start(bookId: string, { source, modelConfigId }: SopAuthoringRunInput): Promise<SopAuthoringRun> {
    const form = new FormData();
    if ("file" in source) form.append("file", source.file);
    else form.append("text", source.text);
    if (modelConfigId) form.append("modelConfigId", modelConfigId);
    return unwrap<SopAuthoringRun>(
      await apiClient.post(base(bookId), form, { headers: { "Content-Type": "multipart/form-data" } }),
    );
  },

  /** 남아 있는 작성 실행. 새것부터 온다. */
  async list(bookId: string): Promise<{ items: SopAuthoringRunSummary[] }> {
    return unwrap<{ items: SopAuthoringRunSummary[] }>(await apiClient.get(base(bookId)));
  },

  async get(bookId: string, runId: string): Promise<SopAuthoringRun> {
    return unwrap<SopAuthoringRun>(await apiClient.get(runPath(bookId, runId)));
  },

  /** 이미 끝난 작성 실행이면 아무것도 바꾸지 않고 그대로 돌려준다. */
  async cancel(bookId: string, runId: string): Promise<SopAuthoringRun> {
    return unwrap<SopAuthoringRun>(await apiClient.post(`${runPath(bookId, runId)}/cancel`));
  },
};
