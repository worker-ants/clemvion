import { Logger } from '@nestjs/common';
import { AgentMemoryExtractionProcessor } from './agent-memory-extraction.processor';
import type {
  AgentMemoryExtractionJob,
  ExtractionTurnSnapshot,
} from './agent-memory-extraction.queue';
import { UnrecoverableError, type Job } from 'bullmq';

function makeJob(
  data: Partial<AgentMemoryExtractionJob>,
): Job<AgentMemoryExtractionJob> {
  const turns: ExtractionTurnSnapshot[] = data.turns ?? [
    { source: 'ai_user', text: '내 이름은 지수야', nodeLabel: 'Agent' },
    { source: 'ai_assistant', text: '안녕하세요', nodeLabel: 'Agent' },
  ];
  return {
    data: {
      workspaceId: data.workspaceId ?? 'ws-1',
      scopeKey: data.scopeKey ?? 'cust-7',
      llmConfigId: 'llmConfigId' in data ? data.llmConfigId : 'cfg-1',
      model: data.model ?? 'gpt-4o',
      // 추출 전용 config — 미지정이면 생략 (processor 가 노드 llmConfigId → model → 기본 폴백).
      ...('extractionModelConfigId' in data
        ? { extractionModelConfigId: data.extractionModelConfigId }
        : {}),
      ...('embeddingModelConfigId' in data
        ? { embeddingModelConfigId: data.embeddingModelConfigId }
        : {}),
      turns,
    },
  } as Job<AgentMemoryExtractionJob>;
}

describe('AgentMemoryExtractionProcessor (spec §3, AGM-04)', () => {
  let llmService: { resolveConfig: jest.Mock; chat: jest.Mock };
  let agentMemoryService: { saveMemories: jest.Mock };
  let queue: Record<
    'clean' | 'obliterate' | 'drain' | 'remove' | 'pause',
    jest.Mock
  >;
  let processor: AgentMemoryExtractionProcessor;

  beforeEach(() => {
    llmService = {
      // config.id 별 defaultModel — 전용 extraction config 의 defaultModel 로 호출되는지 검증.
      resolveConfig: jest.fn().mockImplementation((id?: string) => {
        const byId: Record<
          string,
          { id: string; provider: string; defaultModel: string }
        > = {
          'extract-cfg': {
            id: 'extract-cfg',
            provider: 'openai',
            defaultModel: 'cheap-extract',
          },
        };
        return Promise.resolve(
          (id && byId[id]) ?? {
            id: 'cfg-1',
            provider: 'openai',
            defaultModel: 'gpt-4o',
          },
        );
      }),
      chat: jest.fn().mockResolvedValue({
        content: '["사용자 이름은 지수다", "사용자는 간결한 답변을 선호한다"]',
        model: 'gpt-4o',
      }),
    };
    agentMemoryService = {
      saveMemories: jest.fn().mockResolvedValue(undefined),
    };
    queue = {
      clean: jest.fn().mockResolvedValue([]),
      obliterate: jest.fn(),
      drain: jest.fn(),
      remove: jest.fn(),
      pause: jest.fn(),
    };
    processor = new AgentMemoryExtractionProcessor(
      llmService as never,
      agentMemoryService as never,
      queue as never,
    );
  });

  describe('끝내 실패한 작업', () => {
    let warn: jest.SpyInstance;
    /** BullMQ 는 더 시도하지 않을 작업에만 `finishedOn` 을 채운다. */
    const failedJob = (
      attemptsMade: number,
      attempts?: number,
      finishedOn?: number,
    ) =>
      ({
        ...makeJob({}),
        attemptsMade,
        opts: { attempts },
        finishedOn,
      }) as Job<AgentMemoryExtractionJob>;

    beforeEach(() => {
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    });
    afterEach(() => warn.mockRestore());

    it('마지막 시도에서 실패하면 범위와 사유를 남기고 대화 본문은 남기지 않는다', () => {
      processor.onFailed(failedJob(3, 3, 1), new Error('모델 호출 실패'));

      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0][0]);
      expect(line).toContain('ws-1');
      expect(line).toContain('cust-7');
      expect(line).toContain('모델 호출 실패');
      expect(line).not.toContain('지수');
    });

    it('다시 시도할 작업은 남기지 않는다', () => {
      processor.onFailed(failedJob(1, 3), new Error('모델 호출 실패'));
      processor.onFailed(failedJob(2, 3), new Error('모델 호출 실패'));
      expect(warn).not.toHaveBeenCalled();
    });

    it('시도 횟수를 정하지 않은 작업은 첫 실패를 남긴다', () => {
      processor.onFailed(
        failedJob(1, undefined, 1),
        new Error('모델 호출 실패'),
      );
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('시도 횟수가 남아도 큐가 포기한 작업은 남긴다', () => {
      processor.onFailed(
        failedJob(1, 3, 1),
        new UnrecoverableError('job stalled more than allowable limit'),
      );
      expect(String(warn.mock.calls[0][0])).toContain('job stalled');
    });

    it('사유에 든 비밀값을 가린다', () => {
      processor.onFailed(
        failedJob(3, 3, 1),
        new Error('401 Authorization: Bearer sk-test-1234567890'),
      );
      const line = String(warn.mock.calls[0][0]);
      expect(line).toContain('401');
      expect(line).not.toContain('sk-test-1234567890');
    });

    it('작업 정보가 없어도 사유를 남긴다', () => {
      processor.onFailed(undefined, new Error('잠금을 잃음'));
      expect(String(warn.mock.calls[0][0])).toContain('잠금을 잃음');
    });
  });

  describe('워커가 뜰 때 실패한 작업 지우기', () => {
    let log: jest.SpyInstance;
    let warn: jest.SpyInstance;
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    beforeEach(() => {
      log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    });
    afterEach(() => {
      log.mockRestore();
      warn.mockRestore();
    });

    it('failed 작업만 한 번 지우고 건수만 남긴다', async () => {
      queue.clean.mockResolvedValue([
        'agent-memory:ws-1:cust-7',
        'agent-memory:ws-1:cust-8',
      ]);
      processor.onApplicationBootstrap();
      await settle();

      expect(queue.clean.mock.calls).toEqual([[0, 0, 'failed']]);
      expect(queue.obliterate).not.toHaveBeenCalled();
      expect(queue.drain).not.toHaveBeenCalled();
      expect(queue.remove).not.toHaveBeenCalled();
      expect(queue.pause).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledTimes(1);
      const line = String(log.mock.calls[0][0]);
      expect(line).toContain('2건');
      expect(line).not.toContain('cust-');
      expect(line).not.toContain('ws-1');
    });

    it('지울 작업이 없어도 부팅이 이어진다', async () => {
      processor.onApplicationBootstrap();
      await settle();
      expect(String(log.mock.calls[0][0])).toContain('0건');
      expect(warn).not.toHaveBeenCalled();
    });

    it('Redis 오류가 나도 던지지 않고 경고만 남긴다', async () => {
      queue.clean.mockRejectedValue(new Error('연결 실패'));
      expect(() => processor.onApplicationBootstrap()).not.toThrow();
      await settle();
      expect(log).not.toHaveBeenCalled();
      expect(String(warn.mock.calls[0][0])).toContain('연결 실패');
    });

    it('Redis 가 답하지 않아도 부팅을 막지 않는다', () => {
      queue.clean.mockReturnValue(new Promise(() => undefined));
      expect(processor.onApplicationBootstrap()).toBeUndefined();
    });
  });

  it.each(['length', 'content_filter', 'other'])(
    '끝까지 나오지 않은 답(%s)은 저장하지 않고 던져 큐가 다시 시도하게 한다',
    async (finishReason) => {
      llmService.chat.mockResolvedValue({
        content: '["사용자 이름은 지수다"]',
        model: 'gpt-4o',
        finishReason,
      });
      await expect(processor.process(makeJob({}))).rejects.toThrow(
        finishReason,
      );
      expect(agentMemoryService.saveMemories).not.toHaveBeenCalled();
    },
  );

  it('transcript 로 추출 LLM 콜 후 saveMemories 로 content 단위 저장', async () => {
    await processor.process(makeJob({ embeddingModelConfigId: 'emb-cfg-1' }));

    // 추출 LLM 콜 — 노드 llmConfigId 재사용.
    expect(llmService.resolveConfig).toHaveBeenCalledWith('cfg-1', 'ws-1');
    expect(llmService.chat).toHaveBeenCalledTimes(1);
    const chatParams = llmService.chat.mock.calls[0][1];
    expect(chatParams.model).toBe('gpt-4o');
    expect(chatParams.messages[0].role).toBe('system');
    expect(chatParams.messages[1].role).toBe('user');
    expect(chatParams.messages[1].content).toContain(
      '사용자: 내 이름은 지수야',
    );

    // saveMemories — scopeKey / items / embedCfgSource 검증 (옵션 객체, I3).
    expect(agentMemoryService.saveMemories).toHaveBeenCalledTimes(1);
    const {
      workspaceId: wsId,
      scopeKey,
      items,
      embedCfgSource: embedCfg,
    } = agentMemoryService.saveMemories.mock.calls[0][0];
    expect(wsId).toBe('ws-1');
    expect(scopeKey).toBe('cust-7');
    // 구 shape(문자열 배열) → kind=fact fallback.
    expect(items).toEqual([
      {
        content: '사용자 이름은 지수다',
        metadata: { kind: 'fact', source: 'turn_boundary_extraction' },
      },
      {
        content: '사용자는 간결한 답변을 선호한다',
        metadata: { kind: 'fact', source: 'turn_boundary_extraction' },
      },
    ]);
    expect(embedCfg).toMatchObject({ embeddingModelConfigId: 'emb-cfg-1' });
  });

  it('AGM-11: 분류된 {content, kind} 응답을 metadata.kind 로 저장', async () => {
    llmService.chat.mockResolvedValue({
      content:
        '[{"content": "이름은 지수다", "kind": "entity"}, {"content": "간결함을 선호", "kind": "preference"}]',
      model: 'gpt-4o',
    });
    await processor.process(makeJob({}));
    const { items } = agentMemoryService.saveMemories.mock.calls[0][0];
    expect(items).toEqual([
      {
        content: '이름은 지수다',
        metadata: { kind: 'entity', source: 'turn_boundary_extraction' },
      },
      {
        content: '간결함을 선호',
        metadata: { kind: 'preference', source: 'turn_boundary_extraction' },
      },
    ]);
  });

  it('AGM-10: job.ttlDays 를 saveMemories ttlDays 옵션으로 전달', async () => {
    const job = makeJob({});
    job.data.ttlDays = 14;
    await processor.process(job);
    expect(agentMemoryService.saveMemories.mock.calls[0][0].ttlDays).toBe(14);
  });

  it('W4: 비정상 ttlDays(0/음수/NaN/비숫자)는 undefined 로 정규화해 전달', async () => {
    const bads: unknown[] = [0, -5, NaN, Infinity, '30'];
    for (const bad of bads) {
      agentMemoryService.saveMemories.mockClear();
      const job = makeJob({});
      job.data.ttlDays = bad as number;
      await processor.process(job);
      expect(
        agentMemoryService.saveMemories.mock.calls[0][0].ttlDays,
      ).toBeUndefined();
    }
  });

  it('W4: 양의 유한수 ttlDays 는 그대로 전달', async () => {
    const job = makeJob({});
    job.data.ttlDays = 14;
    await processor.process(job);
    expect(agentMemoryService.saveMemories.mock.calls[0][0].ttlDays).toBe(14);
  });

  it('추출 결과 빈 배열이면 saveMemories 호출 안 함 (no-op)', async () => {
    llmService.chat.mockResolvedValue({ content: '[]', model: 'gpt-4o' });
    await processor.process(makeJob({}));
    expect(agentMemoryService.saveMemories).not.toHaveBeenCalled();
  });

  it('파싱 불가 응답이면 no-op (graceful)', async () => {
    llmService.chat.mockResolvedValue({ content: 'not json', model: 'gpt-4o' });
    await processor.process(makeJob({}));
    expect(agentMemoryService.saveMemories).not.toHaveBeenCalled();
  });

  it('turns 가 비었으면 LLM 콜 없이 no-op', async () => {
    await processor.process(makeJob({ turns: [] }));
    expect(llmService.chat).not.toHaveBeenCalled();
    expect(agentMemoryService.saveMemories).not.toHaveBeenCalled();
  });

  it('transcript 가 빈(추출 불가 turn 만) 경우 LLM 콜 없이 no-op', async () => {
    await processor.process(
      makeJob({
        turns: [{ source: 'system', text: 'sys', nodeLabel: 'Agent' }],
      }),
    );
    expect(llmService.chat).not.toHaveBeenCalled();
    expect(agentMemoryService.saveMemories).not.toHaveBeenCalled();
  });

  it('workspaceId / scopeKey 결손이면 no-op', async () => {
    await processor.process(makeJob({ workspaceId: '' }));
    await processor.process(makeJob({ scopeKey: '' }));
    expect(llmService.chat).not.toHaveBeenCalled();
  });

  it('llmConfigId 미지정이면 워크스페이스 기본 config (resolveConfig undefined)', async () => {
    await processor.process(makeJob({ llmConfigId: null }));
    expect(llmService.resolveConfig).toHaveBeenCalledWith(undefined, 'ws-1');
  });
  describe('추출 모델 폴백 체인 (extractionModelConfigId → llmConfigId → model → 기본, A3)', () => {
    it('extractionModelConfigId set 시 추출 LLM 콜이 그 config 의 defaultModel 을 쓴다', async () => {
      // 전용 추출 config 'extract-cfg' → resolveConfig 가 defaultModel='cheap-extract'.
      await processor.process(
        makeJob({ extractionModelConfigId: 'extract-cfg' }),
      );
      expect(llmService.resolveConfig).toHaveBeenCalledWith(
        'extract-cfg',
        'ws-1',
      );
      expect(llmService.chat.mock.calls[0][1].model).toBe('cheap-extract');
    });

    it('extractionModelConfigId 미설정·node llmConfigId 있으면 그 config 로 폴백', async () => {
      // makeJob 기본 llmConfigId='cfg-1'(defaultModel='gpt-4o'), extractionModelConfigId 없음.
      await processor.process(makeJob({}));
      expect(llmService.resolveConfig).toHaveBeenCalledWith('cfg-1', 'ws-1');
      expect(llmService.chat.mock.calls[0][1].model).toBe('gpt-4o');
    });

    it('extractionModelConfigId·model 모두 미설정이면 llmConfig.defaultModel 로 폴백', async () => {
      const job = makeJob({});
      (job.data as { model?: string | null }).model = null;
      // resolveConfig 가 defaultModel='ws-default' 를 돌려주게.
      llmService.resolveConfig.mockResolvedValue({
        id: 'cfg-1',
        provider: 'openai',
        defaultModel: 'ws-default',
      });
      await processor.process(job);
      expect(llmService.chat.mock.calls[0][1].model).toBe('ws-default');
    });
  });
});
