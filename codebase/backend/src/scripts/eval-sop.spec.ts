import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { stringify } from 'yaml';
import type { ChatResult } from '../modules/llm/interfaces/llm-client.interface';
import { LlmService } from '../modules/llm/llm.service';
import { sopModelLike } from '../modules/sop/eval/__tests__/sop-model-like';
import {
  parseSopEvalArgs,
  SOP_EVAL_USAGE,
  type SopEvalArgs,
} from '../modules/sop/eval/sop-eval-args';
import { SopEvalCliModule } from '../modules/sop/eval/sop-eval-cli.module';
import { loadSopGoldenRecording } from '../modules/sop/eval/sop-golden-run';
import { loadSopGoldenScenarios } from '../modules/sop/eval/sop-golden-scenario';
import type {
  SopLlmPort,
  SopLlmScope,
} from '../modules/sop/runner/sop-runner.ports';
import {
  evalSopAdapterOptions,
  evalSopChatService,
  runEvalSop,
  withSopLlm,
  type EvalSopDeps,
} from './eval-sop';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const JUDGE = '22222222-2222-4222-8222-222222222222';
const COMPOSE = '33333333-3333-4333-8333-333333333333';
const MODEL_ARGS = ['--workspace-id', WORKSPACE, '--judge-config-id', JUDGE];
const COMPOSE_ARGS = ['--compose-config-id', COMPOSE];

/** 가짜 LLM 이 기대대로 답하는 대본 두 개만 둔 묶음 */
const SCENARIOS = loadSopGoldenScenarios().filter((s) =>
  ['delivery-track', 'cancel-only-before-shipping'].includes(s.id),
);

/** 「어디」 · 「취소」를 알아듣지 못해 두 대본 모두 실패하는 LLM */
const confusedLlm = () => sopModelLike({ concepts: [] });

describe('eval:sop 명령', () => {
  let evalDir: string;
  let out: string[];
  let err: unknown[];
  let booted: SopEvalArgs[];

  const deps = (llm: SopLlmPort = sopModelLike()): EvalSopDeps => ({
    withLlm: (args, run) => {
      booted.push(args);
      return run(llm);
    },
    evalDir,
    now: () => new Date('2026-12-19T00:00:00.000Z'),
    monotonicMs: () => 0,
    log: (line) => out.push(line),
    error: (message) => err.push(message),
  });
  const recordingPath = () => join(evalDir, 'recordings', 'golden.json');

  beforeEach(() => {
    evalDir = mkdtempSync(join(tmpdir(), 'eval-sop-'));
    mkdirSync(join(evalDir, 'scenarios'));
    writeFileSync(
      join(evalDir, 'scenarios', 'golden.yaml'),
      stringify({ scenarios: SCENARIOS }),
    );
    out = [];
    err = [];
    booted = [];
  });

  afterEach(() => rmSync(evalDir, { recursive: true, force: true }));

  it('인자 오류는 사용법을 내고 모델을 부르기 전에 2 로 끝난다', async () => {
    await expect(runEvalSop(['--live'], deps())).resolves.toBe(2);
    expect(err).toEqual([`--workspace-id 가 없다\n${SOP_EVAL_USAGE}`]);
    expect(out).toEqual([]);
    expect(booted).toEqual([]);
  });

  describe('--record', () => {
    it('모두 통과하면 기록 파일을 쓰고 0 으로 끝난다', async () => {
      const code = await runEvalSop(['--record', ...MODEL_ARGS], deps());
      expect(code).toBe(0);
      expect(err).toEqual([]);
      expect(out[0]).toBe(
        `SOP 골든셋 기록: 묶음 golden · 시나리오 2개 · 기록 파일 ${recordingPath()}`,
      );
      expect(out).toContain('\n## SOP 골든셋 기록 결과: 2/2 통과');
      expect(out.at(-1)).toBe(`\n기록 파일을 썼다: ${recordingPath()}`);
      expect(booted).toMatchObject([
        { workspaceId: WORKSPACE, judgeConfigId: JUDGE, composeConfigId: null },
      ]);

      const text = readFileSync(recordingPath(), 'utf8');
      expect(text.endsWith('}\n')).toBe(true);
      const recording = loadSopGoldenRecording(recordingPath())!;
      expect(recording.recordedAt).toBe('2026-12-19T00:00:00.000Z');
      expect(Object.keys(recording.calls).sort()).toEqual(
        SCENARIOS.map((s) => s.id).sort(),
      );
    });

    it('하나라도 실패하면 실패 내역을 내고 파일을 쓰지 않은 채 1 로 끝난다', async () => {
      const code = await runEvalSop(
        ['--record', ...MODEL_ARGS],
        deps(confusedLlm()),
      );
      expect(code).toBe(1);
      expect(out).toContain('\n## SOP 골든셋 기록 결과: 0/2 통과');
      expect(out).toContain('\n- delivery-track');
      expect(out.some((line) => line.startsWith('  턴 0 cases[0]'))).toBe(true);
      expect(err).toEqual([
        '\n실패한 시나리오가 있어 기록 파일을 쓰지 않았다. 대본 규칙 4번대로 고친 뒤 다시 기록한다.',
      ]);
      expect(existsSync(recordingPath())).toBe(false);
    });

    it('다시 기록하다 실패하면 있던 기록 파일을 그대로 둔다', async () => {
      await runEvalSop(['--record', ...MODEL_ARGS], deps());
      const before = readFileSync(recordingPath(), 'utf8');
      const code = await runEvalSop(
        ['--record', '--only', 'delivery-track', ...MODEL_ARGS],
        deps(confusedLlm()),
      );
      expect(code).toBe(1);
      expect(readFileSync(recordingPath(), 'utf8')).toBe(before);
    });

    it('기록을 시작할 수 없는 입력은 모델을 부르기 전에 2 로 끝난다', async () => {
      const code = await runEvalSop(
        ['--record', '--only', 'delivery-track', ...MODEL_ARGS],
        deps(),
      );
      expect(code).toBe(2);
      expect(err).toEqual([
        '기록 파일이 없다. 첫 기록은 --only 없이 모든 시나리오를 돌린다',
      ]);
      expect(booted).toEqual([]);
    });
  });

  describe('--live', () => {
    const liveArgs = [
      '--live',
      '--scenarios',
      'golden',
      '--repeat',
      '2',
      ...MODEL_ARGS,
    ];

    it('통과율이 기준 이상이면 리포트를 내고 0 으로 끝난다. 파일은 쓰지 않는다', async () => {
      await expect(runEvalSop(liveArgs, deps())).resolves.toBe(0);
      expect(err).toEqual([]);
      expect(out[0]).toBe(
        'SOP 실제 모델 평가: 묶음 golden · 시나리오 2개 × 2회 · 기준 95.0%',
      );
      expect(out[1]).toBe(
        '\n## SOP 실제 모델 평가 결과: 통과율 100.0% (4/4) · 기준 95.0% · 통과',
      );
      expect(existsSync(join(evalDir, 'recordings'))).toBe(false);
    });

    it('통과율이 기준보다 낮으면 리포트를 낸 뒤 1 로 끝난다', async () => {
      const code = await runEvalSop(liveArgs, deps(confusedLlm()));
      expect(code).toBe(1);
      expect(out[1]).toContain('통과율 0.0% (0/4)');
      expect(err).toEqual(['\n통과율 0.0% 이 기준 95.0% 보다 낮다.']);
    });

    it('턴 지연은 넘겨받은 시계로 잰다', async () => {
      let ms = 0;
      await runEvalSop(liveArgs, { ...deps(), monotonicMs: () => (ms += 10) });
      const report = JSON.parse(out.at(-1)!) as {
        latency: { turnTotalMs: { p50: number } };
      };
      expect(report.latency.turnTotalMs.p50).toBeGreaterThan(0);
    });

    it('시계가 늘 같은 값이면 턴 지연의 p50 은 0 이다', async () => {
      await runEvalSop(liveArgs, { ...deps(), monotonicMs: () => 0 });
      const report = JSON.parse(out.at(-1)!) as {
        latency: { turnTotalMs: { p50: number } };
      };
      expect(report.latency.turnTotalMs.p50).toBe(0);
    });
  });

  it('예기치 못한 에러는 그대로 내고 1 로 끝난다', async () => {
    const boom = new Error('DB 에 붙지 못했다');
    const code = await runEvalSop(['--record', ...MODEL_ARGS], {
      ...deps(),
      withLlm: () => Promise.reject(boom),
    });
    expect(code).toBe(1);
    expect(err).toEqual([boom]);
    expect(existsSync(recordingPath())).toBe(false);
  });
});

describe('evalSopChatService', () => {
  it('실행 문맥을 빼고 부른다. 평가 실행에는 사용량에 걸 워크플로 · 실행이 없다', async () => {
    const llm = {
      chat: jest.fn().mockResolvedValue('응답'),
      resolveConfig: jest.fn().mockResolvedValue('설정'),
    };
    const service = evalSopChatService(
      llm as unknown as Pick<LlmService, 'chat' | 'resolveConfig'>,
    );
    const config = { id: JUDGE } as Parameters<LlmService['chat']>[0];
    const params = { messages: [] } as unknown as Parameters<
      LlmService['chat']
    >[1];
    const opts = { disableInnerRetry: true };
    await expect(
      service.chat(config, params, { workflowId: 'wf' }, opts),
    ).resolves.toBe('응답');
    expect(llm.chat).toHaveBeenCalledWith(config, params, {}, opts);
    await expect(service.resolveConfig(JUDGE, WORKSPACE)).resolves.toBe('설정');
    expect(llm.resolveConfig).toHaveBeenCalledWith(JUDGE, WORKSPACE);
  });
});

describe('evalSopAdapterOptions', () => {
  it.each(['--record', '--live'])(
    '%s: 작성 설정이 있으면 판단용과 작성용을 나눠 넘긴다',
    (mode) => {
      const args = parseSopEvalArgs([mode, ...MODEL_ARGS, ...COMPOSE_ARGS]);
      expect(evalSopAdapterOptions(args)).toEqual({
        judgment: { llmConfigId: JUDGE },
        reply: { llmConfigId: COMPOSE },
      });
    },
  );

  it.each(['--record', '--live'])(
    '%s: 작성 설정이 없으면 reply 가 null 이다',
    (mode) => {
      const args = parseSopEvalArgs([mode, ...MODEL_ARGS]);
      expect(evalSopAdapterOptions(args)).toEqual({
        judgment: { llmConfigId: JUDGE },
        reply: null,
      });
    },
  );
});

describe('withSopLlm', () => {
  const scope: SopLlmScope = {
    workspaceId: WORKSPACE,
    workflowId: 'wf',
    executionId: 'ex',
    nodeId: 'n',
    nodeExecutionId: 'ne',
    turnIndex: 1,
  };
  const judge = (llm: SopLlmPort) =>
    llm.judge(
      {
        purpose: 'semantic_value',
        question: '주문번호가 있는가',
        value: 'A1',
        utterance: 'A1 이요',
        history: [],
        focus: { conceptLabel: '배송 조회' },
      },
      scope,
    );
  const compose = (llm: SopLlmPort) =>
    llm.compose(
      {
        purpose: 'reply',
        materials: {},
        history: [],
        lastCustomerMessage: null,
      },
      scope,
    );

  /** 판단 호출의 JSON 형식을 지킨 답. 응답 작성은 글을 그대로 쓴다. */
  const ANSWER: ChatResult = {
    content: '{"verdict":"true","reason":"주문번호가 있다"}',
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    model: 'm',
    finishReason: 'stop',
  };

  let calls: string[];
  const llmService = {
    chat: jest.fn(),
    resolveConfig: jest.fn(),
  };
  const app = { get: jest.fn(), close: jest.fn() };
  let createApplicationContext: jest.SpyInstance;

  beforeEach(() => {
    calls = [];
    llmService.chat.mockReset().mockResolvedValue(ANSWER);
    llmService.resolveConfig
      .mockReset()
      .mockImplementation((id: string) =>
        Promise.resolve({ id, provider: 'openai', defaultModel: 'm' }),
      );
    app.get.mockReset().mockReturnValue(llmService);
    app.close.mockReset().mockImplementation(() => {
      calls.push('close');
      return Promise.resolve();
    });
    createApplicationContext = jest
      .spyOn(NestFactory, 'createApplicationContext')
      .mockResolvedValue(app as unknown as INestApplicationContext);
  });

  afterEach(() => createApplicationContext.mockRestore());

  it('경량 모듈을 부팅해 결과를 돌려주고 run 이 끝난 뒤 앱을 닫는다', async () => {
    const result = await withSopLlm(
      parseSopEvalArgs(['--record', ...MODEL_ARGS]),
      async () => {
        await Promise.resolve();
        calls.push('run');
        return '결과';
      },
    );
    expect(result).toBe('결과');
    expect(createApplicationContext).toHaveBeenCalledWith(
      SopEvalCliModule,
      expect.anything(),
    );
    expect(app.get).toHaveBeenCalledWith(LlmService);
    expect(calls).toEqual(['run', 'close']);
  });

  it('run 이 실패해도 앱을 닫고 그 에러를 그대로 던진다', async () => {
    const boom = new Error('모델 호출 실패');
    await expect(
      withSopLlm(parseSopEvalArgs(['--record', ...MODEL_ARGS]), () =>
        Promise.reject(boom),
      ),
    ).rejects.toBe(boom);
    expect(app.close).toHaveBeenCalledTimes(1);
  });

  it('LlmService 를 꺼내지 못해도 앱을 닫는다', async () => {
    const boom = new Error('제공자를 찾지 못했다');
    app.get.mockImplementation(() => {
      throw boom;
    });
    const run = jest.fn();
    await expect(
      withSopLlm(parseSopEvalArgs(['--record', ...MODEL_ARGS]), run),
    ).rejects.toBe(boom);
    expect(run).not.toHaveBeenCalled();
    expect(app.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: '작성 설정이 있으면 작성용으로',
      extra: COMPOSE_ARGS,
      want: COMPOSE,
    },
    { name: '작성 설정이 없으면 판단용으로', extra: [], want: JUDGE },
  ])('판단은 판단용 설정으로, 응답 작성은 $name 부른다', async (c) => {
    await withSopLlm(
      parseSopEvalArgs(['--live', ...MODEL_ARGS, ...c.extra]),
      async (llm) => {
        await judge(llm);
        expect(llmService.resolveConfig).toHaveBeenLastCalledWith(
          JUDGE,
          WORKSPACE,
        );
        await compose(llm);
      },
    );
    expect(llmService.resolveConfig).toHaveBeenLastCalledWith(
      c.want,
      WORKSPACE,
    );
    expect(llmService.resolveConfig).toHaveBeenCalledTimes(2);
  });
});
