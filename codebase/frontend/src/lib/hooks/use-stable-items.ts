import { useMemo, useState } from "react";

/**
 * 렌더마다 새로 만드는 목록에서 내용이 같은 항목은 이전 객체를 그대로 쓴다.
 *
 * 객체가 같은 항목을 다시 그리지 않는 컴포넌트(React Flow 의 노드 · 간선, `memo` 컴포넌트)에 목록을 넘길 때 쓴다.
 * 절차 그래프 탭은 옆 패널 폼에 한 글자를 칠 때마다 그래프를 새로 만들지만 이것으로 바뀐 노드만 다시 그린다.
 *
 * 항목의 `id` 는 목록 안에서 하나씩이어야 한다. 같은 `id` 가 둘이면 뒤 항목만 비교 대상이 된다.
 * 항목 안에 함수를 두면 렌더마다 새 함수라 그 항목은 늘 새 객체로 본다. 어느 쪽이든 낡은 값을 쓰지는 않고 재사용만 준다.
 */

/**
 * 일반 데이터(문자열 · 숫자 · 불리언 · null · undefined, 배열, 일반 객체)를 안까지 비교한다. 키 목록이 다르면
 * 값이 undefined 인 키가 하나 더 있어도 다르다고 본다. 함수 · `Map` · `Date` 는 객체가 같을 때만 같다.
 */
export function samePlain(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((value, index) => samePlain(value, other[index]));
  }
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.hasOwn(right, key) && samePlain(left[key], right[key]));
}

/**
 * `next` 의 항목 가운데 `previous` 에 같은 `id` 로 내용이 같은 항목이 있으면 그 이전 객체로 바꾼다.
 * 모든 항목이 이전 객체이고 순서와 개수가 같으면 `previous` 배열을 그대로 돌려준다.
 */
export function reuseUnchanged<T extends { id: string }>(previous: readonly T[], next: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const item of previous) byId.set(item.id, item);
  let same = previous.length === next.length;
  const result = next.map((item, index) => {
    const old = byId.get(item.id);
    const kept = old !== undefined && samePlain(old, item) ? old : item;
    if (kept !== previous[index]) same = false;
    return kept;
  });
  return same ? (previous as T[]) : result;
}

/**
 * `items` 를 `reuseUnchanged` 로 이전 렌더의 결과와 맞춘다. 이전 결과는 상태로 두고 바뀌었을 때만 렌더 중에
 * 갱신한다(React 의 "이전 렌더의 정보 저장" 패턴). 갱신한 렌더는 한 번 더 돌고 그때는 같은 배열이 나와 멈춘다.
 */
export function useStableItems<T extends { id: string }>(items: T[]): T[] {
  const [kept, setKept] = useState(items);
  const stable = useMemo(() => reuseUnchanged(kept, items), [kept, items]);
  if (stable !== kept) setKept(stable);
  return stable;
}
