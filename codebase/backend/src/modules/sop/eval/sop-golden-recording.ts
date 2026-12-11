/**
 * SOP 골든셋 기록 파일(`codebase/backend/eval/sop/recordings/golden.json`)의 형식.
 * 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「기록 형식」.
 *
 * 응답은 clemvion LLM 포트의 결과 모양(`SopClassifyResult` 등)과 호출 기록(`SopLlmCallMeta`)을 그대로 담는다.
 * 같은 턴 안의 순번(`callIndex`)은 실행마다 정해지는 값이라 담지 않는다.
 */
import { z } from 'zod';
import type {
  SopClassifyResult,
  SopComposeResult,
  SopExtractResult,
  SopJudgeResult,
  SopLlmCallMeta,
} from '../runner/sop-runner.ports';

/** 응답 하나. 연산마다 결과 모양이 다르다. */
export type SopGoldenRecord =
  | { op: 'classify'; result: SopClassifyResult; meta: SopLlmCallMeta }
  | { op: 'extract'; result: SopExtractResult; meta: SopLlmCallMeta }
  | { op: 'judge'; result: SopJudgeResult; meta: SopLlmCallMeta }
  | { op: 'compose'; result: SopComposeResult; meta: SopLlmCallMeta };

/** 시나리오 id → 호출 키 → 응답 목록(부른 순서) */
export type SopGoldenCalls = Record<string, Record<string, SopGoldenRecord[]>>;

export interface SopGoldenRecording {
  /** 기록한 시각(ISO 8601) */
  recordedAt: string;
  provider: string;
  model: string;
  /** 기록에 쓴 생성 설정 */
  generation: Record<string, unknown>;
  /** 프롬프트 이름 → `이름@버전:해시` */
  prompts: Record<string, string>;
  /** 시나리오 id → 기록할 때의 판정 결과. 실패 항목의 모양은 하네스가 정한다. */
  scenarios: Record<string, { ok: boolean; failures: unknown[] }>;
  calls: SopGoldenCalls;
  /** 임베딩을 쓰는 연산이 있을 때만 둔다. 입력 → 벡터 */
  embeddings?: Record<string, number[]>;
}

/** 스키마 출력이 포트 타입에 대입되지 않으면 컴파일이 실패한다(포트에 필수 필드가 늘고 스키마가 빠지면 잡힌다). */
type Assignable<A, B> = [A] extends [B] ? true : false;

const metaSchema = z.object({
  promptVersion: z.string().min(1),
  promptHash: z.string().min(1),
  provider: z.string().optional(),
  model: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  usage: z
    .object({
      input: z.number().optional(),
      output: z.number().optional(),
      thinking: z.number().optional(),
    })
    .optional(),
  durationMs: z.number(),
  finish: z.enum(['stop', 'length', 'other']).optional(),
  schemaViolation: z.boolean().optional(),
  reasoningChars: z.number().optional(),
});

const recordSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('classify'),
    result: z.object({
      primary: z.string().nullable(),
      others: z.array(
        z.object({ id: z.string(), dependsOn: z.string().nullable() }),
      ),
    }),
    meta: metaSchema,
  }),
  z.object({
    op: z.literal('extract'),
    result: z.object({
      values: z.record(
        z.string(),
        z.object({
          value: z.unknown(),
          evidence: z.tuple([z.number(), z.number()]).nullable(),
        }),
      ),
    }),
    meta: metaSchema,
  }),
  z.object({
    op: z.literal('judge'),
    result: z.object({
      verdict: z.enum(['true', 'false', 'undecidable']),
      reason: z.string(),
    }),
    meta: metaSchema,
  }),
  z.object({
    op: z.literal('compose'),
    result: z.object({ text: z.string() }),
    meta: metaSchema,
  }),
]);

const _recordMatches: Assignable<
  z.infer<typeof recordSchema>,
  SopGoldenRecord
> = true;
const _metaMatches: Assignable<
  z.infer<typeof metaSchema>,
  Omit<SopLlmCallMeta, 'callIndex'>
> = true;
void _recordMatches;
void _metaMatches;

const recordingSchema = z.object({
  recordedAt: z.string().min(1),
  provider: z.string().min(1),
  model: z.string().min(1),
  generation: z.record(z.string(), z.unknown()),
  prompts: z.record(z.string(), z.string()),
  scenarios: z.record(
    z.string(),
    z.object({ ok: z.boolean(), failures: z.array(z.unknown()) }),
  ),
  calls: z.record(
    z.string(),
    z.record(z.string(), z.array(recordSchema).min(1)),
  ),
  embeddings: z.record(z.string(), z.array(z.number())).optional(),
});

/** 기록 파일이 형식에 맞지 않는다. 메시지에 문제 위치(`calls.<시나리오>.<키>.0.result` 등)가 나온다. */
export class SopGoldenRecordingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SopGoldenRecordingError';
  }
}

/** 기록 파일 내용(JSON 을 읽은 값)을 확인해 돌려준다. */
export function parseSopGoldenRecording(raw: unknown): SopGoldenRecording {
  const parsed = recordingSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .slice(0, 5)
      .map(
        (issue) => `${issue.path.join('.') || '(최상위)'}: ${issue.message}`,
      );
    throw new SopGoldenRecordingError(
      `SOP 골든셋 기록 형식이 맞지 않는다: ${problems.join('; ')}`,
    );
  }
  return parsed.data;
}

/** 프롬프트 이름(`이름@버전` 의 앞부분) */
export function sopPromptName(version: string): string {
  const at = version.lastIndexOf('@');
  return at < 0 ? version : version.slice(0, at);
}
