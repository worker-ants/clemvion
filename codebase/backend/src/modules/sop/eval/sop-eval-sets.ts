/**
 * `--live` 가 돌리는 시나리오 묶음 이름. 묶음 이름은 `eval/sop/scenarios/<이름>.yaml` 이다.
 * 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「명령」, `CLE-SOP-EVAL` 「실제 모델 평가」.
 *
 * 묶음 이름 목록은 이 모듈이 정본이다. 인자 읽기(`sop-eval-args.ts`)가 이 모듈만 읽어도 픽스처 세계 · 도구 모듈을 끌어오지
 * 않도록 아무것도 import 하지 않는다. 묶음마다 세계 로더는 `sop-live-run.ts` 의 `SOP_LIVE_SCENARIO_WORLDS` 에 있고, 그
 * 표의 키 타입이 이 목록이라 둘이 어긋나면 컴파일되지 않는다.
 *
 * 묶음을 더할 때 고칠 곳:
 * - 이 목록. `SOP_EVAL_USAGE` 의 `--scenarios` 표기는 이 목록으로 만든다.
 * - `sop-live-run.ts` 의 `SOP_LIVE_SCENARIO_WORLDS`. 빠뜨리면 타입 오류다.
 * - `eval/sop/scenarios/<이름>.yaml`. 없으면 `sop-eval-sets.spec.ts` 가 실패한다.
 * - 사람이 읽는 사용법: `eval/sop/README.md` 「실제 모델 평가」와 `src/scripts/eval-sop.ts` 머리 주석.
 * - `sop-eval-sets.spec.ts` 의 목록 단언.
 */

/** `--live` 가 돌리는 시나리오 묶음 이름. 묶음마다 픽스처 세계가 다르다 */
export const SOP_LIVE_SCENARIO_SETS = ['template', 'golden'] as const;

export type SopLiveScenarioSet = (typeof SOP_LIVE_SCENARIO_SETS)[number];

/** `--scenarios` 를 주지 않았을 때 돌리는 묶음 */
export const SOP_LIVE_DEFAULT_SCENARIO_SET: SopLiveScenarioSet = 'template';

/** 묶음 이름인지 본다. 목록에 있는 값만 받으므로 `constructor` 같은 프로토타입 키도 거절한다 */
export function isSopLiveScenarioSet(
  value: string,
): value is SopLiveScenarioSet {
  return (SOP_LIVE_SCENARIO_SETS as readonly string[]).includes(value);
}
