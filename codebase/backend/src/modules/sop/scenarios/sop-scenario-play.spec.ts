import {
  assertMatchesContract,
  contractForDto,
  type DtoContract,
} from '../../../shared/testing/response-contract';
import type { CompiledProcedureBook } from '../book';
import type { SopGoldenFailure } from '../eval/sop-golden-check';
import { runSopGoldenScenario } from '../eval/sop-golden-harness';
import { parseSopGoldenScenarios } from '../eval/sop-golden-scenario';
import { loadSopGoldenWorld } from '../eval/sop-golden-world';
import { FakeEmbedding, FakeLlm } from '../runner/__tests__/sop-fakes';
import { editProcedure, runnerBook } from '../runner/__tests__/sop-runner-book';
import {
  SopLlmProviderError,
  type SopBookVersion,
  type SopLlmCallMeta,
  type SopLlmPort,
  type SopLlmScope,
} from '../runner/sop-runner.ports';
import * as runTurnModule from '../runner/sop-run-turn';
import { SopTurnAbortedError } from '../runner/sop-turn-runtime';
import { presentScenarioTurn } from './sop-scenario-presenter';
import {
  SopScenarioCollectedValueDto,
  SopScenarioTurnResultDto,
} from './dto/responses/sop-scenario-turn-response.dto';
import {
  sopScenarioDefinitionSchema,
  type SopScenarioDefinitionInput,
} from './sop-scenario-definition';
import {
  playSopScenario,
  toStoredSopScenarioTurn,
  type SopScenarioPlayResult,
  type SopScenarioStoredTurn,
  type SopScenarioTurnResult,
  type SopScenarioUsage,
} from './sop-scenario-play';

const KEYWORDS: [RegExp, string][] = [
  [/조회/, 'inq.status'],
  [/취소/, 'inq.cancel'],
  [/교환|반품/, 'inq.change'],
  [/상담원/, 'HUMAN'],
];

function fakeLlm(keywords = KEYWORDS): FakeLlm {
  const llm = new FakeLlm();
  llm.classifyBy.concept = ({ utterance, candidates }) => ({
    primary:
      keywords.find(
        ([pattern, id]) =>
          pattern.test(utterance) && candidates.some((c) => c.id === id),
      )?.[1] ?? null,
    others: [],
  });
  // 방법이 여럿이면 고객에게 묻는다. 후보에 `ASK` 가 없으면 첫 후보다.
  llm.classifyBy.procedure = ({ candidates }) => ({
    primary: candidates.some((c) => c.id === 'ASK') ? 'ASK' : candidates[0].id,
    others: [],
  });
  llm.extractPatterns = { 주문번호: /[A-Z]\d{3,4}/ };
  return llm;
}

const PAID = {
  kind: 'output',
  output: { status: '결제완료', memo: '내부 메모' },
} as const;
const CANCELLED = { kind: 'output', output: { result: '취소 접수' } } as const;
const GUIDES = { kind: 'guides' as const, guideIds: ['g.cancel'] };

interface PlayOptions {
  book?: CompiledProcedureBook;
  llm?: SopLlmPort;
  signal?: AbortSignal;
  onTurn?: (turn: SopScenarioTurnResult) => void;
}

interface Played {
  result: SopScenarioPlayResult;
  turns: SopScenarioTurnResult[];
  usage: SopScenarioUsage[];
}

let turnContract: DtoContract;
let collectedContract: DtoContract;
beforeAll(async () => {
  turnContract = await contractForDto(SopScenarioTurnResultDto);
  collectedContract = await contractForDto(SopScenarioCollectedValueDto);
});

/** 턴을 저장했다가 읽어 응답 모양으로 바꾼다. */
const present = (turn: SopScenarioTurnResult) =>
  presentScenarioTurn(
    JSON.parse(
      JSON.stringify(toStoredSopScenarioTurn(turn)),
    ) as SopScenarioStoredTurn,
  );

/** 시나리오를 돌린다. 넘어온 턴은 응답 모양이 스키마와 맞는지도 함께 본다. */
async function play(
  definition: Partial<SopScenarioDefinitionInput> &
    Pick<SopScenarioDefinitionInput, 'turns'>,
  options: PlayOptions = {},
): Promise<Played> {
  const version: SopBookVersion = {
    bookId: 'book-1',
    versionId: 'draft',
    version: 7,
    book: options.book ?? runnerBook(),
    embeddings: null,
  };
  const turns: SopScenarioTurnResult[] = [];
  const usage: SopScenarioUsage[] = [];
  const result = await playSopScenario(
    {
      definition: sopScenarioDefinitionSchema.parse({
        now: '2026-12-10T09:00:00+09:00',
        customer: { verified: true, userId: 'member-0001' },
        tools: {},
        ...definition,
      }),
      version,
      workspaceId: 'ws-1',
      limits: {},
      signal: options.signal ?? new AbortController().signal,
    },
    { llm: options.llm ?? fakeLlm(), embedding: new FakeEmbedding() },
    {
      onTurn: (turn) => {
        turns.push(turn);
        assertMatchesContract(present(turn), turnContract);
        options.onTurn?.(turn);
        return Promise.resolve();
      },
      onUsage: (used) => usage.push(used),
    },
  );
  return { result, turns, usage };
}

const say = (text: string) => ({ kind: 'message', text }) as const;

afterEach(() => {
  jest.restoreAllMocks();
});

describe('playSopScenario — 판정', () => {
  it('기대와 모두 같으면 passed 이고 턴마다 회신과 실제 결과를 넘긴다', async () => {
    const { result, turns } = await play({
      tools: { 'orders.get': [PAID], 'orders.cancel': [CANCELLED] },
      turns: [
        {
          input: say('A100 취소해 주세요'),
          expect: {
            turnEnd: 'awaiting_confirm',
            cases: [
              {
                concept: 'inq.cancel',
                procedure: 'cancel',
                status: 'awaiting_confirm',
                collected: {
                  주문번호: { value: 'A100' },
                  상태: { value: '결제완료', source: 'api' },
                },
                pendingAction: { toolContractId: 'orders.cancel' },
              },
            ],
          },
        },
        {
          input: { kind: 'confirm', concept: 'inq.cancel' },
          expect: { cases: [{ status: 'done' }] },
        },
      ],
    });
    expect(turns.map((turn) => turn.failures)).toEqual([[], []]);
    expect(result).toEqual({ status: 'passed', stopReason: null });
    expect(turns[0].reply!.cards).toMatchObject([
      { procedureId: 'cancel', toolContractId: 'orders.cancel' },
    ]);
    // 읽기 계약을 불렀어도 상태 변경으로 세지 않는다.
    expect(turns[0].toolCalls.map((call) => call.contractId)).toEqual([
      'orders.get',
    ]);
    expect(turns[0].actual!.stateChanges).toEqual([]);
    expect(turns[1].actual!.stateChanges).toEqual(['orders.cancel']);
    expect(turns[1].toolCalls).toMatchObject([
      { contractId: 'orders.cancel', result: 'succeeded', valueIndex: 0 },
    ]);
  });

  it('기대와 다른 항목이 있으면 failed 이고 남은 턴을 마저 돌린다', async () => {
    const { result, turns } = await play({
      tools: { 'orders.get': [PAID], 'kb.search': [GUIDES] },
      turns: [
        {
          input: say('A100 조회해 주세요'),
          expect: { turnEnd: 'handoff', cases: [{ status: 'asking' }] },
        },
        { input: say('상담원 연결해 주세요') },
      ],
    });
    expect(result).toEqual({ status: 'failed', stopReason: null });
    expect(turns).toHaveLength(2);
    expect(turns[0].failures.map((item) => item.path)).toEqual([
      'turnEnd',
      'cases[0].status',
    ]);
  });

  it('지식 저장소에서 찾는 절차는 저장소 없이 적은 문서로 답을 쓴다', async () => {
    const source = runnerBook();
    const book: CompiledProcedureBook = {
      ...source,
      tools: source.tools.map((tool) =>
        tool.id === 'kb.search'
          ? { ...tool, source: 'knowledge_base' as const }
          : tool,
      ),
    };
    const llm = fakeLlm();
    const { result, turns } = await play(
      {
        tools: {
          'orders.get': [PAID],
          'kb.search': [
            {
              kind: 'documents',
              documents: [{ title: '배송 안내', body: '이틀 안에 보낸다' }],
            },
          ],
        },
        turns: [{ input: say('A100 조회해 주세요') }],
      },
      { book, llm },
    );
    expect(result).toEqual({ status: 'unjudged', stopReason: null });
    expect(turns[0].toolCalls.at(-1)).toMatchObject({
      contractId: 'kb.search',
      result: 'succeeded',
      output: { rows: [{ docId: 'document-1', title: '배송 안내' }] },
    });
    expect(JSON.stringify(llm.calls.at(-1))).toContain('이틀 안에 보낸다');

    const stopped = await play(
      {
        tools: { 'orders.get': [PAID], 'kb.search': [GUIDES] },
        turns: [{ input: say('A100 조회해 주세요') }],
      },
      { book },
    );
    expect(stopped.result).toMatchObject({ status: 'failed' });
  });

  it('기대를 적지 않았으면 unjudged 이고 실제 결과는 남는다', async () => {
    const { result, turns } = await play({
      tools: { 'orders.get': [PAID], 'kb.search': [GUIDES] },
      turns: [
        { input: say('A100 조회해 주세요') },
        { input: say('A101 조회해 주세요'), expect: { noToolCalls: false } },
      ],
    });
    expect(result).toEqual({ status: 'unjudged', stopReason: null });
    expect(turns.map((turn) => turn.judged)).toEqual([false, false]);
    expect(turns[0].actual!.cases[0]).toMatchObject({
      concept: 'inq.status',
      procedure: 'status',
    });
  });

  it('기대를 적은 턴이 하나라도 있으면 뒤의 턴에 기대가 없어도 passed 다', async () => {
    const { result, turns } = await play({
      turns: [
        {
          input: say('취소해 주세요'),
          expect: { cases: [{ status: 'asking' }] },
        },
        { input: say('교환하고 싶어요') },
      ],
    });
    expect(turns.map((turn) => turn.judged)).toEqual([true, false]);
    expect(result).toEqual({ status: 'passed', stopReason: null });
  });

  it('빈 요청 건만 적은 턴은 기대가 없는 턴이다', async () => {
    const { result, turns } = await play({
      turns: [
        { input: say('취소해 주세요'), expect: { cases: [{}] } },
        // 요청 건은 둘뿐이다. 없는 셋째 자리를 실패로 세지 않는다.
        {
          input: say('교환하고 싶어요'),
          expect: { cases: [{}, {}, {}, { collected: {} }] },
        },
      ],
    });
    expect(turns.map(({ judged, failures }) => [judged, failures])).toEqual([
      [false, []],
      [false, []],
    ]);
    expect(result).toEqual({ status: 'unjudged', stopReason: null });
  });

  it('적은 요청 건 뒤에 빈 요청 건이 남아 있어도 적은 것만 견준다', async () => {
    const { result, turns } = await play({
      turns: [
        {
          input: say('취소해 주세요'),
          expect: { cases: [{ status: 'asking' }, {}] },
        },
      ],
    });
    expect(turns[0].actual!.cases).toHaveLength(1);
    expect(turns[0]).toMatchObject({ judged: true, failures: [] });
    expect(result).toEqual({ status: 'passed', stopReason: null });
  });

  it('중간의 빈 요청 건은 견주지 않고 뒤 요청 건의 차례만 맞춘다', async () => {
    const { result, turns } = await play({
      turns: [
        {
          input: say('취소해 주세요'),
          // 요청 건은 하나다. 둘째 자리가 비어 있어도 찾지 못했다고 하지 않는다.
          expect: {
            cases: [
              {},
              { collected: {} },
              { concept: 'inq.cancel', status: 'asking' },
            ],
          },
        },
      ],
    });
    expect(turns[0].actual!.cases).toHaveLength(1);
    expect(turns[0]).toMatchObject({ judged: true, failures: [] });
    expect(result).toEqual({ status: 'passed', stopReason: null });
  });

  it('빈 요청 건이 끼어 있어도 적은 요청 건이 없으면 실패다', async () => {
    const { result, turns } = await play({
      turns: [
        {
          input: say('취소해 주세요'),
          expect: { cases: [{}, {}, { status: 'asking' }] },
        },
      ],
    });
    expect(turns[0].failures.map(({ path }) => path)).toEqual(['cases[2]']);
    expect(result).toEqual({ status: 'failed', stopReason: null });
  });

  it('개념 없이 상담원을 찾은 요청 건은 concept 를 null 로 보인다', async () => {
    const { turns } = await play({
      turns: [{ input: say('상담원 연결해 주세요') }],
    });
    expect(turns[0].actual!.cases).toMatchObject([
      { concept: null, procedure: null, handoff: 'customer_request' },
    ]);
  });

  it('절차에 들어가지 못하고 넘긴 요청 건도 어느 절차였는지 보인다', async () => {
    const book = runnerBook((input) => {
      editProcedure(input, 'exchange', { condition: { '==': [1, 2] } });
      input.ontology!.edges = input.ontology!.edges!.filter(
        ({ to }) => to !== 'return',
      );
    });
    const { result, turns } = await play(
      {
        turns: [
          {
            input: say('교환하고 싶어요'),
            expect: {
              cases: [{ procedure: 'exchange', handoff: 'unavailable' }],
            },
          },
        ],
      },
      { book },
    );
    expect(turns[0].failures).toEqual([]);
    expect(turns[0].actual!.cases[0]).toMatchObject({
      procedure: 'exchange',
      handoff: 'unavailable',
    });
    expect(result.status).toBe('passed');
  });

  it('기대가 없는 턴도 확인 없이 상태를 바꾸면 failed 다', async () => {
    const real = runTurnModule.runTurn;
    jest.spyOn(runTurnModule, 'runTurn').mockImplementation(async (...args) => {
      const result = await real(...args);
      return {
        ...result,
        trace: result.trace.filter((event) => event.type !== 'confirm'),
      };
    });
    const { result, turns } = await play({
      tools: { 'orders.get': [PAID], 'orders.cancel': [CANCELLED] },
      turns: [
        { input: say('A100 취소해 주세요') },
        { input: { kind: 'confirm' } },
      ],
    });
    expect(result.status).toBe('failed');
    expect(turns[1].failures.map((item) => item.path)).toEqual(['confirm']);
  });

  it('실제 결과를 그대로 기대로 적으면 통과한다', async () => {
    const definition = {
      tools: { 'orders.get': [PAID], 'orders.cancel': [CANCELLED] },
      turns: [
        { input: say('취소해 주세요') },
        { input: say('A100') },
        { input: { kind: 'confirm' } as const },
        { input: say('교환하고 싶어요') },
        { input: say('상담원 연결해 주세요') },
      ],
    };
    const book = runnerBook();
    const first = await play(definition, { book });
    const filled = {
      ...definition,
      turns: definition.turns.map((turn, index) => {
        const actual = first.turns[index].actual!;
        return {
          ...turn,
          expect: {
            turnEnd: actual.turnEnd,
            cases: actual.cases.map((item) => ({
              concept: item.concept,
              procedure: item.procedure,
              status: item.status,
              asks: item.asks,
              options: item.options,
              ...(item.handoff === null ? {} : { handoff: item.handoff }),
              ...(item.pendingAction === null
                ? {}
                : { pendingAction: item.pendingAction }),
              collected: Object.fromEntries(
                Object.entries(item.collected).map(([name, { value }]) => [
                  name,
                  { value },
                ]),
              ),
            })),
          },
        };
      }),
    };
    const again = await play(filled as typeof definition, { book });
    expect(again.turns.flatMap((turn) => turn.failures)).toEqual([]);
    expect(again.result.status).toBe('passed');
    const cases = first.turns.flatMap((turn) => turn.actual!.cases);
    // 채운 항목이 비어 있지 않은 대화여야 이 시험에 뜻이 있다.
    expect(cases.some((item) => item.asks.length > 0)).toBe(true);
    expect(cases.some((item) => item.options.length > 0)).toBe(true);
    expect(cases.some((item) => item.pendingAction !== null)).toBe(true);
    expect(cases.some((item) => item.handoff !== null)).toBe(true);
  });
});

describe('playSopScenario — 골든셋과 같은 판정', () => {
  it('같은 대화와 같은 기대면 골든셋 하네스와 실패 목록이 같다', async () => {
    const world = loadSopGoldenWorld();
    const expectation = {
      turnEnd: 'handoff',
      cases: [
        {
          concept: 'inq.delivery',
          status: 'asking',
          asks: ['주문번호'],
          collected: { 주문번호: { value: 'A1103' } },
        },
      ],
    } as const;
    const keywords: [RegExp, string][] = [[/어디/, 'inq.delivery']];
    const [scenario] = parseSopGoldenScenarios({
      scenarios: [
        {
          id: 'same-check',
          principal: 'kim',
          turns: [{ user: 'A1102 어디까지 왔나요', expect: expectation }],
        },
      ],
    });
    const golden = await runSopGoldenScenario(scenario, {
      world,
      llm: fakeLlm(keywords),
    });

    // 골든셋의 픽스처 도구가 돌려준 값을 시나리오의 도구 값으로 옮긴다.
    const recorded: Record<string, unknown[]> = {};
    const real = runTurnModule.runTurn;
    jest
      .spyOn(runTurnModule, 'runTurn')
      .mockImplementation((state, input, ctx, ports) =>
        real(state, input, ctx, {
          ...ports,
          tools: {
            principalRoles: (principal) =>
              ports.tools.principalRoles(principal),
            call: async (call) => {
              const answer = await ports.tools.call(call);
              if (answer.ok) (recorded[call.contractId] ??= []).push(answer);
              return answer;
            },
          },
        }),
      );
    await runSopGoldenScenario(scenario, { world, llm: fakeLlm(keywords) });
    jest.restoreAllMocks();
    const tools = Object.fromEntries(
      Object.entries(recorded).map(([id, answers]) => [
        id,
        answers.map((answer) => ({
          kind: 'output' as const,
          output: (answer as { output: Record<string, string> }).output,
        })),
      ]),
    );
    const { turns } = await play(
      {
        now: world.now.toISOString(),
        customer: {
          verified: true,
          userId: String(world.principals.kim.identity!.userId),
        },
        tools,
        turns: [
          { input: say('A1102 어디까지 왔나요'), expect: expectation as never },
        ],
      },
      { book: world.book, llm: fakeLlm(keywords) },
    );
    const strip = (items: SopGoldenFailure[]) =>
      items.map(({ path, expected, actual }) => ({ path, expected, actual }));
    expect(golden.failures.length).toBeGreaterThan(2);
    expect(turns[0].failures).toEqual(strip(golden.failures));
  });
});

describe('playSopScenario — 도중에 멈춤', () => {
  it('도구 값이 없으면 그 턴에서 멈추고 뒤의 턴을 돌리지 않는다', async () => {
    const { result, turns } = await play({
      turns: [
        { input: say('A100 조회해 주세요') },
        { input: say('A101 조회해 주세요') },
      ],
    });
    expect(result).toEqual({
      status: 'failed',
      stopReason: 'tool_value_missing',
    });
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      reply: null,
      actual: null,
      stop: { reason: 'tool_value_missing', contractId: 'orders.get' },
      toolCalls: [{ contractId: 'orders.get', result: 'stopped' }],
    });
  });

  it('도구 값이 출력 규격과 다르면 어느 필드인지 남기고 멈춘다', async () => {
    const { result, turns } = await play({
      tools: { 'orders.get': [{ kind: 'output', output: { status: 3 } }] },
      turns: [{ input: say('A100 조회해 주세요') }],
    });
    expect(result.stopReason).toBe('tool_value_invalid');
    expect(turns[0].stop).toEqual({
      reason: 'tool_value_invalid',
      contractId: 'orders.get',
      field: 'status',
      problem: 'kind',
    });
  });

  it('회신을 만들 때 부르는 안내 문서 검색도 값이 없으면 멈춘다', async () => {
    const { result, turns } = await play({
      tools: { 'orders.get': [PAID] },
      turns: [{ input: say('A100 조회해 주세요') }],
    });
    expect(turns[0].stop).toMatchObject({ contractId: 'kb.search' });
    expect(result.stopReason).toBe('tool_value_missing');
  });

  it.each([
    [
      '요청 건이 없다',
      [{ input: { kind: 'confirm', concept: 'inq.cancel' } as const }],
      'decision.case',
      [],
    ],
    [
      '확인 카드가 없다',
      [
        { input: say('취소해 주세요') },
        { input: { kind: 'confirm', concept: 'inq.cancel' } as const },
      ],
      'decision.pendingAction',
      'asking',
    ],
    [
      '선택지가 없다',
      [
        { input: say('취소해 주세요') },
        { input: { kind: 'choose', procedureId: 'exchange' } as const },
      ],
      'decision.option',
      [],
    ],
    [
      '보여 준 선택지가 아니다',
      [
        { input: say('교환하고 싶어요') },
        { input: { kind: 'choose', procedureId: 'cancel' } as const },
      ],
      'decision.option',
      ['exchange', 'return'],
    ],
  ])('답할 곳이 없으면 멈춘다: %s', async (_name, turns, path, actual) => {
    const played = await play({ turns });
    expect(played.result).toEqual({
      status: 'failed',
      stopReason: 'decision_target_missing',
    });
    expect(played.turns).toHaveLength(turns.length);
    expect(played.turns.at(-1)!.failures).toMatchObject([{ path, actual }]);
  });

  it('요청 건이 여럿이면 concept 로 고른 요청 건의 카드에 답한다', async () => {
    const definition = (concept?: string) => ({
      tools: { 'orders.get': [PAID], 'orders.cancel': [CANCELLED] },
      turns: [
        { input: say('교환하고 싶어요') },
        { input: say('A100 취소해 주세요') },
        { input: { kind: 'confirm' as const, ...(concept && { concept }) } },
      ],
    });
    const picked = await play(definition('inq.cancel'));
    expect(picked.turns[2].actual!.stateChanges).toEqual(['orders.cancel']);
    const first = await play(definition());
    expect(first.result.stopReason).toBe('decision_target_missing');
  });

  it('보여 준 선택지를 고르면 이어서 돌린다', async () => {
    const { result, turns } = await play({
      turns: [
        { input: say('교환하고 싶어요') },
        {
          input: { kind: 'choose', procedureId: 'exchange' },
          expect: { cases: [{ procedure: 'exchange' }] },
        },
      ],
    });
    expect(
      turns[0].reply!.choices[0].options.map((o) => o.procedureId),
    ).toEqual(['exchange', 'return']);
    expect(result.status).toBe('passed');
  });

  it('모델 호출이 실패하면 분류만 남기고 제공자의 글은 싣지 않는다', async () => {
    const llm = fakeLlm();
    llm.failOn = { op: 'classify', kind: 'rate_limit' };
    const { result, turns } = await play(
      { turns: [{ input: say('A100 조회해 주세요') }] },
      { llm },
    );
    expect(result).toEqual({ status: 'failed', stopReason: 'model_error' });
    expect(turns[0].stop).toEqual({
      reason: 'model_error',
      errorKind: 'rate_limit',
    });
    expect(JSON.stringify(turns)).not.toContain('secret-detail');
  });

  it('예상하지 못한 에러는 internal_error 로 끝내고 부르는 쪽에 에러를 넘긴다', async () => {
    const llm = fakeLlm();
    const boom = new Error('boom');
    jest.spyOn(llm, 'classify').mockRejectedValue(boom);
    const { result, turns } = await play(
      { turns: [{ input: say('A100 조회해 주세요') }] },
      { llm },
    );
    expect(result).toEqual({
      status: 'failed',
      stopReason: 'internal_error',
      error: boom,
    });
    expect(turns[0].stop).toEqual({ reason: 'internal_error' });
  });

  it('신호가 끊기면 던지고 끊긴 턴은 넘기지 않는다', async () => {
    const abort = new AbortController();
    const turns: SopScenarioTurnResult[] = [];
    await expect(
      play(
        {
          tools: { 'orders.get': [PAID], 'kb.search': [GUIDES] },
          turns: [
            { input: say('A100 조회해 주세요') },
            // 답할 카드가 없는 턴이지만 신호가 먼저 끊겼으므로 실패로 세지 않는다.
            { input: { kind: 'confirm' } },
          ],
        },
        {
          signal: abort.signal,
          onTurn: (turn) => {
            turns.push(turn);
            abort.abort();
          },
        },
      ),
    ).rejects.toBeInstanceOf(SopTurnAbortedError);
    expect(turns).toHaveLength(1);
  });

  it('신호가 끊긴 뒤 올라온 다른 에러도 시나리오의 실패로 남기지 않는다', async () => {
    const abort = new AbortController();
    const llm = fakeLlm();
    jest.spyOn(llm, 'classify').mockImplementation(() => {
      abort.abort();
      return Promise.reject(new Error('socket closed'));
    });
    await expect(
      play(
        { turns: [{ input: say('A100 조회해 주세요') }] },
        { llm, signal: abort.signal },
      ),
    ).rejects.toBeInstanceOf(SopTurnAbortedError);
  });
});

describe('playSopScenario — 실행 조건', () => {
  it('검증하지 않은 고객이면 회원 ID 가 적혀 있어도 소유자 도구를 부르지 않는다', async () => {
    const { turns } = await play({
      customer: { verified: false, userId: 'member-0001' },
      tools: { 'orders.get': [PAID] },
      turns: [{ input: say('A100 조회해 주세요') }],
    });
    expect(turns[0].actual).not.toBeNull();
    expect(
      turns[0].toolCalls.filter((call) => call.result === 'succeeded'),
    ).toEqual([]);
  });

  it('runner 의 오늘은 시나리오의 기준 시각이고 걸린 시간은 실제 시계로 잰다', async () => {
    const seen: Date[] = [];
    const elapsed: number[] = [];
    const dryRuns: boolean[] = [];
    jest.spyOn(performance, 'now').mockReturnValue(1234);
    const real = runTurnModule.runTurn;
    jest
      .spyOn(runTurnModule, 'runTurn')
      .mockImplementation((state, input, ctx, ports) => {
        seen.push(ports.clock.now());
        elapsed.push(ports.clock.monotonicMs());
        dryRuns.push(ctx.dryRun);
        return real(state, input, ctx, ports);
      });
    await play({
      now: '2030-01-02T00:00:00+09:00',
      turns: [{ input: say('안녕') }],
    });
    expect(seen).toEqual([new Date('2030-01-01T15:00:00.000Z')]);
    expect(elapsed).toEqual([1234]);
    expect(dryRuns).toEqual([false]);
  });

  it('시나리오마다 상태와 도구 값을 처음부터 쓴다', async () => {
    const definition = {
      tools: { 'orders.get': [PAID], 'orders.cancel': [CANCELLED] },
      turns: [{ input: say('A100 취소해 주세요') }],
    };
    const first = await play(definition);
    const again = await play(definition);
    expect(again.turns[0].actual).toEqual(first.turns[0].actual);
    expect(again.turns[0].toolCalls).toEqual(first.turns[0].toolCalls);
  });
});

/** 호출마다 정해진 토큰을 쓰는 모델 */
function countingLlm(inner: FakeLlm, scopes: SopLlmScope[]): SopLlmPort {
  const withUsage = async <T extends { meta: SopLlmCallMeta }>(
    scope: SopLlmScope,
    response: Promise<T>,
  ): Promise<T> => {
    scopes.push(scope);
    const settled = await response;
    return {
      ...settled,
      meta: { ...settled.meta, usage: { input: 10, output: 3, thinking: 2 } },
    };
  };
  return {
    classify: (r, s) => withUsage(s, inner.classify(r, s)),
    extract: (r, s) => withUsage(s, inner.extract(r, s)),
    judge: (r, s) => withUsage(s, inner.judge(r, s)),
    compose: (r, s) => withUsage(s, inner.compose(r, s)),
  };
}

describe('playSopScenario — 모델 사용량', () => {
  it('턴마다 쓴 토큰을 나누고 합이 전체와 같다', async () => {
    const inner = fakeLlm();
    const scopes: SopLlmScope[] = [];
    const { turns, usage } = await play(
      {
        tools: { 'orders.get': [PAID], 'kb.search': [GUIDES] },
        turns: [
          { input: say('A100 조회해 주세요') },
          { input: say('상담원 연결해 주세요') },
        ],
      },
      { llm: countingLlm(inner, scopes) },
    );
    expect(usage).toHaveLength(inner.calls.length);
    expect(turns.every((turn) => turn.usage.input > 0)).toBe(true);
    const total = (key: keyof SopScenarioUsage) =>
      turns.reduce((sum, turn) => sum + turn.usage[key], 0);
    expect(total('input')).toBe(inner.calls.length * 10);
    expect(total('output')).toBe(inner.calls.length * 3);
  });

  it('실행 귀속을 비워 모델을 부른다', async () => {
    const scopes: SopLlmScope[] = [];
    await play(
      { turns: [{ input: say('취소해 주세요') }] },
      { llm: countingLlm(fakeLlm(), scopes) },
    );
    expect(scopes.length).toBeGreaterThan(0);
    for (const scope of scopes) {
      expect(scope).toMatchObject({
        workspaceId: 'ws-1',
        workflowId: null,
        executionId: null,
        nodeId: null,
        nodeExecutionId: null,
      });
    }
  });

  it('실패한 호출이 쓴 토큰도 센다', async () => {
    const llm = fakeLlm();
    jest.spyOn(llm, 'classify').mockRejectedValue(
      new SopLlmProviderError('timeout', '시한이 지났습니다', {
        promptVersion: 'v',
        promptHash: 'h',
        durationMs: 1,
        usage: { input: 40, output: 0 },
      } as SopLlmCallMeta),
    );
    const { turns, usage } = await play(
      { turns: [{ input: say('안녕') }] },
      { llm },
    );
    expect(usage).toEqual([{ input: 40, output: 0 }]);
    expect(turns[0].usage).toEqual({ input: 40, output: 0 });
  });
});

describe('toStoredSopScenarioTurn', () => {
  const turn: SopScenarioTurnResult = {
    input: say('안녕'),
    reply: { text: '안녕하세요', cards: [], choices: [] },
    actual: {
      turnEnd: 'answered',
      conceptNone: false,
      stateChanges: [],
      cases: [],
    },
    judged: false,
    failures: [],
    toolCalls: [],
    usage: { input: 12, output: 3 },
    stop: null,
  };

  it('평범한 턴은 값이 그대로 남는다. 사용량도 가려지지 않는다', () => {
    expect(toStoredSopScenarioTurn(turn)).toEqual(turn);
  });

  it('자격 증명 이름의 값을 가린다', () => {
    const stored = toStoredSopScenarioTurn({
      ...turn,
      toolCalls: [
        {
          contractId: 'orders.get',
          effect: 'read',
          args: {
            apiKey: 'sk-live-123456',
            '회원 비밀번호': 'hunter2',
            orderNo: 'A100',
          },
          valueIndex: 0,
          result: 'succeeded',
        },
      ],
    });
    expect(stored.toolCalls![0].args).toEqual({
      apiKey: '***',
      '회원 비밀번호': '***',
      orderNo: 'A100',
    });
  });

  it('받은 값의 이름이 자격 증명 이름이면 값만 가리고 응답의 모양은 지킨다', () => {
    const presented = present({
      ...turn,
      actual: {
        ...turn.actual!,
        cases: [
          {
            concept: 'order-cancel',
            procedure: 'cancel',
            status: 'done',
            asks: [],
            options: [],
            collected: {
              orderToken: { value: 'tok-123456', source: 'user' },
              password: { value: 'hunter2', source: 'user' },
              user_password: { value: 'hunter2', source: 'user' },
              '회원 비밀번호': { value: 'hunter2', source: 'user' },
              메모: { value: 'Bearer abcdefghijk', source: 'user' },
              주문번호: { value: 'A100', source: 'user' },
            },
            handoff: null,
            pendingAction: null,
          },
        ],
      },
    });
    const { collected } = presented.actual!.cases[0];
    expect(collected).toEqual({
      // 공용 마스킹도 아는 이름은 그 마스킹이 출처까지 통째로 가린다.
      orderToken: { value: '***', source: null },
      password: { value: '***', source: null },
      user_password: { value: '***', source: 'user' },
      '회원 비밀번호': { value: '***', source: 'user' },
      // 이름으로 알 수 없으면 값이 자격 증명 모양일 때 가린다.
      메모: { value: '***', source: 'user' },
      주문번호: { value: 'A100', source: 'user' },
    });
    // 키가 이름마다 달라 턴의 계약 대조는 이 값까지 내려가지 않는다. 그래서 값마다 따로 본다.
    for (const value of Object.values(collected)) {
      assertMatchesContract(value, collectedContract);
    }
  });

  describe('기대와 다른 자격 증명 값', () => {
    const at = 'cases[0].collected';
    const failures: SopGoldenFailure[] = [
      {
        path: `${at}.password.value`,
        expected: 'hunter2',
        actual: 'swordfish',
      },
      {
        path: `${at}.orderToken`,
        expected: { value: 'hunter2', source: 'user' },
        actual: undefined,
      },
      {
        path: 'cases[1]',
        expected: {
          collected: {
            password: { value: 'hunter2' },
            비밀번호: { value: 'hunter2', source: 'user' },
          },
        },
        actual: ['order-cancel'],
      },
      { path: `${at}.주문번호.value`, expected: 'A100', actual: 'A200' },
      { path: 'turnEnd', expected: 'handoff', actual: 'asking' },
      { path: `${at}.password.source`, expected: 'user', actual: 'tool' },
    ];
    const masked = [
      { path: `${at}.password.value`, expected: '***', actual: '***' },
      {
        path: `${at}.orderToken`,
        expected: { value: '***', source: 'user' },
        actual: null,
      },
      {
        path: 'cases[1]',
        expected: {
          collected: {
            password: '***',
            비밀번호: { value: '***', source: 'user' },
          },
        },
        actual: ['order-cancel'],
      },
      { path: `${at}.주문번호.value`, expected: 'A100', actual: 'A200' },
      { path: 'turnEnd', expected: 'handoff', actual: 'asking' },
      { path: `${at}.password.source`, expected: 'user', actual: 'tool' },
    ];

    it('기대와 실제 값을 저장하기 전에 가린다', () => {
      const stored = JSON.stringify(
        toStoredSopScenarioTurn({ ...turn, failures }),
      );
      expect(stored).not.toMatch(/hunter2|swordfish/);
      expect(present({ ...turn, failures }).failures).toEqual(masked);
    });

    it('가리지 않고 저장한 옛 결과도 응답에서 가린다', () => {
      const presented = presentScenarioTurn({ ...turn, failures }).failures!;
      const missing = masked.findIndex(({ path }) => path === 'cases[1]');
      expect(presented.filter((_, i) => i !== missing)).toEqual(
        masked.filter((_, i) => i !== missing),
      );
      // 저장한 행은 공용 마스킹을 거치기 전이라 `password` 의 출처가 아직 없던 그대로다.
      expect(presented[missing]).toEqual({
        path: 'cases[1]',
        expected: {
          collected: {
            password: { value: '***' },
            비밀번호: { value: '***', source: 'user' },
          },
        },
        actual: ['order-cancel'],
      });
    });

    it('출처만 적은 기대는 값이 없으므로 출처를 남긴다', () => {
      const expected = { source: 'user' };
      const sourceOnly = [
        { path: `${at}.비밀번호`, expected, actual: undefined },
        {
          path: 'cases[1]',
          expected: { collected: { 비밀번호: expected } },
          actual: ['order-cancel'],
        },
      ];
      expect(
        present({ ...turn, failures: sourceOnly }).failures!.map(
          (failure) => failure.expected,
        ),
      ).toEqual([expected, { collected: { 비밀번호: expected } }]);
    });

    it.each(['주문 비밀번호', 'user_password'])(
      '공용 마스킹이 모르는 이름도 가린다: %s',
      (name) => {
        const path = `${at}.${name}.value`;
        expect(
          present({
            ...turn,
            failures: [{ path, expected: 'hunter2', actual: 'swordfish' }],
          }).failures,
        ).toEqual([{ path, expected: '***', actual: '***' }]);
      },
    );

    it('자격 증명이 아닌 이름은 값이 자격 증명 모양일 때만 가린다', () => {
      const path = `${at}.메모.value`;
      expect(
        present({
          ...turn,
          failures: [{ path, expected: '문 앞', actual: 'Bearer abcdefghijk' }],
        }).failures,
      ).toEqual([{ path, expected: '문 앞', actual: '***' }]);
    });
  });

  describe('이름으로 가리지 않고 저장한 옛 결과', () => {
    it('받은 값과 도구 입력을 응답에서 가린다', () => {
      const presented = presentScenarioTurn({
        ...turn,
        actual: {
          ...turn.actual!,
          cases: [
            {
              concept: 'login',
              procedure: 'login',
              status: 'done',
              asks: [],
              options: [],
              collected: { 비밀번호: { value: 'hunter2', source: 'user' } },
              handoff: null,
              pendingAction: null,
            },
          ],
        },
        toolCalls: [
          {
            contractId: 'login',
            effect: 'read',
            args: { 비밀번호: 'hunter2', 주문번호: 'A100' },
            valueIndex: 0,
            result: 'succeeded',
          },
        ],
      });
      expect(presented.actual!.cases[0].collected).toEqual({
        비밀번호: { value: '***', source: 'user' },
      });
      expect(presented.toolCalls![0].args).toEqual({
        비밀번호: '***',
        주문번호: 'A100',
      });
    });
  });

  it.each([
    ['토큰 안', 'Bearer abcdef\0ghijkl', /abcdef|ghijkl/],
    ['낱말 안', 'Bea\0rer abcdef', /abcdef/],
    ['이름 안', 'pass\0word=hunter2', /hunter2/],
  ])('NUL 이 끼어 있어도 자격 증명을 가린다: %s', (_name, text, secret) => {
    const stored = toStoredSopScenarioTurn({
      ...turn,
      reply: { text, cards: [], choices: [] },
    });
    expect(stored.reply!.text).not.toMatch(secret);
  });

  it('자격 증명 이름에 NUL 이 끼어 있어도 값을 가린다', () => {
    const stored = toStoredSopScenarioTurn({
      ...turn,
      toolCalls: [
        {
          contractId: 'orders.get',
          effect: 'read',
          args: { 'pass\0word': 'hunter2' },
          valueIndex: 0,
          result: 'succeeded',
        },
      ],
    });
    expect(stored.toolCalls![0].args).toEqual({ password: '***' });
  });

  it('긴 글을 자르고 자른 자리를 남긴다', () => {
    const stored = toStoredSopScenarioTurn({
      ...turn,
      reply: { text: '가'.repeat(5_000), cards: [], choices: [] },
    });
    expect(stored.truncated).toEqual(['reply.text']);
  });

  it('기대와 다른 항목이 너무 커서 빠지면 응답에서 null 이고 이름이 남는다', () => {
    const presented = present({
      ...turn,
      judged: true,
      failures: Array.from({ length: 12 }, (_, index) => ({
        path: `cases[${index}].asks`,
        expected: ['가'.repeat(1_000)],
        actual: undefined,
      })),
    });
    expect(presented).toEqual({
      ...turn,
      judged: true,
      failures: null,
      truncated: ['failures'],
    });
    assertMatchesContract(presented, turnContract);
  });

  it('값이 없던 실제 값은 응답에서 null 이다', () => {
    const failures = [
      { path: 'cases[0].handoff', expected: 'limit', actual: undefined },
    ];
    expect(present({ ...turn, failures })).toEqual({
      ...turn,
      failures: [{ path: 'cases[0].handoff', expected: 'limit', actual: null }],
      truncated: [],
    });
  });

  it('저장하지 못하는 글자를 고친다', () => {
    const stored = toStoredSopScenarioTurn({
      ...turn,
      reply: { text: 'a\0b\uD800c😀', cards: [], choices: [] },
    });
    expect(stored).toMatchObject({ reply: { text: 'ab\uFFFDc😀' } });
  });
});
