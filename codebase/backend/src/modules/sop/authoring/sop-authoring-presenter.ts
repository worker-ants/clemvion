import type {
  SopAuthoringRunDto,
  SopAuthoringRunSummaryDto,
} from './dto/responses/sop-authoring-run-response.dto';
import type {
  SopAuthoringRunListRow,
  SopAuthoringRunRow,
} from './sop-authoring-run.query';

// 저장한 값을 응답 모양으로 바꾸는 순수 함수. 근거: NERV `CLE-SOP-AUTHOR` 「API」.

export const presentAuthoringRunSummary = (
  row: SopAuthoringRunListRow,
): SopAuthoringRunSummaryDto => ({
  id: row.id,
  status: row.status,
  failureReason: row.failureReason,
  sourceKind: row.sourceKind,
  sourceName: row.sourceName,
  sourceChars: row.sourceChars,
  itemCount: row.itemCount,
  createdAt: row.createdAt.toISOString(),
  finishedAt: row.finishedAt?.toISOString() ?? null,
});

export const presentAuthoringRun = (
  row: SopAuthoringRunRow,
): SopAuthoringRunDto => ({
  ...presentAuthoringRunSummary(row),
  cancelRequested: row.cancelRequested,
  draftRevision: row.draftRevision,
  phase: row.phase,
  phaseDone: row.phaseDone,
  phaseTotal: row.phaseTotal,
  modelConfigId: row.modelConfigId,
  model: row.model,
  inputTokens: row.inputTokens,
  outputTokens: row.outputTokens,
  startedAt: row.startedAt?.toISOString() ?? null,
  proposal: row.proposal,
});
