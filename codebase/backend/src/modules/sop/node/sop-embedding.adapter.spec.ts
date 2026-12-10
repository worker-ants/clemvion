import { NotFoundException } from '@nestjs/common';
import type { LlmService } from '../../llm/llm.service';
import type { ModelConfigService } from '../../model-config/model-config.service';
import {
  SOP_QUERY_EMBED_TIMEOUT_MS,
  SopEmbeddingAdapter,
} from './sop-embedding.adapter';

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
    jest
      .spyOn(
        (adapter as unknown as { logger: { warn: () => void } }).logger,
        'warn',
      )
      .mockImplementation(() => undefined);
    return { adapter, modelConfigs, llm };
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
});
