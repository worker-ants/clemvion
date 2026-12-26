import { Logger, NotFoundException } from '@nestjs/common';
import { getEventListeners } from 'events';
import type { LlmService } from '../../llm/llm.service';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import type { ModelConfigService } from '../../model-config/model-config.service';
import {
  SOP_QUERY_EMBED_TIMEOUT_MS,
  SopQueryEmbedder,
} from './sop-query-embedder';

describe('SopQueryEmbedder', () => {
  const config = {
    id: 'cfg-1',
    kind: 'embedding',
    defaultModel: 'embed-small',
  } as ModelConfig;

  function setup() {
    const configs = { findEntity: jest.fn().mockResolvedValue(config) };
    const llm = { embed: jest.fn().mockResolvedValue([[0.1, 0.2, 0.3]]) };
    const embedder = new SopQueryEmbedder(
      configs as unknown as ModelConfigService,
      llm as unknown as LlmService,
    );
    return { embedder, configs, llm };
  }

  const request = {
    text: '반품하고 싶어요',
    workspaceId: 'ws-1',
    configId: 'cfg-1',
    model: 'embed-small',
  };

  it('embeds the query with the recorded configuration as a query input', async () => {
    const { embedder, configs, llm } = setup();
    expect(await embedder.embed(request)).toEqual({
      ok: true,
      vector: [0.1, 0.2, 0.3],
    });
    expect(configs.findEntity).toHaveBeenCalledWith(
      'cfg-1',
      'ws-1',
      'embedding',
    );
    expect(llm.embed).toHaveBeenCalledWith(
      config,
      ['반품하고 싶어요'],
      'embed-small',
      { timeoutMs: SOP_QUERY_EMBED_TIMEOUT_MS },
      'query',
    );
  });

  it('answers mismatch when the configuration is gone or of another kind', async () => {
    const { embedder, configs, llm } = setup();
    configs.findEntity.mockRejectedValue(new NotFoundException());
    expect(await embedder.embed(request)).toEqual({
      ok: false,
      reason: 'mismatch',
    });
    expect(llm.embed).not.toHaveBeenCalled();
  });

  it('answers mismatch when the configuration now uses another model', async () => {
    const { embedder, configs, llm } = setup();
    configs.findEntity.mockResolvedValue({
      ...config,
      defaultModel: 'embed-large',
    });
    expect(await embedder.embed(request)).toEqual({
      ok: false,
      reason: 'mismatch',
    });
    expect(llm.embed).not.toHaveBeenCalled();
  });

  it('answers failed when the configuration cannot be read', async () => {
    const { embedder, configs } = setup();
    configs.findEntity.mockRejectedValue(new Error('db down'));
    expect(await embedder.embed(request)).toEqual({
      ok: false,
      reason: 'failed',
    });
  });

  it('answers failed when the model call fails', async () => {
    const { embedder, llm } = setup();
    llm.embed.mockRejectedValue(new Error('provider 500'));
    expect(await embedder.embed(request)).toEqual({
      ok: false,
      reason: 'failed',
    });
  });

  it('logs the model failure without the provider message', async () => {
    const { embedder, llm } = setup();
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      llm.embed.mockRejectedValue(
        new Error('401 Unauthorized: invalid key sk-test-LEAKED-0001'),
      );
      await embedder.embed(request);
      const logged = warn.mock.calls.map(([message]) => String(message));
      expect(logged).toEqual([
        'query embedding failed (config cfg-1, model embed-small): Authentication failed. Please check your API key.',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    ['no vector', []],
    ['an empty vector', [[]]],
    ['a non-finite value', [[0.1, Number.NaN]]],
    ['two vectors', [[0.1], [0.2]]],
  ])('answers failed when the model returns %s', async (_label, vectors) => {
    const { embedder, llm } = setup();
    llm.embed.mockResolvedValue(vectors);
    expect(await embedder.embed(request)).toEqual({
      ok: false,
      reason: 'failed',
    });
  });

  it('does not call anything when the signal is already aborted', async () => {
    const { embedder, configs, llm } = setup();
    const controller = new AbortController();
    controller.abort();
    expect(
      await embedder.embed({ ...request, signal: controller.signal }),
    ).toEqual({ ok: false, reason: 'failed' });
    expect(configs.findEntity).not.toHaveBeenCalled();
    expect(llm.embed).not.toHaveBeenCalled();
  });

  // 기다리기를 멈춘 뒤에도 429 재시도가 뒤에서 이어지면 쓰지 않을 요청이 나간다.
  it('hands the signal to the model call so that it stops retrying', async () => {
    const { embedder, llm } = setup();
    const { signal } = new AbortController();
    await embedder.embed({ ...request, signal });
    expect(llm.embed).toHaveBeenCalledWith(
      config,
      ['반품하고 싶어요'],
      'embed-small',
      { timeoutMs: SOP_QUERY_EMBED_TIMEOUT_MS, retrySignal: signal },
      'query',
    );
  });

  it('stops waiting for the model when the signal aborts', async () => {
    const { embedder, llm } = setup();
    const controller = new AbortController();
    let rejectCall: (err: Error) => void = () => undefined;
    llm.embed.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectCall = reject;
          controller.abort(new DOMException('deadline', 'TimeoutError'));
        }),
    );
    expect(
      await embedder.embed({ ...request, signal: controller.signal }),
    ).toEqual({ ok: false, reason: 'failed' });
    // 버려진 호출이 나중에 실패해도 처리되지 않은 거절로 남지 않는다.
    rejectCall(new Error('late failure'));
    await Promise.resolve();
  });

  describe('while the model call is pending', () => {
    const nextTick = () => new Promise((resolve) => setImmediate(resolve));

    /** 모델 호출이 답을 기다리는 상태까지 나아간 `embed`. `answer` · `fail` 로 모델 호출을 끝낸다. */
    async function pendingEmbed() {
      const { embedder, llm } = setup();
      const controller = new AbortController();
      let answer: (vectors: number[][]) => void = () => undefined;
      let fail: (err: Error) => void = () => undefined;
      llm.embed.mockReturnValue(
        new Promise<number[][]>((resolve, reject) => {
          answer = resolve;
          fail = reject;
        }),
      );
      const result = embedder.embed({ ...request, signal: controller.signal });
      await nextTick();
      expect(llm.embed).toHaveBeenCalledTimes(1);
      const abortListeners = () =>
        getEventListeners(controller.signal, 'abort').length;
      return { result, controller, answer, fail, abortListeners };
    }

    it('answers failed as soon as the signal aborts later', async () => {
      const { result, controller, abortListeners } = await pendingEmbed();
      expect(abortListeners()).toBe(1);
      controller.abort(new DOMException('deadline', 'TimeoutError'));
      // 모델은 끝내 답하지 않는다. 중단을 듣지 못하면 다음 이벤트 루프까지도 결과가 없다.
      const stillWaiting = nextTick().then(() => 'still waiting');
      expect(await Promise.race([result, stillWaiting])).toEqual({
        ok: false,
        reason: 'failed',
      });
    });

    // 신호는 호출 하나보다 오래 살 수 있다. 떼지 않으면 검색할 때마다 리스너가 쌓인다.
    it('leaves no abort listener after the model answers', async () => {
      const { result, answer, abortListeners } = await pendingEmbed();
      answer([[0.1, 0.2, 0.3]]);
      expect(await result).toEqual({ ok: true, vector: [0.1, 0.2, 0.3] });
      expect(abortListeners()).toBe(0);
    });

    it('leaves no abort listener after the model fails', async () => {
      const { result, fail, abortListeners } = await pendingEmbed();
      fail(new Error('provider down'));
      expect(await result).toEqual({ ok: false, reason: 'failed' });
      expect(abortListeners()).toBe(0);
    });
  });
});
