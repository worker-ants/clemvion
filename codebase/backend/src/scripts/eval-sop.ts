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
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { NestFactory } from '@nestjs/core';
import { LlmService } from '../modules/llm/llm.service';
import { SopLlmAdapter, type SopLlmChatService } from '../modules/sop/llm';
import type { SopLlmPort } from '../modules/sop/runner/sop-runner.ports';
import {
  parseSopEvalArgs,
  SOP_EVAL_USAGE,
  SopEvalArgsError,
  type SopEvalArgs,
  type SopEvalLiveArgs,
  type SopEvalRecordArgs,
} from '../modules/sop/eval/sop-eval-args';
import type { SopGoldenReport } from '../modules/sop/eval/sop-golden-harness';
import {
  loadSopGoldenRecording,
  recordSopGoldenSet,
  SopGoldenRecordInputError,
  sopGoldenRecordingPath,
  sopGoldenRecordTargets,
  sopGoldenScenarioSetPath,
} from '../modules/sop/eval/sop-golden-run';
import { loadSopGoldenScenarios } from '../modules/sop/eval/sop-golden-scenario';
import { loadSopGoldenWorld } from '../modules/sop/eval/sop-golden-world';
import {
  loadSopLiveWorld,
  runSopLiveEval,
  type SopLiveReport,
} from '../modules/sop/eval/sop-live-run';
import { SopEvalCliModule } from '../modules/sop/eval/sop-eval-cli.module';

function printReport(report: SopGoldenReport): void {
  const passed = report.scenarios.filter((r) => r.ok).length;
  console.log(
    `\n## SOP 골든셋 기록 결과: ${passed}/${report.scenarios.length} 통과`,
  );
  console.log(JSON.stringify(report.metrics, null, 2));
  for (const result of report.scenarios.filter((r) => !r.ok)) {
    console.log(`\n- ${result.id}`);
    for (const failure of result.failures) {
      console.log(
        `  턴 ${failure.turn} ${failure.path}: 기대 ${JSON.stringify(failure.expected)} · 실제 ${JSON.stringify(failure.actual)}`,
      );
    }
    for (const issue of result.replyIssues) {
      console.log(`  턴 ${issue.turn} 응답 검사 ${issue.rule}: ${issue.text}`);
    }
  }
}

function percent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function printLiveReport(report: SopLiveReport): void {
  console.log(
    `\n## SOP 실제 모델 평가 결과: 통과율 ${percent(report.passRate)} (${report.passedRuns}/${report.totalRuns}) · ` +
      `기준 ${percent(report.threshold)} · ${report.failed ? '실패' : '통과'}`,
  );
  for (const scenario of report.scenarios) {
    console.log(`- ${scenario.id}: ${scenario.passed}/${scenario.runs}`);
    for (const failure of scenario.failures) {
      console.log(
        `  실행 ${failure.run} 턴 ${failure.turn} ${failure.path}: 기대 ${JSON.stringify(failure.expected)} · 실제 ${JSON.stringify(failure.actual)}`,
      );
    }
    for (const issue of scenario.replyIssues) {
      console.log(
        `  실행 ${issue.run} 턴 ${issue.turn} 응답 검사 ${issue.rule}: ${issue.text}`,
      );
    }
  }
  console.log('\n### 리포트');
  console.log(JSON.stringify(report, null, 2));
}

/** 경량 모듈을 부팅해 제품 `LlmService` 로 SOP LLM 포트를 만들고 `run` 이 끝나면 닫는다. */
async function withSopLlm<T>(
  args: SopEvalArgs,
  run: (llm: SopLlmPort) => Promise<T>,
): Promise<T> {
  const app = await NestFactory.createApplicationContext(SopEvalCliModule, {
    logger: ['error', 'warn'],
  });
  try {
    const llm = app.get(LlmService);
    const chatService: SopLlmChatService = {
      // 평가 실행은 워크플로 실행이 아니다. 사용량은 워크스페이스에만 귀속한다.
      chat: (config, params, _context, opts) =>
        llm.chat(config, params, {}, opts),
      resolveConfig: (configId, workspaceId) =>
        llm.resolveConfig(configId, workspaceId),
    };
    const adapter = new SopLlmAdapter(chatService, {
      judgment: { llmConfigId: args.judgeConfigId },
      reply: args.composeConfigId
        ? { llmConfigId: args.composeConfigId }
        : null,
    });
    return await run(adapter);
  } finally {
    await app.close();
  }
}

async function live(args: SopEvalLiveArgs): Promise<number> {
  const scenarios = loadSopGoldenScenarios(
    sopGoldenScenarioSetPath(args.scenarios),
  );
  const world = loadSopLiveWorld(args.scenarios);
  console.log(
    `SOP 실제 모델 평가: 묶음 ${args.scenarios} · 시나리오 ${scenarios.length}개 × ${args.repeat}회 · 기준 ${percent(args.passRate)}`,
  );
  const report = await withSopLlm(args, (llm) =>
    runSopLiveEval({
      scenarioSet: args.scenarios,
      scenarios,
      world,
      llm,
      repeat: args.repeat,
      passRate: args.passRate,
      workspaceId: args.workspaceId,
      // 턴 지연은 실제 시계로 잰다(`CLE-SOP-EVAL` 「턴 지연 측정」).
      monotonicMs: () => performance.now(),
    }),
  );
  printLiveReport(report);
  if (report.failed) {
    console.error(
      `\n통과율 ${percent(report.passRate)} 이 기준 ${percent(report.threshold)} 보다 낮다.`,
    );
    return 1;
  }
  return 0;
}

async function main(): Promise<number> {
  let args: SopEvalArgs;
  try {
    args = parseSopEvalArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof SopEvalArgsError) {
      console.error(`${err.message}\n${SOP_EVAL_USAGE}`);
      return 2;
    }
    throw err;
  }
  return args.mode === 'live' ? live(args) : record(args);
}

async function record(args: SopEvalRecordArgs): Promise<number> {
  const scenarios = loadSopGoldenScenarios(
    sopGoldenScenarioSetPath(args.scenarios),
  );
  const recordingPath = sopGoldenRecordingPath(args.scenarios);
  const previous = loadSopGoldenRecording(recordingPath);
  // 모델을 부르기 전에 대상을 확정한다(모르는 id · 첫 기록의 부분 기록을 막는다).
  const targets = sopGoldenRecordTargets(scenarios, args.only, previous);
  console.log(
    `SOP 골든셋 기록: 묶음 ${args.scenarios} · 시나리오 ${targets.length}개 · 기록 파일 ${recordingPath}`,
  );

  const result = await withSopLlm(args, (llm) =>
    recordSopGoldenSet({
      scenarios,
      world: loadSopGoldenWorld(),
      llm,
      previous,
      only: args.only,
      workspaceId: args.workspaceId,
      recordedAt: new Date().toISOString(),
    }),
  );
  printReport(result.report);
  if (!result.recording) {
    console.error(
      '\n실패한 시나리오가 있어 기록 파일을 쓰지 않았다. 대본 규칙 4번대로 고친 뒤 다시 기록한다.',
    );
    return 1;
  }
  mkdirSync(dirname(recordingPath), { recursive: true });
  writeFileSync(
    recordingPath,
    `${JSON.stringify(result.recording, null, 2)}\n`,
  );
  console.log(`\n기록 파일을 썼다: ${recordingPath}`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    if (err instanceof SopGoldenRecordInputError) {
      console.error(err.message);
      process.exit(2);
    }
    console.error(err);
    process.exit(1);
  },
);
