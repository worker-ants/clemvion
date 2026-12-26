/**
 * runner 상태의 처음 값과 체크포인트 직렬화. 체크포인트에는 허용 목록의 필드만 싣는다.
 * 근거: NERV `CLE-SOP-TURN-RESIL` 「체크포인트」 「저장하는 것」 「저장하지 않는 것」.
 *
 * 실행 식별 필드 · principal · 연결 맵 · 모델 설정 · 절차집 본문 · 벡터는 상태에 넣지 않는다. 허용 목록은
 * 아래 스키마이고 스키마에 없는 키는 직렬화에서 빠진다. 값(`value`) · 넘김 사실(`detail`)처럼 내용이 정해지지
 * 않은 자리는 JSON 값만 남긴다.
 */
import { z } from 'zod';
import {
  SOP_APPROVAL_RESULTS,
  SOP_APPROVAL_STATUSES,
  type SopRunnerState,
} from './sop-runner.types';

/**
 * runner 상태 형식 버전. 노드가 체크포인트의 `sopStateVersion` 으로 싣고 재개할 때 견준다.
 * 상태 모양이 하위 호환되지 않게 바뀌면 올린다.
 */
export const SOP_RUNNER_STATE_VERSION = 1;

const valueSourceSchema = z.enum([
  'user',
  'user-classified',
  'api',
  'previous-output',
  'llm-composed',
  'default',
]);

/** 내용이 정해지지 않은 자리. JSON 으로 옮길 수 있는 값만 남긴다. */
const jsonValueSchema = z.unknown().transform((value) => toJsonValue(value));

/** 내부용 값을 고른 행(`SopCaseValue.pickedRow`). 내부용 필드를 뺀 행이라 상태에 둔다. */
const pickedRowSchema = z.record(z.string(), jsonValueSchema).optional();

/** 읽기 계약의 응답에서 읽은 값의 표시(`SopResponseMark`). 이 칸이 없던 때의 상태에는 표시가 없다. */
const readFromResponseSchema = z.literal(true).optional();

const caseValueSchema = z.object({
  value: jsonValueSchema,
  source: valueSourceSchema,
  evidence: z
    .object({
      start: z.number(),
      end: z.number(),
      from: z.literal('origin').optional(),
    })
    .nullable()
    .optional(),
  needsReview: z.boolean().optional(),
  internal: z.boolean().optional(),
  pickedRow: pickedRowSchema,
  readFromResponse: readFromResponseSchema,
});

const lockKeySchema = z.object({ classId: z.string(), value: z.string() });

const effectSchema = z.enum(['read', 'create', 'update', 'delete']);

const pendingActionSchema = z.object({
  id: z.string(),
  procedureId: z.string(),
  toolContractId: z.string(),
  effect: effectSchema,
  params: z.record(
    z.string(),
    z.object({
      value: jsonValueSchema,
      source: valueSourceSchema,
      label: z.string(),
      aiGenerated: z.boolean(),
      needsReview: z.boolean(),
      internal: z.boolean().optional(),
      pickedRow: pickedRowSchema,
      readFromResponse: readFromResponseSchema,
    }),
  ),
  level: z.enum(['confirm', 'approve']),
  raisedBy: z.string().nullable(),
  version: z.number(),
  checks: z.array(
    z.object({
      kind: z.enum(['semantic', 'intent']),
      target: z.string(),
      verdict: z.enum(['true', 'false', 'undecidable']),
      reason: z.string(),
    }),
  ),
  summary: z.string().nullable(),
  summaryMissing: z.boolean(),
  targetKey: z.array(z.string()),
  api: z.string().nullable().optional(),
});

const actionRecordSchema = z.object({
  procedureId: z.string(),
  toolContractId: z.string(),
  effect: effectSchema,
  ok: z.boolean(),
  replayed: z.boolean(),
  errorClass: z.string().optional(),
  code: z.string().optional(),
  outputNames: z.array(z.string()),
  pendingActionId: z.string().nullable(),
  turn: z.number(),
  confirmedByOutcomeCheck: z.boolean().optional(),
  callSeq: z.number().optional(),
  api: z.string().nullable().optional(),
  mocked: z.boolean().optional(),
});

const askingNeedSchema = z.object({
  need: z.string(),
  offered: z.array(jsonValueSchema).optional(),
});

/**
 * 옛 체크포인트의 `asking` 모양(값 하나와 목록 하나, 값이 null 이면 무엇을 원하는지 묻기). 읽을 때 값 하나짜리
 * 목록으로 바꾸므로 쓰는 쪽은 늘 새 모양(`needs`)만 만든다.
 * 지우는 조건: `sopStateVersion` 을 올리지 않기로 한 승인 결정(NERV `CLE-SOP-TURN-CASE`)이라 버전으로는 가를 수
 * 없다. 재개 체크포인트의 보존 기간이 지나 옛 모양이 남아 있지 않다고 확인된 뒤에 이 스키마를 지운다.
 */
const legacyAskingSchema = z
  .object({
    need: z.string().nullable(),
    offered: z.array(jsonValueSchema).optional(),
  })
  .transform(({ need, offered }) => ({
    needs: need === null ? [] : [{ need, ...(offered ? { offered } : {}) }],
  }));

/** 되묻는 값 목록. 근거: NERV `CLE-SOP-TURN-CASE` 「요청 건」 `asking` 행. */
const askingSchema = z.union([
  z.object({ needs: z.array(askingNeedSchema) }),
  legacyAskingSchema,
]);

const caseSchema = z.object({
  id: z.string(),
  concept: z.string(),
  dependsOn: z.string().nullable(),
  origin: z.object({
    turn: z.number(),
    text: z.string(),
    discarded: z.array(z.string()).optional(),
  }),
  procedureId: z.string().nullable(),
  completedProcedureId: z.string().nullable(),
  requested: z.string().nullable(),
  stated: z.string().nullable(),
  values: z.record(z.string(), caseValueSchema),
  path: z.array(
    z.object({
      procedureId: z.string(),
      kind: z.enum(['entry', 'forward', 'retry', 'reentry']),
      turn: z.number(),
    }),
  ),
  status: z.enum([
    'pending',
    'active',
    'asking',
    'awaiting_choice',
    'awaiting_confirm',
    'awaiting_approval',
    'blocked_on_lock',
    'idle',
    'done',
    'cancelled',
    'handed_off',
  ]),
  counters: z.object({
    reentries: z.number(),
    reasks: z.record(z.string(), z.number()),
    retries: z.number(),
    actionSeq: z.number(),
  }),
  asking: askingSchema.nullable(),
  pendingChoice: z
    .object({
      options: z.array(z.string()),
      excluded: z.array(z.string()),
      version: z.number(),
    })
    .nullable(),
  pendingAction: pendingActionSchema.nullable(),
  actions: z.array(actionRecordSchema),
  handoff: z
    .object({
      reason: z.enum([
        'customer_request',
        'unavailable',
        'approval_required',
        'validation_failed',
        'tool_failed',
        'limit',
      ]),
      detail: z.record(z.string(), jsonValueSchema),
    })
    .nullable(),
  queued: z
    .object({
      turn: z.number(),
      reason: z.enum(['active_limit', 'depends_on']),
    })
    .nullable()
    .optional(),
  waitingLock: lockKeySchema.nullable().optional(),
  approval: z
    .object({
      approvalRequestId: z.string(),
      status: z.enum(SOP_APPROVAL_STATUSES),
      requestedAt: z.string(),
      decidedAt: z.string().nullable(),
      result: z.enum(SOP_APPROVAL_RESULTS).optional(),
    })
    .nullable()
    .optional(),
});

/** 체크포인트에 싣는 runner 상태. 이 스키마가 허용 목록이다. */
export const sopRunnerStateSchema = z.object({
  lastVersion: z.number().nullable(),
  cases: z.array(caseSchema),
  locks: z.array(lockKeySchema.extend({ caseId: z.string() })),
  counters: z.object({
    turns: z.number(),
    sessionLlmCalls: z.number(),
    caseSeq: z.number(),
    approvalTurns: z.number().optional(),
  }),
  history: z.array(
    z.object({
      role: z.enum(['customer', 'agent']),
      text: z.string(),
      input: z.enum(['confirmation', 'choice']).optional(),
    }),
  ),
  pendingInput: z.enum(['message', 'confirmation', 'choice']).nullable(),
  outOfScopeMessage: z.string().optional(),
});

/**
 * 새 세션의 상태. 첫 턴 전 체크포인트가 없을 때 쓴다. `caseSeq` 는 이 실행의 이 노드가 앞서 쓴 마지막 요청 건 번호다.
 * 요청 건 번호는 쓰기 호출의 실행 키에 들어가므로 노드에 다시 들어온 세션은 그다음 번호부터 매긴다
 * (`CLE-SOP-TURN-RESIL` 「실행 키」).
 */
export function createInitialSopRunnerState(
  options: { caseSeq?: number } = {},
): SopRunnerState {
  return {
    lastVersion: null,
    cases: [],
    locks: [],
    counters: {
      turns: 0,
      sessionLlmCalls: 0,
      caseSeq: options.caseSeq ?? 0,
    },
    history: [],
    pendingInput: null,
  };
}

/**
 * 상태를 체크포인트에 실을 모양으로 옮긴다. 허용 목록 밖의 키는 빠지고 값은 JSON 값으로 복사한다.
 * 형식이 맞지 않으면 던진다. runner 가 만든 상태는 늘 맞는다.
 */
export function serializeSopRunnerState(state: SopRunnerState): SopRunnerState {
  return sopRunnerStateSchema.parse(state);
}

/**
 * 체크포인트에서 꺼낸 값을 상태로 읽는다. 형식이 맞지 않으면 null 이다. 노드는 null 이면 턴을 돌리지 않고
 * 엔진의 재개 정리를 따른다(`CLE-NODE-SOP-EXEC` 「턴 처리」 1단계).
 */
export function readSopRunnerState(raw: unknown): SopRunnerState | null {
  const parsed = sopRunnerStateSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * JSON 으로 옮길 수 있는 값만 남긴 깊은 복사. 함수 · symbol · undefined 는 빠지고(배열 안이면 null),
 * Date 는 ISO 문자열, 유한하지 않은 수는 null 이 된다. 순환 참조는 null 로 끊는다.
 */
export function toJsonValue(
  value: unknown,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      return Number.isFinite(value) ? value : null;
    case 'bigint':
      return value.toString();
    case 'object':
      break;
    default:
      return undefined;
  }
  const object = value;
  if (object instanceof Date) {
    return Number.isNaN(object.getTime()) ? null : object.toISOString();
  }
  if (seen.has(object)) return null;
  seen.add(object);
  try {
    if (Array.isArray(object)) {
      return object.map((item) => {
        const copied = toJsonValue(item, seen);
        return copied === undefined ? null : copied;
      });
    }
    const entries: [string, unknown][] = [];
    for (const [key, item] of Object.entries(object)) {
      const copied = toJsonValue(item, seen);
      if (copied !== undefined) entries.push([key, copied]);
    }
    // Object.fromEntries 로 만들어 '__proto__' 같은 키도 자기 속성으로 남긴다.
    return Object.fromEntries(entries);
  } finally {
    seen.delete(object);
  }
}
