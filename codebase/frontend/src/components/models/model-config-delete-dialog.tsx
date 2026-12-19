"use client";

import { useQuery } from "@tanstack/react-query";
import { ConfirmModal } from "@/components/ui/confirm-modal";
import { modelConfigsApi, type ModelConfigData } from "@/lib/api/model-configs";
import { useT } from "@/lib/i18n";
import { ModelConfigUsageNotice } from "./model-config-usage-notice";

interface ModelConfigDeleteDialogProps {
  /** 지우려는 설정. null 이면 창을 닫는다. */
  target: ModelConfigData | null;
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * ModelConfig 삭제 확인 다이얼로그. 공용 ConfirmModal 을 쓴다.
 *
 * 임베딩 설정이면 쓰는 절차집을 조회해 영향과 복구 방법을 함께 보인다. 조회하는 동안만 삭제 버튼을 잠근다. 조회에
 * 실패해도 삭제는 할 수 있다.
 */
export function ModelConfigDeleteDialog({
  target,
  pending,
  onConfirm,
  onCancel,
}: ModelConfigDeleteDialogProps) {
  const t = useT();
  const checksUsages = target?.kind === "embedding";
  const usagesQuery = useQuery({
    queryKey: ["model-config-usages", target?.id],
    queryFn: () => modelConfigsApi.usages(target!.id),
    enabled: checksUsages,
    // 지우기 직전의 상태를 봐야 하므로 창을 열 때마다 새로 받는다.
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const checking = checksUsages && usagesQuery.isLoading;
  const usages = usagesQuery.data ?? null;
  const showNotice =
    checksUsages && !checking && (usages === null || usages.length > 0);

  return (
    <ConfirmModal
      open={target !== null}
      title={t("models.deleteTitle")}
      message={t("models.deleteMessage")}
      confirmLabel={t("common.delete")}
      cancelLabel={t("common.cancel")}
      onConfirm={onConfirm}
      onCancel={onCancel}
      pending={pending || checking}
      destructive
    >
      {checksUsages && (
        <div aria-live="polite" className="mb-4 empty:mb-0">
          {checking && (
            <p className="text-sm text-[hsl(var(--muted-foreground))]">
              {t("models.usages.checking")}
            </p>
          )}
          {showNotice && (
            <ModelConfigUsageNotice change="delete" usages={usages} />
          )}
        </div>
      )}
    </ConfirmModal>
  );
}
