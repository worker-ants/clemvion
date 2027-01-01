"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Download, History, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmModal } from "@/components/ui/confirm-modal";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useHasRole } from "@/components/auth/role-gate";
import { useT } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { formatDate } from "@/lib/utils/date";
import { downloadBlob } from "@/lib/utils/download-blob";
import {
  PROCEDURE_BOOK_ERROR_CODES,
  procedureBookExportFileName,
  procedureBookVersionQueryKey,
  procedureBookVersionsQueryKey,
  procedureBooksApi,
  type ProcedureBookDetail,
  type ProcedureBookSaveResult,
} from "@/lib/api/procedure-books";
import { CheckResultsPanel } from "./check-results-panel";
import { indexIssues, readDefinition } from "./definition-model";
import { DefinitionGraphTab } from "./definition-graph-tab";
import { GuidesView, OntologyView, ProceduresView, ToolsView } from "./definition-views";
import { TruncatedIssuesNotice } from "./truncated-issues-notice";
import { useIssueNavigation } from "./use-issue-navigation";
import { readProcedureBookError } from "./procedure-book-errors";

const PAGE_SIZE = 20;

/**
 * 버전 이력 탭(CLE-SOP-BOOK-UI 「버전 이력」). 버전을 고르면 그 정의를 상세와 같은 탭 구성으로
 * 읽기 전용으로 보인다. 「초안으로 불러오기」는 편집자 이상에게만 보인다.
 */
export function ProcedureBookVersionHistoryPanel({
  book,
  onRestored,
  onReload,
}: {
  book: Pick<ProcedureBookDetail, "id" | "name" | "draft">;
  onRestored: (result: ProcedureBookSaveResult) => void;
  onReload: () => void;
}) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const canEdit = useHasRole("editor");
  const [page, setPage] = useState(1);
  const [viewing, setViewing] = useState<number | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<number | null>(null);

  const versionsQuery = useQuery({
    queryKey: procedureBookVersionsQueryKey(book.id, { page, limit: PAGE_SIZE }),
    queryFn: () => procedureBooksApi.listVersions(book.id, { page, limit: PAGE_SIZE }),
    placeholderData: (prev) => prev,
  });

  const exportMutation = useMutation({
    mutationFn: async (version: number) => ({
      blob: await procedureBooksApi.exportYaml(book.id, version),
      fileName: procedureBookExportFileName(book.name, version),
    }),
    onSuccess: ({ blob, fileName }) => {
      downloadBlob(blob, fileName);
      toast.success(t("procedureBooks.detail.exported", { fileName }));
    },
    onError: () => toast.error(t("procedureBooks.detail.exportFailed")),
  });

  const restoreMutation = useMutation({
    mutationFn: (version: number) =>
      procedureBooksApi.restoreVersion(book.id, version, {
        expectedRevision: book.draft.revision,
      }),
    onSuccess: (result, version) => {
      toast.success(t("procedureBooks.versions.restored", { version }));
      setRestoreTarget(null);
      onRestored(result);
    },
    onError: (error) => {
      setRestoreTarget(null);
      if (readProcedureBookError(error).code === PROCEDURE_BOOK_ERROR_CODES.revisionConflict) {
        toast.error(t("procedureBooks.detail.revisionConflict"), {
          action: { label: t("procedureBooks.detail.reload"), onClick: onReload },
        });
      } else {
        toast.error(t("procedureBooks.versions.restoreFailed"));
      }
    },
  });

  if (viewing !== null) {
    return (
      <VersionView
        bookId={book.id}
        version={viewing}
        onBack={() => setViewing(null)}
        onExport={() => exportMutation.mutate(viewing)}
        exporting={exportMutation.isPending}
      />
    );
  }

  const versions = versionsQuery.data?.items ?? [];
  return (
    <div className="space-y-4">
      <ConfirmModal
        open={restoreTarget !== null}
        title={t("procedureBooks.versions.restoreTitle")}
        message={t("procedureBooks.versions.restoreMessage", { version: restoreTarget ?? 0 })}
        confirmLabel={t("procedureBooks.versions.restore")}
        cancelLabel={t("common.cancel")}
        onCancel={() => setRestoreTarget(null)}
        onConfirm={() => restoreTarget !== null && restoreMutation.mutate(restoreTarget)}
        pending={restoreMutation.isPending}
      />

      {versionsQuery.isLoading ? (
        <div className="flex justify-center py-10">
          <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" />
        </div>
      ) : versionsQuery.isError ? (
        <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
          {t("procedureBooks.versions.loadFailed")}
        </p>
      ) : versions.length === 0 ? (
        <EmptyState icon={History} title={t("procedureBooks.versions.empty")} />
      ) : (
        <>
          <div className="overflow-x-auto rounded-md border border-[hsl(var(--border))]">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))] text-left">
                  <th className="px-3 py-2 font-medium">{t("procedureBooks.versions.columns.version")}</th>
                  <th className="px-3 py-2 font-medium">{t("procedureBooks.versions.columns.approvedBy")}</th>
                  <th className="px-3 py-2 font-medium">{t("procedureBooks.versions.columns.approvedAt")}</th>
                  <th className="px-3 py-2 font-medium">{t("procedureBooks.versions.columns.note")}</th>
                  <th className="px-3 py-2 font-medium">{t("procedureBooks.versions.columns.warnings")}</th>
                  <th className="px-3 py-2 font-medium">{t("procedureBooks.versions.columns.embeddingModel")}</th>
                  <th className="px-3 py-2 text-right font-medium">
                    <span className="sr-only">{t("procedureBooks.versions.columns.actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {versions.map((item) => (
                  <tr
                    key={item.versionId}
                    className="border-b border-[hsl(var(--border))] last:border-b-0"
                    data-testid={`version-row-${item.version}`}
                  >
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        className="font-mono font-medium hover:underline"
                        onClick={() => setViewing(item.version)}
                      >
                        v{item.version}
                      </button>
                    </td>
                    <td className="px-3 py-2">{item.approvedBy.name}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {formatDate(item.approvedAt, "datetime", locale)}
                    </td>
                    <td className="max-w-xs px-3 py-2">
                      <span className="line-clamp-2 break-words">{item.note || "—"}</span>
                    </td>
                    <td className="px-3 py-2">{item.warningCount}</td>
                    <td className="px-3 py-2 font-mono text-xs">{item.embeddingModel}</td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={() => setViewing(item.version)}>
                          {t("procedureBooks.versions.view")}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => exportMutation.mutate(item.version)}
                          disabled={exportMutation.isPending}
                        >
                          <Download className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                          {t("procedureBooks.versions.export")}
                        </Button>
                        {canEdit && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setRestoreTarget(item.version)}
                          >
                            {t("procedureBooks.versions.restore")}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(versionsQuery.data?.totalPages ?? 1) > 1 && (
            <Pagination
              page={page}
              totalPages={versionsQuery.data?.totalPages ?? 1}
              onPageChange={setPage}
            />
          )}
        </>
      )}
    </div>
  );
}

function VersionView({
  bookId,
  version,
  onBack,
  onExport,
  exporting,
}: {
  bookId: string;
  version: number;
  onBack: () => void;
  onExport: () => void;
  exporting: boolean;
}) {
  const t = useT();
  const versionQuery = useQuery({
    queryKey: procedureBookVersionQueryKey(bookId, version),
    queryFn: () => procedureBooksApi.getVersion(bookId, version),
  });
  const detail = versionQuery.data;
  const definition = detail ? readDefinition(detail.definition) : null;
  const issues = indexIssues(detail?.warnings);
  const [tab, setTab] = useState("procedures");
  const { selectIssue, openItem } = useIssueNavigation(tab, setTab);

  return (
    <div className="space-y-4" data-testid="version-view">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft className="mr-1 h-4 w-4" aria-hidden="true" />
            {t("procedureBooks.versions.backToList")}
          </Button>
          <h3 className="text-sm font-semibold">
            {t("procedureBooks.versions.viewing", { version })}
          </h3>
        </div>
        <Button variant="outline" size="sm" onClick={onExport} disabled={exporting}>
          <Download className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
          {t("procedureBooks.versions.export")}
        </Button>
      </div>

      {versionQuery.isLoading ? (
        <div className="flex justify-center py-10">
          <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" />
        </div>
      ) : versionQuery.isError || !detail || !definition ? (
        <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
          {t("procedureBooks.versions.versionLoadFailed")}
        </p>
      ) : (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="procedures">{t("procedureBooks.detail.tabs.procedures")}</TabsTrigger>
            <TabsTrigger value="graph">{t("procedureBooks.detail.tabs.graph")}</TabsTrigger>
            <TabsTrigger value="ontology">{t("procedureBooks.detail.tabs.ontology")}</TabsTrigger>
            <TabsTrigger value="tools">{t("procedureBooks.detail.tabs.tools")}</TabsTrigger>
            <TabsTrigger value="guides">{t("procedureBooks.detail.tabs.guides")}</TabsTrigger>
            <TabsTrigger value="warnings">
              {t("procedureBooks.versions.warningsTab")} {detail.warningCount}
            </TabsTrigger>
          </TabsList>
          <TruncatedIssuesNotice
            total={detail.warningCount}
            shown={detail.warnings.length}
            warningsOnly
            marked
          />
          <TabsContent value="procedures">
            <ProceduresView definition={definition} issues={issues} />
          </TabsContent>
          <TabsContent value="graph">
            {/* 옛 버전은 역할과 상관없이 읽기 전용 그래프로 본다(CLE-SOP-BOOK-UI-GRAPH 「탭과 그리는 정의」). */}
            <DefinitionGraphTab definition={detail.definition} issues={detail.warnings} onOpenInTab={openItem} />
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
          <TabsContent value="warnings">
            {detail.warningCount === 0 ? (
              <p className="py-6 text-sm text-[hsl(var(--muted-foreground))]">
                {t("procedureBooks.versions.noWarnings")}
              </p>
            ) : (
              <CheckResultsPanel
                result={{
                  ok: true,
                  errorCount: 0,
                  warningCount: detail.warningCount,
                  issues: detail.warnings,
                }}
                onSelect={selectIssue}
              />
            )}
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
