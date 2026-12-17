import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeLlm } from '../runner/__tests__/sop-fakes';
import { sopModelLike } from './__tests__/sop-model-like';
import {
  loadSopGoldenRecording,
  recordSopGoldenSet,
  replaySopGoldenSet,
  SopGoldenRecordInputError,
  sopGoldenRecordingHeader,
  sopGoldenRecordingPath,
  sopGoldenReplayGate,
  sopGoldenScenarioSetPath,
} from './sop-golden-run';
import {
  loadSopGoldenScenarios,
  type SopGoldenScenario,
} from './sop-golden-scenario';
import { loadSopGoldenWorld } from './sop-golden-world';

const world = loadSopGoldenWorld();
const golden = loadSopGoldenScenarios();
const pick = (...ids: string[]): SopGoldenScenario[] =>
  ids.map((id) => golden.find((s) => s.id === id)!);

const modelLike = (model = 'test-model') => sopModelLike({ model });

const recordOptions = {
  world,
  workspaceId: 'ws',
  recordedAt: '2026-12-11T00:00:00.000Z',
};

describe('SOP 골든셋 묶음 실행', () => {
  it('시나리오 묶음 이름으로 디렉터리 밖을 가리키지 못한다', () => {
    expect(sopGoldenScenarioSetPath('golden', '/e')).toBe(
      '/e/scenarios/golden.yaml',
    );
    expect(sopGoldenRecordingPath('template', '/e')).toBe(
      '/e/recordings/template.json',
    );
    for (const name of ['../x', 'a/b', 'Golden', '']) {
      expect(() => sopGoldenScenarioSetPath(name)).toThrow(
        '시나리오 묶음 이름',
      );
    }
  });

  it('기록한 응답으로 재생하면 같은 판정이 나오고 모델을 부르지 않는다', async () => {
    const scenarios = pick('delivery-track', 'cancel-only-before-shipping');
    const recorded = await recordSopGoldenSet({
      ...recordOptions,
      scenarios,
      llm: modelLike(),
      previous: null,
      only: null,
    });
    expect(recorded.report.scenarios.map((r) => [r.id, r.ok])).toEqual([
      ['delivery-track', true],
      ['cancel-only-before-shipping', true],
    ]);
    const recording = recorded.recording!;
    expect(recording).toMatchObject({
      recordedAt: '2026-12-11T00:00:00.000Z',
      provider: 'test-provider',
      model: 'test-model',
      generation: {
        judgment: { model: 'test-model', params: { temperature: 0 } },
        compose: { model: 'test-model-compose' },
      },
      scenarios: {
        'delivery-track': { ok: true, failures: [] },
        'cancel-only-before-shipping': { ok: true, failures: [] },
      },
    });
    expect(Object.keys(recording.prompts).length).toBeGreaterThan(0);

    // 파일로 썼다가 다시 읽어도 형식 검사를 통과한다.
    const path = join(
      mkdtempSync(join(tmpdir(), 'sop-golden-')),
      'golden.json',
    );
    writeFileSync(path, JSON.stringify(recording));
    const loaded = loadSopGoldenRecording(path)!;
    const replay = await replaySopGoldenSet(scenarios, loaded, world);
    expect(replay.misses).toEqual([]);
    expect(replay.report.scenarios.every((r) => r.ok)).toBe(true);
    expect(replay.report.scenarios.every((r) => r.placeholders === 0)).toBe(
      true,
    );
    expect(
      loadSopGoldenRecording(join(tmpdir(), 'nope-sop-golden.json')),
    ).toBeNull();
  });

  it('기록 중 한 시나리오라도 실패하면 기록 내용을 돌려주지 않는다', async () => {
    const llm = modelLike();
    llm.compose = () =>
      Promise.reject(
        new Error('응답 검사 대상이 아니라 시나리오 실패를 일으킨다'),
      );
    const recorded = await recordSopGoldenSet({
      ...recordOptions,
      scenarios: pick('delivery-track'),
      llm,
      previous: null,
      only: null,
    });
    expect(recorded.recording).toBeNull();
    expect(recorded.report.metrics.scenarioPassRate).toBe(0);
  });

  it('--only 는 그 시나리오의 기록만 바꾸고 나머지는 둔다', async () => {
    const first = await recordSopGoldenSet({
      ...recordOptions,
      scenarios: pick('delivery-track', 'cancel-only-before-shipping'),
      llm: modelLike(),
      previous: null,
      only: null,
    });
    const previous = first.recording!;
    const again = await recordSopGoldenSet({
      ...recordOptions,
      recordedAt: '2026-12-12T00:00:00.000Z',
      scenarios: golden,
      llm: modelLike(),
      previous,
      only: ['delivery-track'],
    });
    expect(again.report.scenarios.map((r) => r.id)).toEqual(['delivery-track']);
    const next = again.recording!;
    expect(next.calls['cancel-only-before-shipping']).toEqual(
      previous.calls['cancel-only-before-shipping'],
    );
    expect(next.calls['delivery-track']).toEqual(
      previous.calls['delivery-track'],
    );
    expect(Object.keys(next.scenarios).sort()).toEqual([
      'cancel-only-before-shipping',
      'delivery-track',
    ]);
    expect(next.recordedAt).toBe('2026-12-12T00:00:00.000Z');
  });

  it('--only 의 입력 오류는 모델을 부르기 전에 막는다', async () => {
    const llm = new FakeLlm();
    await expect(
      recordSopGoldenSet({
        ...recordOptions,
        scenarios: golden,
        llm,
        previous: null,
        only: ['delivery-track'],
      }),
    ).rejects.toThrow(SopGoldenRecordInputError);
    const previous = (
      await recordSopGoldenSet({
        ...recordOptions,
        scenarios: pick('delivery-track'),
        llm: modelLike(),
        previous: null,
        only: null,
      })
    ).recording!;
    await expect(
      recordSopGoldenSet({
        ...recordOptions,
        scenarios: golden,
        llm,
        previous,
        only: ['no-such-scenario'],
      }),
    ).rejects.toThrow('대본에 없는 시나리오: no-such-scenario');
    expect(llm.calls).toEqual([]);
  });

  it('--only 로 머리와 다른 모델을 기록하면 파일을 쓰지 않도록 던진다', async () => {
    const previous = (
      await recordSopGoldenSet({
        ...recordOptions,
        scenarios: pick('delivery-track'),
        llm: modelLike('model-a'),
        previous: null,
        only: null,
      })
    ).recording!;
    await expect(
      recordSopGoldenSet({
        ...recordOptions,
        scenarios: golden,
        llm: modelLike('model-b'),
        previous,
        only: ['delivery-track'],
      }),
    ).rejects.toThrow('모든 시나리오를 다시 기록한다');
  });

  it('응답이 없으면 머리의 제공자 · 모델을 unknown 으로 둔다', () => {
    expect(sopGoldenRecordingHeader({})).toEqual({
      provider: 'unknown',
      model: 'unknown',
      generation: { judgment: null, compose: null },
    });
  });
});

describe('재생 테스트의 첫 기록 대기', () => {
  const path = '/repo/eval/sop/recordings/golden.json';

  it('기록 파일이 있고 대기 표시가 없으면 재생한다', () => {
    expect(sopGoldenReplayGate(true, null, path)).toEqual({ kind: 'replay' });
  });

  it('기록 파일이 없어도 대기 표시가 있으면 재생을 건너뛴다', () => {
    expect(sopGoldenReplayGate(false, 'CLE-T-3K3KYV', path)).toEqual({
      kind: 'awaiting',
      task: 'CLE-T-3K3KYV',
    });
  });

  it('대기 표시 없이 기록 파일이 없으면 실패한다', () => {
    const gate = sopGoldenReplayGate(false, null, path);
    expect(gate.kind).toBe('error');
    expect(gate.kind === 'error' && gate.message).toContain(
      `기록 파일이 없다: ${path}`,
    );
  });

  it('기록 파일이 들어왔는데 대기 표시가 남아 있으면 실패한다', () => {
    const gate = sopGoldenReplayGate(true, 'CLE-T-3K3KYV', path);
    expect(gate.kind).toBe('error');
    expect(gate.kind === 'error' && gate.message).toContain(
      'AWAITING_FIRST_RECORDING',
    );
  });

  it('대기 표시는 NERV Task 키여야 한다', () => {
    const gate = sopGoldenReplayGate(false, '나중에', path);
    expect(gate.kind).toBe('error');
  });
});
