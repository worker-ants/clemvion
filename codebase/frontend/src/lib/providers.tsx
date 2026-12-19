"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast, Toaster } from "sonner";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import { LocaleSync } from "@/lib/i18n/locale-sync";
import { ThemeSync } from "@/lib/theme/theme-sync";
import { translate, useT } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";

export function Providers({ children }: { children: React.ReactNode }) {
  const t = useT();
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60 * 1000,
            retry: 1,
          },
        },
      }),
  );

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      // 눌러도 남아야 하는 토스트 버튼은 `preventDefault()` 로 알린다. sonner 도 같은 표시를 보고 닫지 않는다.
      if (e.defaultPrevented) return;
      const toastEl = (e.target as HTMLElement).closest(
        "[data-sonner-toast]",
      ) as HTMLElement | null;
      if (!toastEl) return;
      if (toastEl.dataset.dismissible === "false") return;
      toast.dismiss();
    };
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, []);

  // Workspace는 권한 경계이므로 전환 시 이전 workspace의 쿼리 캐시가 섞이지 않도록
  // in-flight 요청을 취소하고, 활성 observer의 data를 초기 상태로 되돌린 뒤 refetch한다.
  // clear() 대신 resetQueries()를 쓰는 이유: clear()는 캐시만 지울 뿐 active observer의
  // state.data는 그대로 유지되어, 새 데이터가 도착할 때까지 이전 workspace의 목록이 보임.
  useEffect(() => {
    let prev = useWorkspaceStore.getState().currentWorkspaceId;
    const unsubscribe = useWorkspaceStore.subscribe((state) => {
      const next = state.currentWorkspaceId;
      if (next !== prev && prev !== null && next !== null) {
        void queryClient.cancelQueries();
        void queryClient.resetQueries();
        const ws = state.workspaces.find((w) => w.id === next);
        if (ws) {
          const locale = useLocaleStore.getState().locale;
          toast.success(translate(locale, "workspace.switched", { name: ws.name }));
        }
      }
      prev = next;
    });
    return unsubscribe;
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      {/* syncs user profile locale to locale store on mount */}
      <LocaleSync />
      {/* applies the signed-in user's saved theme app-wide (REQ-PROFILE-028) */}
      <ThemeSync />
      {children}
      <Toaster
        position="top-right"
        richColors
        duration={5000}
        toastOptions={{ closeButtonAriaLabel: t("common.close") }}
      />
    </QueryClientProvider>
  );
}
