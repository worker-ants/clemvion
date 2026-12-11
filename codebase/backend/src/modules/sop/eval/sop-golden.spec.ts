/**
 * SOP 골든셋 재생. 근거: NERV `CLE-SOP-EVAL` REQ-SOPEVAL-016, `CLE-SOP-EVAL-GOLDEN` 「재생 규칙」 · 「판정」.
 *
 * 대본 56개를 기록해 둔 LLM 응답으로 운영 runner 에 재생한다. 한 시나리오라도 판정에 실패하면 실패한다.
 * DB · 네트워크 · 모델 키 없이 돈다. CI 잡 `sop-golden` 과 backend 단위 테스트가 이 파일을 돌린다.
 * 기록이 없거나 낡았으면 `pnpm --filter backend run eval:sop -- --record` 로 다시 기록한다(eval/sop/README.md).
 */
import {
  loadSopGoldenRecording,
  replaySopGoldenSet,
  sopGoldenRecordingPath,
  type SopGoldenReplayResult,
} from './sop-golden-run';
import { loadSopGoldenScenarios } from './sop-golden-scenario';
import { loadSopGoldenWorld } from './sop-golden-world';

const scenarios = loadSopGoldenScenarios();
const recordingPath = sopGoldenRecordingPath('golden');
const recording = loadSopGoldenRecording(recordingPath);

describe('SOP 골든셋 재생 (REQ-SOPEVAL-016)', () => {
  let replay: SopGoldenReplayResult | null = null;

  beforeAll(async () => {
    if (recording) {
      replay = await replaySopGoldenSet(
        scenarios,
        recording,
        loadSopGoldenWorld(),
      );
    }
  });

  it('기록 파일이 있다', () => {
    if (!recording) {
      throw new Error(
        `기록 파일이 없다: ${recordingPath}. pnpm --filter backend run eval:sop -- --record 로 기록한다`,
      );
    }
  });

  it('기록이 대본의 시나리오를 모두 덮고 기록할 때 모두 통과했다', () => {
    if (!recording) return;
    expect(Object.keys(recording.scenarios).sort()).toEqual(
      scenarios.map((s) => s.id).sort(),
    );
    const failedAtRecord = Object.entries(recording.scenarios)
      .filter(([, value]) => !value.ok)
      .map(([id]) => id);
    expect(failedAtRecord).toEqual([]);
  });

  it('판단 연산의 기록이 모두 있다', () => {
    if (!replay) return;
    expect(replay.misses).toEqual([]);
  });

  it.each(scenarios.map((s) => [s.id]))('%s', (id) => {
    if (!replay) return;
    const result = replay.report.scenarios.find((r) => r.id === id);
    expect(result?.failures).toEqual([]);
    expect(result?.ok).toBe(true);
  });
});
