/**
 * `eval:sop` 명령줄 인자. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「명령」, `CLE-SOP-EVAL` 「실제 모델 평가」.
 *
 * 기록(`--record`)과 실제 모델 평가(`--live`) 가운데 하나를 받는다. 둘 다 모델 설정을 `--workspace-id` ·
 * `--judge-config-id` · `--compose-config-id` 로 받는다. 모르는 인자나 그 모드에 없는 인자는 오타일 수 있으므로 모델을
 * 부르기 전에 막는다.
 */
import {
  isSopLiveScenarioSet,
  SOP_LIVE_DEFAULT_SCENARIO_SET,
  SOP_LIVE_SCENARIO_SETS,
  type SopLiveScenarioSet,
} from './sop-eval-sets';

interface SopEvalModelArgs {
  workspaceId: string;
  /** 판단용(분류 · 추출 · 판정) 모델 설정 */
  judgeConfigId: string;
  /** 응답 작성용 모델 설정. null 이면 판단용을 쓴다 */
  composeConfigId: string | null;
}

export interface SopEvalRecordArgs extends SopEvalModelArgs {
  mode: 'record';
  /** 시나리오 묶음 이름(`scenarios/<이름>.yaml`) */
  scenarios: string;
  /** 다시 기록할 시나리오. null 이면 전부 */
  only: string[] | null;
}

export interface SopEvalLiveArgs extends SopEvalModelArgs {
  mode: 'live';
  /** 시나리오 묶음 이름(`scenarios/<이름>.yaml`). 묶음 목록은 `sop-eval-sets.ts` 가 정본이다 */
  scenarios: SopLiveScenarioSet;
  /** 시나리오마다 돌릴 횟수 */
  repeat: number;
  /** 통과율 기준(0 ~ 1). 통과율이 이보다 낮으면 리포트를 실패로 표시한다 */
  passRate: number;
}

export type SopEvalArgs = SopEvalRecordArgs | SopEvalLiveArgs;

export class SopEvalArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SopEvalArgsError';
  }
}

/** `--live` 반복 수 기본값(`CLE-SOP-EVAL` 「실제 모델 평가」) */
export const SOP_LIVE_DEFAULT_REPEAT = 3;
/** `--live` 통과율 기준 기본값. 1단계 기준이 95% 다 */
export const SOP_LIVE_DEFAULT_PASS_RATE = 0.95;
export const SOP_EVAL_USAGE = [
  '사용법: pnpm --filter backend run eval:sop -- --record --workspace-id <uuid> --judge-config-id <uuid>',
  '          [--compose-config-id <uuid>] [--scenarios golden] [--only <id>[,<id>...]]',
  '        pnpm --filter backend run eval:sop -- --live --workspace-id <uuid> --judge-config-id <uuid>',
  `          [--compose-config-id <uuid>] [--scenarios ${SOP_LIVE_SCENARIO_SETS.join('|')}] [--repeat 3] [--pass-rate 0.95]`,
].join('\n');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALUE_FLAGS = [
  '--scenarios',
  '--only',
  '--workspace-id',
  '--judge-config-id',
  '--compose-config-id',
  '--repeat',
  '--pass-rate',
] as const;
const SWITCHES = ['--record', '--live'] as const;
/** 모드마다 받지 않는 인자 */
const MODE_ONLY_FLAGS: Record<SopEvalArgs['mode'], readonly string[]> = {
  record: ['--repeat', '--pass-rate'],
  live: ['--only'],
};
const POSITIVE_INTEGER = /^[1-9][0-9]*$/;
const DECIMAL = /^(?:0|1|0?\.[0-9]+|1\.0+)$/;

/** `process.argv.slice(2)` 를 읽는다. `--flag value` 와 `--flag=value` 를 받는다. */
export function parseSopEvalArgs(argv: readonly string[]): SopEvalArgs {
  const values = new Map<string, string>();
  const switches = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    // pnpm 이 넘기는 구분자
    if (arg === '--') continue;
    const eq = arg.indexOf('=');
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    if ((SWITCHES as readonly string[]).includes(name) && eq < 0) {
      switches.add(name);
      continue;
    }
    if (!(VALUE_FLAGS as readonly string[]).includes(name)) {
      throw new SopEvalArgsError(`모르는 인자: ${arg}`);
    }
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined || value === '' || value.startsWith('--')) {
      throw new SopEvalArgsError(`${name} 에 값이 없다`);
    }
    if (values.has(name)) throw new SopEvalArgsError(`${name} 를 두 번 줬다`);
    values.set(name, value);
  }
  const record = switches.has('--record');
  const live = switches.has('--live');
  if (record && live) {
    throw new SopEvalArgsError('--record 와 --live 는 함께 쓰지 않는다');
  }
  if (!record && !live) {
    throw new SopEvalArgsError('--record 나 --live 가 없다');
  }
  const mode: SopEvalArgs['mode'] = record ? 'record' : 'live';
  for (const name of MODE_ONLY_FLAGS[mode]) {
    if (values.has(name)) {
      throw new SopEvalArgsError(`${name} 는 --${mode} 에서 쓰지 않는다`);
    }
  }
  const uuid = (name: string, required: boolean): string | null => {
    const value = values.get(name);
    if (value === undefined) {
      if (required) throw new SopEvalArgsError(`${name} 가 없다`);
      return null;
    }
    if (!UUID.test(value))
      throw new SopEvalArgsError(`${name} 는 UUID 다: ${value}`);
    return value;
  };
  const model = {
    workspaceId: uuid('--workspace-id', true)!,
    judgeConfigId: uuid('--judge-config-id', true)!,
    composeConfigId: uuid('--compose-config-id', false),
  };
  return mode === 'record'
    ? {
        mode,
        scenarios: values.get('--scenarios') ?? 'golden',
        only: onlyIds(values.get('--only')),
        ...model,
      }
    : {
        mode,
        scenarios: liveScenarioSet(values.get('--scenarios')),
        repeat: repeatOf(values.get('--repeat')),
        passRate: passRateOf(values.get('--pass-rate')),
        ...model,
      };
}

function onlyIds(only: string | undefined): string[] | null {
  if (only === undefined) return null;
  const ids = only.split(',').map((id) => id.trim());
  if (ids.some((id) => id === '')) {
    throw new SopEvalArgsError('--only 에 빈 시나리오 id 가 있다');
  }
  return [...new Set(ids)];
}

function liveScenarioSet(value: string | undefined): SopLiveScenarioSet {
  if (value === undefined) return SOP_LIVE_DEFAULT_SCENARIO_SET;
  if (!isSopLiveScenarioSet(value)) {
    throw new SopEvalArgsError(
      `--live 의 --scenarios 는 ${SOP_LIVE_SCENARIO_SETS.join(' · ')} 가운데 하나다: ${value}`,
    );
  }
  return value;
}

function repeatOf(value: string | undefined): number {
  if (value === undefined) return SOP_LIVE_DEFAULT_REPEAT;
  if (!POSITIVE_INTEGER.test(value)) {
    throw new SopEvalArgsError(`--repeat 는 1 이상의 정수다: ${value}`);
  }
  return Number(value);
}

function passRateOf(value: string | undefined): number {
  if (value === undefined) return SOP_LIVE_DEFAULT_PASS_RATE;
  if (!DECIMAL.test(value)) {
    throw new SopEvalArgsError(
      `--pass-rate 는 0 이상 1 이하의 소수다: ${value}`,
    );
  }
  return Number(value);
}
