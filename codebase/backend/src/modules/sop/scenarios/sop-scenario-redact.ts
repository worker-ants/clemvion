import { deepRedactSecrets } from '../../../shared/utils/sanitize-error-message';
import type { SopGoldenFailure } from '../eval/sop-golden-check';

/** 받은 값의 실패 경로(`cases[0].collected.주문번호.value`)에서 필요 값의 이름을 읽는다. */
const COLLECTED_PATH =
  /^cases\[\d+\]\.collected\.(.+?)(?:\.(?:value|source))?$/;

/**
 * 필요 값의 이름이 자격 증명 이름인 실패의 기대와 실제 값을 가린다. 근거: NERV `CLE-SOP-SCENARIO` 「`sop_scenario_result`」.
 *
 * 공용 마스킹은 값이 든 키의 이름을 본다. 실패는 이름이 `path` 글에만 있어서 이름을 키로 되돌려 같은 함수에 넘긴다.
 * 그래서 어떤 이름을 자격 증명으로 보는지도 공용 마스킹을 따른다. 한글 이름과 `user_password` 같은 이름은 보지 않는다.
 */
export function redactSopScenarioFailures(
  failures: readonly SopGoldenFailure[],
): SopGoldenFailure[] {
  return failures.map((failure) => {
    const name = COLLECTED_PATH.exec(failure.path)?.[1];
    if (name === undefined) return failure;
    return {
      ...failure,
      expected: redactNamed(name, failure.expected),
      actual: redactNamed(name, failure.actual),
    };
  });
}

const redactNamed = (name: string, value: unknown): unknown =>
  (deepRedactSecrets({ [name]: value }) as Record<string, unknown>)[name];
