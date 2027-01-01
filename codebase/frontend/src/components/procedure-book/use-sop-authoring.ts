import { useCallback, useEffect } from "react";
import axios from "axios";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useT } from "@/lib/i18n";
import {
  procedureBooksApi,
  type ProcedureBookCheckIssue,
  type ProcedureBookDefinition,
} from "@/lib/api/procedure-books";
import {
  sopAuthoringApi,
  sopAuthoringQueryPrefix,
  type SopAuthoringRun,
  type SopAuthoringRunInput,
  type SopAuthoringRunSummary,
} from "@/lib/api/sop-authoring";
import { newIssues } from "./authoring-merge";

/** 끝나지 않은 작성 실행을 다시 읽는 간격(CLE-SOP-AUTHOR 「화면」 진행) */
export const AUTHORING_POLL_MS = 3_000;

const keys = {
  list: (bookId: string) => [...sopAuthoringQueryPrefix(bookId), "list"] as const,
  run: (bookId: string, id: string | null) => [...sopAuthoringQueryPrefix(bookId), "run", id] as const,
};

export const isAuthoringActive = ({ status }: Pick<SopAuthoringRunSummary, "status">): boolean =>
  status === "queued" || status === "running";

const isNotFound = (error: unknown) => axios.isAxiosError(error) && error.response?.status === 404;

function useInvalidateRuns(bookId: string) {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: keys.list(bookId) });
  }, [queryClient, bookId]);
}

/** 남아 있는 작성 실행. 패널을 열 때마다 다시 읽는다. */
export function useAuthoringRuns(bookId: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.list(bookId),
    queryFn: () => sopAuthoringApi.list(bookId),
    enabled,
    staleTime: 0,
  });
}

/** 작성 실행을 요청한다. 실패는 부른 쪽이 코드로 가른다. */
export function useStartAuthoring(bookId: string) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidateRuns(bookId);
  return useMutation({
    mutationFn: (input: SopAuthoringRunInput) => sopAuthoringApi.start(bookId, input),
    onSuccess: (run) => queryClient.setQueryData(keys.run(bookId, run.id), run),
    onSettled: invalidate,
  });
}

/**
 * 작성 실행 하나를 끝날 때까지 3초마다 읽는다. 끝난 제안은 바뀌지 않아 다시 읽지 않는다.
 *
 * 새 제안이 쌓여 오래된 것이 지워졌거나 절차집이 지워졌으면 404 가 온다. 그때는 읽기를 멈추고 `missing` 을 돌려준다.
 */
export function useAuthoringRun(bookId: string, runId: string, enabled: boolean) {
  const invalidate = useInvalidateRuns(bookId);
  const query = useQuery({
    queryKey: keys.run(bookId, runId),
    queryFn: () => sopAuthoringApi.get(bookId, runId),
    enabled,
    staleTime: ({ state }) => (state.data && !isAuthoringActive(state.data) ? Infinity : 0),
    retry: (count, error) => !isNotFound(error) && count < 3,
    refetchInterval: ({ state }) => {
      if (isNotFound(state.error)) return false;
      return state.data && !isAuthoringActive(state.data) ? false : AUTHORING_POLL_MS;
    },
  });
  const missing = isNotFound(query.error);
  const ended = missing || (query.data !== undefined && !isAuthoringActive(query.data));
  useEffect(() => {
    if (ended) invalidate();
  }, [ended, invalidate]);
  return { run: missing ? undefined : query.data, missing, isError: query.isError && !query.data };
}

export function useCancelAuthoring(bookId: string) {
  const t = useT();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) => sopAuthoringApi.cancel(bookId, runId),
    onSuccess: (run: SopAuthoringRun) => queryClient.setQueryData(keys.run(bookId, run.id), run),
    onError: () => toast.error(t("procedureBooks.authoring.progress.cancelFailed")),
  });
}

export interface AdditionCheck {
  /** 새로 생기는 오류와 경고 */
  issues: ProcedureBookCheckIssue[];
  /** 두 결과 가운데 하나라도 문제를 일부만 실었다. 이미 있던 문제가 섞이거나 새 문제가 빠졌을 수 있다. */
  partial: boolean;
}

/** 지금 정의와 더한 정의를 각각 승인 검증기로 검사해 새로 생기는 오류와 경고만 돌려준다. */
export function useCheckAddition(bookId: string) {
  return useMutation({
    mutationFn: async ({
      before,
      after,
    }: {
      before: ProcedureBookDefinition;
      after: ProcedureBookDefinition;
    }): Promise<AdditionCheck> => {
      const [old, added] = await Promise.all([
        procedureBooksApi.check(bookId, before),
        procedureBooksApi.check(bookId, after),
      ]);
      return {
        issues: newIssues(old.issues, added.issues),
        partial: [old, added].some(
          ({ errorCount, warningCount, issues }) => errorCount + warningCount > issues.length,
        ),
      };
    },
  });
}
