"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** 목록의 검색어 · 태그 입력을 확정하기까지 기다리는 시간. */
export const FILTER_DEBOUNCE_MS = 300;

export interface UseDebouncedFilterOptions {
  /** 확정할 때 앞뒤 공백을 뗀다. 공백만 더한 입력은 바뀐 것으로 보지 않는다. */
  trim?: boolean;
}

export interface UseDebouncedFilterResult {
  /** 입력 칸에 보이는 값. */
  value: string;
  setValue: (next: string) => void;
  /** 입력이 300ms 멈춘 뒤 확정된 값. 조회에는 이 값을 쓴다. */
  debounced: string;
  /** 입력값과 확정값을 기다리지 않고 함께 비운다. `onCommit` 은 부르지 않는다. */
  reset: () => void;
}

/**
 * 목록 화면의 검색어 · 태그 입력. 입력이 멈추면 값을 확정하고 `onCommit`(보통 첫 페이지로 돌리기)을 부른다.
 *
 * 확정된 값과 다를 때만 타이머를 건다. 입력이 없는데 `onCommit` 이 `router.replace` 를 부르면 진행 중인 화면 이동이
 * 취소되고 `?page=` 로 연 주소도 1페이지로 돌아간다(NERV Task CLE-T-W2GMJH).
 */
export function useDebouncedFilter(
  onCommit: () => void,
  { trim = false }: UseDebouncedFilterOptions = {},
): UseDebouncedFilterResult {
  const [value, setValue] = useState("");
  const [debounced, setDebounced] = useState("");

  // `usePageParam` 의 `setPage` 처럼 주소가 바뀔 때마다 새로 만들어지는 함수를 받는다. 의존성에 넣으면 확정이 주소를
  // 바꾸고 그 주소가 타이머를 다시 걸어서 ref 로 넘긴다.
  const onCommitRef = useRef(onCommit);
  useEffect(() => {
    onCommitRef.current = onCommit;
  }, [onCommit]);

  const next = trim ? value.trim() : value;
  useEffect(() => {
    if (next === debounced) return;
    const timer = setTimeout(() => {
      setDebounced(next);
      onCommitRef.current();
    }, FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [next, debounced]);

  const reset = useCallback(() => {
    setValue("");
    setDebounced("");
  }, []);

  return { value, setValue, debounced, reset };
}
