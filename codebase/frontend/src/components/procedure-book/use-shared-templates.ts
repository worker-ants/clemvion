"use client";

import { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { hasMinRole } from "@/components/auth/role-gate";
import { procedureBookDetailQueryPrefix, procedureBooksListQueryPrefix } from "@/lib/api/procedure-books";
import {
  sharedProcedureBookTemplatesApi,
  sharedTemplatePublishContextQueryKey,
  sharedTemplateQueryKey,
  sharedTemplatesQueryKey,
  sharedTemplatesQueryPrefix,
  type SharedProcedureBookTemplate,
  type SharedProcedureBookTemplateDetail,
  type SharedProcedureBookTemplateTarget,
  type SharedTemplatePublishReview,
} from "@/lib/api/shared-procedure-book-templates";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import { readProcedureBookError } from "./procedure-book-errors";

/** 지금 워크스페이스가 이 절차집으로 게시한 템플릿. 공유받은 템플릿은 원본 절차집을 알리지 않는다. */
export function findPublishedTemplate(
  templates: SharedProcedureBookTemplate[] | undefined,
  bookId: string,
): SharedProcedureBookTemplate | undefined {
  return templates?.find((template) => template.owned && template.procedureBookId === bookId);
}

/** 지금 워크스페이스가 게시했거나 공유받은 템플릿. 다른 워크스페이스가 언제든 바꾸므로 화면을 열 때마다 다시 읽는다. */
export function useSharedTemplates({ enabled = true }: { enabled?: boolean } = {}) {
  const workspaceId = useWorkspaceStore((state) => state.currentWorkspaceId);
  return useQuery({
    queryKey: sharedTemplatesQueryKey(workspaceId),
    queryFn: () => sharedProcedureBookTemplatesApi.list(),
    enabled,
    staleTime: 0,
  });
}

/** 열 때 읽은 값으로 고치는 대화상자의 조회. 고치는 동안 저절로 다시 읽지 않고 닫으면 버린다. */
const SNAPSHOT_QUERY = { staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false } as const;

/** 게시한 템플릿 하나와 공유 대상 */
export function useSharedTemplateDetail(templateId: string) {
  const workspaceId = useWorkspaceStore((state) => state.currentWorkspaceId);
  return useQuery({
    queryKey: sharedTemplateQueryKey(workspaceId, templateId),
    queryFn: () => sharedProcedureBookTemplatesApi.get(templateId),
    ...SNAPSHOT_QUERY,
  });
}

/** 게시한 템플릿을 읽는다. 목록을 읽은 뒤에 다른 관리자가 거뒀으면 게시하지 않은 것과 같다. */
async function readPublishedTemplate(templateId: string): Promise<SharedProcedureBookTemplateDetail | null> {
  try {
    return await sharedProcedureBookTemplatesApi.get(templateId);
  } catch (error) {
    if (readProcedureBookError(error).status === 404) return null;
    throw error;
  }
}

/** 게시 대화상자가 여는 순간의 서버 상태. 처음 게시하면 `template` 이 `null` 이다. */
export interface SharedTemplatePublishContext {
  review: SharedTemplatePublishReview;
  template: SharedProcedureBookTemplateDetail | null;
}

/**
 * 게시할 내용과 지금 게시본을 한 번에 읽는다. 게시 버전만 뒤에서 새로 읽히면 다른 사람이 먼저 게시한 것을 모르고 덮으므로
 * 둘을 따로 갱신하지 않는다.
 */
export function useSharedTemplatePublishContext(bookId: string) {
  const workspaceId = useWorkspaceStore((state) => state.currentWorkspaceId);
  return useQuery({
    queryKey: sharedTemplatePublishContextQueryKey(workspaceId, bookId),
    queryFn: async (): Promise<SharedTemplatePublishContext> => {
      const [review, templates] = await Promise.all([
        sharedProcedureBookTemplatesApi.publishReview(bookId),
        sharedProcedureBookTemplatesApi.list(),
      ]);
      const published = findPublishedTemplate(templates, bookId);
      return {
        review,
        template: published ? await readPublishedTemplate(published.id) : null,
      };
    },
    ...SNAPSHOT_QUERY,
  });
}

/** 게시 · 공유가 바뀐 뒤 템플릿 목록과, 「새 버전 있음」을 보이는 절차집 목록 · 상세를 다시 읽는다. */
export function useRefreshSharedTemplates() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    for (const queryKey of [
      sharedTemplatesQueryPrefix(),
      procedureBooksListQueryPrefix(),
      procedureBookDetailQueryPrefix(),
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }, [queryClient]);
}

/** 공유 대상을 고르는 목록의 한 줄 */
export interface SharedTemplateTargetRow {
  workspaceId: string;
  /** 내가 속하지 않은 워크스페이스면 `null` 이다. */
  name: string | null;
  checked: boolean;
}

/**
 * 공유 대상 고르기. 이미 공유한 대상과, 내가 편집자 이상으로 속한 다른 워크스페이스를 한 목록으로 만든다.
 * 고른 결과가 아니라 바꾼 것(더한 것 · 뺀 것)을 기억한다. 그래서 `shares` 를 다시 읽어도 바꾸려던 것이 남고
 * 다른 관리자가 그사이 더하거나 뺀 대상을 되돌리지 않는다.
 */
export function useSharedTemplateTargets(shares: SharedProcedureBookTemplateTarget[]) {
  const workspaces = useWorkspaceStore((state) => state.workspaces);
  const currentWorkspaceId = useWorkspaceStore((state) => state.currentWorkspaceId);
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(() => new Map());

  const selection = useMemo(() => {
    const sharedIds = new Set(shares.map((share) => share.workspaceId));
    const candidates = workspaces.filter(
      (workspace) =>
        workspace.id !== currentWorkspaceId &&
        !sharedIds.has(workspace.id) &&
        hasMinRole(workspace.role, "editor"),
    );
    const rows: SharedTemplateTargetRow[] = [
      ...shares.map(({ workspaceId, workspaceName }) => ({
        workspaceId,
        name: workspaceName,
        checked: toggled.get(workspaceId) ?? true,
      })),
      ...candidates.map(({ id, name }) => ({
        workspaceId: id,
        name,
        checked: toggled.get(id) ?? false,
      })),
    ];
    const addWorkspaceIds = rows
      .filter((row) => row.checked && !sharedIds.has(row.workspaceId))
      .map((row) => row.workspaceId);
    const removeWorkspaceIds = rows
      .filter((row) => !row.checked && sharedIds.has(row.workspaceId))
      .map((row) => row.workspaceId);
    return {
      rows,
      change: { addWorkspaceIds, removeWorkspaceIds },
      changed: addWorkspaceIds.length + removeWorkspaceIds.length > 0,
      count: rows.filter((row) => row.checked).length,
    };
  }, [shares, workspaces, currentWorkspaceId, toggled]);

  const toggle = useCallback((workspaceId: string, checked: boolean) => {
    setToggled((previous) => new Map(previous).set(workspaceId, checked));
  }, []);
  const nameOf = (workspaceId: string) =>
    selection.rows.find((row) => row.workspaceId === workspaceId)?.name ?? undefined;

  return { ...selection, toggle, nameOf };
}
