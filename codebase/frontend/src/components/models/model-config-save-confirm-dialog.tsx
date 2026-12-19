"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useT } from "@/lib/i18n";
import { ModelConfigUsageNotice } from "./model-config-usage-notice";
import type { PendingConfigUpdate } from "./use-model-config-form";

interface ModelConfigSaveConfirmDialogProps {
  /** 확인을 기다리는 저장. null 이면 창을 닫는다. */
  pendingUpdate: PendingConfigUpdate | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * 절차집이 쓰는 임베딩 설정을 바꿔 저장하기 전의 확인 창. 수정 폼 위에 겹쳐 뜬다.
 *
 * 폼이 Radix 모달이라 창 밖의 요소는 누를 수 없고 포커스도 폼 안에 묶인다. 그래서 `ConfirmModal` 이 아니라 Radix
 * 대화상자를 폼 안에 겹친다.
 */
export function ModelConfigSaveConfirmDialog({
  pendingUpdate,
  onConfirm,
  onCancel,
}: ModelConfigSaveConfirmDialogProps) {
  const t = useT();
  return (
    <Dialog
      open={pendingUpdate !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("models.usages.saveTitle")}</DialogTitle>
          <DialogDescription>
            {t("models.usages.saveDescription")}
          </DialogDescription>
        </DialogHeader>
        {pendingUpdate && (
          <ModelConfigUsageNotice
            change={pendingUpdate.change}
            usages={pendingUpdate.usages}
          />
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button onClick={onConfirm}>{t("models.usages.saveConfirm")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
