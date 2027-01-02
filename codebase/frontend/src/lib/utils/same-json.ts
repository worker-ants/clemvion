/**
 * 두 JSON 값이 같은지 깊게 견준다. 서버 응답은 내용이 같아도 받을 때마다 새 객체라 참조로는 가릴 수 없다.
 * 참조가 같으면 바로 끝나고 다르면 JSON 크기만큼 걸린다.
 *
 * 객체 키의 순서는 보지 않는다. JSON 에 없는 값(함수 · Date · Map)은 참조가 같을 때만 같다고 본다.
 */
export function isSameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => isSameJson(item, b[i]))
    );
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && isSameJson(a[key], b[key]))
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}
