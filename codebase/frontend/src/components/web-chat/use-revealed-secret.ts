"use client";

import { useCallback, useEffect, useState } from "react";

/** 새 시크릿 평문을 보이는 시간. 지나면 가리고 다시 보이지 않는다. */
export const IDENTITY_SECRET_REVEAL_MS = 30_000;

/**
 * 발급 · 교체로 받은 평문을 컴포넌트 상태에만 두고 `IDENTITY_SECRET_REVEAL_MS` 뒤에 지운다.
 * 평문은 쿼리 캐시 · 브라우저 저장소에 남기지 않는다. 지난 뒤에는 `concealed` 가 true 가 된다.
 */
export function useRevealedSecret() {
  const [revealed, setRevealed] = useState<string | null>(null);
  const [concealed, setConcealed] = useState(false);

  useEffect(() => {
    if (revealed === null) return;
    const timer = window.setTimeout(() => {
      setRevealed(null);
      setConcealed(true);
    }, IDENTITY_SECRET_REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [revealed]);

  const reveal = useCallback((secret: string) => {
    setConcealed(false);
    setRevealed(secret);
  }, []);

  const close = useCallback(() => {
    setRevealed(null);
    setConcealed(false);
  }, []);

  return { revealed, concealed, reveal, close };
}
