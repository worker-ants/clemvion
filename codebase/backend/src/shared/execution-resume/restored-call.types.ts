/**
 * 실행을 이어 갈 때 DB 의 노드 실행 행에서 되살린 값이다. 대기 뒤 재개, 크래시 재구동, 마지막 턴 재시도가 쓴다.
 *
 * 어디까지 실행했는지는 노드 ID 만으로 알 수 없다. 같은 서브 워크플로우를 두 번 부르면 두 호출의 노드 ID 가 같고, 순환이
 * 있으면 한 노드가 여러 번 실행된다. 그래서 호출마다 끝난 노드를 시작한 순서로 둔다
 * ([「끝난 노드를 호출별로 나눈다」](CLE-EXEC-RECOVERY-RESTORE#끝난-노드를-호출별로-나눈다)).
 */

/**
 * 끝난 노드의 출력에서 다음 노드를 정할 때 읽는 값. 출력 전체는 출력 캐시에만 둔다. 순환을 돈 실행은 바퀴마다 단계가
 * 하나씩 있어서 단계마다 출력을 들고 있으면 메모리가 바퀴 수만큼 늘어난다.
 */
export interface RestoredRouting {
  /** 고른 포트. 고르지 않았으면 없다. */
  _selectedPort?: unknown;
  /** Parallel 이 실행한 병렬 분기 수. 다른 노드에도 값이 있을 수 있지만 쓰지 않는다. */
  branchCount?: number;
}

/** 끝난 노드 실행 하나. */
export interface RestoredStep {
  rowId: string;
  nodeId: string;
  /**
   * 이 노드를 본문에서 실행한 Parallel · 컨테이너 노드의 행 ID. 겹쳐 있으면 가장 바깥 것이다. 호출의 그래프가 직접 실행한
   * 노드에는 없다.
   */
  withinRowId?: string;
  /**
   * 저장된 출력이 없으면 이 값도 없다. 건너뛴 노드, 비활성 노드, 출력을 저장하지 않은 옛 완료 행이다. 엔진도 이때 출력
   * 캐시를 바꾸지 않으므로 앞 바퀴의 값이 남는다.
   */
  routing?: RestoredRouting;
  /** 다음 노드로 이어지는가. 비활성 노드만 `false` 다. */
  opensNext: boolean;
  /** 에러 포트로 끝난 실패인가. 에러 연결선이 없으면 그 자리에서 멈춘 것이라 끝난 노드로 치지 않는다. */
  failed?: boolean;
}

/** 호출 하나에서 끝난 노드. */
export interface RestoredCall {
  /** 시작한 순서. */
  steps: RestoredStep[];
  /**
   * 호출에서 처음 시작한 노드(비활성 노드 제외)가 받은 입력. 서브 워크플로우의 트리거는 행을 남기지 않아 호출 입력을 여기서
   * 되살린다.
   */
  firstInput?: { nodeId: string; input: Record<string, unknown> };
}
