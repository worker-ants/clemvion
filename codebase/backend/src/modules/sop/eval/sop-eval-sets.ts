/**
 * `--live` 가 돌리는 시나리오 묶음과 그 픽스처 세계 로더. 묶음 이름은 `scenarios/<이름>.yaml` 이다.
 * 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「명령」, `CLE-SOP-EVAL` 「실제 모델 평가」.
 *
 * 묶음 이름 목록은 이 표 하나가 정본이다. 인자 검사(`sop-eval-args.ts`)와 세계 선택(`sop-live-run.ts`)이 모두 여기서 읽는다.
 */
import type { SopEvalWorld } from './sop-eval-shared';
import { loadSopGoldenWorld } from './sop-golden-world';
import { loadSopTemplateWorld } from './sop-template-world';

/** 묶음 이름 → 픽스처 세계 로더. 템플릿 묶음은 템플릿 세계, 골든셋 묶음은 골든셋 세계다 */
export const SOP_LIVE_SCENARIO_WORLDS: Readonly<
  Record<string, () => SopEvalWorld>
> = {
  template: () => loadSopTemplateWorld(),
  golden: () => loadSopGoldenWorld(),
};

/** `--live` 가 돌리는 시나리오 묶음 이름. 묶음마다 픽스처 세계가 다르다 */
export const SOP_LIVE_SCENARIO_SETS: readonly string[] = Object.keys(
  SOP_LIVE_SCENARIO_WORLDS,
);
