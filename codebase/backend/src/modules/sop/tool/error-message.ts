/** 로그에 남길 오류 메시지. `Error` 가 아니면 문자열로 바꾼다. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
