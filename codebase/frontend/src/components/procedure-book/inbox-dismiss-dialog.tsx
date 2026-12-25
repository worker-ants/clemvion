"use client";

import { useId, useState } from "react";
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
import { Label } from "@/components/ui/label";
import { useT } from "@/lib/i18n";
import { SOP_INBOX_DISMISS_REASON_MAX } from "@/lib/api/sop-inbox";

interface InboxDismissDialogProps {
  /** 제외할 항목 수. 0 이면 닫혀 있다. */
  count: number;
  pending: boolean;
  onClose: () => void;
  onSubmit: (reason: string) => void;
}

/** 제외 사유를 받는 대화상자(CLE-SOP-INBOX 「화면」). 저장하는 동안에는 닫지 않는다. */
export function InboxDismissDialog({ count, pending, onClose, onSubmit }: InboxDismissDialogProps) {
  const open = count > 0;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !pending && onClose()}>
      <DialogContent className="max-w-lg">
        {open && (
          <DismissForm count={count} pending={pending} onClose={onClose} onSubmit={onSubmit} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DismissForm({ count, pending, onClose, onSubmit }: InboxDismissDialogProps) {
  const t = useT();
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const trimmed = reason.trim();
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed && !pending) onSubmit(trimmed);
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("procedureBooks.inbox.dismissTitle", { count })}</DialogTitle>
        <DialogDescription>{t("procedureBooks.inbox.dismissDescription")}</DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor={reasonId}>{t("procedureBooks.inbox.dismissReason")}</Label>
        <textarea
          id={reasonId}
          value={reason}
          maxLength={SOP_INBOX_DISMISS_REASON_MAX}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t("procedureBooks.inbox.dismissPlaceholder")}
          disabled={pending}
          rows={3}
          className="w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] disabled:opacity-50"
        />
        <p className="text-right text-xs text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.approve.noteCount", {
            count: reason.length,
            max: SOP_INBOX_DISMISS_REASON_MAX,
          })}
        </p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={!trimmed || pending}>
          {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {t("procedureBooks.inbox.dismiss")}
        </Button>
      </DialogFooter>
    </form>
  );
}
