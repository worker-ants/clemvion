"use client";

import { useId, useState } from "react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ProcedureBookDetail } from "@/lib/api/procedure-books";
import {
  SHARED_TEMPLATE_DESCRIPTION_MAX,
  SHARED_TEMPLATE_ERROR_CODES,
  SHARED_TEMPLATE_NAME_MAX,
  SHARED_TEMPLATE_TARGET_LIMIT,
  sharedProcedureBookTemplatesApi,
  type SharedProcedureBookTemplateTarget,
} from "@/lib/api/shared-procedure-book-templates";
import { useT, type TFunction } from "@/lib/i18n";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import { clipText } from "./clip-text";
import { Notice } from "./notice";
import { readProcedureBookError, sharedTemplateErrorMessage } from "./procedure-book-errors";
import { SharedTemplateReviewItems } from "./shared-template-review-items";
import { SharedTemplateTargets } from "./shared-template-targets";
import {
  useRefreshSharedTemplates,
  useSharedTemplatePublishContext,
  useSharedTemplateTargets,
  type SharedTemplatePublishContext,
} from "./use-shared-templates";

/** 처음 게시하는 템플릿의 공유 대상. 렌더마다 같은 배열이다. */
const NO_SHARES: SharedProcedureBookTemplateTarget[] = [];

/** 게시 API 의 404 는 템플릿이 아니라 절차집이 지워졌다는 뜻이다. */
function publishErrorMessage(
  error: unknown,
  t: TFunction,
  fallback: string,
  workspaceName?: (id: string) => string | undefined,
): string {
  return readProcedureBookError(error).status === 404
    ? t("procedureBooks.detail.notFound")
    : sharedTemplateErrorMessage(error, t, fallback, workspaceName);
}

interface PublishTemplateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  book: Pick<ProcedureBookDetail, "id" | "name" | "description">;
}

/**
 * 템플릿으로 게시(CLE-SOP-TEMPLATE 「게시하기」). 최신 승인 버전에서 모은 확인할 자리를 보고 확인한 뒤 게시한다.
 * 게시하는 동안에는 닫지 않는다.
 */
export function PublishTemplateDialog({ open, onOpenChange, book }: PublishTemplateDialogProps) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (next || !busy) && onOpenChange(next)}>
      <DialogContent className="max-w-2xl grid-cols-[minmax(0,1fr)]">
        {open && <PublishBody book={book} onClose={() => onOpenChange(false)} onBusyChange={setBusy} />}
      </DialogContent>
    </Dialog>
  );
}

function PublishBody({
  book,
  onClose,
  onBusyChange,
}: Pick<PublishTemplateDialogProps, "book"> & {
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const t = useT();
  const query = useSharedTemplatePublishContext(book.id);
  const context = query.data;

  if (!context) {
    return (
      <div className="space-y-4">
        <DialogHeader>
          <DialogTitle>{t("procedureBooks.sharedTemplates.publish.title")}</DialogTitle>
        </DialogHeader>
        {query.isError ? (
          <Notice tone="error">
            <p>
              {publishErrorMessage(query.error, t, t("procedureBooks.sharedTemplates.publish.loadFailed"))}
            </p>
          </Notice>
        ) : (
          <p className="flex items-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t("procedureBooks.sharedTemplates.publish.loading")}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          {query.isError && (
            <Button onClick={() => void query.refetch()}>{t("procedureBooks.sharedTemplates.retry")}</Button>
          )}
        </DialogFooter>
      </div>
    );
  }
  return (
    <PublishForm
      book={book}
      context={context}
      reloading={query.isFetching}
      reloadFailed={query.isRefetchError}
      onReload={() => void query.refetch()}
      onClose={onClose}
      onBusyChange={onBusyChange}
    />
  );
}

function PublishForm({
  book,
  context: { review, template },
  reloading,
  reloadFailed,
  onReload,
  onClose,
  onBusyChange,
}: Pick<PublishTemplateDialogProps, "book"> & {
  context: SharedTemplatePublishContext;
  reloading: boolean;
  reloadFailed: boolean;
  onReload: () => void;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const t = useT();
  const refresh = useRefreshSharedTemplates();
  const nameId = useId();
  const descriptionId = useId();
  const publisherName = useWorkspaceStore(
    (state) => state.workspaces.find((workspace) => workspace.id === state.currentWorkspaceId)?.name ?? "",
  );
  // 처음 값만 게시본이나 절차집에서 가져온다. 버전이 어긋나 다시 불러와도 적은 값은 남긴다.
  const [name, setName] = useState(() => template?.name ?? clipText(book.name, SHARED_TEMPLATE_NAME_MAX));
  const [description, setDescription] = useState(
    () => (template ? template.description : clipText(book.description ?? "", SHARED_TEMPLATE_DESCRIPTION_MAX)) ?? "",
  );
  // 확인한 승인 버전을 적어 둔다. 확인할 자리가 다른 버전의 것으로 바뀌면 확인하지 않은 것이 된다.
  const [confirmedVersion, setConfirmedVersion] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const targets = useSharedTemplateTargets(template?.shares ?? NO_SHARES);
  const reviewed = confirmedVersion === review.approvedVersion;

  const publish = useMutation({
    mutationFn: () =>
      sharedProcedureBookTemplatesApi.publish(book.id, {
        approvedVersion: review.approvedVersion,
        expectedPublishVersion: template?.publishVersion ?? null,
        name: name.trim(),
        description: description.trim() || null,
        reviewed,
        ...targets.change,
      }),
    onMutate: () => {
      onBusyChange(true);
      setMessage(null);
    },
    onSettled: () => onBusyChange(false),
    onSuccess: ({ template: published, created }) => {
      const version = published.publishVersion;
      toast.success(
        created
          ? t("procedureBooks.sharedTemplates.publish.published", { version })
          : t("procedureBooks.sharedTemplates.publish.publishedAgain", { version }),
      );
      refresh();
      onClose();
    },
    onError: (error) => {
      setMessage(
        publishErrorMessage(error, t, t("procedureBooks.sharedTemplates.publish.failed"), targets.nameOf),
      );
      if (readProcedureBookError(error).code === SHARED_TEMPLATE_ERROR_CODES.versionConflict) {
        setConfirmedVersion(null);
        onReload();
      }
    },
  });
  const pending = publish.isPending;
  // 다시 불러오는 중이거나 불러오지 못했으면 화면의 내용이 게시할 내용과 다를 수 있다.
  const stale = reloading || reloadFailed;
  const canPublish =
    name.trim().length > 0 && reviewed && !stale && !pending && targets.count <= SHARED_TEMPLATE_TARGET_LIMIT;

  return (
    <form
      className="flex max-h-[80vh] min-w-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (canPublish) publish.mutate();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {template
            ? t("procedureBooks.sharedTemplates.publish.titleAgain")
            : t("procedureBooks.sharedTemplates.publish.title")}
        </DialogTitle>
        <DialogDescription>
          {template
            ? t("procedureBooks.sharedTemplates.publish.descriptionAgain", {
                version: review.approvedVersion,
                publishVersion: template.publishVersion,
              })
            : t("procedureBooks.sharedTemplates.publish.description", { version: review.approvedVersion })}
        </DialogDescription>
      </DialogHeader>

      {/* 버튼은 늘 보이고 가운데만 넘겨 본다. 좌우 여백은 칸의 초점 테두리가 잘리지 않게 한다. */}
      <div className="-mx-1 min-h-0 space-y-5 overflow-y-auto px-1">
        <div className="space-y-1.5">
          <Label htmlFor={nameId}>{t("procedureBooks.sharedTemplates.publish.name")}</Label>
          <Input
            id={nameId}
            value={name}
            maxLength={SHARED_TEMPLATE_NAME_MAX}
            onChange={(event) => setName(event.target.value)}
            disabled={pending}
            aria-required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={descriptionId}>{t("procedureBooks.sharedTemplates.publish.templateDescription")}</Label>
          <textarea
            id={descriptionId}
            value={description}
            maxLength={SHARED_TEMPLATE_DESCRIPTION_MAX}
            onChange={(event) => setDescription(event.target.value)}
            disabled={pending}
            rows={3}
            className="w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] disabled:opacity-50"
          />
          <p className="text-right text-xs text-[hsl(var(--muted-foreground))]">
            {t("procedureBooks.sharedTemplates.publish.count", {
              count: description.length,
              max: SHARED_TEMPLATE_DESCRIPTION_MAX,
            })}
          </p>
        </div>

        <div className="space-y-2">
          <SharedTemplateReviewItems items={review.items} />
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={reviewed}
              disabled={pending || stale}
              onChange={(event) => setConfirmedVersion(event.target.checked ? review.approvedVersion : null)}
            />
            {t("procedureBooks.sharedTemplates.review.confirm")}
          </label>
        </div>

        <SharedTemplateTargets
          rows={targets.rows}
          count={targets.count}
          onToggle={targets.toggle}
          disabled={pending}
        />
        <Notice tone="info">
          <p>{t("procedureBooks.sharedTemplates.publish.publisherNotice", { name: publisherName })}</p>
        </Notice>
      </div>

      {message && (
        <Notice tone="error">
          <p>{message}</p>
        </Notice>
      )}
      {reloading && (
        <p className="flex items-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {t("procedureBooks.sharedTemplates.publish.loading")}
        </p>
      )}
      {reloadFailed && !reloading && (
        <Notice tone="error">
          <p>{t("procedureBooks.sharedTemplates.publish.loadFailed")}</p>
          <button type="button" className="font-medium underline" onClick={onReload}>
            {t("procedureBooks.sharedTemplates.retry")}
          </button>
        </Notice>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={!canPublish}>
          {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {pending
            ? t("procedureBooks.sharedTemplates.publish.submitting")
            : t("procedureBooks.sharedTemplates.publish.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}
