"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle, Info, Loader2 } from "lucide-react";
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
import { Label } from "@/components/ui/label";
import { useT } from "@/lib/i18n";
import { translateProcedureBookCheckIssue } from "@/lib/i18n/procedure-book-check-labels";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildWorkspaceHref } from "@/lib/workspace/href";
import {
  PROCEDURE_BOOK_ERROR_CODES,
  procedureBookCheckQueryKey,
  procedureBookUsagesQueryKey,
  procedureBooksApi,
  type ProcedureBookApproveResult,
  type ProcedureBookCheckResult,
  type ProcedureBookDetail,
} from "@/lib/api/procedure-books";
import { readProcedureBookError } from "./procedure-book-errors";

/** 승인 메모 상한. 서버 `ApproveProcedureBookDto.note` 의 maxLength 와 같다. */
export const APPROVE_NOTE_MAX = 500;

interface ApproveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  book: ProcedureBookDetail;
  onApproved: (result: ProcedureBookApproveResult) => void;
  /** 승인 검증에 오류가 있어 대화상자를 닫고 승인 검증 탭으로 옮길 때. */
  onCheckFailed: (check: ProcedureBookCheckResult | undefined) => void;
  /** 다른 요청이 초안을 먼저 바꿔 다시 불러와야 할 때. */
  onReload: () => void;
  /** 편집 폼에 저장하지 않은 변경이 있다. 승인은 저장된 초안만 하므로 먼저 저장하라고 안내하고 막는다. */
  hasUnsavedChanges?: boolean;
}

/**
 * 승인 대화상자(CLE-SOP-BOOK-UI 「승인 대화상자」). 저장된 초안만 승인한다.
 *
 * 편집 폼에 저장하지 않은 변경이 있으면 「먼저 저장하라」고 안내하고 승인 버튼을 끈다.
 */
export function ApproveDialog(props: ApproveDialogProps) {
  const { open, onOpenChange } = props;
  // 승인 요청 중에는 닫기 버튼 · 바깥 클릭 · Esc 로 닫지 않는다. 임베딩 계산이 끝나야 응답이 온다.
  const [busy, setBusy] = useState(false);
  const handleOpenChange = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-lg">
        {open && (
          <ApproveDialogBody {...props} onOpenChange={onOpenChange} onBusyChange={setBusy} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Notice({
  tone,
  children,
}: {
  tone: "error" | "warning" | "info";
  children: React.ReactNode;
}) {
  const Icon = tone === "error" ? AlertCircle : tone === "warning" ? AlertTriangle : Info;
  const color =
    tone === "error"
      ? "border-[hsl(var(--destructive)/0.4)] bg-[hsl(var(--destructive)/0.06)] text-[hsl(var(--destructive))]"
      : tone === "warning"
        ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"
        : "border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.5)] text-[hsl(var(--foreground))]";
  return (
    <div
      role={tone === "error" ? "alert" : undefined}
      className={`flex gap-2 rounded-md border p-3 text-sm ${color}`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 space-y-1">{children}</div>
    </div>
  );
}

function ApproveDialogBody({
  onOpenChange,
  book,
  onApproved,
  onCheckFailed,
  onReload,
  hasUnsavedChanges = false,
  onBusyChange,
}: ApproveDialogProps & { onBusyChange: (busy: boolean) => void }) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const slug = useWorkspaceSlug();
  const noteId = useId();
  const [note, setNote] = useState("");
  const [modelMissing, setModelMissing] = useState(false);
  const [embeddingFailed, setEmbeddingFailed] = useState(false);
  const [conflict, setConflict] = useState(false);

  // 대화상자를 열 때마다 지금 저장된 초안을 다시 검증한다.
  const checkQuery = useQuery({
    queryKey: procedureBookCheckQueryKey(book.id, book.draft.revision),
    queryFn: () => procedureBooksApi.check(book.id),
    refetchOnMount: "always",
  });
  const usagesQuery = useQuery({
    queryKey: procedureBookUsagesQueryKey(book.id),
    queryFn: () => procedureBooksApi.usages(book.id),
  });

  const approve = useMutation({
    mutationFn: () =>
      procedureBooksApi.approve(book.id, {
        expectedRevision: book.draft.revision,
        note: note.trim() || undefined,
      }),
    onMutate: () => {
      onBusyChange(true);
      setEmbeddingFailed(false);
      setConflict(false);
    },
    onSettled: () => onBusyChange(false),
    onSuccess: (result) => {
      toast.success(
        result.created
          ? t("procedureBooks.approve.created", { version: result.version.version })
          : t("procedureBooks.approve.existing", { version: result.version.version }),
      );
      onApproved(result);
      onOpenChange(false);
    },
    onError: (error) => {
      const { status, code, check } = readProcedureBookError(error);
      if (code === PROCEDURE_BOOK_ERROR_CODES.checkFailed) {
        toast.error(t("procedureBooks.approve.checkErrorsClosed"));
        onCheckFailed(check);
        onOpenChange(false);
      } else if (code === PROCEDURE_BOOK_ERROR_CODES.modelConfigNotFound) {
        setModelMissing(true);
      } else if (code === PROCEDURE_BOOK_ERROR_CODES.embeddingFailed || status === 502) {
        setEmbeddingFailed(true);
      } else if (code === PROCEDURE_BOOK_ERROR_CODES.revisionConflict) {
        setConflict(true);
      } else {
        toast.error(t("procedureBooks.approve.failed"));
      }
    },
  });

  const check = checkQuery.data;
  const embeddingReady = book.embeddingConfigured && !modelMissing;
  const hasErrors = (check?.errorCount ?? 0) > 0;
  const canApprove =
    embeddingReady &&
    !!check &&
    !hasErrors &&
    !checkQuery.isFetching &&
    !conflict &&
    !hasUnsavedChanges;
  const warnings = check?.issues.filter((issue) => issue.severity === "warning") ?? [];
  const pending = approve.isPending;

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>{t("procedureBooks.approve.title")}</DialogTitle>
        <DialogDescription>{t("procedureBooks.approve.description")}</DialogDescription>
      </DialogHeader>

      {hasUnsavedChanges && (
        <Notice tone="warning">
          <p data-testid="approve-unsaved-notice">{t("procedureBooks.approve.unsavedChanges")}</p>
        </Notice>
      )}

      {!embeddingReady && (
        <Notice tone="error">
          <p>{t("procedureBooks.approve.embeddingMissing")}</p>
          <Link
            href={buildWorkspaceHref(slug, "/models")}
            className="inline-block font-medium underline"
          >
            {t("procedureBooks.approve.openModels")}
          </Link>
        </Notice>
      )}

      {book.latestVersion?.needsReapproval && (
        <Notice tone="warning">
          <p>{t("procedureBooks.approve.reapproval")}</p>
        </Notice>
      )}

      {checkQuery.isFetching && !check ? (
        <p className="flex items-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {t("procedureBooks.approve.checking")}
        </p>
      ) : checkQuery.isError && !check ? (
        <Notice tone="error">
          <p>{t("procedureBooks.approve.checkFailed")}</p>
        </Notice>
      ) : check && hasErrors ? (
        <Notice tone="error">
          <p>{t("procedureBooks.approve.hasErrors", { count: check.errorCount })}</p>
          <button
            type="button"
            className="font-medium underline"
            onClick={() => {
              onCheckFailed(check);
              onOpenChange(false);
            }}
          >
            {t("procedureBooks.approve.showErrors")}
          </button>
        </Notice>
      ) : check ? (
        <div className="space-y-1.5" data-testid="approve-warnings">
          <p className="text-sm font-medium">
            {warnings.length > 0
              ? t("procedureBooks.approve.warnings", { count: warnings.length })
              : t("procedureBooks.approve.noWarnings")}
          </p>
          {warnings.length > 0 && (
            <ul className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-[hsl(var(--border))] p-2 text-xs">
              {warnings.map((issue, index) => (
                <li key={`${issue.code}-${issue.target}-${index}`}>
                  <span className="font-mono text-[hsl(var(--muted-foreground))]">
                    {issue.target}
                  </span>{" "}
                  {translateProcedureBookCheckIssue(issue, locale)}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <p className="text-sm text-[hsl(var(--muted-foreground))]">
        {usagesQuery.isError
          ? t("procedureBooks.approve.usagesUnknown")
          : usagesQuery.data
            ? t("procedureBooks.approve.usages", { count: usagesQuery.data.length })
            : null}
      </p>

      <Notice tone="info">
        <p>{t("procedureBooks.approve.conversations")}</p>
      </Notice>

      <div className="space-y-1.5">
        <Label htmlFor={noteId}>{t("procedureBooks.approve.note")}</Label>
        <textarea
          id={noteId}
          value={note}
          maxLength={APPROVE_NOTE_MAX}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t("procedureBooks.approve.notePlaceholder")}
          disabled={pending}
          rows={3}
          className="w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] disabled:opacity-50"
        />
        <p className="text-right text-xs text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.approve.noteCount", {
            count: note.length,
            max: APPROVE_NOTE_MAX,
          })}
        </p>
      </div>

      {embeddingFailed && (
        <Notice tone="error">
          <p>{t("procedureBooks.approve.embeddingFailed")}</p>
        </Notice>
      )}
      {conflict && (
        <Notice tone="error">
          <p>{t("procedureBooks.detail.revisionConflict")}</p>
          <button
            type="button"
            className="font-medium underline"
            onClick={() => {
              onReload();
              onOpenChange(false);
            }}
          >
            {t("procedureBooks.detail.reload")}
          </button>
        </Notice>
      )}

      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
          {t("common.cancel")}
        </Button>
        <Button onClick={() => approve.mutate()} disabled={!canApprove || pending}>
          {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {pending ? t("procedureBooks.approve.submitting") : t("procedureBooks.approve.submit")}
        </Button>
      </DialogFooter>
    </div>
  );
}
