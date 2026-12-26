import type { SopAuthoringItem, SopAuthoringRun, SopAuthoringRunSummary } from "@/lib/api/sop-authoring";

/** 작성 어시스턴트 화면 테스트가 함께 쓰는 픽스처. 테스트 파일이 아니라 vitest 가 따로 돌리지 않는다. */

const makeItem = (
  over: Pick<SopAuthoringItem, "key" | "kind" | "definition"> & Partial<SopAuthoringItem>,
): SopAuthoringItem => ({
  conceptKeys: [],
  guideKeys: [],
  existingConceptIds: [],
  evidence: [{ text: "환불은 7일 안에 접수한다.", section: "환불", page: null }],
  droppedQuoteCount: 0,
  truncated: false,
  problems: [],
  ...over,
});

export const makeProcedure = (over: Partial<SopAuthoringItem> = {}): SopAuthoringItem =>
  makeItem({
    key: "procedure-1",
    kind: "procedure",
    definition: {
      id: "refund",
      label: "환불 접수",
      entry: true,
      semanticCondition: "환불을 요청한 경우",
      needs: {},
      automation: "approve",
      action: { toolId: "refund.create", type: "create", params: {}, idempotencyKey: [] },
      guides: { inject: [] },
    },
    conceptKeys: ["concept-1"],
    guideKeys: ["guide-1"],
    ...over,
  });

export const makeConcept = (over: Partial<SopAuthoringItem> = {}): SopAuthoringItem =>
  makeItem({
    key: "concept-1",
    kind: "concept",
    definition: { id: "inq.refund", classId: "문의유형", label: "환불 문의", description: "환불을 묻는 말" },
    ...over,
  });

export const makeGuide = (over: Partial<SopAuthoringItem> = {}): SopAuthoringItem =>
  makeItem({
    key: "guide-1",
    kind: "guide",
    definition: { id: "kb.refund", title: "환불 기한", body: "환불은 7일 안에 접수한다.", acl: { roles: [] } },
    evidence: [{ text: "환불은 7일 안에 접수한다.", section: null, page: 3 }],
    ...over,
  });

export const makeSummary = (over: Partial<SopAuthoringRunSummary> = {}): SopAuthoringRunSummary => ({
  id: "run-1",
  status: "completed",
  failureReason: null,
  sourceKind: "pdf",
  sourceName: "refund-policy.pdf",
  sourceChars: 1200,
  itemCount: 3,
  createdAt: "2026-12-26T01:00:00.000Z",
  finishedAt: "2026-12-26T01:01:00.000Z",
  ...over,
});

export const makeRun = (over: Partial<SopAuthoringRun> = {}): SopAuthoringRun => ({
  ...makeSummary(),
  cancelRequested: false,
  draftRevision: 7,
  phase: "assembling",
  phaseDone: 3,
  phaseTotal: 3,
  modelConfigId: "model-1",
  model: "stub-model",
  inputTokens: 1200,
  outputTokens: 340,
  startedAt: "2026-12-26T01:00:01.000Z",
  proposal: {
    items: [makeProcedure(), makeConcept(), makeGuide()],
    neededTools: [],
    droppedItemCount: 0,
    unreadParts: [],
  },
  ...over,
});
