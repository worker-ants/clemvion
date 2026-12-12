/**
 * `eval:sop` 명령줄 인자. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「명령」.
 *
 * 지금은 기록(`--record`)만 받는다. 실제 모델 평가(`--live` · `--repeat` · `--pass-rate`)는 턴 지연 측정과 함께
 * 뒤 작업이 더한다. 모르는 인자는 오타일 수 있으므로 모델을 부르기 전에 막는다.
 */

export interface SopEvalArgs {
  mode: 'record';
  /** 시나리오 묶음 이름(`scenarios/<이름>.yaml`) */
  scenarios: string;
  /** 다시 기록할 시나리오. null 이면 전부 */
  only: string[] | null;
  workspaceId: string;
  /** 판단용(분류 · 추출 · 판정) 모델 설정 */
  judgeConfigId: string;
  /** 응답 작성용 모델 설정. null 이면 판단용을 쓴다 */
  composeConfigId: string | null;
}

export class SopEvalArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SopEvalArgsError';
  }
}

export const SOP_EVAL_USAGE = [
  '사용법: pnpm --filter backend run eval:sop -- --record --workspace-id <uuid> --judge-config-id <uuid>',
  '          [--compose-config-id <uuid>] [--scenarios golden] [--only <id>[,<id>...]]',
].join('\n');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALUE_FLAGS = [
  '--scenarios',
  '--only',
  '--workspace-id',
  '--judge-config-id',
  '--compose-config-id',
] as const;
const SWITCHES = ['--record'] as const;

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
  if (!switches.has('--record')) {
    throw new SopEvalArgsError(
      '--record 가 없다. 실제 모델 평가(--live)는 아직 없다',
    );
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
  const only = values.get('--only');
  const ids =
    only === undefined ? null : only.split(',').map((id) => id.trim());
  if (ids !== null && ids.some((id) => id === '')) {
    throw new SopEvalArgsError('--only 에 빈 시나리오 id 가 있다');
  }
  return {
    mode: 'record',
    scenarios: values.get('--scenarios') ?? 'golden',
    only: ids === null ? null : [...new Set(ids)],
    workspaceId: uuid('--workspace-id', true)!,
    judgeConfigId: uuid('--judge-config-id', true)!,
    composeConfigId: uuid('--compose-config-id', false),
  };
}
