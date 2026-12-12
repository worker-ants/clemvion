"use client";

import { use, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  Loader2,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmModal } from "@/components/ui/confirm-modal";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RoleGate } from "@/components/auth/role-gate";
import { ApproveDialog } from "@/components/procedure-book/approve-dialog";
import { CheckResultsPanel } from "@/components/procedure-book/check-results-panel";
import {
  GuidesView,
  OntologyView,
  ProceduresView,
  ToolsView,
} from "@/components/procedure-book/definition-views";
import { ImportDialog } from "@/components/procedure-book/import-dialog";
import { ProcedureBookBadges } from "@/components/procedure-book/procedure-book-badges";
import { readProcedureBookError } from "@/components/procedure-book/procedure-book-errors";
import { useIssueNavigation } from "@/components/procedure-book/use-issue-navigation";
import { useProcedureBookDetail } from "@/components/procedure-book/use-procedure-book-detail";
import { UsagesPanel } from "@/components/procedure-book/usages-panel";
import { ProcedureBookVersionHistoryPanel } from "@/components/procedure-book/version-history-panel";
import { useT } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { formatDate } from "@/lib/utils/date";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildWorkspaceHref } from "@/lib/workspace/href";

type DetailTab =
  | "procedures"
  | "ontology"
  | "tools"
  | "guides"
  | "check"
  | "versions"
  | "usages";

/**
 * 절차집 상세(CLE-SOP-BOOK-UI 「상세」, REQ-SOPBOOK-032 · 033).
 *
 * 탭 안의 정의는 지금 읽기 전용으로 보인다. 폼 편집 · 저장 · 바인딩 편집기는 각자의 Task 가 이 화면에 붙인다.
 */
export default function ProcedureBookDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const t = useT();
  const router = useRouter();
  const slug = useWorkspaceSlug();
  const locale = useLocaleStore((s) => s.locale);
  const { tab, setTab, selectIssue } = useIssueNavigation<DetailTab>("procedures");
  const [showApprove, setShowApprove] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  const {
    canEdit,
    detailQuery,
    book,
    checkQuery,
    usagesQuery,
    definition,
    issues,
    reload,
    invalidateBook,
    applySaveResult,
    showCheckResult,
    exportMutation,
    deleteMutation,
  } = useProcedureBookDetail({
    id,
    onShowTab: setTab,
    onDeleteSettled: () => setShowDelete(false),
    onDeleted: () => router.push(buildWorkspaceHref(slug, "/procedure-books")),
  });

  if (detailQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-[hsl(var(--muted-foreground))]" />
      </div>
    );
  }
  if (detailQuery.isError || !book || !definition) {
    const notFound = readProcedureBookError(detailQuery.error).status === 404;
    return (
      <div className="space-y-4">
        <BackLink slug={slug} label={t("procedureBooks.detail.back")} />
        <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
          {notFound ? t("procedureBooks.detail.notFound") : t("procedureBooks.detail.loadFailed")}
        </p>
      </div>
    );
  }

  const check = checkQuery.data;
  return (
    <div className="space-y-6">
      <BackLink slug={slug} label={t("procedureBooks.detail.back")} />

      <header className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold">{book.name}</h1>
              <span className="font-mono text-sm text-[hsl(var(--muted-foreground))]">
                {book.latestVersion
                  ? `v${book.latestVersion.version}`
                  : t("procedureBooks.detail.notApproved")}
              </span>
              <ProcedureBookBadges book={book} />
            </div>
            {book.description && (
              <p className="text-sm text-[hsl(var(--muted-foreground))]">{book.description}</p>
            )}
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              {t("procedureBooks.detail.updated", {
                date: formatDate(book.updatedAt, "datetime", locale),
                name: book.updatedBy.name,
              })}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <RoleGate minRole="editor">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setTab("check");
                  void checkQuery.refetch();
                }}
                disabled={checkQuery.isFetching}
              >
                {checkQuery.isFetching ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                )}
                {t("procedureBooks.detail.actions.check")}
              </Button>
              <Button size="sm" onClick={() => setShowApprove(true)}>
                <ShieldCheck className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {t("procedureBooks.detail.actions.approve")}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setShowImport(true)}>
                <Upload className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {t("procedureBooks.detail.actions.import")}
              </Button>
            </RoleGate>
            <Button
              variant="outline"
              size="sm"
              onClick={() => exportMutation.mutate(book.name)}
              disabled={exportMutation.isPending}
            >
              <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {t("procedureBooks.detail.actions.export")}
            </Button>
            <RoleGate minRole="editor">
              <Button
                variant="outline"
                size="sm"
                className="text-[hsl(var(--destructive))]"
                onClick={() => setShowDelete(true)}
              >
                <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {t("procedureBooks.detail.actions.delete")}
              </Button>
            </RoleGate>
          </div>
        </div>
        {book.latestVersion?.needsReapproval && (
          <div
            className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"
            data-testid="needs-reapproval-notice"
          >
            <p>{t("procedureBooks.badges.needsReapprovalHint")}</p>
            <p className="mt-1">{t("procedureBooks.badges.needsReapprovalDetail")}</p>
          </div>
        )}
      </header>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="procedures">{t("procedureBooks.detail.tabs.procedures")}</TabsTrigger>
          <TabsTrigger value="ontology">{t("procedureBooks.detail.tabs.ontology")}</TabsTrigger>
          <TabsTrigger value="tools">{t("procedureBooks.detail.tabs.tools")}</TabsTrigger>
          <TabsTrigger value="guides">{t("procedureBooks.detail.tabs.guides")}</TabsTrigger>
          <TabsTrigger value="check">
            {t("procedureBooks.detail.tabs.check")}
            {check && (
              <span
                className="ml-1.5 text-xs text-[hsl(var(--muted-foreground))]"
                data-testid="check-tab-counts"
              >
                {t("procedureBooks.detail.checkCounts", {
                  errors: check.errorCount,
                  warnings: check.warningCount,
                })}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="versions">{t("procedureBooks.detail.tabs.versions")}</TabsTrigger>
          <TabsTrigger value="usages">{t("procedureBooks.detail.tabs.usages")}</TabsTrigger>
        </TabsList>
        <TabsContent value="procedures">
          <ProceduresView definition={definition} issues={issues} />
        </TabsContent>
        <TabsContent value="ontology">
          <OntologyView definition={definition} issues={issues} />
        </TabsContent>
        <TabsContent value="tools">
          <ToolsView definition={definition} issues={issues} />
        </TabsContent>
        <TabsContent value="guides">
          <GuidesView definition={definition} issues={issues} />
        </TabsContent>
        <TabsContent value="check">
          {canEdit ? (
            <CheckResultsPanel
              result={check}
              isRunning={checkQuery.isFetching}
              isError={checkQuery.isError}
              onSelect={selectIssue}
            />
          ) : (
            <p className="py-6 text-sm text-[hsl(var(--muted-foreground))]">
              {t("procedureBooks.check.editorOnly")}
            </p>
          )}
        </TabsContent>
        <TabsContent value="versions">
          <ProcedureBookVersionHistoryPanel book={book} onRestored={applySaveResult} onReload={reload} />
        </TabsContent>
        <TabsContent value="usages">
          <UsagesPanel
            usages={usagesQuery.data}
            isLoading={usagesQuery.isLoading}
            isError={usagesQuery.isError}
          />
        </TabsContent>
      </Tabs>

      <ApproveDialog
        open={showApprove}
        onOpenChange={setShowApprove}
        book={book}
        onApproved={() => {
          reload();
          invalidateBook();
        }}
        onCheckFailed={showCheckResult}
        onReload={reload}
      />
      <ImportDialog
        open={showImport}
        onOpenChange={setShowImport}
        book={book}
        onImported={applySaveResult}
        onReload={reload}
      />
      <ConfirmModal
        open={showDelete}
        title={t("procedureBooks.detail.deleteTitle")}
        message={t("procedureBooks.detail.deleteMessage", { name: book.name })}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        onCancel={() => setShowDelete(false)}
        onConfirm={() => deleteMutation.mutate()}
        pending={deleteMutation.isPending}
        destructive
      />
    </div>
  );
}

function BackLink({ slug, label }: { slug: string | null; label: string }) {
  return (
    <Link
      href={buildWorkspaceHref(slug, "/procedure-books")}
      className="inline-flex items-center gap-1 text-sm text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {label}
    </Link>
  );
}
