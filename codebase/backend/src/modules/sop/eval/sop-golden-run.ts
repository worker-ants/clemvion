/**
 * SOP 골든셋 묶음 실행: 기록 재생과 실제 모델 기록. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「명령」 · 「재기록 절차」.
 *
 * 재생은 시나리오마다 `ReplaySopLlm` 을 새로 만든다. 기록은 실제 모델 포트를 `RecordingSopLlm` 으로 감싸
 * 대상 시나리오를 모두 돌리고, 모두 통과했을 때만 새 기록 내용을 돌려준다. 파일을 쓰는 일은 CLI 가 한다.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SopLlmCallMeta, SopLlmPort } from '../runner/sop-runner.ports';
import {
  runSopGoldenScenario,
  type SopGoldenRunOptions,
} from './sop-golden-harness';
import {
  summarizeSopGolden,
  type SopGoldenReport,
  type SopGoldenScenarioResult,
} from './sop-golden-metrics';
import {
  parseSopGoldenRecording,
  type SopGoldenCalls,
  type SopGoldenRecording,
} from './sop-golden-recording';
import {
  SOP_GOLDEN_EVAL_DIR,
  type SopGoldenScenario,
} from './sop-golden-scenario';
import type { SopGoldenWorld } from './sop-golden-world';
import { RecordingSopLlm } from './sop-recording-llm';
import { ReplaySopLlm, type SopReplayMiss } from './sop-replay-llm';

/** 시나리오 묶음 이름. `scenarios/<이름>.yaml` 이다. */
const SCENARIO_SET_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** 시나리오 묶음 파일 경로. 묶음 이름으로 디렉터리 밖을 가리키지 못하게 막는다. */
export function sopGoldenScenarioSetPath(
  name: string,
  dir: string = SOP_GOLDEN_EVAL_DIR,
): string {
  if (!SCENARIO_SET_NAME.test(name)) {
    throw new Error(
      `시나리오 묶음 이름이 맞지 않는다: ${name} (영문 소문자 · 숫자 · - 만 쓴다)`,
    );
  }
  return join(dir, 'scenarios', `${name}.yaml`);
}

/** 기록 파일 경로. 묶음마다 `recordings/<이름>.json` 이다. */
export function sopGoldenRecordingPath(
  name: string,
  dir: string = SOP_GOLDEN_EVAL_DIR,
): string {
  sopGoldenScenarioSetPath(name, dir);
  return join(dir, 'recordings', `${name}.json`);
}

/** 기록 파일을 읽는다. 없으면 null 이다. */
export function loadSopGoldenRecording(
  path: string,
): SopGoldenRecording | null {
  if (!existsSync(path)) return null;
  return parseSopGoldenRecording(JSON.parse(readFileSync(path, 'utf8')));
}

export type SopGoldenReplayGate =
  | { kind: 'replay' }
  | { kind: 'awaiting'; task: string }
  | { kind: 'error'; message: string };

const TASK_KEY = /^CLE-T-[0-9A-Z]{6}$/;

/**
 * 재생 테스트가 기록 파일을 어떻게 다룰지 정한다.
 *
 * 첫 기록 전에는 `awaitingTask`(첫 기록을 맡은 NERV Task 키)가 있을 때만 재생을 건너뛴다. 그래야 기록이 없는 동안
 * backend 단위 테스트와 CI 잡 `sop-golden` 이 main 을 실패로 만들지 않는다. 기록 파일이 들어왔는데 표시가 남았거나
 * 표시 없이 기록 파일이 없으면 실패로 본다. 첫 기록 뒤에 기록 파일이 사라져도 조용히 건너뛰지 않게 하려는 것이다.
 */
export function sopGoldenReplayGate(
  hasRecording: boolean,
  awaitingTask: string | null,
  recordingPath: string,
): SopGoldenReplayGate {
  if (awaitingTask !== null && !TASK_KEY.test(awaitingTask)) {
    return {
      kind: 'error',
      message: `첫 기록 대기 표시는 NERV Task 키다: ${awaitingTask}`,
    };
  }
  if (hasRecording) {
    return awaitingTask === null
      ? { kind: 'replay' }
      : {
          kind: 'error',
          message: `기록 파일이 들어왔다. sop-golden.spec.ts 의 AWAITING_FIRST_RECORDING(${awaitingTask})을 null 로 바꾼다`,
        };
  }
  return awaitingTask === null
    ? {
        kind: 'error',
        message: `기록 파일이 없다: ${recordingPath}. pnpm --filter backend run eval:sop -- --record 로 기록한다`,
      }
    : { kind: 'awaiting', task: awaitingTask };
}

/**
 * 시나리오를 차례로 돌린다. 시나리오마다 쓸 LLM 포트와 옵션은 `optionsFor` 가 정하고, 앞 시나리오가 끝난 뒤에 부른다.
 * 기록용 LLM 은 지금 돌리는 시나리오 하나만 알고 있어서 여러 개를 함께 돌리면 응답이 다른 시나리오에 쌓인다.
 */
async function runInOrder(
  scenarios: readonly SopGoldenScenario[],
  optionsFor: (scenario: SopGoldenScenario) => SopGoldenRunOptions,
): Promise<SopGoldenScenarioResult[]> {
  const results: SopGoldenScenarioResult[] = [];
  for (const scenario of scenarios) {
    results.push(await runSopGoldenScenario(scenario, optionsFor(scenario)));
  }
  return results;
}

export interface SopGoldenReplayResult {
  report: SopGoldenReport;
  /** 기록이 없어 시나리오를 멈춘 판단 연산 */
  misses: SopReplayMiss[];
}

/** 기록으로 시나리오 묶음을 재생한다. */
export async function replaySopGoldenSet(
  scenarios: readonly SopGoldenScenario[],
  recording: SopGoldenRecording,
  world: SopGoldenWorld,
): Promise<SopGoldenReplayResult> {
  const llms: ReplaySopLlm[] = [];
  const results = await runInOrder(scenarios, (scenario) => {
    const llm = new ReplaySopLlm(recording.calls, scenario.id);
    llms.push(llm);
    return { world, llm };
  });
  return {
    report: summarizeSopGolden(results),
    misses: llms.flatMap((llm) => llm.misses),
  };
}

export interface SopGoldenRecordOptions {
  scenarios: readonly SopGoldenScenario[];
  world: SopGoldenWorld;
  /** 실제 모델을 부르는 포트 */
  llm: SopLlmPort;
  /** 지금 기록 파일. 없으면 null */
  previous: SopGoldenRecording | null;
  /** 이 시나리오만 다시 기록한다. null 이면 전부 */
  only: readonly string[] | null;
  /** 모델 설정을 읽을 워크스페이스 */
  workspaceId: string;
  /** 기록한 시각(ISO 8601) */
  recordedAt: string;
}

export interface SopGoldenRecordResult {
  report: SopGoldenReport;
  /** 대상 시나리오가 모두 통과했을 때만 새 기록 내용. 하나라도 실패하면 null 이고 파일을 쓰지 않는다 */
  recording: SopGoldenRecording | null;
}

/** 기록을 시작할 수 없는 입력. 모델을 부르기 전에 던진다. */
export class SopGoldenRecordInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SopGoldenRecordInputError';
  }
}

/** 기록 대상 시나리오. `--only` 의 모르는 id 와 첫 기록의 부분 기록을 막는다. */
export function sopGoldenRecordTargets(
  scenarios: readonly SopGoldenScenario[],
  only: readonly string[] | null,
  previous: SopGoldenRecording | null,
): SopGoldenScenario[] {
  if (only === null) return [...scenarios];
  if (previous === null) {
    throw new SopGoldenRecordInputError(
      '기록 파일이 없다. 첫 기록은 --only 없이 모든 시나리오를 돌린다',
    );
  }
  const ids = new Set(scenarios.map((s) => s.id));
  const unknown = only.filter((id) => !ids.has(id));
  if (unknown.length > 0) {
    throw new SopGoldenRecordInputError(
      `대본에 없는 시나리오: ${unknown.join(', ')}`,
    );
  }
  return scenarios.filter((s) => only.includes(s.id));
}

/** 실제 모델로 대상 시나리오를 돌려 기록한다. 기록하는 동안에도 같은 판정과 응답 검사를 한다. */
export async function recordSopGoldenSet(
  options: SopGoldenRecordOptions,
): Promise<SopGoldenRecordResult> {
  const { world, previous, only } = options;
  const targets = sopGoldenRecordTargets(options.scenarios, only, previous);
  const recorder = new RecordingSopLlm(options.llm);
  const results = await runInOrder(targets, (scenario) => {
    recorder.beginScenario(scenario.id);
    return {
      world,
      llm: recorder,
      replyChecks: true,
      workspaceId: options.workspaceId,
    };
  });
  const report = summarizeSopGolden(results);
  if (results.some((r) => !r.ok)) return { report, recording: null };

  const header = sopGoldenRecordingHeader(recorder.calls);
  if (only !== null && previous !== null) {
    if (
      header.provider !== previous.provider ||
      header.model !== previous.model
    ) {
      throw new SopGoldenRecordInputError(
        `기록 파일의 모델(${previous.provider}/${previous.model})과 이번 모델(${header.provider}/${header.model})이 다르다. ` +
          '다른 모델로 기록하려면 --only 없이 모든 시나리오를 다시 기록한다',
      );
    }
  }
  const base = only !== null && previous !== null ? previous : null;
  return {
    report,
    recording: {
      recordedAt: options.recordedAt,
      provider: header.provider,
      model: header.model,
      generation: header.generation,
      prompts: { ...(base?.prompts ?? {}), ...recorder.prompts },
      scenarios: {
        ...(base?.scenarios ?? {}),
        ...Object.fromEntries(
          results.map((r) => [
            r.id,
            { ok: r.ok, failures: [...r.failures, ...r.replyIssues] },
          ]),
        ),
      },
      calls: { ...(base?.calls ?? {}), ...recorder.calls },
    },
  };
}

/**
 * 기록 파일 머리의 제공자 · 모델 · 생성 설정. 응답 meta 에서 읽는다. 머리의 모델은 판단용 모델이고
 * 응답 작성용 모델은 `generation.compose` 에 둔다.
 */
export function sopGoldenRecordingHeader(calls: SopGoldenCalls): {
  provider: string;
  model: string;
  generation: Record<string, unknown>;
} {
  let judgment: SopLlmCallMeta | null = null;
  let compose: SopLlmCallMeta | null = null;
  for (const byKey of Object.values(calls)) {
    for (const records of Object.values(byKey)) {
      for (const record of records) {
        if (record.op === 'compose') compose ??= record.meta;
        else judgment ??= record.meta;
      }
    }
  }
  const describe = (meta: SopLlmCallMeta | null) =>
    meta === null
      ? null
      : {
          provider: meta.provider ?? 'unknown',
          model: meta.model ?? 'unknown',
          params: meta.params ?? {},
        };
  const judge = describe(judgment);
  return {
    provider: judge?.provider ?? 'unknown',
    model: judge?.model ?? 'unknown',
    generation: { judgment: judge, compose: describe(compose) },
  };
}
