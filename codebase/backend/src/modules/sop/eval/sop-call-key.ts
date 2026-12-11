/**
 * SOP 골든셋 기록의 호출 키.
 * 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「기록 형식」.
 *
 * 키는 `sha256(JSON.stringify(stable({ op, prompt: promptHash, input })))` 의 앞 24자다. `promptHash` 는 clemvion
 * 지시문의 해시(`SopPrompt.hash`)이고 `input` 은 포트 요청을 {@link sopCallKeyInput} 으로 정리한 값이다.
 * `stable` 은 객체 키를 UTF-16 코드 단위 순서로 정렬하고 매번 달라지는 값(요청 건 id · 턴 id · 시각)과
 * `undefined` 를 뺀다. 키 정렬을 실행 환경 로캘에 맡기지 않아야 개발자 PC 에서 기록한 키가 CI 에서도 맞는다.
 */
import { createHash } from 'node:crypto';
import {
  sopClassifyPrompt,
  sopComposePrompt,
  sopExtractPrompt,
  sopJudgePrompt,
  type SopPrompt,
} from '../llm/sop-llm.prompts';
import type { SopValueSource } from '../runner/sop-runner.types';
import type {
  SopClassifyRequest,
  SopClassifyResult,
  SopComposeRequest,
  SopComposeResult,
  SopExtractRequest,
  SopExtractResult,
  SopJudgeRequest,
  SopJudgeResult,
} from '../runner/sop-runner.ports';

/** SOP LLM 연산. 기록의 `op` 값이다. */
export type SopLlmOp = 'classify' | 'extract' | 'judge' | 'compose';

/** 연산 → 포트 요청 · 결과. 새 연산은 여기에 더해야 컴파일러가 빠진 분기를 알려 준다. */
export interface SopLlmOpMap {
  classify: { request: SopClassifyRequest; result: SopClassifyResult };
  extract: { request: SopExtractRequest; result: SopExtractResult };
  judge: { request: SopJudgeRequest; result: SopJudgeResult };
  compose: { request: SopComposeRequest; result: SopComposeResult };
}

/** 판단 연산. 기록이 없으면 재생이 실패한다. */
export const SOP_JUDGMENT_OPS: readonly SopLlmOp[] = [
  'classify',
  'extract',
  'judge',
];

/**
 * 키를 만들기 전에 입력에서 빼는 키. 요청 건 id · 턴 id · 시각이다. 지금 포트 요청에는 이 값들이 없지만
 * 요청에 새로 들어와도 키가 실행마다 달라지지 않게 미리 뺀다.
 */
export const SOP_CALL_KEY_VOLATILE_KEYS: readonly string[] = [
  'caseId',
  'turnId',
  'at',
  'createdAt',
  'updatedAt',
];

const VOLATILE = new Set(SOP_CALL_KEY_VOLATILE_KEYS);

/**
 * 받은 값의 출처 태그. 호출 키 안정성에 직결된다: 태그가 늘었는데 여기에 없으면 `keepValueAndSource` 가 그 값을
 * 단순 객체로 취급해 호출 키가 달라지고 기록이 전부 어긋난다. `SopValueSource` 가 바뀌면 컴파일이 실패하도록
 * `Record` 로 두었고, 태그를 바꾼 뒤에는 `eval:sop --record` 로 다시 기록해야 한다.
 */
const VALUE_SOURCE_TAGS: Record<SopValueSource, true> = {
  user: true,
  'user-classified': true,
  api: true,
  'previous-output': true,
  'llm-composed': true,
  default: true,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 객체 키를 정렬하고 매번 달라지는 값과 `undefined` 를 뺀다. 배열 순서는 그대로 둔다. */
export function stableForCallKey(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableForCallKey);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key, item]) => !VOLATILE.has(key) && item !== undefined)
        .sort(([a], [b]) => compareCodeUnits(a, b))
        .map(([key, item]) => [key, stableForCallKey(item)]),
    );
  }
  return value;
}

/** 호출 키. `promptHash` 는 그 호출이 쓴 지시문의 해시다. */
export function sopCallKey(
  op: SopLlmOp,
  promptHash: string,
  input: unknown,
): string {
  const body = JSON.stringify(
    stableForCallKey({ op, prompt: promptHash, input }),
  );
  return createHash('sha256').update(body).digest('hex').slice(0, 24);
}

/** 받은 값(값 · 출처 태그가 있는 객체)은 값과 출처만 남긴다. */
function keepValueAndSource(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(keepValueAndSource);
  if (!isPlainObject(value)) return value;
  const source = value.source;
  if (
    'value' in value &&
    typeof source === 'string' &&
    Object.hasOwn(VALUE_SOURCE_TAGS, source)
  ) {
    return { value: keepValueAndSource(value.value), source };
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, keepValueAndSource(item)]),
  );
}

export type SopLlmRequestOf<Op extends SopLlmOp> = SopLlmOpMap[Op]['request'];
export type SopLlmResultOf<Op extends SopLlmOp> = SopLlmOpMap[Op]['result'];

/**
 * 포트 요청을 키 입력으로 바꾼다. 분류 후보는 id 순서로 정렬하고, 대화 이력은 역할과 본문만, 받은 값은 값과
 * 출처만 남긴 뒤 {@link stableForCallKey} 를 거친다. 요청 객체는 바꾸지 않는다.
 */
export function sopCallKeyInput<Op extends SopLlmOp>(
  op: Op,
  request: SopLlmRequestOf<Op>,
): unknown {
  const base: Record<string, unknown> = {
    ...request,
    history: request.history.map((entry) => ({
      role: entry.role,
      text: entry.text,
    })),
  };
  if (op === 'classify') {
    const candidates = (request as SopClassifyRequest).candidates;
    base.candidates = [...candidates].sort((a, b) =>
      compareCodeUnits(a.id, b.id),
    );
  }
  return stableForCallKey(keepValueAndSource(base));
}

/** 그 요청에 어댑터가 쓰는 지시문. 키의 `promptHash` 는 이 지시문의 해시다. */
export function sopPromptFor<Op extends SopLlmOp>(
  op: Op,
  request: SopLlmRequestOf<Op>,
): SopPrompt {
  switch (op) {
    case 'classify':
      return sopClassifyPrompt(request as SopClassifyRequest);
    case 'extract':
      return sopExtractPrompt();
    case 'judge':
      return sopJudgePrompt(request as SopJudgeRequest);
    case 'compose':
      return sopComposePrompt(request as SopComposeRequest);
    default: {
      const unreachable: never = op;
      throw new Error(`알 수 없는 SOP LLM 연산: ${String(unreachable)}`);
    }
  }
}

/** 포트 요청 하나의 호출 키와 그 지시문 */
export function sopCallKeyFor<Op extends SopLlmOp>(
  op: Op,
  request: SopLlmRequestOf<Op>,
): { key: string; prompt: SopPrompt } {
  const prompt = sopPromptFor(op, request);
  return {
    key: sopCallKey(op, prompt.hash, sopCallKeyInput(op, request)),
    prompt,
  };
}
