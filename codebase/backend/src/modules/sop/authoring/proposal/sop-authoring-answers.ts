/**
 * 모델의 답 형식. `chat` 에 줄 JSON schema 와 받은 글의 검사다. 근거: NERV `CLE-SOP-AUTHOR-PROPOSAL` 「후보 뽑기」 · 「칸 채우기」.
 *
 * JSON 모드가 있어도 스키마를 강제하지 않는 제공자가 있어서 받은 글을 늘 다시 검사한다. 자동화 수준처럼 코드가 정하는 칸은
 * 형식에 없고 모델이 적어 보내도 읽지 않는다.
 */
import { z } from 'zod';
import { parseJsonObject } from '../../llm/sop-llm.output';
import { removeUnstorable, toNfc } from '../sop-authoring-text';
import {
  SOP_AUTHORING_ITEM_KINDS,
  type SopAuthoringItemKind,
} from '../sop-authoring.types';

/** 조각 하나에서 받는 후보와 후보 하나에서 받는 인용문의 수 */
export const SOP_AUTHORING_MAX_CANDIDATES = 20;
export const SOP_AUTHORING_MAX_QUOTES = 10;

/** 「필요한 도구」 이름의 글자 수 */
export const SOP_AUTHORING_TOOL_NAME_CHARS = 80;

const MAX_NEEDS = 20;
const MAX_VALUES = 50;
const NAME_CHARS = 100;
const TEXT_CHARS = 2_000;
const TOOL_PURPOSE_CHARS = 300;
/** 절차 하나가 고르는 값의 짝 · 개념 · 안내 문서의 수 */
const MAX_PICKS = 100;

/** 모델이 고를 수 있는 값의 종류. 정의 형식의 `needs[].type.kind` 와 같다. */
const NEED_KINDS = ['string', 'number', 'boolean', 'enum', 'text'] as const;

export interface SopAuthoringOutlineCandidate {
  kind: SopAuthoringItemKind;
  name: string;
  /** ID 를 만들 영문 이름. 비어 있을 수 있다. */
  idName: string;
  quotes: string[];
}

export interface SopAuthoringNeedAnswer {
  name: string;
  kind: (typeof NEED_KINDS)[number];
  description: string;
  values: string[];
}

export interface SopAuthoringProcedureAnswer {
  semanticCondition: string;
  idName: string;
  needs: SopAuthoringNeedAnswer[];
  /** 고른 도구. 없으면 빈 글 */
  toolId: string;
  neededToolName: string;
  neededToolPurpose: string;
  params: { input: string; need: string }[];
  concepts: string[];
  guides: string[];
  quotes: string[];
}

export interface SopAuthoringConceptAnswer {
  description: string;
  idName: string;
  quotes: string[];
}

/** 물음 하나의 답 형식 */
export interface SopAuthoringAnswerFormat<T> {
  jsonSchema: Record<string, unknown>;
  /** 받은 글을 읽는다. 형식에 맞지 않으면 null 이다. */
  read: (content: string) => T | null;
}

/** 모델이 쓴 글에서 저장하지 못하는 글자를 빼고 앞뒤 공백을 지운 뒤 `max` 자까지 남긴다. */
export function cleanModelText(value: string, max: number): string {
  const text = toNfc(removeUnstorable(value)).trim();
  return [...text].slice(0, max).join('').trim();
}

const text = (max: number) =>
  z.string().transform((value) => cleanModelText(value, max));

/** 없거나 null 이면 빈 글로 본다. 그 칸이 비어도 항목을 만들 수 있다. */
const optionalText = (max: number) =>
  z
    .string()
    .nullish()
    .transform((value) => cleanModelText(value ?? '', max));

const requiredText = (max: number) => text(max).refine((value) => value !== '');

/** 앞에서부터 `max` 개만 쓴다. 없거나 null 이면 빈 목록이다. */
const list = <T extends z.ZodType>(item: T, max: number) =>
  z
    .array(item)
    .nullish()
    .transform((items): z.output<T>[] => (items ?? []).slice(0, max));

const quotes = list(text(TEXT_CHARS), SOP_AUTHORING_MAX_QUOTES);

const outlineAnswer = z.object({
  candidates: z
    .array(
      z.object({
        kind: z.enum(SOP_AUTHORING_ITEM_KINDS),
        name: requiredText(NAME_CHARS),
        idName: optionalText(NAME_CHARS),
        quotes,
      }),
    )
    .transform((items) => items.slice(0, SOP_AUTHORING_MAX_CANDIDATES)),
});

const procedureAnswer = z.object({
  semanticCondition: requiredText(TEXT_CHARS),
  idName: optionalText(NAME_CHARS),
  needs: list(
    z.object({
      name: requiredText(NAME_CHARS),
      kind: z.enum(NEED_KINDS),
      description: optionalText(TEXT_CHARS),
      values: list(text(NAME_CHARS), MAX_VALUES),
    }),
    MAX_NEEDS,
  ),
  toolId: optionalText(NAME_CHARS),
  neededToolName: optionalText(SOP_AUTHORING_TOOL_NAME_CHARS),
  neededToolPurpose: optionalText(TOOL_PURPOSE_CHARS),
  params: list(
    z.object({ input: z.string(), need: text(NAME_CHARS) }),
    MAX_PICKS,
  ),
  concepts: list(z.string(), MAX_PICKS),
  guides: list(z.string(), MAX_PICKS),
  quotes,
});

const conceptAnswer = z.object({
  description: requiredText(TEXT_CHARS),
  idName: optionalText(NAME_CHARS),
  quotes,
});

function format<T>(
  schema: z.ZodType<T>,
  properties: Record<string, unknown>,
): SopAuthoringAnswerFormat<T> {
  return {
    jsonSchema: objectSchema(properties),
    read: (content) => {
      const parsed = schema.safeParse(parseJsonObject(content));
      return parsed.success ? parsed.data : null;
    },
  };
}

/** 모든 키를 `required` 로 적고 다른 키를 막는다. OpenAI 의 엄격한 모드가 이 모양만 받는다. */
const objectSchema = (
  properties: Record<string, unknown>,
): Record<string, unknown> => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

const STRING = { type: 'string' };
const STRINGS = { type: 'array', items: STRING };
const objects = (properties: Record<string, unknown>) => ({
  type: 'array',
  items: objectSchema(properties),
});

export const SOP_AUTHORING_OUTLINE_FORMAT: SopAuthoringAnswerFormat<{
  candidates: SopAuthoringOutlineCandidate[];
}> = format(outlineAnswer, {
  candidates: objects({
    kind: { type: 'string', enum: [...SOP_AUTHORING_ITEM_KINDS] },
    name: STRING,
    idName: STRING,
    quotes: STRINGS,
  }),
});

export const SOP_AUTHORING_PROCEDURE_FORMAT: SopAuthoringAnswerFormat<SopAuthoringProcedureAnswer> =
  format(procedureAnswer, {
    semanticCondition: STRING,
    idName: STRING,
    needs: objects({
      name: STRING,
      kind: { type: 'string', enum: [...NEED_KINDS] },
      description: STRING,
      values: STRINGS,
    }),
    toolId: STRING,
    neededToolName: STRING,
    neededToolPurpose: STRING,
    params: objects({ input: STRING, need: STRING }),
    concepts: STRINGS,
    guides: STRINGS,
    quotes: STRINGS,
  });

export const SOP_AUTHORING_CONCEPT_FORMAT: SopAuthoringAnswerFormat<SopAuthoringConceptAnswer> =
  format(conceptAnswer, {
    description: STRING,
    idName: STRING,
    quotes: STRINGS,
  });
