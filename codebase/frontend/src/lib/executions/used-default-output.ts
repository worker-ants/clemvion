/**
 * 노드가 에러로 실패한 뒤 「기본 출력 사용」 정책의 기본 출력으로 대신 끝났는지. 서버는 그런 노드를
 * 완료로 끝내면서 원래 에러를 남긴다. 에러 문구는 비어 있을 수 있으므로 값이 있는지만 본다.
 */
export function usedDefaultOutput(node: {
  status: string;
  error?: string | null;
}): boolean {
  return node.status === "completed" && node.error != null;
}
