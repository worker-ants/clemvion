import { executionsApi, type ExecutionData } from "../api/executions";
import { isRetryingLastTurn } from "../executions/last-turn-retry";
import {
  selectAwaitingLastTurnRetry,
  useExecutionStore,
} from "../stores/execution-store";
import { asRecord } from "./execution-event-payload";

interface LastTurnRetryProbeOptions {
  executionId: string;
  /** 만든 effect 가 해제됐는지. 해제된 뒤 온 응답은 버린다. */
  isDisposed: () => boolean;
}

interface LastTurnRetryProbe {
  onNodeStarted: (data: unknown) => void;
  onExecutionEnded: (data: unknown) => void;
}

/**
 * 실패로 끝난 화면이 다른 화면에서 시작한 마지막 턴 재시도를 알아채게 한다(CLE-EXEC-RUN-START 「실행 중지」).
 *
 * 재시도 턴이 시작돼도 실행은 `failed` 그대로라 실행 이벤트가 오지 않고 새 행의
 * `execution.node.started` 만 온다. 그 이벤트는 실행이 실패로 끝난 뒤 늦게 도착한 것일 수도 있어서
 * 이벤트만으로는 가리지 못한다. 그래서 `GET /executions/:id` 로 물어 서버의 판정을 따른다. 재시도 중이면
 * 재시도 대기로, 그사이 재시도 턴이 끝나 실행이 이어졌으면 실행 중으로 바꾼다.
 *
 * - 응답을 통째로 store 에 넣지 않는다. 실시간으로 받는 중이라 요청 뒤 이벤트가 채운 값을 옛 응답이 덮는다.
 * - 요청을 보낸 뒤 실행 종료 이벤트가 왔으면 그 응답을 버린다. 끝나기 전의 상태일 수 있다.
 * - 요청은 한 번에 하나만 보낸다. 기다리는 동안 이벤트가 더 왔는데 화면이 그대로면 한 번 더 묻는다.
 */
export function createLastTurnRetryProbe({
  executionId,
  isDisposed,
}: LastTurnRetryProbeOptions): LastTurnRetryProbe {
  let inFlight = false;
  let startedWhileInFlight = false;
  let endedCount = 0;

  const isThisExecution = (data: unknown) =>
    asRecord(data)?.executionId === executionId;

  const showsFailed = () => {
    const state = useExecutionStore.getState();
    return state.status === "failed" && !selectAwaitingLastTurnRetry(state);
  };

  const ask = async (): Promise<void> => {
    inFlight = true;
    startedWhileInFlight = false;
    const endedCountAtSend = endedCount;
    let execution: ExecutionData | undefined;
    try {
      execution = await executionsApi.getById(executionId);
    } catch (err) {
      console.warn(
        "[lastTurnRetryProbe] failed to check whether the last turn is being retried",
        err,
      );
    }
    inFlight = false;
    if (isDisposed() || !showsFailed()) return;
    if (execution && endedCount === endedCountAtSend) {
      const store = useExecutionStore.getState();
      if (isRetryingLastTurn(execution)) {
        store.enterLastTurnRetry();
        return;
      }
      if (execution.status === "running") {
        store.resumeFromLastTurnRetry();
        return;
      }
    }
    if (startedWhileInFlight) void ask();
  };

  return {
    onNodeStarted: (data) => {
      if (isDisposed() || !isThisExecution(data) || !showsFailed()) return;
      if (inFlight) {
        startedWhileInFlight = true;
        return;
      }
      void ask();
    },
    onExecutionEnded: (data) => {
      if (!isThisExecution(data)) return;
      endedCount += 1;
      startedWhileInFlight = false;
    },
  };
}
