/**
 * `eval:sop` — SOP 시나리오를 실제 모델로 기록하거나 평가한다. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「명령」 · 「재기록 절차」,
 * `CLE-SOP-EVAL` 「실제 모델 평가」 · 「턴 지연 측정」.
 *
 *   pnpm --filter backend run eval:sop -- --record --workspace-id <uuid> --judge-config-id <uuid>
 *     [--compose-config-id <uuid>] [--scenarios golden] [--only <id>[,<id>...]]
 *   pnpm --filter backend run eval:sop -- --live --workspace-id <uuid> --judge-config-id <uuid>
 *     [--compose-config-id <uuid>] [--scenarios template|golden] [--repeat 3] [--pass-rate 0.95]
 *
 * - 운영자 · 개발자가 직접 돌린다. CI 는 기록 파일을 재생만 한다(`sop-golden.spec.ts`).
 * - 그 워크스페이스의 모델 설정으로 제품 `LlmService` 를 부른다. 호출은 그 워크스페이스 `llm_usage_log` 에 쌓인다.
 *   평가 실행은 워크플로 실행이 아니므로 사용량 기록에 워크플로 · 실행 id 를 넣지 않는다(외래 키가 걸려 있다).
 * - `--record`: 대상 시나리오가 모두 통과해야 `eval/sop/recordings/<묶음>.json` 을 쓴다. 하나라도 실패하면 쓰지 않고
 *   1 로 끝난다.
 * - `--live`: 묶음을 정한 횟수만큼 돌려 통과율 · 실패 내역 · 응답 검사 위반 · 턴 지연을 리포트한다. 통과율이 기준보다
 *   낮으면 1 로 끝난다. 도구는 픽스처라 실제 쇼핑몰은 부르지 않는다. 파일은 쓰지 않는다.
 * - 인자 오류는 모델을 부르기 전에 2 로 끝난다.
 * - 명령의 흐름 · 출력 · 종료 코드는 `runEvalSop` 에 있다. 모델 부팅 · 시계 · 출력은 {@link EvalSopDeps} 로 받아서
 *   `eval-sop.spec.ts` 가 실제 모델 없이 시험한다.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { NestFactory } from '@nestjs/core';
import { LlmService } from '../modules/llm/llm.service';
import {
  SopLlmAdapter,
  type SopLlmAdapterOptions,
  type SopLlmChatService,
} from '../modules/sop/llm';
import type { SopLlmPort } from '../modules/sop/runner/sop-runner.ports';
import { SopEvalCliModule } from '../modules/sop/eval/sop-eval-cli.module';
import {
  parseSopEvalArgs,
  SOP_EVAL_USAGE,
  SopEvalArgsError,
  type SopEvalArgs,
  type SopEvalLiveArgs,
  type SopEvalRecordArgs,
} from '../modules/sop/eval/sop-eval-args';
import type { SopGoldenReport } from '../modules/sop/eval/sop-golden-metrics';
import {
  loadSopGoldenRecording,
  recordSopGoldenSet,
  SopGoldenRecordInputError,
  sopGoldenRecordingPath,
  sopGoldenRecordTargets,
  sopGoldenScenarioSetPath,
} from '../modules/sop/eval/sop-golden-run';
import {
  loadSopGoldenScenarios,
  SOP_GOLDEN_EVAL_DIR,
} from '../modules/sop/eval/sop-golden-scenario';
import { loadSopGoldenWorld } from '../modules/sop/eval/sop-golden-world';
import {
  formatSopLivePercent,
  formatSopLiveReport,
  loadSopLiveWorld,
  runSopLiveEval,
  sopLiveExitCode,
  sopLiveFailureMessage,
} from '../modules/sop/eval/sop-live-run';

/** 명령이 바깥에서 받는 것. 시험은 가짜로 바꿔 끼운다. */
export interface EvalSopDeps {
  /** 실제 모델을 부르는 포트를 만들어 `run` 에 넘기고 끝나면 정리한다. */
  withLlm<T>(
    args: SopEvalArgs,
    run: (llm: SopLlmPort) => Promise<T>,
  ): Promise<T>;
  /** 시나리오 묶음(`scenarios/`)과 기록 파일(`recordings/`)이 있는 폴더 */
  evalDir: string;
  /** 기록한 시각 */
  now(): Date;
  /** 턴 지연을 재는 단조 시각(밀리초) */
  monotonicMs(): number;
  /** 표준 출력 한 줄 */
  log(line: string): void;
  /** 표준 에러. 예기치 못한 에러는 객체 그대로 넘긴다. */
  error(message: unknown): void;
}

/**
 * `LlmService` 를 SOP LLM 어댑터가 부르는 모양으로 맞춘다. 평가 실행은 워크플로 실행이 아니라서 어댑터가 준 실행
 * 문맥을 빼고 부른다. 사용량은 워크스페이스에만 귀속한다.
 */
export function evalSopChatService(
  llm: Pick<LlmService, 'chat' | 'resolveConfig'>,
): SopLlmChatService {
  return {
    chat: (config, params, _context, opts) =>
      llm.chat(config, params, {}, opts),
    resolveConfig: (configId, workspaceId) =>
      llm.resolveConfig(configId, workspaceId),
  };
}

/** 명령 인자를 SOP LLM 어댑터 설정으로 옮긴다. 작성 설정을 주지 않으면 어댑터가 판단용으로 응답을 쓴다. */
export function evalSopAdapterOptions(
  args: Pick<SopEvalArgs, 'judgeConfigId' | 'composeConfigId'>,
): SopLlmAdapterOptions {
  return {
    judgment: { llmConfigId: args.judgeConfigId },
    reply: args.composeConfigId ? { llmConfigId: args.composeConfigId } : null,
  };
}

/** 경량 모듈을 부팅해 제품 `LlmService` 로 SOP LLM 포트를 만들고 `run` 이 끝나면 닫는다. */
export async function withSopLlm<T>(
  args: SopEvalArgs,
  run: (llm: SopLlmPort) => Promise<T>,
): Promise<T> {
  const app = await NestFactory.createApplicationContext(SopEvalCliModule, {
    logger: ['error', 'warn'],
  });
  try {
    const adapter = new SopLlmAdapter(
      evalSopChatService(app.get(LlmService)),
      evalSopAdapterOptions(args),
    );
    return await run(adapter);
  } finally {
    await app.close();
  }
}

function printReport(report: SopGoldenReport, deps: EvalSopDeps): void {
  const passed = report.scenarios.filter((r) => r.ok).length;
  deps.log(
    `\n## SOP 골든셋 기록 결과: ${passed}/${report.scenarios.length} 통과`,
  );
  deps.log(JSON.stringify(report.metrics, null, 2));
  for (const result of report.scenarios.filter((r) => !r.ok)) {
    deps.log(`\n- ${result.id}`);
    for (const failure of result.failures) {
      deps.log(
        `  턴 ${failure.turn} ${failure.path}: 기대 ${JSON.stringify(failure.expected)} · 실제 ${JSON.stringify(failure.actual)}`,
      );
    }
    for (const issue of result.replyIssues) {
      deps.log(`  턴 ${issue.turn} 응답 검사 ${issue.rule}: ${issue.text}`);
    }
  }
}

async function live(args: SopEvalLiveArgs, deps: EvalSopDeps): Promise<number> {
  const scenarios = loadSopGoldenScenarios(
    sopGoldenScenarioSetPath(args.scenarios, deps.evalDir),
  );
  const world = loadSopLiveWorld(args.scenarios);
  deps.log(
    `SOP 실제 모델 평가: 묶음 ${args.scenarios} · 시나리오 ${scenarios.length}개 × ${args.repeat}회 · 기준 ${formatSopLivePercent(args.passRate)}`,
  );
  const report = await deps.withLlm(args, (llm) =>
    runSopLiveEval({
      scenarioSet: args.scenarios,
      scenarios,
      world,
      llm,
      repeat: args.repeat,
      passRate: args.passRate,
      workspaceId: args.workspaceId,
      monotonicMs: () => deps.monotonicMs(),
    }),
  );
  for (const line of formatSopLiveReport(report)) deps.log(line);
  const failure = sopLiveFailureMessage(report);
  if (failure !== null) deps.error(failure);
  return sopLiveExitCode(report);
}

async function record(
  args: SopEvalRecordArgs,
  deps: EvalSopDeps,
): Promise<number> {
  const scenarios = loadSopGoldenScenarios(
    sopGoldenScenarioSetPath(args.scenarios, deps.evalDir),
  );
  const recordingPath = sopGoldenRecordingPath(args.scenarios, deps.evalDir);
  const previous = loadSopGoldenRecording(recordingPath);
  // 모델을 부르기 전에 대상을 확정한다(모르는 id · 첫 기록의 부분 기록을 막는다).
  const targets = sopGoldenRecordTargets(scenarios, args.only, previous);
  deps.log(
    `SOP 골든셋 기록: 묶음 ${args.scenarios} · 시나리오 ${targets.length}개 · 기록 파일 ${recordingPath}`,
  );

  const result = await deps.withLlm(args, (llm) =>
    recordSopGoldenSet({
      scenarios,
      world: loadSopGoldenWorld(),
      llm,
      previous,
      only: args.only,
      workspaceId: args.workspaceId,
      recordedAt: deps.now().toISOString(),
    }),
  );
  printReport(result.report, deps);
  if (!result.recording) {
    deps.error(
      '\n실패한 시나리오가 있어 기록 파일을 쓰지 않았다. 대본 규칙 4번대로 고친 뒤 다시 기록한다.',
    );
    return 1;
  }
  mkdirSync(dirname(recordingPath), { recursive: true });
  writeFileSync(
    recordingPath,
    `${JSON.stringify(result.recording, null, 2)}\n`,
  );
  deps.log(`\n기록 파일을 썼다: ${recordingPath}`);
  return 0;
}

/** 인자를 읽어 기록이나 평가를 돌리고 종료 코드를 돌려준다. 에러도 여기서 출력과 종료 코드로 바꾼다. */
export async function runEvalSop(
  argv: readonly string[],
  deps: EvalSopDeps,
): Promise<number> {
  try {
    const args = parseSopEvalArgs(argv);
    return args.mode === 'live'
      ? await live(args, deps)
      : await record(args, deps);
  } catch (err) {
    if (err instanceof SopEvalArgsError) {
      deps.error(`${err.message}\n${SOP_EVAL_USAGE}`);
      return 2;
    }
    if (err instanceof SopGoldenRecordInputError) {
      deps.error(err.message);
      return 2;
    }
    deps.error(err);
    return 1;
  }
}

// 직접 실행할 때만 돈다. 시험이 import 할 때는 돌지 않는다.
if (require.main === module) {
  void runEvalSop(process.argv.slice(2), {
    withLlm: withSopLlm,
    evalDir: SOP_GOLDEN_EVAL_DIR,
    now: () => new Date(),
    // 턴 지연은 실제 시계로 잰다(`CLE-SOP-EVAL` 「턴 지연 측정」).
    monotonicMs: () => performance.now(),
    log: (line) => console.log(line),
    error: (message) => console.error(message),
  }).then((code) => process.exit(code));
}
