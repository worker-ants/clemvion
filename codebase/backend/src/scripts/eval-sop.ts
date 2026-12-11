/**
 * `eval:sop` — SOP 골든셋을 실제 모델로 기록한다. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「명령」 · 「재기록 절차」.
 *
 *   pnpm --filter backend run eval:sop -- --record --workspace-id <uuid> --judge-config-id <uuid>
 *     [--compose-config-id <uuid>] [--scenarios golden] [--only <id>[,<id>...]]
 *
 * - 개발자 로컬에서 돌린다. CI 는 기록 파일을 재생만 한다(`sop-golden.spec.ts`).
 * - 그 워크스페이스의 모델 설정으로 제품 `LlmService` 를 부른다. 호출은 그 워크스페이스 `llm_usage_log` 에 쌓인다.
 *   평가 실행은 워크플로 실행이 아니므로 사용량 기록에 워크플로 · 실행 id 를 넣지 않는다(외래 키가 걸려 있다).
 * - 대상 시나리오가 모두 통과해야 `eval/sop/recordings/<묶음>.json` 을 쓴다. 하나라도 실패하면 쓰지 않고 1 로 끝난다.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { LlmService } from '../modules/llm/llm.service';
import { SopLlmAdapter, type SopLlmChatService } from '../modules/sop/llm';
import {
  parseSopEvalArgs,
  SOP_EVAL_USAGE,
  SopEvalArgsError,
  type SopEvalArgs,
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
    const result = await recordSopGoldenSet({
      scenarios,
      world: loadSopGoldenWorld(),
      llm: adapter,
      previous,
      only: args.only,
      workspaceId: args.workspaceId,
      recordedAt: new Date().toISOString(),
    });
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
  } finally {
    await app.close();
  }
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
