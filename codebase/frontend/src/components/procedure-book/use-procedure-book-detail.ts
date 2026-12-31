"use client";

import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useHasRole } from "@/components/auth/role-gate";
import { useT } from "@/lib/i18n";
import {
  PROCEDURE_BOOK_ERROR_CODES,
  procedureBookCheckQueryKey,
  procedureBookDetailQueryKey,
  procedureBookExportFileName,
  procedureBookUsagesQueryKey,
  procedureBookVersionsQueryPrefix,
  procedureBooksApi,
  procedureBooksListQueryPrefix,
  type ProcedureBookCheckResult,
  type ProcedureBookDetail,
  type ProcedureBookSaveResult,
} from "@/lib/api/procedure-books";
import { sopApprovalRequestsQueryPrefix } from "@/lib/api/sop-approval-requests";
import { sopInboxQueryPrefix } from "@/lib/api/sop-inbox";
import { downloadBlob } from "@/lib/utils/download-blob";
import { indexIssues, readDefinition } from "./definition-model";
import { readProcedureBookError } from "./procedure-book-errors";

interface Options {
  id: string;
  /** 삭제 성공 뒤(목록으로 이동 등). */
  onDeleted: () => void;
  /** 검증 결과를 탭에 보여 줄 때 · 지우지 못한 까닭이 있는 탭을 열 때 같은 화면 전환. */
  onShowTab: (tab: "check" | "usages" | "approvals") => void;
  onDeleteSettled: () => void;
}

/**
 * 절차집 상세 화면의 서버 상태: 조회 · 검증 · 사용처 쿼리, 내보내기 · 삭제 mutation, 캐시 갱신.
 * 화면 상태(탭 · 대화상자)는 페이지에 둔다. 폼 편집과 초안 저장은 `useDefinitionEditor` 가 맡는다.
 */
export function useProcedureBookDetail({ id, onDeleted, onShowTab, onDeleteSettled }: Options) {
  const t = useT();
  const queryClient = useQueryClient();
  // 검증 API 는 편집자 이상만 부를 수 있다. 뷰어에게는 검증을 돌리지 않는다.
  const canEdit = useHasRole("editor");

  const detailQuery = useQuery({
    queryKey: procedureBookDetailQueryKey(id),
    queryFn: () => procedureBooksApi.get(id),
  });
  const book = detailQuery.data;
  const revision = book?.draft.revision;

  // 저장된 초안의 승인 검증. 탭 이름의 오류 · 경고 수와 항목 옆 표시에 쓴다. 초안이 바뀌면 다시 검증한다.
  const checkQuery = useQuery({
    queryKey: procedureBookCheckQueryKey(id, revision ?? 0),
    queryFn: () => procedureBooksApi.check(id),
    enabled: revision !== undefined && canEdit,
  });
  const usagesQuery = useQuery({
    queryKey: procedureBookUsagesQueryKey(id),
    queryFn: () => procedureBooksApi.usages(id),
    enabled: !!book,
  });

  const definition = useMemo(
    () => (book ? readDefinition(book.draft.definition) : null),
    [book],
  );
  const issues = useMemo(() => indexIssues(checkQuery.data?.issues), [checkQuery.data]);

  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: procedureBookDetailQueryKey(id) });
  };

  const invalidateBook = () => {
    void queryClient.invalidateQueries({ queryKey: procedureBooksListQueryPrefix() });
    void queryClient.invalidateQueries({ queryKey: procedureBookVersionsQueryPrefix(id) });
  };

  /** 승인하면 다시 분류에 쓸 버전과 임베딩 설정이 바뀐다. */
  const invalidateInbox = () => {
    void queryClient.invalidateQueries({ queryKey: sopInboxQueryPrefix(id) });
  };

  /** 초안 저장 · 가져오기 · 옛 버전 불러오기 응답의 새 초안과 검증 결과를 그대로 화면에 싣는다. */
  const applySaveResult = (result: ProcedureBookSaveResult) => {
    const { check, ...detail } = result;
    queryClient.setQueryData<ProcedureBookDetail>(procedureBookDetailQueryKey(id), detail);
    queryClient.setQueryData(procedureBookCheckQueryKey(id, detail.draft.revision), check);
    invalidateBook();
  };

  const showCheckResult = (check: ProcedureBookCheckResult | undefined) => {
    if (check && revision !== undefined) {
      queryClient.setQueryData(procedureBookCheckQueryKey(id, revision), check);
    }
    onShowTab("check");
  };

  const exportMutation = useMutation({
    mutationFn: async (name: string) => ({
      blob: await procedureBooksApi.exportYaml(id, "draft"),
      fileName: procedureBookExportFileName(name, "draft"),
    }),
    onSuccess: ({ blob, fileName }) => {
      downloadBlob(blob, fileName);
      toast.success(t("procedureBooks.detail.exported", { fileName }));
    },
    onError: () => toast.error(t("procedureBooks.detail.exportFailed")),
  });

  const deleteMutation = useMutation({
    mutationFn: () => procedureBooksApi.remove(id),
    onSuccess: () => {
      toast.success(t("procedureBooks.detail.deleted"));
      onDeleteSettled();
      queryClient.removeQueries({ queryKey: procedureBookDetailQueryKey(id) });
      void queryClient.invalidateQueries({ queryKey: procedureBooksListQueryPrefix() });
      onDeleted();
    },
    onError: (error) => {
      onDeleteSettled();
      const { code, usages, openApprovalRequests } = readProcedureBookError(error);
      if (code === PROCEDURE_BOOK_ERROR_CODES.inUse) {
        if (usages) queryClient.setQueryData(procedureBookUsagesQueryKey(id), usages);
        toast.error(t("procedureBooks.detail.deleteInUse", { count: usages?.length ?? 0 }));
        onShowTab("usages");
      } else if (code === PROCEDURE_BOOK_ERROR_CODES.approvalRequestsOpen) {
        void queryClient.invalidateQueries({ queryKey: sopApprovalRequestsQueryPrefix(id) });
        toast.error(
          t("procedureBooks.detail.deleteApprovalsOpen", { count: openApprovalRequests ?? 0 }),
        );
        onShowTab("approvals");
      } else {
        toast.error(t("procedureBooks.detail.deleteFailed"));
      }
    },
  });

  return {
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
  };
}
