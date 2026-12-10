import { Logger, NotFoundException } from '@nestjs/common';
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
        'query embedding failed: Authentication failed. Please check your API key.',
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
});
