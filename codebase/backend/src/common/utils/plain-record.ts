/** 배열이 아닌 객체인가. `null` 은 객체로 보지 않는다. */
export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
