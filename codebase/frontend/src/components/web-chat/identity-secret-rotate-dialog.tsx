"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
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

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 이전 시크릿을 아직 받는 중인가. 교체하면 그 시크릿이 바로 지워진다고 알린다. */
  inGrace: boolean;
  pending: boolean;
  onConfirm: (revokePrevious: boolean) => void;
}

/**
 * 시크릿 교체 확인 창 (CLE-WEBCHAT-IDENTITY-SECRET 「콘솔 화면」 발급 · 교체 버튼).
 * 「이전 시크릿을 바로 폐기」 선택지를 둔다. 첫 발급은 이 창을 거치지 않는다.
 */
export function IdentitySecretRotateDialog({
  open,
  onOpenChange,
  inGrace,
  pending,
  onConfirm,
}: Props) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent>
        {/* 닫힌 창은 내용을 내리므로 열 때마다 선택지가 처음 상태로 돌아간다. */}
        <RotateDialogBody
          inGrace={inGrace}
          pending={pending}
          onCancel={() => onOpenChange(false)}
          onConfirm={onConfirm}
        />
      </DialogContent>
    </Dialog>
  );
}

function RotateDialogBody({
  inGrace,
  pending,
  onCancel,
  onConfirm,
}: {
  inGrace: boolean;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (revokePrevious: boolean) => void;
}) {
  const t = useT();
  const [revokePrevious, setRevokePrevious] = useState(false);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("webChat.identity.rotateDialog.title")}</DialogTitle>
        <DialogDescription>{t("webChat.identity.rotateDialog.description")}</DialogDescription>
      </DialogHeader>
      <label className="flex cursor-pointer items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={revokePrevious}
          disabled={pending}
          onChange={(e) => setRevokePrevious(e.target.checked)}
        />
        <span className="space-y-0.5">
          <span className="block font-medium">
            {t("webChat.identity.rotateDialog.revokePrevious")}
          </span>
          <span className="block text-xs text-[hsl(var(--muted-foreground))]">
            {t("webChat.identity.rotateDialog.revokePreviousHint")}
          </span>
        </span>
      </label>
      {inGrace && (
        <p className="rounded-md bg-[hsl(var(--muted))] px-3 py-2 text-xs text-[hsl(var(--muted-foreground))]">
          {t("webChat.identity.rotateDialog.graceNotice")}
        </p>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onCancel} disabled={pending}>
          {t("webChat.identity.rotateDialog.cancel")}
        </Button>
        <Button onClick={() => onConfirm(revokePrevious)} disabled={pending}>
          {pending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
          {t("webChat.identity.rotateDialog.confirm")}
        </Button>
      </DialogFooter>
    </>
  );
}
