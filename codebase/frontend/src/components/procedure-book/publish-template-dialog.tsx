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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  SHARED_TEMPLATE_DESCRIPTION_MAX,
  SHARED_TEMPLATE_NAME_MAX,
} from "@/lib/api/shared-procedure-book-templates";
import { useT } from "@/lib/i18n";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import { Notice } from "./notice";
import { SharedTemplateReviewItems } from "./shared-template-review-items";
import { SharedTemplateTargets } from "./shared-template-targets";
import { publishErrorMessage, usePublishTemplate, type PublishSourceBook } from "./use-publish-template";
import { useSharedTemplatePublishContext, type SharedTemplatePublishContext } from "./use-shared-templates";

interface PublishTemplateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  book: PublishSourceBook;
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

/** 템플릿의 이름과 설명 */
function TemplateTextFields({
  name,
  onNameChange,
  description,
  onDescriptionChange,
  disabled,
}: {
  name: string;
  onNameChange: (value: string) => void;
  description: string;
  onDescriptionChange: (value: string) => void;
  disabled: boolean;
}) {
  const t = useT();
  const nameId = useId();
  const descriptionId = useId();
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor={nameId}>{t("procedureBooks.sharedTemplates.publish.name")}</Label>
        <Input
          id={nameId}
          value={name}
          maxLength={SHARED_TEMPLATE_NAME_MAX}
          onChange={(event) => onNameChange(event.target.value)}
          disabled={disabled}
          aria-required
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={descriptionId}>{t("procedureBooks.sharedTemplates.publish.templateDescription")}</Label>
        <textarea
          id={descriptionId}
          value={description}
          maxLength={SHARED_TEMPLATE_DESCRIPTION_MAX}
          onChange={(event) => onDescriptionChange(event.target.value)}
          disabled={disabled}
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
    </>
  );
}

/** 버전이 어긋나 게시가 거절된 뒤 게시할 내용을 다시 불러오는 상태 */
function ReloadStatus({
  reloading,
  failed,
  onReload,
}: {
  reloading: boolean;
  failed: boolean;
  onReload: () => void;
}) {
  const t = useT();
  if (reloading) {
    return (
      <p className="flex items-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {t("procedureBooks.sharedTemplates.publish.loading")}
      </p>
    );
  }
  if (!failed) return null;
  return (
    <Notice tone="error">
      <p>{t("procedureBooks.sharedTemplates.publish.loadFailed")}</p>
      <button type="button" className="font-medium underline" onClick={onReload}>
        {t("procedureBooks.sharedTemplates.retry")}
      </button>
    </Notice>
  );
}

function PublishForm({
  book,
  context,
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
  const publisherName = useWorkspaceStore(
    (state) => state.workspaces.find((workspace) => workspace.id === state.currentWorkspaceId)?.name ?? "",
  );
  const stale = reloading || reloadFailed;
  const form = usePublishTemplate({ book, context, stale, onReload, onClose, onBusyChange });
  const { review, template } = context;
  const { targets, pending } = form;

  return (
    <form
      className="flex max-h-[80vh] min-w-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        form.submit();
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
        <TemplateTextFields
          name={form.name}
          onNameChange={form.setName}
          description={form.description}
          onDescriptionChange={form.setDescription}
          disabled={pending}
        />

        <div className="space-y-2">
          <SharedTemplateReviewItems items={review.items} />
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={form.reviewed}
              disabled={pending || stale}
              onChange={(event) => form.setReviewed(event.target.checked)}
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

      {form.message && (
        <Notice tone="error">
          <p>{form.message}</p>
        </Notice>
      )}
      <ReloadStatus reloading={reloading} failed={reloadFailed} onReload={onReload} />

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={!form.canPublish}>
          {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {pending
            ? t("procedureBooks.sharedTemplates.publish.submitting")
            : t("procedureBooks.sharedTemplates.publish.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}
