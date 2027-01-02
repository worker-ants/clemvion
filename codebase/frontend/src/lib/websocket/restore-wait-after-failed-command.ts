import { executionsApi } from "../api/executions";
import { useExecutionStore } from "../stores/execution-store";
import { applyExecutionSnapshot } from "./apply-execution-snapshot";
import {
  decidePollResponse,
  describePollFailure,
} from "./execution-polling-policy";

type ExecutionStoreState = ReturnType<typeof useExecutionStore.getState>;

/** 명령을 보내며 입력 대기를 내린 뒤로 실행이 더 나아간 소식이 없는지. */
function isWaitReleased(
  state: ExecutionStoreState,
  executionId: string,
): boolean {
  return (
    state.executionId === executionId &&
    state.status === "running" &&
    state.waitingNodeId === null
  );
}

/**
 * 에디터에서 보낸 명령이 실패했을 때 먼저 내린 입력 대기를 되살린다(CLE-T-FQS5KV). 버튼 클릭과 대화 종료는 보내면서
 * 대기를 내리는데, 실패하면 서버의 실행은 그대로 입력 대기다. 실시간 연결이 이어진 에디터는 폴링하지 않으므로 여기서
 * 실행을 한 번 조회해 반영한다. 서버가 이미 실행을 이어 갔으면 그 상태가 반영된다.
 *
 * 조회하는 사이 다른 입력 대기가 왔거나 실행이 나아갔으면 응답을 버린다. 조회가 실패하면 대기를 되살리지 못한다.
 * 명령이 실패했다는 알림은 명령 훅이 이미 띄웠으므로 콘솔에만 남긴다.
 */
export async function restoreWaitAfterFailedCommand(
  executionId: string,
): Promise<void> {
  const sent = useExecutionStore.getState();
  if (!isWaitReleased(sent, executionId)) return;
  try {
    const execution = await executionsApi.getById(executionId);
    const current = useExecutionStore.getState();
    if (
      !isWaitReleased(current, executionId) ||
      // 그사이 새 대기가 왔다가 사용자가 그 대기에도 답했다. 응답의 대기는 이미 답한 것일 수 있다.
      current.promptRender.epoch !== sent.promptRender.epoch ||
      decidePollResponse(sent, current, executionId) !== "apply"
    ) {
      return;
    }
    applyExecutionSnapshot(execution);
  } catch (err) {
    const { status, message } = describePollFailure(err);
    console.warn(
      "[restoreWaitAfterFailedCommand] could not reload the execution",
      { status, message },
    );
  }
}
