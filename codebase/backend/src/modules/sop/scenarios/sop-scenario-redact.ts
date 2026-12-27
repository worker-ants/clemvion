import type { SopGoldenFailure } from '../eval/sop-golden-check';
import {
  redactSopNamedValue,
  redactSopNamedValues,
  redactSopSourcedValue,
  redactSopSourcedValues,
} from '../trace/sop-credential-name';
import type { SopScenarioStoredTurn } from './sop-scenario-play';

/** 받은 값의 실패 경로(`cases[0].collected.주문번호.value`)에서 필요 값의 이름을 읽는다. */
const COLLECTED_PATH = /^cases\[\d+\]\.collected\.(.+?)(?:\.(value|source))?$/;

/**
 * 턴 결과에서 이름이 자격 증명을 뜻하는 값을 가린다. 저장하기 전과 조회 응답에서 함께 쓴다.
 * 근거: NERV `CLE-SOP-EVAL-TRACE-STORE` 「이름으로 가리는 값」.
 */
export function redactSopScenarioTurn<T extends SopScenarioStoredTurn>(
  turn: T,
): T {
  const { actual, failures, toolCalls } = turn;
  return {
    ...turn,
    ...(actual ? { actual: redactActual(actual) } : {}),
    ...(failures ? { failures: failures.map(redactFailure) } : {}),
    ...(toolCalls
      ? {
          toolCalls: toolCalls.map((call) => ({
            ...call,
            args: redactSopNamedValues(call.args),
          })),
        }
      : {}),
  };
}

type StoredActual = NonNullable<SopScenarioStoredTurn['actual']>;

const redactActual = (actual: StoredActual): StoredActual => ({
  ...actual,
  cases: actual.cases.map((item) => ({
    ...item,
    collected: redactSopSourcedValues(item.collected) as typeof item.collected,
  })),
});

/**
 * 이름은 `path` 에 있다. 요청 건이 통째로 없으면 기대한 요청 건 전체가, 값이 통째로 없으면 기대한 값과 출처가 `expected` 에
 * 실린다.
 */
function redactFailure(failure: SopGoldenFailure): SopGoldenFailure {
  const [, name, part] = COLLECTED_PATH.exec(failure.path) ?? [];
  if (name === undefined) {
    return { ...failure, expected: redactExpectedCase(failure.expected) };
  }
  // 출처만 견준 항목에는 값이 없다.
  if (part === 'source') return failure;
  return {
    ...failure,
    expected:
      part === 'value'
        ? redactSopNamedValue(name, failure.expected)
        : redactSopSourcedValue(name, failure.expected),
    actual: redactSopNamedValue(name, failure.actual),
  };
}

function redactExpectedCase(expected: unknown): unknown {
  if (expected === null || typeof expected !== 'object') return expected;
  const { collected } = expected as { collected?: unknown };
  if (collected === null || typeof collected !== 'object') return expected;
  return {
    ...expected,
    collected: redactSopSourcedValues(collected as Record<string, unknown>),
  };
}
