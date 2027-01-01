"use client";

import { useCallback, useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

export interface UsePageParamResult {
  page: number;
  setPage: (next: number) => void;
}

function parsePage(raw: string | null): number {
  if (!raw) return 1;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.floor(n);
}

/**
 * Reads/writes the `?page=` query parameter for list views. Returning to page 1
 * removes the param to keep canonical URLs clean. All other search params are
 * preserved on update.
 *
 * 이미 1페이지면 `setPage(1)` 은 주소를 건드리지 않는다. 검색어를 입력하고 300ms 안에 다른 화면으로 가면 디바운스
 * 타이머가 이동 중에 `setPage(1)` 을 부르는데, 같은 주소로 가는 `router.replace` 도 진행 중인 이동을 취소한다
 * (NERV Task CLE-T-N1FDSZ).
 */
export function usePageParam(): UsePageParamResult {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const page = parsePage(searchParams.get("page"));

  // 마지막으로 요청한 페이지. 2페이지로 가는 이동이 끝나기 전에는 주소가 아직 1페이지라서, 주소만 보고 `setPage(1)` 을
  // 건너뛰면 그 사이에 바꾼 필터가 첫 페이지로 돌아가지 않는다.
  const requestedPageRef = useRef(page);
  useEffect(() => {
    requestedPageRef.current = page;
  }, [page]);

  const setPage = useCallback(
    (next: number) => {
      if (next <= 1 && page === 1 && requestedPageRef.current <= 1) return;
      requestedPageRef.current = next;
      const params = new URLSearchParams(searchParams.toString());
      if (next <= 1) {
        params.delete("page");
      } else {
        params.set("page", String(next));
      }
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname);
    },
    [page, pathname, router, searchParams],
  );

  return { page, setPage };
}
