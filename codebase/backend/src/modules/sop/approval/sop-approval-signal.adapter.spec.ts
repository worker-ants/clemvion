import type { ExecutionEngineService } from '../../execution-engine/execution-engine.service';
import { SopApprovalSignalAdapter } from './sop-approval-signal.adapter';

describe('SopApprovalSignalAdapter', () => {
  const signal = {
    approvalRequestId: 'apr-1',
    executionId: 'exec-1',
    nodeExecutionId: 'ne-1',
  };

  // 큐에 넣지 못한 신호는 정리 작업이 다시 보낸다. 넣은 것으로 답하면 안 된다.
  it.each([true, false])(
    '재개 큐에 넣었는지를 그대로 답한다: %p',
    async (queued) => {
      const publishSopApprovalSignal = jest.fn().mockResolvedValue({ queued });
      const adapter = new SopApprovalSignalAdapter({
        publishSopApprovalSignal,
      } as unknown as ExecutionEngineService);

      await expect(adapter.send(signal)).resolves.toBe(queued);
      expect(publishSopApprovalSignal).toHaveBeenCalledWith(signal);
    },
  );
});
