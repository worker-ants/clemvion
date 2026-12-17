/**
 * SOP 확인 카드 응답(`submit_form` 의 `formData`) 형식 검사([확인 카드와 선택지 「응답」](CLE-NODE-SOP-CARD#응답)).
 *
 * 명령 경계(엔진의 `submit_form` 사전 검증)와 핸들러의 runner 입력 변환이 같은 규칙을 쓴다. 형식이 틀리면 명령 경계가
 * `VALIDATION_ERROR` 로 거부한다(EIA `400`, WS ack `errorCode`). 키가 지금 보류 중인 카드와 다르기만 한 응답은 형식이
 * 맞는 응답이라 여기서 거부하지 않는다. 어느 카드를 다시 보일지는 노드가 정한다.
 *
 * 빠진 키를 대기 중인 카드에서 채우지 않는다. 카드가 여럿이면 어느 카드인지 정할 수 없다.
 */

export type SopCardDecision = 'confirm' | 'cancel' | 'modify';

export interface SopCardResponse {
  decision: SopCardDecision;
  caseId: string;
  actionId: string;
  version: number;
  /** `modify` 일 때만 runner 에 넘긴다 */
  changes?: Record<string, unknown>;
}

export type SopCardResponseCheck =
  | { ok: true; value: SopCardResponse }
  | { ok: false; field: string; message: string };

const DECISIONS: ReadonlySet<string> = new Set(['confirm', 'cancel', 'modify']);

/** 카드 응답 `formData` 를 검사한다. 처음 걸린 키 하나를 돌려준다(EIA `details[].field`). */
export function checkSopCardResponse(formData: unknown): SopCardResponseCheck {
  const form = isRecord(formData) ? formData : {};
  if (typeof form.decision !== 'string' || !DECISIONS.has(form.decision)) {
    return fail('decision', 'decision must be one of confirm, cancel, modify.');
  }
  if (typeof form.caseId !== 'string') {
    return fail('caseId', 'caseId must be a string.');
  }
  if (typeof form.actionId !== 'string') {
    return fail('actionId', 'actionId must be a string.');
  }
  if (typeof form.version !== 'number' || !Number.isInteger(form.version)) {
    return fail('version', 'version must be an integer.');
  }
  if (form.changes !== undefined && !isRecord(form.changes)) {
    return fail('changes', 'changes must be an object.');
  }
  const decision = form.decision as SopCardDecision;
  return {
    ok: true,
    value: {
      decision,
      caseId: form.caseId,
      actionId: form.actionId,
      version: form.version,
      ...(decision === 'modify' && form.changes !== undefined
        ? { changes: form.changes }
        : {}),
    },
  };
}

function fail(field: string, message: string): SopCardResponseCheck {
  return { ok: false, field, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
