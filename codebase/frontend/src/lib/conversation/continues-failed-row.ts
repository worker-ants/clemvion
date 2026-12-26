/**
 * 노드 `nodeId` 의 새 실행 행이 `rowId` 행의 대화를 이어 가는지. 마지막 턴 재시도는 `failed` 로 끝난 행과 같은
 * 노드에 새 행을 만들고 앞 행의 대화로 시작한다(CLE-EXEC-STATE-RETRY). 실시간 이벤트(`use-execution-events.ts`)와
 * 스냅샷(`apply-execution-snapshot.ts`)이 화면의 대화가 어느 행의 것인지 가를 때 함께 쓴다.
 */
export function continuesFailedRow(
  rowId: string,
  nodeId: string,
  nodeResults: ReadonlyArray<{
    nodeExecutionId?: string;
    nodeId: string;
    status: string;
  }>,
): boolean {
  const row = nodeResults.find((result) => result.nodeExecutionId === rowId);
  return row?.status === "failed" && row.nodeId === nodeId;
}
