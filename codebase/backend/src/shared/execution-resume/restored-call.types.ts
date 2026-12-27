/**
 * 실행을 이어 갈 때 DB 의 노드 실행 행에서 되살린 값이다. 대기 뒤 재개, 크래시 재구동, 마지막 턴 재시도가 쓴다.
 *
 * 어디까지 실행했는지는 노드 ID 만으로 알 수 없다. 같은 서브 워크플로우를 두 번 부르면 두 호출의 노드 ID 가 같고, 순환이
 * 있으면 한 노드가 여러 번 실행된다. 그래서 호출마다 끝난 노드를 시작한 순서로 둔다
 * ([「끝난 노드를 호출별로 나눈다」](CLE-EXEC-RECOVERY-RESTORE#끝난-노드를-호출별로-나눈다)).
 */

/** 끝난 노드 실행 하나. */
export interface RestoredStep {
  rowId: string;
  nodeId: string;
  /**
   * 이 노드를 본문에서 실행한 Parallel · 컨테이너 노드의 행 ID. 겹쳐 있으면 가장 바깥 것이다. 호출의 그래프가 직접 실행한
   * 노드에는 없다.
   */
  withinRowId?: string;
  /** 포트 선택까지 붙인 평면 출력. 실패해서 건너뛴 노드와 비활성 노드에는 없다. */
  output?: unknown;
  /** 다음 노드로 이어지는가. 비활성 노드만 `false` 다. */
  opensNext: boolean;
  /** 에러 포트로 끝난 실패인가. 에러 연결선이 없으면 그 자리에서 멈춘 것이라 끝난 노드로 치지 않는다. */
  failed?: boolean;
}

/** 호출 하나에서 끝난 노드. */
export interface RestoredCall {
  /** 시작한 순서. */
  steps: RestoredStep[];
  /** 호출에서 처음 시작한 노드가 받은 입력. 서브 워크플로우의 트리거는 행을 남기지 않아 호출 입력을 여기서 되살린다. */
  firstInput?: { nodeId: string; input: Record<string, unknown> };
}
