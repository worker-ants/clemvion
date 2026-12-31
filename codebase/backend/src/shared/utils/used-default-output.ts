/**
 * 완료한 노드가 에러 처리 정책 「기본 출력 사용」의 기본 출력으로 대신 끝났는지. 엔진은 그런 노드를 완료로
 * 끝내면서 원래 에러를 남긴다. 저장한 행(`{ message }`)과 완료 이벤트(문자열)의 `error` 를 모두 받고, 문구가
 * 비어 있을 수 있으므로 값이 있는지만 본다. 실패한 노드에도 `error` 가 있으므로 완료한 노드에만 쓴다.
 */
export function usedDefaultOutput(completed: { error?: unknown }): boolean {
  return completed.error !== undefined && completed.error !== null;
}
