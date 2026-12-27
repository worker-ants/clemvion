/**
 * 절차집에 딸린 시나리오의 정의 형식. 근거: NERV `CLE-SOP-SCENARIO` 「시나리오 정의」 · 「상한」.
 *
 * 저장할 때와 돌릴 때 같은 스키마로 검사한다. 도구 값이 계약과 맞는지는 절차집이 있어야 알 수 있어 도구 값 포트
 * (`sop-scenario-tools.ts`)가 부를 때 본다.
 */
import { z } from 'zod';
import { codePointLength } from '../../../common/utils/postgres-text';
import {
  sopGoldenExpectedCaseSchema,
  sopGoldenExpectSchema,
} from '../eval/sop-golden-expect';
import type { SopErrorClass } from '../tool/sop-tool.types';
import { isStorableJson } from '../sop-storable-json';

/** 정의 하나에 거는 상한 */
export const SOP_SCENARIO_LIMITS = {
  turns: 20,
  /** 고객 메시지의 코드 포인트 수. 저장 전 줄이기의 문자열 상한과 같은 단위다. */
  messageLength: 2_000,
  /** 계약 하나의 도구 값 */
  toolValues: 10,
  /** 목록 값 하나의 행 */
  toolRows: 50,
  /** 지식 저장소 검색 값 하나의 문서 */
  toolDocuments: 10,
  /** JSON 으로 적은 정의의 UTF-8 바이트 */
  definitionBytes: 65_536,
} as const;

export const SOP_SCENARIO_ERROR_CLASSES = [
  'not_found',
  'invalid_input',
  'rejected',
  'auth',
  'unavailable',
  'unknown_outcome',
  'output_mismatch',
] as const satisfies readonly SopErrorClass[];

/** 출력 필드의 값. 계약 출력에는 객체와 배열이 없다. `null` 은 값이 없는 것과 같다. */
const fieldsSchema = z.record(
  z.string().min(1),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

const toolValueSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('output'), output: fieldsSchema }),
  z.strictObject({
    kind: z.literal('rows'),
    rows: z.array(fieldsSchema).max(SOP_SCENARIO_LIMITS.toolRows),
    /** 행 말고 출력 필드도 있는 목록 계약의 값 */
    output: fieldsSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('guides'),
    guideIds: z.array(z.string().min(1)),
  }),
  /** 지식 저장소에서 찾는 계약의 값. 빈 목록은 찾은 문서가 없는 검색이다. */
  z.strictObject({
    kind: z.literal('documents'),
    documents: z
      .array(
        z.strictObject({ title: z.string().min(1), body: z.string().min(1) }),
      )
      .max(SOP_SCENARIO_LIMITS.toolDocuments),
  }),
  z.strictObject({
    kind: z.literal('failure'),
    errorClass: z.enum(SOP_SCENARIO_ERROR_CLASSES),
  }),
]);

const messageSchema = z
  .string()
  .refine((text) => text.trim() !== '', { error: 'message must not be blank' })
  .refine(
    (text) => codePointLength(text) <= SOP_SCENARIO_LIMITS.messageLength,
    {
      error: `message must have at most ${SOP_SCENARIO_LIMITS.messageLength} characters`,
    },
  );

/** 카드 · 선택지에 답할 요청 건의 개념. 없으면 첫 요청 건이다. */
const conceptSchema = z.string().min(1).optional();

const turnInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('message'), text: messageSchema }),
  z.strictObject({ kind: z.literal('confirm'), concept: conceptSchema }),
  z.strictObject({ kind: z.literal('cancel'), concept: conceptSchema }),
  z.strictObject({
    kind: z.literal('choose'),
    concept: conceptSchema,
    procedureId: z.string().min(1),
  }),
]);

/** 골든셋 기대 가운데 화면에서 적는 항목. 견주는 함수는 골든셋과 같다. */
const expectSchema = sopGoldenExpectSchema
  .pick({ conceptNone: true, turnEnd: true, noToolCalls: true })
  .extend({
    cases: z
      .array(
        sopGoldenExpectedCaseSchema.pick({
          concept: true,
          procedure: true,
          status: true,
          asks: true,
          options: true,
          collected: true,
          handoff: true,
          pendingAction: true,
        }),
      )
      .optional(),
  });

const customerSchema = z
  .strictObject({
    verified: z.boolean(),
    userId: z.string().max(200).optional(),
  })
  .refine(({ verified, userId }) => !verified || (userId ?? '').trim() !== '', {
    path: ['userId'],
    error: 'userId is required for a verified customer',
  });

export const sopScenarioDefinitionSchema = z
  .strictObject({
    now: z.iso.datetime({ offset: true }),
    customer: customerSchema,
    tools: z.record(
      z.string().min(1),
      z.array(toolValueSchema).min(1).max(SOP_SCENARIO_LIMITS.toolValues),
    ),
    turns: z
      .array(
        z.strictObject({
          input: turnInputSchema,
          expect: expectSchema.optional(),
        }),
      )
      .min(1)
      .max(SOP_SCENARIO_LIMITS.turns),
  })
  .superRefine((value, ctx) => {
    if (
      Buffer.byteLength(JSON.stringify(value), 'utf8') >
      SOP_SCENARIO_LIMITS.definitionBytes
    ) {
      ctx.addIssue({
        code: 'custom',
        message: `definition must be at most ${SOP_SCENARIO_LIMITS.definitionBytes} bytes as JSON`,
      });
    }
    if (!isStorableJson(value)) {
      ctx.addIssue({
        code: 'custom',
        message:
          'definition must not contain NUL characters or broken surrogate pairs',
      });
    }
  });

export type SopScenarioDefinition = z.output<
  typeof sopScenarioDefinitionSchema
>;
export type SopScenarioDefinitionInput = z.input<
  typeof sopScenarioDefinitionSchema
>;
export type SopScenarioToolValue = z.infer<typeof toolValueSchema>;
export type SopScenarioTurn = SopScenarioDefinition['turns'][number];
export type SopScenarioTurnInput = SopScenarioTurn['input'];
export type SopScenarioExpect = NonNullable<SopScenarioTurn['expect']>;
export type SopScenarioExpectedCase = NonNullable<
  SopScenarioExpect['cases']
>[number];

/** 적은 항목이 없는 요청 건인가. `asks: []` 같은 빈 목록은 없다는 기대라서 적은 항목이다. */
export const isBlankCase = ({ collected, ...rest }: SopScenarioExpectedCase) =>
  Object.keys(collected ?? {}).length === 0 &&
  Object.values(rest).every((value) => value === undefined);

/**
 * 견줄 기대. 끝에 있는 빈 요청 건은 견줄 것이 없어 뺀다. 중간의 빈 요청 건은 뒤에 적은 요청 건의 자리를 맞추므로 남긴다.
 */
export function comparableSopScenarioExpect(
  expect: SopScenarioExpect | undefined,
): SopScenarioExpect {
  const cases = expect?.cases ?? [];
  const last = cases.findLastIndex((item) => !isBlankCase(item));
  return { ...expect, cases: cases.slice(0, last + 1) };
}

/** 견줄 항목이 있는 기대인가. 없으면 그 턴은 실제 결과만 보여 준다. */
export function hasSopScenarioExpectation(
  expect: SopScenarioExpect | undefined,
): expect is SopScenarioExpect {
  if (expect === undefined) return false;
  return (
    expect.conceptNone !== undefined ||
    expect.turnEnd !== undefined ||
    expect.noToolCalls === true ||
    (expect.cases ?? []).some((item) => !isBlankCase(item))
  );
}
