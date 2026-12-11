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
  sopGoldenReplayGate,
  type SopGoldenReplayResult,
} from './sop-golden-run';
import { loadSopGoldenScenarios } from './sop-golden-scenario';
import { loadSopGoldenWorld } from './sop-golden-world';

/**
 * 첫 기록을 기다리는 동안만 두는 표시다. 값은 첫 기록을 맡은 NERV Task 키다.
 * 기록 파일이 없고 이 값이 있으면 재생을 건너뛴다. 첫 기록을 커밋할 때 이 값을 `null` 로 바꾼다.
 * 그 뒤로는 기록 파일이 없으면 실패한다(`sopGoldenReplayGate`).
 */
const AWAITING_FIRST_RECORDING: string | null = 'CLE-T-3K3KYV';

const scenarios = loadSopGoldenScenarios();
const recordingPath = sopGoldenRecordingPath('golden');
const recording = loadSopGoldenRecording(recordingPath);
const gate = sopGoldenReplayGate(
  recording !== null,
  AWAITING_FIRST_RECORDING,
  recordingPath,
);

describe('SOP 골든셋 재생 (REQ-SOPEVAL-016)', () => {
  it('기록 파일과 첫 기록 대기 표시가 맞물린다', () => {
    if (gate.kind === 'error') throw new Error(gate.message);
  });

  if (gate.kind !== 'replay' || recording === null) {
    if (gate.kind === 'awaiting') {
      // 재생을 하지 않았다는 사실을 CI 로그에 남긴다. 첫 기록 Task 가 끝나면 표시를 지운다.
      console.warn(
        `[sop-golden] 기록 파일이 없어 재생 ${scenarios.length}개를 건너뛴다. 첫 기록 Task ${gate.task} 가 끝나면 이 대기 표시를 지운다.`,
      );
    }
    it.todo(
      `첫 기록 뒤 시나리오 ${scenarios.length}개를 재생한다 (${gate.kind === 'awaiting' ? gate.task : '기록 없음'})`,
    );
    return;
  }

  let replay: SopGoldenReplayResult;

  beforeAll(async () => {
    replay = await replaySopGoldenSet(
      scenarios,
      recording,
      loadSopGoldenWorld(),
    );
  });

  it('기록이 대본의 시나리오를 모두 덮고 기록할 때 모두 통과했다', () => {
    expect(Object.keys(recording.scenarios).sort()).toEqual(
      scenarios.map((s) => s.id).sort(),
    );
    const failedAtRecord = Object.entries(recording.scenarios)
      .filter(([, value]) => !value.ok)
      .map(([id]) => id);
    expect(failedAtRecord).toEqual([]);
  });

  it('판단 연산의 기록이 모두 있다', () => {
    expect(replay.misses).toEqual([]);
  });

  it.each(scenarios.map((s) => [s.id]))('%s', (id) => {
    const result = replay.report.scenarios.find((r) => r.id === id);
    expect(result?.failures).toEqual([]);
    expect(result?.ok).toBe(true);
  });
});
