/**
 * SOP 골든셋 대본 형식과 읽기. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「대본 형식」 · 「변환 규칙」.
 *
 * agent-demo 대본의 구조(시나리오 → 턴 → 기대)에 clemvion 키 이름을 쓴다. 모르는 키는 받지 않는다. 대본을 옮길 때
 * 남은 agent-demo 키나 오타가 판정에서 조용히 빠지지 않게 하려는 것이다.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { SOP_RUNNER_DEFAULT_LIMITS } from '../runner/sop-runner-limits';

/** `codebase/backend/eval/sop/` */
export const SOP_GOLDEN_EVAL_DIR = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'eval',
  'sop',
);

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

const injectedFailureSchema = z.strictObject({
  tool: z.string(),
  kind: z.enum(['transient', 'business']),
  message: z.string(),
  times: z.number().int().positive().default(1),
});

export const sopGoldenTurnSchema = z
  .strictObject({
    user: z.string().optional(),
    decision: z
      .strictObject({
        /** 결정할 요청 건의 개념. `null` 이나 생략은 첫 요청 건이다. */
        case: z.string().nullable().optional(),
        decision: z.enum(['confirm', 'cancel', 'choose']),
        procedureId: z.string().optional(),
        /** 카드에서 고친 값. 키는 카드 값의 `name`(action 입력 이름)이다. */
        changes: z.record(z.string(), z.unknown()).optional(),
      })
      .refine((d) => d.decision !== 'choose' || d.procedureId !== undefined, {
        message: 'choose 결정에는 procedureId 가 있어야 합니다',
      })
      .optional(),
    /** 이 턴 앞에서 같은 픽스처 절차집을 새 승인 버전으로 다시 올린다 */
    approve: z.boolean().optional(),
    /** 이 턴 앞에서 도구의 다음 호출을 실패시킨다 */
    failures: z.array(injectedFailureSchema).optional(),
    expect: sopGoldenExpectSchema.prefault(() => ({})),
  })
  .refine((t) => (t.user === undefined) !== (t.decision === undefined), {
    message: '턴에는 user 와 decision 가운데 하나만 있어야 합니다',
  });

const limitKeys = Object.keys(SOP_RUNNER_DEFAULT_LIMITS);

export const sopGoldenPrincipalSchema = z.enum([
  'kim',
  'lee',
  'park',
  'choi',
  'jung',
  'agent',
]);

export const sopGoldenScenarioSchema = z.strictObject({
  id: z.string().min(1),
  description: z.string().optional(),
  adapted: z.strictObject({ reason: z.string().min(1) }).optional(),
  principal: sopGoldenPrincipalSchema.default('kim'),
  limits: z
    .record(z.string(), z.number())
    .refine(
      (limits) => Object.keys(limits).every((key) => limitKeys.includes(key)),
      {
        message: `limits 의 키는 runner 한도(${limitKeys.join(', ')})만 쓸 수 있습니다`,
      },
    )
    .optional(),
  turns: z.array(sopGoldenTurnSchema).min(1),
});

const scenarioFileSchema = z.strictObject({
  scenarios: z.array(sopGoldenScenarioSchema),
});

export type SopGoldenScenario = z.infer<typeof sopGoldenScenarioSchema>;
export type SopGoldenTurn = z.infer<typeof sopGoldenTurnSchema>;
export type SopGoldenExpect = z.infer<typeof sopGoldenExpectSchema>;
export type SopGoldenExpectedCase = z.infer<typeof sopGoldenExpectedCaseSchema>;
export type SopGoldenPrincipalName = z.infer<typeof sopGoldenPrincipalSchema>;

/** 대본 파일을 읽어 검사한다. id 가 겹치면 던진다. */
export function parseSopGoldenScenarios(raw: unknown): SopGoldenScenario[] {
  const { scenarios } = scenarioFileSchema.parse(raw);
  const seen = new Set<string>();
  for (const scenario of scenarios) {
    if (seen.has(scenario.id)) {
      throw new Error(`대본 id 가 겹칩니다: ${scenario.id}`);
    }
    seen.add(scenario.id);
  }
  return scenarios;
}

export function loadSopGoldenScenarios(
  path = join(SOP_GOLDEN_EVAL_DIR, 'scenarios', 'golden.yaml'),
): SopGoldenScenario[] {
  return parseSopGoldenScenarios(parse(readFileSync(path, 'utf8')));
}
