import { NotFoundException } from '@nestjs/common';
import type { LlmService } from '../../llm/llm.service';
import type { ModelConfigService } from '../../model-config/model-config.service';
import { SOP_QUERY_EMBED_TIMEOUT_MS } from '../tool/sop-query-embedder';
import { SopEmbeddingAdapter } from './sop-embedding.adapter';

// 근거: [요청 건과 절차 진행 「절차 후보」](CLE-SOP-TURN-CASE) — 승인 버전에 기록한 임베딩 설정 · 모델로만 임베딩한다.
describe('SopEmbeddingAdapter', () => {
  const config = { id: 'cfg-1', defaultModel: 'embed-v1' };
  const request = {
    text: '주문 취소',
    workspaceId: 'ws-1',
    configId: 'cfg-1',
    model: 'embed-v1',
  };

  function setup() {
    const modelConfigs = { findEntity: jest.fn().mockResolvedValue(config) };
    const llm = { embed: jest.fn().mockResolvedValue([[0.1, 0.2]]) };
    const adapter = new SopEmbeddingAdapter(
      modelConfigs as unknown as ModelConfigService,
      llm as unknown as LlmService,
    );
    const warn = jest
      .spyOn(
        (adapter as unknown as { logger: { warn: () => void } }).logger,
        'warn',
      )
      .mockImplementation(() => undefined);
    return { adapter, modelConfigs, llm, warn };
  }

  it('기록한 설정 · 모델로 질의 임베딩을 부르고 벡터를 돌려준다', async () => {
    const { adapter, modelConfigs, llm } = setup();
    await expect(adapter.embed(request)).resolves.toEqual({
      ok: true,
      vector: [0.1, 0.2],
    });
    expect(modelConfigs.findEntity).toHaveBeenCalledWith(
      'cfg-1',
      'ws-1',
      'embedding',
    );
    expect(llm.embed).toHaveBeenCalledWith(
      config,
      ['주문 취소'],
      'embed-v1',
      { timeoutMs: SOP_QUERY_EMBED_TIMEOUT_MS },
      'query',
    );
  });

  it('설정이 없거나 임베딩 설정이 아니면 mismatch 다', async () => {
    const { adapter, modelConfigs, llm } = setup();
    modelConfigs.findEntity.mockRejectedValue(new NotFoundException());
    await expect(adapter.embed(request)).resolves.toEqual({
      ok: false,
      reason: 'mismatch',
    });
    expect(llm.embed).not.toHaveBeenCalled();
  });

  it('설정의 모델이 기록한 모델과 다르면 mismatch 다', async () => {
    const { adapter, modelConfigs, llm } = setup();
    modelConfigs.findEntity.mockResolvedValue({
      ...config,
      defaultModel: 'embed-v2',
    });
    await expect(adapter.embed(request)).resolves.toEqual({
      ok: false,
      reason: 'mismatch',
    });
    expect(llm.embed).not.toHaveBeenCalled();
  });

  it.each([
    ['조회가 다른 이유로 실패', 'lookup'],
    ['호출 실패', 'call'],
    ['빈 벡터', 'empty'],
    ['유한하지 않은 값', 'nan'],
  ])('%s 면 failed 다', async (_name, mode) => {
    const { adapter, modelConfigs, llm } = setup();
    if (mode === 'lookup')
      modelConfigs.findEntity.mockRejectedValue(new Error('db'));
    if (mode === 'call') llm.embed.mockRejectedValue(new Error('timeout'));
    if (mode === 'empty') llm.embed.mockResolvedValue([[]]);
    if (mode === 'nan') llm.embed.mockResolvedValue([[0.1, Number.NaN]]);
    await expect(adapter.embed(request)).resolves.toEqual({
      ok: false,
      reason: 'failed',
    });
  });

  it('이미 중단된 턴이면 부르지 않고 failed 다', async () => {
    const { adapter, modelConfigs } = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(
      adapter.embed({ ...request, signal: controller.signal }),
    ).resolves.toEqual({ ok: false, reason: 'failed' });
    expect(modelConfigs.findEntity).not.toHaveBeenCalled();
  });

  it('설정을 읽는 동안 중단되면 모델을 부르지 않고 failed 다', async () => {
    const { adapter, modelConfigs, llm } = setup();
    const controller = new AbortController();
    modelConfigs.findEntity.mockImplementation(() => {
      controller.abort();
      return Promise.resolve(config);
    });
    await expect(
      adapter.embed({ ...request, signal: controller.signal }),
    ).resolves.toEqual({ ok: false, reason: 'failed' });
    expect(llm.embed).not.toHaveBeenCalled();
  });

  it('부른 뒤에 중단되면 모델을 기다리지 않고 failed 다', async () => {
    const { adapter, llm } = setup();
    const controller = new AbortController();
    llm.embed.mockReturnValue(new Promise(() => undefined));
    const result = adapter.embed({ ...request, signal: controller.signal });
    const nextTick = () => new Promise((resolve) => setImmediate(resolve));
    await nextTick();
    controller.abort(new DOMException('deadline', 'TimeoutError'));
    const stillWaiting = nextTick().then(() => 'still waiting');
    expect(await Promise.race([result, stillWaiting])).toEqual({
      ok: false,
      reason: 'failed',
    });
  });

  // 기다리기를 멈춘 뒤에도 429 재시도가 뒤에서 이어지면 쓰지 않을 요청이 나간다.
  it('재시도를 멈추도록 신호를 모델 호출에 넘긴다', async () => {
    const { adapter, llm } = setup();
    const { signal } = new AbortController();
    await adapter.embed({ ...request, signal });
    expect(llm.embed).toHaveBeenCalledWith(
      config,
      ['주문 취소'],
      'embed-v1',
      { timeoutMs: SOP_QUERY_EMBED_TIMEOUT_MS, retrySignal: signal },
      'query',
    );
  });

  it('제공자의 오류 문장을 그대로 로그에 남기지 않는다', async () => {
    const { adapter, llm, warn } = setup();
    llm.embed.mockRejectedValue(
      new Error('401 Incorrect API key provided: sk-secret-1234567890abcdef'),
    );
    await adapter.embed(request);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('sk-secret');
  });
});
