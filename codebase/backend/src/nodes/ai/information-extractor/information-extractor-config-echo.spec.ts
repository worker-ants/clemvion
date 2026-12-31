import type { ExecutionContext } from '../../core/node-handler.interface';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';
import { buildInformationExtractorConfigEcho } from './information-extractor-config-echo';
import { InformationExtractorHandler } from './information-extractor.handler';
import { informationExtractorNodeConfigSchema } from './information-extractor.schema';

const USED = { mode: 'multi_turn', model: 'used-model' } as const;

/** 스키마 필드 이름을 에코 키로 바꾼다. `outputSchema` 는 `schema` 로 싣는다. */
const echoKeyOf = (field: string) =>
  field === 'outputSchema' ? 'schema' : field;

describe('buildInformationExtractorConfigEcho', () => {
  it('스키마의 모든 필드를 키로 싣고 다른 키는 싣지 않는다', () => {
    const echo = buildInformationExtractorConfigEcho(
      { apiKey: 'secret' },
      USED,
    );

    expect(Object.keys(echo).sort()).toEqual(
      Object.keys(informationExtractorNodeConfigSchema.shape)
        .map(echoKeyOf)
        .sort(),
    );
  });

  it('설정하지 않은 필드는 모드 · 모델 · 두 한도만 기본값을 채우고 나머지는 undefined 로 둔다', () => {
    const echo = buildInformationExtractorConfigEcho({}, USED);

    // 저장할 때처럼 undefined 인 키를 뺀 모양이다.
    expect(JSON.parse(JSON.stringify(echo))).toStrictEqual({
      mode: 'multi_turn',
      model: 'used-model',
      maxTurns: 10,
      maxCollectionRetries: 3,
    });
  });

  it('저장한 값을 그대로 싣는다', () => {
    const raw = {
      ...Object.fromEntries(
        Object.keys(informationExtractorNodeConfigSchema.shape).map((key) => [
          key,
          `raw ${key}`,
        ]),
      ),
      // 기본값과 같은 값 · 빈 배열 · 0 · 표현식
      includeSystemContext: true,
      systemContextSections: ['time', 'timezone'],
      examples: [],
      maxTurns: 0,
      maxCollectionRetries: 0,
      memoryKey: '{{ $input.customerId }}',
    };

    const { outputSchema, ...rest } = raw as Record<string, unknown>;
    expect(buildInformationExtractorConfigEcho(raw, USED)).toStrictEqual({
      ...rest,
      schema: outputSchema,
    });
  });
});

describe('정보 추출기의 모든 출력이 같은 설정을 에코한다', () => {
  type Json = Record<string, unknown>;
  const field = (name: string, description: string) => ({
    name,
    type: 'string',
    description,
    required: true,
  });
  /** 작성자가 저장한 원본. 엔진은 표현식을 평가한 값을 `config` 로 따로 넘긴다 */
  const RAW: Json = {
    model: '{{ vars.model }}',
    llmConfigId: 'llm-1',
    inputField: '{{ $input.text }}',
    outputSchema: [
      field('name', '{{ vars.nameDesc }}'),
      field('order', '주문'),
    ],
    instructions: '{{ vars.guide }}',
    examples: [],
    includeSystemContext: false,
    contextScope: 'none',
    memoryStrategy: 'manual',
    maxCollectionRetries: 2,
    apiKey: 'sk-secret',
  };
  const EVALUATED: Json = {
    ...RAW,
    model: 'gpt-4o',
    inputField: '홍길동입니다',
    outputSchema: [field('name', '이름'), field('order', '주문')],
    instructions: '짧게',
  };
  const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
  const chat = jest.fn();
  const ask = () =>
    chat.mockResolvedValueOnce({
      content: '주문번호를 알려 주세요',
      usage,
      model: 'gpt-4o',
      finishReason: 'stop',
    });
  const finalize = () =>
    chat.mockResolvedValueOnce({
      content: '',
      usage,
      model: 'gpt-4o',
      finishReason: 'tool_calls',
      toolCalls: [
        {
          id: 'f1',
          name: 'finalize_extraction',
          arguments: '{"name":"홍길동","order":"A-1"}',
        },
      ],
    });
  const handler = new InformationExtractorHandler({
    resolveConfig: jest
      .fn()
      .mockResolvedValue({ id: 'llm-1', defaultModel: 'gpt-4o' }),
    chat,
  } as never);

  const visit = async (mode: string): Promise<Json> =>
    (await handler.execute(null, { ...EVALUATED, mode }, {
      executionId: 'exec-1',
      workflowId: 'wf-1',
      variables: { __workspaceId: 'ws-1' },
      nodeOutputCache: {},
      structuredOutputCache: {},
      engineResolvedConfigCache: {},
      conversationThread: createEmptyConversationThread(),
      recursionDepth: 0,
      rawConfig: { ...RAW, mode },
    } as unknown as ExecutionContext)) as unknown as Json;
  /** 엔진처럼 원본 설정을 상태에 실어 다음 턴을 부른다 */
  const stateOf = (output: Json): Json => ({
    ...(output._resumeState as Json),
    rawConfig: { ...RAW, mode: 'multi_turn' },
  });
  const expected = (mode: 'single_turn' | 'multi_turn') =>
    buildInformationExtractorConfigEcho(
      { ...RAW, mode },
      { mode, model: 'gpt-4o' },
    );

  beforeEach(() => chat.mockReset());

  it('단일 턴은 정상으로 끝나도 실패해도 같다', async () => {
    chat.mockResolvedValueOnce({
      content: '{"name":"홍길동","order":"A-1"}',
      usage,
      model: 'gpt-4o',
      finishReason: 'stop',
    });
    const done = await visit('single_turn');
    chat.mockRejectedValueOnce(new Error('LLM down'));
    const failed = await visit('single_turn');

    expect([done.port, failed.port]).toEqual(['out', 'error']);
    for (const output of [done, failed]) {
      expect(output.config).toStrictEqual(expected('single_turn'));
    }
  });

  it('멀티턴은 첫 대기 · 다음 대기 · 완료 · 사용자 종료 · 실패가 모두 같다', async () => {
    ask();
    const first = await visit('multi_turn');
    ask();
    const next = (await handler.processMultiTurnMessage(
      '잘 모르겠어요',
      stateOf(first),
    )) as unknown as Json;
    finalize();
    const completed = (await handler.processMultiTurnMessage(
      'A-1 이에요',
      stateOf(next),
    )) as unknown as Json;
    const [ended, failed] = (['user_ended', 'error'] as const).map(
      (reason) =>
        handler.endMultiTurnConversation(
          stateOf(next),
          reason,
        ) as unknown as Json,
    );

    expect([first.status, next.status]).toEqual([
      'waiting_for_input',
      'waiting_for_input',
    ]);
    expect([completed.port, ended.port, failed.port]).toEqual([
      'completed',
      'user_ended',
      'error',
    ]);
    for (const output of [first, next, completed, ended, failed]) {
      expect(output.config).toStrictEqual(expected('multi_turn'));
    }
  });
});
