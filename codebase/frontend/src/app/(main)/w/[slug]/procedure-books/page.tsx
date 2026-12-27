"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ListChecks, Loader2, Plus, Search, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Pagination } from "@/components/ui/pagination";
import { RoleGate } from "@/components/auth/role-gate";
import { CreateProcedureBookDialog } from "@/components/procedure-book/create-procedure-book-dialog";
import { ProcedureBookBadges } from "@/components/procedure-book/procedure-book-badges";
import { PublishedTemplatesDialog } from "@/components/procedure-book/published-templates-dialog";
import { SharedTemplateOrigin } from "@/components/procedure-book/shared-template-origin";
import { usePageParam } from "@/lib/hooks/use-page-param";
import { useT } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { formatDate } from "@/lib/utils/date";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildWorkspaceHref } from "@/lib/workspace/href";
import {
  procedureBooksApi,
  procedureBooksListQueryKey,
  type ProcedureBookListParams,
} from "@/lib/api/procedure-books";

const PAGE_SIZE = 20;

/** 정렬 선택지. 서버 허용 목록은 `name` · `created_at` · `updated_at` 이고 기본은 수정 시각 내림차순이다. */
const SORT_OPTIONS = {
  updatedDesc: { sort: "updated_at", order: "desc" },
  createdDesc: { sort: "created_at", order: "desc" },
  nameAsc: { sort: "name", order: "asc" },
} as const satisfies Record<string, Pick<ProcedureBookListParams, "sort" | "order">>;
type SortKey = keyof typeof SORT_OPTIONS;

/** 절차집 목록(CLE-SOP-BOOK-UI 「목록」, REQ-SOPBOOK-029). */
export default function ProcedureBooksPage() {
  const t = useT();
  const slug = useWorkspaceSlug();
  const locale = useLocaleStore((s) => s.locale);
  const { page, setPage } = usePageParam();
  const [showCreate, setShowCreate] = useState(false);
  const [showPublished, setShowPublished] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("updatedDesc");

  // `setPage` 는 URL 이 바뀔 때마다 새 함수라 ref 로 넘긴다. 의존성에 넣으면 디바운스가 이어 걸린다.
  const setPageRef = useRef(setPage);
  useEffect(() => {
    setPageRef.current = setPage;
  }, [setPage]);
  // 검색어가 실제로 바뀌었을 때만 첫 페이지로 돌린다. 처음 그릴 때 `?page=` 를 지우지 않는다.
  const appliedSearchRef = useRef("");
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = search.trim();
      if (next === appliedSearchRef.current) return;
      appliedSearchRef.current = next;
      setDebouncedSearch(next);
      setPageRef.current(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const params: ProcedureBookListParams = {
    page,
    limit: PAGE_SIZE,
    ...SORT_OPTIONS[sortKey],
    ...(debouncedSearch ? { search: debouncedSearch } : {}),
  };
  const { data, isLoading, isError } = useQuery({
    queryKey: procedureBooksListQueryKey(params),
    queryFn: () => procedureBooksApi.list(params),
    placeholderData: (prev) => prev,
  });
  const books = data?.items ?? [];
  const totalPages = data?.totalPages ?? 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">{t("procedureBooks.title")}</h1>
          <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">
            {t("procedureBooks.description")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <RoleGate minRole="admin">
            <Button variant="outline" onClick={() => setShowPublished(true)}>
              <Share2 className="mr-2 h-4 w-4" aria-hidden="true" />
              {t("procedureBooks.sharedTemplates.published.action")}
            </Button>
          </RoleGate>
          <RoleGate minRole="editor">
            <Button onClick={() => setShowCreate(true)}>
              <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
              {t("procedureBooks.newBook")}
            </Button>
          </RoleGate>
        </div>
      </div>

      <CreateProcedureBookDialog open={showCreate} onOpenChange={setShowCreate} />
      <PublishedTemplatesDialog open={showPublished} onOpenChange={setShowPublished} />

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search
            className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[hsl(var(--muted-foreground))]"
            aria-hidden="true"
          />
          <Input
            aria-label={t("procedureBooks.list.searchAria")}
            placeholder={t("procedureBooks.list.searchPlaceholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="w-44">
          <NativeSelect
            aria-label={t("procedureBooks.list.sortAria")}
            value={sortKey}
            onChange={(e) => {
              setSortKey(e.target.value as SortKey);
              setPage(1);
            }}
          >
            {(Object.keys(SORT_OPTIONS) as SortKey[]).map((key) => (
              <option key={key} value={key}>
                {t(`procedureBooks.list.sort.${key}`)}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-[hsl(var(--muted-foreground))]" />
        </div>
      ) : isError ? (
        <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
          {t("procedureBooks.list.loadFailed")}
        </p>
      ) : books.length === 0 ? (
        <EmptyState
          icon={ListChecks}
          title={
            debouncedSearch ? t("procedureBooks.list.noResults") : t("procedureBooks.list.empty")
          }
          description={debouncedSearch ? undefined : t("procedureBooks.list.emptyHint")}
        />
      ) : (
        <>
          <div className="overflow-x-auto rounded-md border border-[hsl(var(--border))]">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))] text-left">
                  <th className="px-4 py-3 font-medium">{t("procedureBooks.list.columns.name")}</th>
                  <th className="px-4 py-3 font-medium">{t("procedureBooks.list.columns.version")}</th>
                  <th className="px-4 py-3 font-medium">{t("procedureBooks.list.columns.status")}</th>
                  <th className="px-4 py-3 font-medium">{t("procedureBooks.list.columns.updated")}</th>
                </tr>
              </thead>
              <tbody>
                {books.map((book) => (
                  <tr
                    key={book.id}
                    className="border-b border-[hsl(var(--border))] last:border-b-0 hover:bg-[hsl(var(--muted)/0.5)]"
                  >
                    <td className="px-4 py-3">
                      <Link
                        href={buildWorkspaceHref(slug, `/procedure-books/${book.id}`)}
                        className="font-medium hover:underline"
                      >
                        {book.name}
                      </Link>
                      {book.description && (
                        <p className="mt-0.5 line-clamp-1 text-xs text-[hsl(var(--muted-foreground))]">
                          {book.description}
                        </p>
                      )}
                      <SharedTemplateOrigin origin={book.sharedTemplate} />
                    </td>
                    <td className="px-4 py-3 font-mono">
                      {book.latestVersion ? (
                        `v${book.latestVersion.version}`
                      ) : (
                        <span className="font-sans text-[hsl(var(--muted-foreground))]">
                          {t("procedureBooks.list.notApproved")}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <ProcedureBookBadges book={book} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-[hsl(var(--muted-foreground))]">
                      {t("procedureBooks.list.updatedBy", {
                        date: formatDate(book.updatedAt, "datetime", locale),
                        name: book.updatedBy.name,
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
          )}
        </>
      )}
    </div>
  );
}
