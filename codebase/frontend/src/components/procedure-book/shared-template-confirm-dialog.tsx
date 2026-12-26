"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  sharedProcedureBookTemplatesApi,
  type SharedProcedureBookTemplate,
} from "@/lib/api/shared-procedure-book-templates";
import { useT } from "@/lib/i18n";
import { Notice } from "./notice";
import { sharedTemplateErrorMessage } from "./procedure-book-errors";
import { useRefreshSharedTemplates } from "./use-shared-templates";

/** 게시 거두기(게시한 쪽)와 공유 끊기(공유받은 쪽). `lines` 는 확인 창에 차례로 적을 문구의 키다. */
const ACTIONS = {
  withdraw: {
    run: (id: string) => sharedProcedureBookTemplatesApi.withdraw(id),
    lines: [
      "procedureBooks.sharedTemplates.withdraw.irreversible",
      "procedureBooks.sharedTemplates.withdraw.booksKept",
      "procedureBooks.sharedTemplates.withdraw.copiesKept",
    ],
  },
  leave: {
    run: (id: string) => sharedProcedureBookTemplatesApi.leave(id),
    lines: [
      "procedureBooks.sharedTemplates.leave.effect",
      "procedureBooks.sharedTemplates.leave.booksKept",
      "procedureBooks.sharedTemplates.leave.again",
    ],
  },
} as const;

type Target = Pick<SharedProcedureBookTemplate, "id" | "name">;

interface Props {
  action: keyof typeof ACTIONS;
  /** 확인할 템플릿. 없으면 닫혀 있다. */
  template: Target | null;
  onClose: () => void;
}

/**
 * 공유 템플릿을 더는 쓰지 않게 하는 두 동작의 확인 창. 다른 대화상자 위에 뜨므로 `ConfirmModal` 을 쓰지 않는다. 그 창은
 * 포털 없이 그려서 대화상자 안에서는 위치와 초점이 어긋난다.
 */
export function SharedTemplateConfirmDialog({ action, template, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={template !== null} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent>
        {template && <ConfirmBody action={action} template={template} onClose={onClose} onBusyChange={setBusy} />}
      </DialogContent>
    </Dialog>
  );
}

function ConfirmBody({
  action,
  template,
  onClose,
  onBusyChange,
}: Props & { template: Target; onBusyChange: (busy: boolean) => void }) {
  const t = useT();
  const refresh = useRefreshSharedTemplates();
  const [message, setMessage] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: () => ACTIONS[action].run(template.id),
    onMutate: () => {
      onBusyChange(true);
      setMessage(null);
    },
    onSettled: () => {
      onBusyChange(false);
      // 이미 거뒀거나 끊긴 템플릿이라 실패했을 때도 목록을 맞춘다.
      refresh();
    },
    onSuccess: () => {
      toast.success(t(`procedureBooks.sharedTemplates.${action}.done`));
      onClose();
    },
    onError: (error) =>
      setMessage(sharedTemplateErrorMessage(error, t, t(`procedureBooks.sharedTemplates.${action}.failed`))),
  });
  const pending = mutation.isPending;

  return (
    <div className="min-w-0 space-y-4">
      <DialogHeader>
        <DialogTitle className="break-words pr-6">
          {t(`procedureBooks.sharedTemplates.${action}.title`, { name: template.name })}
        </DialogTitle>
        <DialogDescription asChild>
          <ul className="list-disc space-y-1 pl-5">
            {ACTIONS[action].lines.map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
        </DialogDescription>
      </DialogHeader>
      {message && (
        <Notice tone="error">
          <p>{message}</p>
        </Notice>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          {t("common.cancel")}
        </Button>
        <Button type="button" variant="destructive" onClick={() => mutation.mutate()} disabled={pending}>
          {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {t(`procedureBooks.sharedTemplates.${action}.confirm`)}
        </Button>
      </DialogFooter>
    </div>
  );
}
