import { redactStoredDataForResponse } from '../../../shared/utils/redact-stored-error';
import {
  type UserNames,
  userRef,
} from '../procedure-books/procedure-book-presenter';
import type {
  SopScenarioDto,
  SopScenarioListItemDto,
  SopScenarioResultSummaryDto,
  SopScenarioTargetDto,
} from './dto/responses/sop-scenario-response.dto';
import type {
  SopScenarioResultDto,
  SopScenarioRunDto,
} from './dto/responses/sop-scenario-run-response.dto';
import type {
  SopScenarioResultDetailRow,
  SopScenarioRunItemRow,
  SopScenarioRunRow,
} from './sop-scenario-run.query';
import type { SopScenario } from './sop-scenario.entity';
import type {
  SopScenarioListRow,
  SopScenarioResultRow,
  SopScenarioTargetRow,
} from './sop-scenario.query';

// 저장한 값을 응답 모양으로 바꾸는 순수 함수. 근거: NERV `CLE-SOP-SCENARIO` 「API」.

export function presentScenarioTarget({
  draftRevision,
  version,
}: SopScenarioTargetRow): SopScenarioTargetDto {
  if (draftRevision !== null) return { kind: 'draft', draftRevision };
  if (version !== null) return { kind: 'version', version };
  throw new Error('scenario run has no target');
}

export function presentResultSummary(
  row: SopScenarioResultRow,
): SopScenarioResultSummaryDto {
  return {
    id: row.id,
    runId: row.runId,
    status: row.status,
    stopReason: row.stopReason,
    target: presentScenarioTarget(row),
    scenarioRevision: row.scenarioRevision,
    model: row.model,
    requestedAt: row.requestedAt.toISOString(),
  };
}

/** `results` 는 새것부터 온 끝난 결과다. 마지막 결과에는 `skipped` 를 넣지 않는다. */
export function presentScenarioListItem(
  row: SopScenarioListRow,
  results: readonly SopScenarioResultRow[],
  names: UserNames,
): SopScenarioListItemDto {
  const judged = results.filter(
    (result) => result.scenarioId === row.id && result.status !== 'skipped',
  );
  const last = (target: SopScenarioTargetDto['kind']) => {
    const found = judged.find(
      (result) => presentScenarioTarget(result).kind === target,
    );
    return found === undefined ? null : presentResultSummary(found);
  };
  return {
    id: row.id,
    name: row.name,
    revision: row.revision,
    turnCount: row.turnCount,
    updatedBy: userRef(row.updatedBy, names),
    updatedAt: row.updatedAt.toISOString(),
    activeRunId: row.activeRunId,
    lastDraftResult: last('draft'),
    lastVersionResult: last('version'),
  };
}

export function presentScenario(
  scenario: SopScenario,
  results: readonly SopScenarioResultRow[],
  names: UserNames,
): SopScenarioDto {
  return {
    id: scenario.id,
    name: scenario.name,
    revision: scenario.revision,
    definition: scenario.definition,
    createdBy: userRef(scenario.createdBy, names),
    updatedBy: userRef(scenario.updatedBy, names),
    createdAt: scenario.createdAt.toISOString(),
    updatedAt: scenario.updatedAt.toISOString(),
    results: results.map(presentResultSummary),
  };
}

export function presentScenarioRun(
  row: SopScenarioRunRow,
  items: readonly SopScenarioRunItemRow[],
): SopScenarioRunDto {
  return {
    id: row.id,
    status: row.status,
    failureReason: row.failureReason,
    target: presentScenarioTarget(row),
    modelConfigId: row.modelConfigId,
    model: row.model,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cancelRequested: row.cancelRequested,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    results: items.map((item) => ({ ...item })),
  };
}

/** 턴별 결과는 추적 조회와 같은 마스킹을 거친다. 시나리오 정의는 적은 그대로 돌려준다. */
export function presentScenarioResult(
  row: SopScenarioResultDetailRow,
): SopScenarioResultDto {
  return {
    ...presentResultSummary(row),
    scenarioId: row.scenarioId,
    scenarioName: row.scenarioName,
    definition: row.definition,
    turns: redactStoredDataForResponse(row.turns) ?? [],
  };
}
