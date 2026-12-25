import type { SopTraceEvent } from '../runner/sop-runner.ports';
import { sopModelLike } from './__tests__/sop-model-like';
import { SOP_GOLDEN_METRICS_VERSION } from './sop-golden-metrics';
import { sopGoldenScenarioSetPath } from './sop-golden-run';
import {
  loadSopGoldenScenarios,
  type SopGoldenScenario,
} from './sop-golden-scenario';
import { loadSopGoldenWorld } from './sop-golden-world';
import {
  formatSopLivePercent,
  formatSopLiveReport,
  loadSopLiveWorld,
  nearestRankPercentile,
  runSopLiveEval,
  sopLiveExitCode,
  sopLiveFailureMessage,
  SopLiveTraceCollector,
} from './sop-live-run';
import { loadSopTemplateWorld } from './sop-template-world';

const goldenWorld = loadSopGoldenWorld();
const golden = loadSopGoldenScenarios();
const template = loadSopGoldenScenarios(sopGoldenScenarioSetPath('template'));
const pick = (set: SopGoldenScenario[], ...ids: string[]) =>
  ids.map((id) => set.find((s) => s.id === id)!);

const twoGolden = pick(golden, 'delivery-track', 'cancel-only-before-shipping');
const turnsOf = (scenarios: SopGoldenScenario[]) =>
  scenarios.reduce((sum, s) => sum + s.turns.length, 0);

/**
 * 네 번째 실행(시나리오 둘을 두 번 돌린 마지막 실행)에서만 영문 응답을 쓰는 가짜 모델. 응답 검사(`language`)에 걸려 그
 * 실행만 실패한다. 실제 모델 평가는 반복마다 시나리오를 차례로 돌리므로 작성 호출의 실행 id 가 바뀔 때마다 실행 하나가
 * 새로 시작한 것이다. 시나리오 id 나 실행 id 의 이름 규칙은 보지 않고 실행 순서만 센다. 시나리오가 둘이고 `repeat`
 * 가 2 일 때만 쓴다.
 */
function flakyModel() {
  let runs = 0;
  let lastExecution: string | null = null;
  return sopModelLike({
    composeText: (_request, scope) => {
      if (scope.executionId !== lastExecution) {
        runs += 1;
        lastExecution = scope.executionId;
      }
      return runs === 4
        ? 'Sorry, we cannot cancel this order right now.'
        : '확인했습니다. 요청하신 내용을 바로 처리해 드릴게요.';
    },
  });
}

const liveOptions = {
  scenarioSet: 'golden',
  world: goldenWorld,
  workspaceId: 'ws',
};

describe('SOP 실제 모델 평가', () => {
  describe('통과율', () => {
    it('시나리오마다 정한 횟수를 돌려 통과한 실행 수로 통과율을 낸다', async () => {
      const report = await runSopLiveEval({
        ...liveOptions,
        scenarios: twoGolden,
        llm: flakyModel(),
        repeat: 2,
        passRate: 0.95,
      });
      expect(report).toMatchObject({
        scenarioSet: 'golden',
        repeat: 2,
        totalRuns: 4,
        passedRuns: 3,
        passRate: 0.75,
        threshold: 0.95,
        failed: true,
      });
      expect(report.scenarios.map((s) => [s.id, s.runs, s.passed])).toEqual([
        ['delivery-track', 2, 2],
        ['cancel-only-before-shipping', 2, 1],
      ]);
      const failing = report.scenarios[1];
      expect(failing.replyIssues.length).toBeGreaterThan(0);
      expect(failing.replyIssues.every((i) => i.run === 2)).toBe(true);
      expect(failing.replyIssues[0]).toMatchObject({ rule: 'language' });
      expect(report.metrics.scenarioPassRate).toBe(0.75);
    });

    it.each([
      [0.75, false],
      [0.76, true],
      [0, false],
    ])(
      '기준 %s 이면 실패 표시는 %s 다(같으면 통과)',
      async (passRate, failed) => {
        const report = await runSopLiveEval({
          ...liveOptions,
          scenarios: twoGolden,
          llm: flakyModel(),
          repeat: 2,
          passRate,
        });
        expect(report.passRate).toBe(0.75);
        expect(report.failed).toBe(failed);
      },
    );

    it('판정 실패 내역에도 몇 번째 실행인지 싣는다', async () => {
      const report = await runSopLiveEval({
        ...liveOptions,
        scenarios: pick(golden, 'delivery-track'),
        // 개념을 하나도 고르지 못하는 모델이라 기대한 요청 건이 생기지 않는다
        llm: sopModelLike({ concepts: [] }),
        repeat: 2,
        passRate: 0.95,
      });
      expect(report).toMatchObject({ passedRuns: 0, failed: true });
      const [scenario] = report.scenarios;
      expect(scenario.failures.length).toBeGreaterThan(0);
      expect(new Set(scenario.failures.map((f) => f.run))).toEqual(
        new Set([1, 2]),
      );
    });

    it('시나리오가 없으면 실패로 표시한다', async () => {
      const report = await runSopLiveEval({
        ...liveOptions,
        scenarios: [],
        llm: sopModelLike(),
        repeat: 3,
        passRate: 0,
      });
      expect(report).toMatchObject({ totalRuns: 0, passRate: 0, failed: true });
    });
  });

  it('리포트에 모델 · 프롬프트 버전 · 지표 버전을 싣는다', async () => {
    const report = await runSopLiveEval({
      ...liveOptions,
      scenarios: twoGolden,
      llm: sopModelLike({ model: 'judge-model' }),
      repeat: 1,
      passRate: 0.95,
    });
    expect(report.failed).toBe(false);
    expect(report.metricsVersion).toBe(SOP_GOLDEN_METRICS_VERSION);
    expect(report.models).toEqual({
      judgment: [{ provider: 'test-provider', model: 'judge-model' }],
      compose: [{ provider: 'test-provider', model: 'judge-model-compose' }],
    });
    const prompts = Object.entries(report.prompts);
    expect(prompts.length).toBeGreaterThan(1);
    for (const [name, versions] of prompts) {
      expect(versions.length).toBe(1);
      expect(versions[0]).toMatch(new RegExp(`^${name}@[^:]+:.+$`));
    }
  });

  describe('턴 지연', () => {
    it('주입한 시계로 턴 전체 · 단계 · LLM 연산별 지연을 잰다', async () => {
      let now = 0;
      const report = await runSopLiveEval({
        ...liveOptions,
        scenarios: twoGolden,
        llm: sopModelLike({ durationMs: 40 }),
        repeat: 2,
        passRate: 0.95,
        // 시계를 읽을 때마다 10ms 가 지난다
        monotonicMs: () => (now += 10),
      });
      const { latency } = report;
      const turns = turnsOf(twoGolden) * 2;
      expect(latency.turnTotalMs.count).toBe(turns);
      expect(latency.turnTotalMs.p50).toBeGreaterThan(0);
      expect(latency.turnTotalMs.p95! % 10).toBe(0);
      expect(latency.turnTotalMs.p95!).toBeGreaterThanOrEqual(
        latency.turnTotalMs.p50!,
      );
      expect(Object.keys(latency.stages).length).toBeGreaterThan(0);
      expect(latency.stages.reply?.count).toBe(turns);
      expect(latency.llmCallsPerTurn.count).toBe(turns);
      expect(latency.llmCallsPerTurn.p50).toBeGreaterThan(0);
      expect(latency.llm.map((l) => l.op)).toEqual(
        expect.arrayContaining(['classify', 'compose']),
      );
      for (const entry of latency.llm) {
        expect(entry).toMatchObject({
          provider: 'test-provider',
          durationMs: { p50: 40, p95: 40 },
        });
        expect(entry.model).toBe(
          entry.op === 'compose' ? 'test-model-compose' : 'test-model',
        );
      }
    });

    it('시계를 주지 않으면 턴 시간이 모두 0 이다', async () => {
      const report = await runSopLiveEval({
        ...liveOptions,
        scenarios: pick(golden, 'delivery-track'),
        llm: sopModelLike(),
        repeat: 1,
        passRate: 0.95,
      });
      expect(report.latency.turnTotalMs).toMatchObject({ p50: 0, p95: 0 });
    });
  });

  it('템플릿 묶음은 템플릿 세계의 Cafe24 픽스처로 돈다', async () => {
    // 공개 상품 조회와 소유자 사전 조회(owner.check)를 거치는 배송 조회
    const scenarios = pick(template, 'tpl-stock-check', 'tpl-delivery-track');
    const report = await runSopLiveEval({
      scenarioSet: 'template',
      world: loadSopTemplateWorld(),
      workspaceId: 'ws',
      scenarios,
      llm: sopModelLike({
        concepts: [
          [/살 수 있/, 'inq.stock'],
          [/어디/, 'inq.delivery'],
        ],
        extractPatterns: {
          상품번호: /(\d{4})/,
          주문번호: /(\d{8}-\d{7})/,
        },
        numberFields: ['상품번호'],
      }),
      repeat: 2,
      passRate: 0.95,
    });
    expect(
      report.scenarios.map((s) => ({
        id: s.id,
        passed: s.passed,
        failures: s.failures,
        replyIssues: s.replyIssues,
      })),
    ).toEqual([
      { id: 'tpl-stock-check', passed: 2, failures: [], replyIssues: [] },
      { id: 'tpl-delivery-track', passed: 2, failures: [], replyIssues: [] },
    ]);
    expect(report).toMatchObject({ scenarioSet: 'template', failed: false });
  });
});

describe('실제 모델 평가 CLI 출력과 종료 코드', () => {
  const run = (llm: ReturnType<typeof sopModelLike>, passRate = 0.95) =>
    runSopLiveEval({
      ...liveOptions,
      scenarios: twoGolden,
      llm,
      repeat: 2,
      passRate,
      monotonicMs: (() => {
        let now = 0;
        return () => (now += 10);
      })(),
    });

  it('실패 리포트는 통과율 · 기준 · 실패 내역 · 응답 검사 위반을 줄로 내고 종료 코드는 1 이다', async () => {
    const report = await run(flakyModel());
    const lines = formatSopLiveReport(report);
    expect(lines[0]).toBe(
      '\n## SOP 실제 모델 평가 결과: 통과율 75.0% (3/4) · 기준 95.0% · 실패',
    );
    expect(lines).toContain('- delivery-track: 2/2');
    expect(lines).toContain('- cancel-only-before-shipping: 1/2');
    // 응답 검사 위반은 몇 번째 실행 · 턴 · 규칙 · 글을 싣는다
    expect(lines).toContainEqual(
      expect.stringMatching(/^ {2}실행 2 턴 \d+ 응답 검사 language: Sorry/),
    );
    expect(sopLiveExitCode(report)).toBe(1);
    expect(sopLiveFailureMessage(report)).toBe(
      '\n통과율 75.0% 이 기준 95.0% 보다 낮다.',
    );
  });

  it('판정 실패 내역은 실행 · 턴 · 경로 · 기대 · 실제를 줄로 낸다', async () => {
    const report = await runSopLiveEval({
      ...liveOptions,
      scenarios: pick(golden, 'delivery-track'),
      llm: sopModelLike({ concepts: [] }),
      repeat: 1,
      passRate: 0.95,
    });
    const failure = report.scenarios[0].failures[0];
    expect(formatSopLiveReport(report)).toContain(
      `  실행 1 턴 ${failure.turn} ${failure.path}: 기대 ${JSON.stringify(failure.expected)} · 실제 ${JSON.stringify(failure.actual)}`,
    );
    expect(sopLiveExitCode(report)).toBe(1);
  });

  it('통과 리포트는 리포트 JSON 에 모델 · 프롬프트 · 지표 버전 · 지연을 싣고 종료 코드는 0 이다', async () => {
    const report = await run(sopModelLike({ model: 'judge-model' }));
    const lines = formatSopLiveReport(report);
    expect(lines[0]).toBe(
      '\n## SOP 실제 모델 평가 결과: 통과율 100.0% (4/4) · 기준 95.0% · 통과',
    );
    expect(lines.filter((l) => l.startsWith('  실행 '))).toEqual([]);
    expect(lines.at(-2)).toBe('\n### 리포트');
    const printed = JSON.parse(lines.at(-1)!) as typeof report;
    expect(printed.metricsVersion).toBe(SOP_GOLDEN_METRICS_VERSION);
    expect(printed.models.judgment).toEqual([
      { provider: 'test-provider', model: 'judge-model' },
    ]);
    expect(Object.keys(printed.prompts).length).toBeGreaterThan(1);
    expect(printed.latency.turnTotalMs.count).toBe(turnsOf(twoGolden) * 2);
    expect(printed.latency.turnTotalMs.p95).toBeGreaterThan(0);
    expect(sopLiveExitCode(report)).toBe(0);
    expect(sopLiveFailureMessage(report)).toBeNull();
  });

  it('기준과 같은 통과율은 통과(0)이고 돌린 실행이 없으면 1 이다', async () => {
    expect(sopLiveExitCode(await run(flakyModel(), 0.75))).toBe(0);
    const empty = await runSopLiveEval({
      ...liveOptions,
      scenarios: [],
      llm: sopModelLike(),
      repeat: 2,
      passRate: 0,
    });
    expect(sopLiveExitCode(empty)).toBe(1);
  });

  it('통과율은 소수 첫째 자리 퍼센트로 쓴다', () => {
    expect(formatSopLivePercent(0.95)).toBe('95.0%');
    expect(formatSopLivePercent(2 / 3)).toBe('66.7%');
  });
});

describe('쓰기 시나리오 반복', () => {
  /**
   * 취소 시나리오(`tpl-cancel-before-shipping`)를 끝까지 따라가는 가짜 모델. 취소 사유는 고객 변심(A)으로 분류하고
   * 품목 목록에서는 발화에 이름이 나온 품목을 고른다.
   */
  function cancelModel() {
    const base = sopModelLike({
      concepts: [[/취소/, 'inq.cancel']],
      extractPatterns: { 주문번호: /(\d{8}-\d{7})/ },
    });
    return {
      ...base,
      classify: async (...args: Parameters<typeof base.classify>) => {
        const [request] = args;
        const response = await base.classify(...args);
        if (request.purpose === 'need') {
          return { ...response, result: { primary: 'A', others: [] } };
        }
        if (request.purpose === 'list_pick') {
          const hit = request.candidates.find(
            (c) =>
              request.utterance.includes('니트 가디건') &&
              c.label.includes('니트 가디건'),
          );
          return {
            ...response,
            result: { primary: hit?.id ?? null, others: [] },
          };
        }
        return response;
      },
    };
  }

  const cancel = pick(template, 'tpl-cancel-before-shipping');
  const run = (world: ReturnType<typeof loadSopTemplateWorld>) =>
    runSopLiveEval({
      scenarioSet: 'template',
      world,
      workspaceId: 'ws',
      scenarios: cancel,
      llm: cancelModel(),
      repeat: 2,
      passRate: 0.95,
    });

  it('반복마다 픽스처 세계를 새로 만들어 쓰기 시나리오가 두 번 다 통과한다', async () => {
    const report = await run(loadSopTemplateWorld());
    expect(report.scenarios[0]).toMatchObject({
      id: 'tpl-cancel-before-shipping',
      runs: 2,
      passed: 2,
      failures: [],
    });
    expect(report.failed).toBe(false);
  });

  it('반복마다 픽스처 도구를 새로 만들어 서로의 접수 상태를 보지 않는다', async () => {
    // 같은 실행 키는 호출 기록이 재생해 통과하므로 통과 수로는 공유를 가리지 못한다. 도구가 새로 만들어지는지 직접 본다.
    const world = loadSopTemplateWorld();
    const made: unknown[] = [];
    await run({
      ...world,
      createTools: (options) => {
        const tools = world.createTools(options);
        made.push(tools);
        return tools;
      },
    });
    expect(made).toHaveLength(2);
    expect(made[0]).not.toBe(made[1]);
    // 두 반복이 같은 대본을 같은 상태에서 시작해 도구 호출 수가 같다
    const first = made[0] as { log: { ok: boolean }[] };
    const second = made[1] as { log: { ok: boolean }[] };
    expect(second.log).not.toBe(first.log);
    expect(second.log.length).toBe(first.log.length);
  });
});

describe('턴 지연 집계', () => {
  const event = (
    type: SopTraceEvent['type'],
    data: Record<string, unknown>,
  ): SopTraceEvent => ({
    type,
    executionId: 'ex',
    nodeId: 'n',
    nodeExecutionId: 'ne',
    turnIndex: 0,
    caseId: null,
    bookId: null,
    bookVersion: null,
    at: '2026-12-12T00:00:00.000Z',
    data,
  });
  const llm = (
    op: string,
    durationMs: number,
    extra: Record<string, unknown> = {},
  ) =>
    event('llm', {
      op,
      role: op === 'compose' ? 'compose' : 'judgment',
      provider: 'p',
      model: op === 'compose' ? 'm-compose' : 'm',
      promptVersion: `sop.${op}@1`,
      promptHash: 'h',
      durationMs,
      ...extra,
    });
  const turnEnd = (totalMs: number, stages: Record<string, number>) =>
    event('turn_end', {
      reason: 'done',
      timings: {
        totalMs,
        stages,
        llmMs: 0,
        llmCalls: 0,
        toolMs: 0,
        toolCalls: 0,
      },
    });

  it('재생한 호출은 LLM 지연 · 호출 수 · 모델 · 프롬프트 버전에서 뺀다', () => {
    const collector = new SopLiveTraceCollector();
    collector.addTurn([
      llm('classify', 100),
      llm('classify', 999, { replayed: true, model: 'replayed-model' }),
      llm('compose', 300),
      turnEnd(500, { concept: 120, reply: 310 }),
    ]);
    collector.addTurn([llm('classify', 200), turnEnd(250, { concept: 220 })]);

    const latency = collector.latency();
    expect(latency.llm).toEqual([
      {
        op: 'classify',
        provider: 'p',
        model: 'm',
        durationMs: { count: 2, p50: 100, p95: 200 },
      },
      {
        op: 'compose',
        provider: 'p',
        model: 'm-compose',
        durationMs: { count: 1, p50: 300, p95: 300 },
      },
    ]);
    expect(latency.llmCallsPerTurn).toEqual({ count: 2, p50: 1, p95: 2 });
    expect(latency.turnTotalMs).toEqual({ count: 2, p50: 250, p95: 500 });
    expect(latency.stages).toEqual({
      concept: { count: 2, p50: 120, p95: 220 },
      reply: { count: 1, p50: 310, p95: 310 },
    });
    expect(collector.modelList()).toEqual({
      judgment: [{ provider: 'p', model: 'm' }],
      compose: [{ provider: 'p', model: 'm-compose' }],
    });
    expect(collector.promptVersions()).toEqual({
      'sop.classify': ['sop.classify@1:h'],
      'sop.compose': ['sop.compose@1:h'],
    });
  });

  it('turn_end 가 없는 턴은 턴 시간에 넣지 않는다', () => {
    const collector = new SopLiveTraceCollector();
    collector.addTurn([llm('classify', 10)]);
    expect(collector.latency()).toMatchObject({
      turnTotalMs: { count: 0, p50: null, p95: null },
      llmCallsPerTurn: { count: 1, p50: 1, p95: 1 },
    });
  });
});

describe('가장 가까운 순위 백분위', () => {
  it.each([
    [[], 50, null],
    [[7], 95, 7],
    [[3, 1, 2], 50, 2],
    [Array.from({ length: 20 }, (_, i) => 20 - i), 50, 10],
    [Array.from({ length: 20 }, (_, i) => i + 1), 95, 19],
    [Array.from({ length: 20 }, (_, i) => i + 1), 100, 20],
  ])('%j 의 p%s 는 %s 다', (values, percentile, expected) => {
    expect(nearestRankPercentile(values, percentile)).toBe(expected);
  });
});

describe('실제 모델 평가 세계', () => {
  it('묶음 이름으로 픽스처 세계를 고른다', () => {
    expect(loadSopLiveWorld('template').now).toEqual(
      loadSopTemplateWorld().now,
    );
    expect(loadSopLiveWorld('golden').now).toEqual(goldenWorld.now);
    expect(() => loadSopLiveWorld('other')).toThrow('시나리오 묶음');
  });

  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    '프로토타입 키 %j 는 묶음이 아니다',
    (name) => {
      expect(() => loadSopLiveWorld(name)).toThrow('시나리오 묶음');
    },
  );
});
