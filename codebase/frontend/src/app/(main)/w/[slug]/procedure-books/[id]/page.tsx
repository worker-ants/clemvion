"use client";

import { use, useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  FileText,
  Loader2,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmModal } from "@/components/ui/confirm-modal";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RoleGate } from "@/components/auth/role-gate";
import { SopApprovalRequestsPanel } from "@/components/procedure-book/approval-requests-panel";
import { ApproveDialog } from "@/components/procedure-book/approve-dialog";
import { AuthoringPanel } from "@/components/procedure-book/authoring-panel";
import { CheckResultsPanel } from "@/components/procedure-book/check-results-panel";
import {
  GuidesEditor,
  OntologyEditor,
  ProceduresEditor,
  ToolsEditor,
} from "@/components/procedure-book/definition-editors";
import { DefinitionErrorList } from "@/components/procedure-book/definition-error-list";
import { indexIssues } from "@/components/procedure-book/definition-model";
import {
  GuidesView,
  OntologyView,
  ProceduresView,
  ToolsView,
} from "@/components/procedure-book/definition-views";
import { DefinitionGraphTab } from "@/components/procedure-book/definition-graph-tab";
import { RenameIdDialog, SaveConflictDialog } from "@/components/procedure-book/editor-dialogs";
import { FieldErrorContext } from "@/components/procedure-book/form-fields";
import { addItem, newItem } from "@/components/procedure-book/definition-edit";
import { ImportDialog } from "@/components/procedure-book/import-dialog";
import type { InboxAddHandler } from "@/components/procedure-book/inbox-group-card";
import { SopInboxPanel } from "@/components/procedure-book/inbox-panel";
import { InboxReference } from "@/components/procedure-book/inbox-reference";
import { ProcedureBookBadges } from "@/components/procedure-book/procedure-book-badges";
import { readProcedureBookError } from "@/components/procedure-book/procedure-book-errors";
import { PublishTemplateButton } from "@/components/procedure-book/publish-template-button";
import { SopScenarioPanel } from "@/components/procedure-book/scenario-panel";
import { SharedTemplateOrigin } from "@/components/procedure-book/shared-template-origin";
import { TruncatedIssuesNotice } from "@/components/procedure-book/truncated-issues-notice";
import { useDetailTab } from "@/components/procedure-book/use-detail-tab";
import { useIssueNavigation } from "@/components/procedure-book/use-issue-navigation";
import { useDefinitionEditor } from "@/components/procedure-book/use-definition-editor";
import { useProcedureBookDetail } from "@/components/procedure-book/use-procedure-book-detail";
import { UsagesPanel } from "@/components/procedure-book/usages-panel";
import { ProcedureBookVersionHistoryPanel } from "@/components/procedure-book/version-history-panel";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { useT } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { formatDate } from "@/lib/utils/date";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildWorkspaceHref } from "@/lib/workspace/href";

type DefinitionTab = "procedures" | "ontology" | "tools" | "guides";
const DEFINITION_TABS: readonly DefinitionTab[] = ["procedures", "ontology", "tools", "guides"];

/** 검증 결과나 항목 옆 표시를 보이는 탭. 결과가 일부만 실렸다는 안내도 여기서만 보인다. */
const ISSUE_TABS: ReadonlySet<string> = new Set([...DEFINITION_TABS, "graph", "check"]);

/** 검증 결과가 없을 때 그래프에 넘기는 빈 목록. 렌더마다 같은 배열이라 그래프를 다시 만들지 않는다. */
const NO_ISSUES: ProcedureBookCheckIssue[] = [];

/** 화면에 놓인 순서다. 주소의 `tab` 쿼리가 이 값이다. */
const DETAIL_TABS = [
  "procedures",
  "graph",
  "ontology",
  "tools",
  "guides",
  "check",
  "versions",
  "usages",
  "inbox",
  "scenarios",
  "approvals",
] as const;
type DetailTab = (typeof DETAIL_TABS)[number];

/**
 * 절차집 상세(CLE-SOP-BOOK-UI 「상세」, REQ-SOPBOOK-032 · 033).
 *
 * 편집자는 절차 · 개념 체계 · 도구 · 안내 문서 탭에서 정의를 폼으로 고치고 저장 버튼으로 초안을 저장한다
 * (REQ-SOPBOOK-030). 정의 탭은 탭을 옮겨도 고치던 칸이 남도록 늘 그려 두고 감춘다. 뷰어는 읽기 전용 보기를 본다.
 * 「그래프」 탭은 같은 편집 상태를 그래프로 그리고 같은 동작 묶음으로 고친다(CLE-SOP-BOOK-UI-GRAPH,
 * REQ-SOPBOOK-041~046). 끌어 옮긴 위치 · 고른 항목은 탭을 보는 동안만 두므로 감출 때 그리지 않는다.
 * 바인딩 편집기는 따로 붙인다.
 * 「보강함」 탭은 처음 열 때 불러오고 그 뒤로는 고른 조건이 남도록 그려 두고 감춘다(CLE-SOP-INBOX). 「시나리오」 탭도
 * 처음 열 때 불러오고 적던 시나리오가 남도록 그려 두고 감춘다(CLE-SOP-SCENARIO). 「고객 요청 승인」 탭도 같고 감춘
 * 동안에는 다시 불러오지 않는다(CLE-SOP-APPROVAL). 「문서에서 초안 만들기」 패널은 고른 제안을 같은 편집 상태에
 * 더한다(CLE-SOP-AUTHOR).
 * 고른 탭은 주소의 `tab` 쿼리에 둔다. 승인을 기다리는 요청의 알림이 `?tab=approvals&request=<ID>` 로 연다.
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
  const { tab, openTab, approvalRequestId, closeApprovalRequest } = useDetailTab(DETAIL_TABS);
  const { selectIssue, openItem } = useIssueNavigation(tab, openTab);
  // 처음 열 때 불러오는 탭이 있다. 주소로 바로 열 수도 있어 누른 때가 아니라 보인 탭으로 센다.
  const [openedTabs, setOpenedTabs] = useState<ReadonlySet<DetailTab>>(() => new Set([tab]));
  if (!openedTabs.has(tab)) setOpenedTabs(new Set([...openedTabs, tab]));
  const [showApprove, setShowApprove] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showAuthoring, setShowAuthoring] = useState(false);
  const [inboxReference, setInboxReference] = useState<{
    tab: DefinitionTab;
    texts: string[];
  } | null>(null);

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
    invalidateInbox,
    applySaveResult,
    showCheckResult,
    exportMutation,
    deleteMutation,
  } = useProcedureBookDetail({
    id,
    onShowTab: openTab,
    onDeleteSettled: () => setShowDelete(false),
    onDeleted: () => router.push(buildWorkspaceHref(slug, "/procedure-books")),
  });
  const editor = useDefinitionEditor({ book, onSaved: applySaveResult });
  const closeAuthoring = useCallback(() => setShowAuthoring(false), []);
  // 저장하지 않은 변경까지 검증했으면 그 결과를, 아니면 저장된 초안의 검증 결과를 보인다.
  const check = editor.localCheck ?? checkQuery.data;
  const activeIssues = useMemo(
    () => (editor.localCheck ? indexIssues(editor.localCheck.issues) : issues),
    [editor.localCheck, issues],
  );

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

  // 정의 탭 넷(절차 · 개념 체계 · 도구 · 안내 문서)의 편집 폼에 넘길 것. 동작 묶음(`actions`)은 렌더마다 같아 항목 카드의 memo 가 유지된다.
  const editorProps = {
    definition: editor.definition ?? book.draft.definition,
    actions: editor.actions,
    issues: activeIssues,
  };
  /** 가져오기 · 옛 버전 불러오기는 초안을 통째로 바꾸므로 고치던 내용을 버리고 새 초안을 싣는다. */
  const replaceDraft = (result: Parameters<typeof applySaveResult>[0]) => {
    editor.discard();
    applySaveResult(result);
  };
  /** 보강함의 「개념 추가」 · 「절차 추가」. 탭의 「추가」 버튼과 같은 항목을 더하고 그 카드로 옮긴다. */
  const addFromInbox: InboxAddHandler = (kind, texts) => {
    const [collection, itemKind, target] =
      kind === "concept"
        ? (["instances", "instance", "ontology"] as const)
        : (["procedures", "procedure", "procedures"] as const);
    const item = newItem(editorProps.definition, collection);
    if (!item) return;
    editor.actions.update((current) => addItem(current, collection, item));
    setInboxReference(texts.length > 0 ? { tab: target, texts } : null);
    openItem(itemKind, String(item.id));
  };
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
            <SharedTemplateOrigin origin={book.sharedTemplate} />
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
                size="sm"
                onClick={editor.saveDraft}
                disabled={!editor.canSave}
                data-testid="procedure-book-save"
              >
                {editor.isSaving ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="mr-1.5 h-4 w-4" aria-hidden="true" />
                )}
                {editor.isSaving ? t("procedureBooks.editor.saving") : t("procedureBooks.editor.save")}
              </Button>
              {editor.dirty && (
                <Button variant="outline" size="sm" onClick={editor.discard} disabled={editor.isSaving}>
                  {t("procedureBooks.editor.discard")}
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  openTab("check");
                  if (editor.dirty) editor.checkDraft();
                  else void checkQuery.refetch();
                }}
                disabled={checkQuery.isFetching || editor.isChecking}
              >
                {checkQuery.isFetching || editor.isChecking ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                )}
                {t("procedureBooks.detail.actions.check")}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setShowApprove(true)}>
                <ShieldCheck className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {t("procedureBooks.detail.actions.approve")}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setShowAuthoring(true)}>
                <FileText className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {t("procedureBooks.authoring.title")}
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
            <RoleGate minRole="admin">
              <PublishTemplateButton book={book} />
            </RoleGate>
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
        {canEdit && editor.dirty && (
          <p
            className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"
            data-testid="procedure-book-unsaved"
          >
            {t("procedureBooks.editor.unsaved")}
            {editor.hasFieldErrors && ` · ${t("procedureBooks.editor.fieldErrorsBlocked")}`}
          </p>
        )}
        {canEdit && editor.saveErrors && (
          <div role="alert" className="space-y-1">
            <DefinitionErrorList {...editor.saveErrors} />
          </div>
        )}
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

      <Tabs value={tab} onValueChange={openTab}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="procedures">{t("procedureBooks.detail.tabs.procedures")}</TabsTrigger>
          <TabsTrigger value="graph">{t("procedureBooks.detail.tabs.graph")}</TabsTrigger>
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
          <TabsTrigger value="inbox">{t("procedureBooks.detail.tabs.inbox")}</TabsTrigger>
          <TabsTrigger value="scenarios">{t("procedureBooks.detail.tabs.scenarios")}</TabsTrigger>
          <TabsTrigger value="approvals">{t("procedureBooks.detail.tabs.approvals")}</TabsTrigger>
        </TabsList>
        {check && ISSUE_TABS.has(tab) && (
          <TruncatedIssuesNotice
            total={check.errorCount + check.warningCount}
            shown={check.issues.length}
            marked
          />
        )}
        {canEdit ? (
          <FieldErrorContext.Provider value={editor.reportFieldError}>
            {DEFINITION_TABS.map((value) => (
              <TabsContent key={`${value}-${editor.generation}`} value={value} forceMount className="data-[state=inactive]:hidden">
                {inboxReference?.tab === value && (
                  <InboxReference
                    texts={inboxReference.texts}
                    onClose={() => setInboxReference(null)}
                  />
                )}
                {value === "procedures" && <ProceduresEditor {...editorProps} />}
                {value === "ontology" && <OntologyEditor {...editorProps} />}
                {value === "tools" && <ToolsEditor {...editorProps} />}
                {value === "guides" && <GuidesEditor {...editorProps} />}
              </TabsContent>
            ))}
            <TabsContent value="graph">
              <DefinitionGraphTab
                definition={editorProps.definition}
                issues={check?.issues ?? NO_ISSUES}
                actions={editor.actions}
                formKey={editor.generation}
                onOpenInTab={openItem}
              />
            </TabsContent>
          </FieldErrorContext.Provider>
        ) : (
          <>
            <TabsContent value="procedures">
              <ProceduresView definition={definition} issues={issues} />
            </TabsContent>
            <TabsContent value="graph">
              <DefinitionGraphTab
                definition={book.draft.definition}
                issues={checkQuery.data?.issues ?? NO_ISSUES}
                onOpenInTab={openItem}
              />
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
          </>
        )}
        <TabsContent value="check">
          {canEdit ? (
            <div className="space-y-2">
              {editor.localCheck && (
                <p className="text-xs text-[hsl(var(--muted-foreground))]" data-testid="check-unsaved-note">
                  {t("procedureBooks.editor.checkedUnsaved")}
                </p>
              )}
              <CheckResultsPanel
                result={check}
                isRunning={checkQuery.isFetching || editor.isChecking}
                isError={!editor.localCheck && checkQuery.isError}
                onSelect={selectIssue}
              />
            </div>
          ) : (
            <p className="py-6 text-sm text-[hsl(var(--muted-foreground))]">
              {t("procedureBooks.check.editorOnly")}
            </p>
          )}
        </TabsContent>
        <TabsContent value="versions">
          <ProcedureBookVersionHistoryPanel book={book} onRestored={replaceDraft} onReload={reload} />
        </TabsContent>
        <TabsContent value="usages">
          <UsagesPanel
            usages={usagesQuery.data}
            isLoading={usagesQuery.isLoading}
            isError={usagesQuery.isError}
          />
        </TabsContent>
        {openedTabs.has("inbox") && (
          <TabsContent value="inbox" forceMount className="data-[state=inactive]:hidden">
            <SopInboxPanel
              bookId={id}
              hasUnapprovedChanges={book.hasUnapprovedChanges || editor.dirty}
              canAddConcept={newItem(editorProps.definition, "instances") !== null}
              onAdd={addFromInbox}
            />
          </TabsContent>
        )}
        {openedTabs.has("scenarios") && (
          <TabsContent value="scenarios" forceMount className="data-[state=inactive]:hidden">
            <SopScenarioPanel
              book={book}
              draftUnsaved={editor.dirty}
              onCheckFailed={showCheckResult}
              onReload={reload}
            />
          </TabsContent>
        )}
        {openedTabs.has("approvals") && (
          <TabsContent value="approvals" forceMount className="data-[state=inactive]:hidden">
            <SopApprovalRequestsPanel
              bookId={id}
              active={tab === "approvals"}
              approvalRequestId={approvalRequestId}
              onShowList={closeApprovalRequest}
            />
          </TabsContent>
        )}
      </Tabs>

      <ApproveDialog
        open={showApprove}
        onOpenChange={setShowApprove}
        book={book}
        onApproved={() => {
          reload();
          invalidateBook();
          invalidateInbox();
        }}
        onCheckFailed={showCheckResult}
        onReload={reload}
        hasUnsavedChanges={editor.dirty}
      />
      <ImportDialog
        open={showImport}
        onOpenChange={setShowImport}
        book={book}
        onImported={replaceDraft}
        onReload={reload}
      />
      {canEdit && (
        <AuthoringPanel
          open={showAuthoring}
          onClose={closeAuthoring}
          bookId={id}
          definition={editorProps.definition}
          draftUnsaved={editor.dirty}
          onUpdate={editor.actions.update}
        />
      )}
      <SaveConflictDialog
        open={editor.conflict}
        bookName={book.name}
        definition={editor.dirty ? editor.definition : null}
        onReload={() => {
          editor.discard();
          reload();
        }}
        onClose={editor.closeConflict}
      />
      <RenameIdDialog pending={editor.pendingRename} onResolve={editor.resolveRename} />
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
