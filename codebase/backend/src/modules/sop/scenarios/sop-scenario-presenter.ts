import { redactStoredDataForResponse } from '../../../shared/utils/redact-stored-error';
import { isMaskedMarker } from '../../../shared/utils/sanitize-error-message';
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
import type {
  SopScenarioActualDto,
  SopScenarioTurnResultDto,
} from './dto/responses/sop-scenario-turn-response.dto';
import type { SopScenarioStoredTurn } from './sop-scenario-play';
import { redactSopScenarioFailures } from './sop-scenario-redact';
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
    turns: (redactStoredDataForResponse(row.turns) ?? []).map(
      presentScenarioTurn,
    ),
  };
}

/** 저장할 때 크기 상한으로 빠진 필드를 null 로 채운다. 기대와 다른 항목은 가리지 않고 저장한 옛 행이 있어 여기서도 가린다. */
export function presentScenarioTurn(
  turn: SopScenarioStoredTurn,
): SopScenarioTurnResultDto {
  return {
    input: turn.input ?? null,
    reply: turn.reply ?? null,
    actual: turn.actual ? presentScenarioActual(turn.actual) : null,
    judged: turn.judged ?? null,
    failures: turn.failures
      ? redactSopScenarioFailures(turn.failures).map(
          ({ path, expected, actual }) => ({
            path,
            expected: expected ?? null,
            actual: actual ?? null,
          }),
        )
      : null,
    toolCalls: turn.toolCalls ?? null,
    usage: turn.usage ?? null,
    stop: turn.stop ?? null,
    truncated: turn.truncated ?? [],
  };
}

/**
 * 필요 값의 이름이 자격 증명 이름이면 마스킹이 `{ value, source }` 를 통째로 마커 글로 바꾼다. 그런 값도 선언한 모양으로
 * 돌려준다. 출처는 함께 가려져 알 수 없다.
 */
function presentScenarioActual(
  actual: NonNullable<SopScenarioStoredTurn['actual']>,
): SopScenarioActualDto {
  return {
    ...actual,
    cases: actual.cases.map((item) => ({
      ...item,
      collected: Object.fromEntries(
        Object.entries(item.collected).map(([name, got]) => [
          name,
          isMaskedMarker(got) ? { value: got, source: null } : got,
        ]),
      ),
    })),
  };
}
