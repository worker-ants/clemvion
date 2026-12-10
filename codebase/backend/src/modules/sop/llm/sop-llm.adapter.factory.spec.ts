import { Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { LlmModule } from '../../llm/llm.module';
import { LlmService } from '../../llm/llm.service';
import { SopLlmModule } from './sop-llm.module';
import { SopLlmAdapter } from './sop-llm.adapter';
import { SopLlmAdapterFactory } from './sop-llm.adapter.factory';
import { chatResult, FakeLlmService } from './__tests__/fake-llm-service';

describe('SopLlmAdapterFactory', () => {
  it('주입받은 LlmService 로 노드 설정마다 어댑터를 만든다', async () => {
    const llm = new FakeLlmService();
    llm.addConfig('judge-cfg');
    llm.replies = [chatResult('{"primary":"NONE"}')];
    const factory = new SopLlmAdapterFactory(llm as unknown as LlmService);

    const adapter = factory.create({
      judgment: { llmConfigId: 'judge-cfg' },
      timeoutMs: 1000,
    });

    expect(adapter).toBeInstanceOf(SopLlmAdapter);
    const response = await adapter.classify(
      {
        purpose: 'list_pick',
        utterance: '첫 번째요',
        history: [],
        candidates: [{ id: 'a', label: 'A' }],
        multi: false,
      },
      {
        workspaceId: 'ws-1',
        workflowId: 'wf-1',
        executionId: 'ex-1',
        nodeId: 'node-1',
        nodeExecutionId: 'nx-1',
        turnIndex: 1,
      },
    );
    expect(response.result.primary).toBeNull();
    expect(response.meta.promptVersion).toBe('sop.classify.list_pick.single@1');
    expect(llm.calls).toHaveLength(1);
  });

  it('SopLlmModule 이 LlmService 를 주입해 팩토리를 내보낸다', async () => {
    const llm = new FakeLlmService();
    @Module({
      providers: [{ provide: LlmService, useValue: llm }],
      exports: [LlmService],
    })
    class FakeLlmModule {}
    const moduleRef = await Test.createTestingModule({
      imports: [SopLlmModule],
    })
      .overrideModule(LlmModule)
      .useModule(FakeLlmModule)
      .compile();

    try {
      llm.addConfig('judge-cfg');
      llm.replies = [chatResult('{"primary":"NONE"}')];
      const adapter = moduleRef
        .get(SopLlmAdapterFactory)
        .create({ judgment: { llmConfigId: 'judge-cfg' } });
      expect(adapter).toBeInstanceOf(SopLlmAdapter);

      await adapter.classify(
        {
          purpose: 'list_pick',
          utterance: '첫 번째요',
          history: [],
          candidates: [{ id: 'a', label: 'A' }],
          multi: false,
        },
        {
          workspaceId: 'ws-1',
          workflowId: 'wf-1',
          executionId: 'ex-1',
          nodeId: 'node-1',
          nodeExecutionId: 'nx-1',
          turnIndex: 1,
        },
      );
      expect(llm.calls).toHaveLength(1);
    } finally {
      await moduleRef.close();
    }
  });
});
