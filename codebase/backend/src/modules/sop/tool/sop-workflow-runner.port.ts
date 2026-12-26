/**
 * 워크플로우 바인딩이 자식 실행을 만들고 끝날 때까지 기다리는 포트. 정본은 NERV `CLE-SOP-TOOL-SERVICE-WF` 와 `CLE-EXEC-AWAIT` 다.
 *
 * 구현은 SOP 에이전트 노드가 받는 워크플로우 실행 함수로 만든다(`nodes/ai/sop-agent/sop-workflow-runner.ts`). 도구 모듈에
 * 엔진을 주입하면 `ExecutionEngineModule` → `SopNodeModule` → `SopToolModule` 로 순환이 닫힌다. 그래서 턴마다 호출 인자로
 * 넘겨받는다.
 */

export interface SopWorkflowRun {
  workspaceId: string;
  workflowId: string;
  /** 자식 실행의 입력. 수동 트리거가 받는 모양이다. */
  input: Record<string, unknown>;
  /** 부른 실행. 자식의 부모다. */
  parentExecutionId: string;
  /** 부른 노드 실행. */
  callerNodeExecutionId: string;
  /** 자식의 재귀 깊이. */
  recursionDepth: number;
  signal: AbortSignal;
}

export type SopWorkflowRunResult =
  | {
      /** 자식을 만들지 않았다. `not_found` 는 지워졌거나 다른 워크스페이스에 있는 워크플로우다. 둘을 가르지 않는다. */
      kind: 'not_started';
      reason: 'not_found' | 'too_deep' | 'unavailable';
    }
  | {
      kind: 'ended';
      executionId: string;
      /** 자식이 성공으로 끝났는가. 거짓이면 `output` 에는 뜻이 없다. */
      completed: boolean;
      /** 최종 출력. */
      output: unknown;
      /** 자식 실행의 에러 코드. 자식의 끝을 확인하지 못했으면 부른 쪽이 끊은 까닭의 코드다. */
      errorCode?: string;
      /** 부른 쪽이 그만 기다려 끊은 자식인가. 사용자 취소에는 에러 코드가 없어 이 값으로 가른다. */
      callerStopped: boolean;
    };

export interface SopWorkflowRunner {
  /** 자식을 만들고 끝날 때까지 기다린다. 신호가 끊기면 자식을 끊고 그 결과를 돌려준다. 예외를 던지지 않는다. */
  run(request: SopWorkflowRun): Promise<SopWorkflowRunResult>;
}
