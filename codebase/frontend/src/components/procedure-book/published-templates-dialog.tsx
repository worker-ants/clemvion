"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation } from "@tanstack/react-query";
import { Loader2, Share2 } from "lucide-react";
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
import { EmptyState } from "@/components/ui/empty-state";
import {
  SHARED_TEMPLATE_TARGET_LIMIT,
  sharedProcedureBookTemplatesApi,
  type SharedProcedureBookTemplate,
  type SharedProcedureBookTemplateDetail,
} from "@/lib/api/shared-procedure-book-templates";
import { useT } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { formatDate } from "@/lib/utils/date";
import { buildWorkspaceHref } from "@/lib/workspace/href";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { Notice } from "./notice";
import { sharedTemplateErrorMessage } from "./procedure-book-errors";
import { SharedTemplateConfirmDialog } from "./shared-template-confirm-dialog";
import { SharedTemplateTargets } from "./shared-template-targets";
import {
  useRefreshSharedTemplates,
  useSharedTemplateDetail,
  useSharedTemplates,
  useSharedTemplateTargets,
} from "./use-shared-templates";

/**
 * 「게시한 템플릿」(CLE-SOP-TEMPLATE 「화면」). 지금 워크스페이스가 게시한 템플릿을 보이고 공유 대상 변경과 게시
 * 거두기를 한다. 원본 절차집을 지운 템플릿도 남는다.
 */
export function PublishedTemplatesDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl grid-cols-[minmax(0,1fr)]">
        {open && <PublishedTemplatesBody />}
      </DialogContent>
    </Dialog>
  );
}

function PublishedTemplatesBody() {
  const t = useT();
  const query = useSharedTemplates();
  const [sharing, setSharing] = useState<SharedProcedureBookTemplate | null>(null);
  const [withdrawing, setWithdrawing] = useState<SharedProcedureBookTemplate | null>(null);
  const published = query.data?.filter((template) => template.owned);

  return (
    <div className="flex max-h-[80vh] min-w-0 flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{t("procedureBooks.sharedTemplates.published.title")}</DialogTitle>
        <DialogDescription>{t("procedureBooks.sharedTemplates.published.description")}</DialogDescription>
      </DialogHeader>
      {query.isError && (
        <Notice tone="error">
          <p>{t("procedureBooks.sharedTemplates.published.loadFailed")}</p>
          <button type="button" className="font-medium underline" onClick={() => void query.refetch()}>
            {t("procedureBooks.sharedTemplates.retry")}
          </button>
        </Notice>
      )}
      {query.isPending && (
        <p className="flex items-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {t("procedureBooks.sharedTemplates.published.loading")}
        </p>
      )}
      {published?.length === 0 && (
        <EmptyState
          icon={Share2}
          title={t("procedureBooks.sharedTemplates.published.empty")}
          description={t("procedureBooks.sharedTemplates.published.emptyHint")}
        />
      )}
      {published && published.length > 0 && (
        <ul className="min-h-0 divide-y divide-[hsl(var(--border))] overflow-y-auto rounded-md border border-[hsl(var(--border))]">
          {published.map((template) => (
            <PublishedTemplateRow
              key={template.id}
              template={template}
              onChangeTargets={() => setSharing(template)}
              onWithdraw={() => setWithdrawing(template)}
            />
          ))}
        </ul>
      )}
      <ChangeTargetsDialog template={sharing} onClose={() => setSharing(null)} />
      <SharedTemplateConfirmDialog
        action="withdraw"
        template={withdrawing}
        onClose={() => setWithdrawing(null)}
      />
    </div>
  );
}

function PublishedTemplateRow({
  template: { name, publishVersion, publishedAt, shareCount, procedureBookId },
  onChangeTargets,
  onWithdraw,
}: {
  template: SharedProcedureBookTemplate;
  onChangeTargets: () => void;
  onWithdraw: () => void;
}) {
  const t = useT();
  const locale = useLocaleStore((state) => state.locale);
  const slug = useWorkspaceSlug();
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-sm">
      <div className="min-w-0 space-y-0.5">
        <p className="break-words font-medium">{name}</p>
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          <span>{t("procedureBooks.sharedTemplates.publishVersion", { version: publishVersion })}</span>
          {" · "}
          <span>{t("procedureBooks.sharedTemplates.published.shareCount", { count: shareCount ?? 0 })}</span>
          {" · "}
          <span>
            {t("procedureBooks.sharedTemplates.published.publishedAt", {
              date: formatDate(publishedAt, "datetime", locale),
            })}
          </span>
        </p>
        {procedureBookId ? (
          <Link
            href={buildWorkspaceHref(slug, `/procedure-books/${procedureBookId}`)}
            className="inline-block text-xs font-medium underline"
            aria-label={t("procedureBooks.sharedTemplates.published.openSourceAria", { name })}
          >
            {t("procedureBooks.sharedTemplates.published.openSource")}
          </Link>
        ) : (
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            {t("procedureBooks.sharedTemplates.published.sourceDeleted")}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onChangeTargets}
          aria-label={t("procedureBooks.sharedTemplates.published.changeTargetsAria", { name })}
        >
          {t("procedureBooks.sharedTemplates.published.changeTargets")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="text-[hsl(var(--destructive))]"
          onClick={onWithdraw}
          aria-label={t("procedureBooks.sharedTemplates.published.withdrawAria", { name })}
        >
          {t("procedureBooks.sharedTemplates.published.withdraw")}
        </Button>
      </div>
    </li>
  );
}

/** 공유 대상만 바꾼다. 게시 버전은 오르지 않는다. */
function ChangeTargetsDialog({
  template,
  onClose,
}: {
  template: SharedProcedureBookTemplate | null;
  onClose: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={template !== null} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-w-lg grid-cols-[minmax(0,1fr)]">
        {template && (
          <div className="min-w-0 space-y-4">
            <DialogHeader>
              <DialogTitle>{t("procedureBooks.sharedTemplates.targets.dialogTitle")}</DialogTitle>
              <DialogDescription className="break-words">
                {t("procedureBooks.sharedTemplates.targets.dialogDescription", { name: template.name })}
              </DialogDescription>
            </DialogHeader>
            <ChangeTargetsBody templateId={template.id} onClose={onClose} onBusyChange={setBusy} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ChangeTargetsBody({
  templateId,
  onClose,
  onBusyChange,
}: {
  templateId: string;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const t = useT();
  const query = useSharedTemplateDetail(templateId);
  if (query.data) {
    return <ChangeTargetsForm template={query.data} onClose={onClose} onBusyChange={onBusyChange} />;
  }
  return (
    <>
      {query.isError ? (
        <Notice tone="error">
          <p>
            {sharedTemplateErrorMessage(query.error, t, t("procedureBooks.sharedTemplates.targets.loadFailed"))}
          </p>
        </Notice>
      ) : (
        <p className="flex items-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {t("procedureBooks.sharedTemplates.targets.loading")}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {t("common.cancel")}
        </Button>
      </DialogFooter>
    </>
  );
}

function ChangeTargetsForm({
  template,
  onClose,
  onBusyChange,
}: {
  template: SharedProcedureBookTemplateDetail;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const t = useT();
  const refresh = useRefreshSharedTemplates();
  const targets = useSharedTemplateTargets(template.shares);
  const [message, setMessage] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => sharedProcedureBookTemplatesApi.updateTargets(template.id, targets.change),
    onMutate: () => {
      onBusyChange(true);
      setMessage(null);
    },
    onSettled: () => onBusyChange(false),
    onSuccess: () => {
      toast.success(t("procedureBooks.sharedTemplates.targets.saved"));
      onClose();
      refresh();
    },
    onError: (error) =>
      setMessage(
        sharedTemplateErrorMessage(
          error,
          t,
          t("procedureBooks.sharedTemplates.targets.failed"),
          targets.nameOf,
        ),
      ),
  });
  const pending = save.isPending;
  return (
    <>
      <SharedTemplateTargets
        rows={targets.rows}
        count={targets.count}
        onToggle={targets.toggle}
        disabled={pending}
      />
      {message && (
        <Notice tone="error">
          <p>{message}</p>
        </Notice>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          onClick={() => save.mutate()}
          disabled={!targets.changed || targets.count > SHARED_TEMPLATE_TARGET_LIMIT || pending}
        >
          {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {t("procedureBooks.sharedTemplates.targets.save")}
        </Button>
      </DialogFooter>
    </>
  );
}
