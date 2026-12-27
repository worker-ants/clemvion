/** 보강함 응답 만들기. 근거: NERV `CLE-SOP-INBOX` 「응답」. */
import { redactStoredDataForResponse } from '../../../shared/utils/redact-stored-error';
import type { SopBookVersion } from '../runner';
import type {
  SopInboxGroupDto,
  SopInboxItemDto,
  SopInboxResultDto,
  SopInboxTargetRefDto,
} from './dto/responses/sop-inbox-response.dto';
import type { SopInboxGroup } from './sop-inbox-grouping';
import type {
  SopInboxEntry,
  SopInboxStoredResult,
} from './sop-inbox-item.query';

/** 최신 승인 버전의 개념 · 절차 이름. 버전에 없는 ID 는 ID 를 그대로 보인다. */
export class SopInboxLabels {
  private readonly concepts: ReadonlyMap<string, string>;
  private readonly procedures: ReadonlyMap<string, string>;

  constructor(version: SopBookVersion | null) {
    this.concepts = labelsOf(version?.book.concepts);
    this.procedures = labelsOf(version?.book.procedures);
  }

  concept(id: string | null): SopInboxTargetRefDto | null {
    return refOf(id, this.concepts);
  }

  procedure(id: string | null): SopInboxTargetRefDto | null {
    return refOf(id, this.procedures);
  }

  /** 절차 이름. 버전에 없으면 null */
  procedureLabel(id: string): string | null {
    return this.procedures.get(id) ?? null;
  }
}

function labelsOf(
  items: readonly { id: string; label: string }[] | undefined,
): ReadonlyMap<string, string> {
  return new Map((items ?? []).map((item) => [item.id, item.label]));
}

function refOf(
  id: string | null,
  labels: ReadonlyMap<string, string>,
): SopInboxTargetRefDto | null {
  return id === null ? null : { id, label: labels.get(id) ?? id };
}

export function presentInboxGroup(
  group: SopInboxGroup<SopInboxEntry>,
  labels: SopInboxLabels,
): SopInboxGroupDto {
  return {
    kind: group.kind,
    concept: labels.concept(group.conceptId),
    items: group.items.map((entry) => presentItem(entry, labels)),
  };
}

function presentItem(
  entry: SopInboxEntry,
  labels: SopInboxLabels,
): SopInboxItemDto {
  return {
    id: entry.id,
    status: entry.status,
    dismissReason: entry.dismissReason,
    // 원문은 추적 이벤트의 저장 값이라 추적 조회 API 와 같은 마스킹을 거친다
    text: redactStoredDataForResponse<string>(entry.text),
    textState: entry.textState,
    at: entry.at.toISOString(),
    bookVersion: entry.bookVersion,
    workflowId: entry.workflowId,
    executionId: entry.executionId,
    sessionId: entry.sessionId,
    turnIndex: entry.turnIndex,
    changedBy: entry.changedBy,
    changedAt: entry.changedAt?.toISOString() ?? null,
    result: entry.result && presentResult(entry.result, labels),
    lastFailureReason: entry.lastFailureReason,
  };
}

function presentResult(
  result: SopInboxStoredResult,
  labels: SopInboxLabels,
): SopInboxResultDto {
  return {
    outcome: result.outcome,
    version: result.version,
    concept: labels.concept(result.conceptId),
    procedure: labels.procedure(result.procedureId),
    at: result.at.toISOString(),
  };
}
