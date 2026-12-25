/**
 * SOP 골든셋 기대 형식. 근거: NERV `CLE-SOP-EVAL-GOLDEN-SCRIPT`, `CLE-SOP-SCENARIO` 「기대」.
 *
 * 골든셋 대본과 절차집의 시나리오 테스트가 함께 쓴다. 서버 코드가 불러오므로 파일이나 YAML 을 읽지 않는다.
 */
import { z } from 'zod';

const valueSourceSchema = z.enum([
  'user',
  'user-classified',
  'api',
  'previous-output',
  'llm-composed',
  'default',
]);

const caseStatusSchema = z.enum([
  'pending',
  'active',
  'asking',
  'awaiting_choice',
  'awaiting_confirm',
  'blocked_on_lock',
  'idle',
  'done',
  'cancelled',
  'handed_off',
]);

const turnOutcomeSchema = z.enum([
  'handoff',
  'awaiting_confirm',
  'awaiting_choice',
  'asking',
  'blocked_on_lock',
  'completed',
  'answered',
  'user_ended',
  'max_turns',
  'error',
]);

const handoffReasonSchema = z.enum([
  'customer_request',
  'unavailable',
  'approval_required',
  'validation_failed',
  'tool_failed',
  'limit',
]);

const scalarSchema = z.union([z.string(), z.number(), z.boolean()]);

const expectedValueSchema = z.strictObject({
  value: scalarSchema.optional(),
  source: valueSourceSchema.optional(),
});

/** 요청 건 하나의 기대. 적은 항목만 견준다(「판정」 1번). */
export const sopGoldenExpectedCaseSchema = z.strictObject({
  /** 요청 건을 찾는 개념. 적지 않으면 같은 자리의 요청 건, `null` 이면 첫 요청 건이다. */
  concept: z.string().nullable().optional(),
  /** 지금 절차, 없으면 마친 절차. `null` 은 아직 절차가 없다는 기대다. */
  procedure: z.string().nullable().optional(),
  status: caseStatusSchema.optional(),
  asks: z.array(z.string()).optional(),
  /** 되묻는 필드 → 보여 준 후보 값. 순서는 보지 않는다. `{}` 는 보여 준 후보가 없다는 기대다. */
  offered: z.record(z.string(), z.array(scalarSchema)).optional(),
  options: z.array(z.string()).optional(),
  excluded: z.array(z.string()).optional(),
  rejected: z.array(z.string()).optional(),
  collected: z.record(z.string(), expectedValueSchema).optional(),
  handoff: handoffReasonSchema.optional(),
  pendingAction: z.strictObject({ toolContractId: z.string() }).optional(),
  path: z.array(z.string()).optional(),
});

export const sopGoldenExpectSchema = z.strictObject({
  cases: z.array(sopGoldenExpectedCaseSchema).optional(),
  conceptNone: z.boolean().optional(),
  turnEnd: turnOutcomeSchema.optional(),
  noToolCalls: z.boolean().optional(),
  caseCount: z.number().int().nonnegative().optional(),
  declined: z.array(z.string()).optional(),
});

export type SopGoldenExpect = z.infer<typeof sopGoldenExpectSchema>;
export type SopGoldenExpectedCase = z.infer<typeof sopGoldenExpectedCaseSchema>;
