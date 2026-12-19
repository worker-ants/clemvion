/**
 * 판단 연산(분류 · 추출 · 판정)의 출력 형식. `chat` 에 줄 JSON schema 와 받은 글의 검증이다.
 * 근거: NERV `CLE-SOP-TURN-LLM` 「연산」 · 「구조화 출력」.
 *
 * JSON 모드가 있어도 스키마를 강제하지 않는 제공자가 있어서(Anthropic 은 무시, Google 은 MIME 만) 받은 글을 늘 다시 검증한다.
 * 형식 위반(`ok: false`)이면 어댑터가 한 번 다시 묻는다. 후보 밖 값은 형식 위반이 아니라 해당 없음으로 본다.
 */
import type {
  SopClassifyRequest,
  SopClassifyResult,
  SopExtractField,
  SopExtractRequest,
  SopExtractResult,
  SopJudgeResult,
} from '../runner/sop-runner.ports';
import { enumValueOf } from '../runner/sop-value-names';

/** 「해당 없음」 후보 ID. 후보 목록 끝에 늘 적는다. */
export const SOP_NONE_OPTION = 'NONE';

export type SopLlmParsed<T> = { ok: true; value: T } | { ok: false };

const VIOLATION = { ok: false } as const;

/** 받은 글에서 JSON 객체 하나를 읽는다. 코드 울타리와 앞뒤 글은 걷어낸다. 객체가 아니면 null. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/* ─────────── 분류 ─────────── */

export function classifyJsonSchema(
  request: SopClassifyRequest,
): Record<string, unknown> {
  const ids = request.candidates.map((candidate) => candidate.id);
  const properties: Record<string, unknown> = {
    primary: { type: 'string', enum: [...ids, SOP_NONE_OPTION] },
  };
  if (request.multi) {
    const otherIds = request.candidates
      .filter((candidate) => !candidate.primaryOnly)
      .map((candidate) => candidate.id);
    const idSchema =
      otherIds.length > 0
        ? { type: 'string', enum: otherIds }
        : { type: 'string' };
    properties.others = {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: idSchema, dependsOn: { type: ['string', 'null'] } },
        required: ['id', 'dependsOn'],
        additionalProperties: false,
      },
    };
  }
  return {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

export const SOP_CLASSIFY_NONE: SopClassifyResult = {
  primary: null,
  others: [],
};

export function readClassify(
  content: string,
  request: SopClassifyRequest,
): SopLlmParsed<SopClassifyResult> {
  const json = parseJsonObject(content);
  if (!json) return VIOLATION;
  const rawPrimary = json.primary;
  if (rawPrimary !== null && typeof rawPrimary !== 'string') return VIOLATION;
  const known = new Map(
    request.candidates.map((candidate) => [candidate.id, candidate]),
  );
  const primary =
    typeof rawPrimary === 'string' && known.has(rawPrimary.trim())
      ? rawPrimary.trim()
      : null;
  if (!request.multi) return { ok: true, value: { primary, others: [] } };

  const rawOthers = json.others ?? [];
  if (!Array.isArray(rawOthers)) return VIOLATION;
  const others: SopClassifyResult['others'] = [];
  const seen = new Set<string>(primary ? [primary] : []);
  for (const entry of rawOthers) {
    if (!isRecord(entry) || typeof entry.id !== 'string') return VIOLATION;
    const id = entry.id.trim();
    const candidate = known.get(id);
    if (!candidate || candidate.primaryOnly || seen.has(id)) continue;
    seen.add(id);
    const dependsOn =
      typeof entry.dependsOn === 'string' &&
      entry.dependsOn !== id &&
      known.has(entry.dependsOn) &&
      !known.get(entry.dependsOn)!.primaryOnly
        ? entry.dependsOn
        : null;
    others.push({ id, dependsOn });
  }
  return { ok: true, value: { primary, others } };
}

/* ─────────── 값 추출 ─────────── */

export function extractJsonSchema(
  request: SopExtractRequest,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const field of request.fields) {
    properties[field.name] = {
      type: 'object',
      properties: {
        value: valueSchema(field),
        quote: { type: ['string', 'null'] },
      },
      required: ['value', 'quote'],
      additionalProperties: false,
    };
  }
  return {
    type: 'object',
    properties: {
      values: {
        type: 'object',
        properties,
        required: request.fields.map((field) => field.name),
        additionalProperties: false,
      },
    },
    required: ['values'],
    additionalProperties: false,
  };
}

function valueSchema(field: SopExtractField): Record<string, unknown> {
  switch (field.type.kind) {
    case 'string':
    case 'text':
      return { type: ['string', 'null'] };
    case 'number':
      return { type: ['number', 'null'] };
    case 'boolean':
      return { type: ['boolean', 'null'] };
    case 'enum':
      return {
        type: ['string', 'null'],
        enum: [...(field.type.values ?? []), null],
      };
    default:
      return { type: ['string', 'number', 'boolean', 'null'] };
  }
}

export const SOP_EXTRACT_NONE: SopExtractResult = { values: {} };

/**
 * 필드마다 값과 인용을 읽는다. 근거 구간은 모델이 준 인용을 고객 메시지에서 찾아 코드가 계산한다.
 * 위치 계산은 LLM 에 맡기지 않는다(「계산으로 정할 수 있는 것은 LLM 에 묻지 않는다」).
 * 메시지에 없는 인용은 근거 구간이 null 이다. enum 은 값 이름으로 답해도 값으로 바꿔 받는다. 값이 없거나 목록 밖
 * enum 값이면 그 필드를 결과에서 뺀다.
 */
export function readExtract(
  content: string,
  request: SopExtractRequest,
): SopLlmParsed<SopExtractResult> {
  const json = parseJsonObject(content);
  if (!json || !isRecord(json.values)) return VIOLATION;
  const values: SopExtractResult['values'] = {};
  for (const field of request.fields) {
    const entry = json.values[field.name];
    if (entry === undefined || entry === null) continue;
    if (!isRecord(entry)) return VIOLATION;
    const read = readValue(field, entry.value);
    if (read === INVALID) return VIOLATION;
    if (read === ABSENT) continue;
    values[field.name] = {
      value: read,
      evidence: evidenceOf(request.utterance, entry.quote),
    };
  }
  return { ok: true, value: { values } };
}

const ABSENT = Symbol('absent');
const INVALID = Symbol('invalid');

function readValue(field: SopExtractField, raw: unknown): unknown {
  if (raw === undefined || raw === null) return ABSENT;
  switch (field.type.kind) {
    case 'string':
    case 'text': {
      if (typeof raw === 'number' || typeof raw === 'boolean')
        return String(raw);
      if (typeof raw !== 'string') return INVALID;
      return raw.trim() === '' ? ABSENT : raw;
    }
    case 'number': {
      if (typeof raw === 'number') return Number.isFinite(raw) ? raw : INVALID;
      if (typeof raw !== 'string') return INVALID;
      const text = raw.trim();
      if (text === '') return ABSENT;
      const value = Number(text);
      return Number.isFinite(value) ? value : INVALID;
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return raw;
      if (raw === 'true') return true;
      if (raw === 'false') return false;
      return INVALID;
    }
    case 'enum': {
      if (typeof raw !== 'string') return INVALID;
      return enumValueOf(field.type, raw) ?? ABSENT;
    }
    default:
      return raw;
  }
}

function evidenceOf(
  utterance: string,
  quote: unknown,
): [number, number] | null {
  if (typeof quote !== 'string' || quote.trim() === '') return null;
  const text = quote.trim();
  const start = utterance.indexOf(text);
  return start < 0 ? null : [start, start + text.length];
}

/* ─────────── 판정 ─────────── */

const VERDICTS = ['true', 'false', 'undecidable'] as const;

export const SOP_JUDGE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: [...VERDICTS] },
    reason: { type: 'string' },
  },
  required: ['verdict', 'reason'],
  additionalProperties: false,
};

/** 두 번 물어도 형식이 맞지 않을 때의 판정. 이유는 담당자가 읽으므로 한국어다. */
export const SOP_JUDGE_UNDECIDABLE: SopJudgeResult = {
  verdict: 'undecidable',
  reason: '응답 형식이 맞지 않아 판정하지 못했습니다.',
};

export function readJudge(content: string): SopLlmParsed<SopJudgeResult> {
  const json = parseJsonObject(content);
  if (!json) return VIOLATION;
  const raw =
    typeof json.verdict === 'boolean' ? String(json.verdict) : json.verdict;
  if (typeof raw !== 'string') return VIOLATION;
  const verdict = VERDICTS.find((value) => value === raw.trim().toLowerCase());
  if (!verdict) return VIOLATION;
  const reason = typeof json.reason === 'string' ? json.reason.trim() : '';
  return { ok: true, value: { verdict, reason } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
