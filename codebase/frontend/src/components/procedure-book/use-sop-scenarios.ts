import { useCallback, useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useT } from "@/lib/i18n";
import {
  sopScenarioQueryPrefix,
  sopScenariosApi,
  type SopScenario,
  type SopScenarioCreateInput,
  type SopScenarioRun,
  type SopScenarioRunInput,
} from "@/lib/api/sop-scenarios";
import { readProcedureBookError } from "./procedure-book-errors";
import { isRunActive } from "./scenario-model";

/** 도는 중인 실행을 다시 읽는 간격(CLE-SOP-SCENARIO 「화면」 진행과 결과) */
export const SCENARIO_POLL_MS = 3_000;

const keys = {
  list: (bookId: string) => [...sopScenarioQueryPrefix(bookId), "list"] as const,
  scenario: (bookId: string, id: string | null) => [...sopScenarioQueryPrefix(bookId), "scenario", id] as const,
  run: (bookId: string, id: string | null) => [...sopScenarioQueryPrefix(bookId), "run", id] as const,
  result: (bookId: string, id: string | null) => [...sopScenarioQueryPrefix(bookId), "result", id] as const,
};

/** 시나리오 목록과 상세를 다시 읽는다. 끝난 실행과 결과는 바뀌지 않으므로 그대로 둔다. */
function useInvalidateScenarios(bookId: string) {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: keys.list(bookId) });
    void queryClient.invalidateQueries({ queryKey: [...sopScenarioQueryPrefix(bookId), "scenario"] });
  }, [queryClient, bookId]);
}

const isNotFound = (error: unknown) => readProcedureBookError(error).status === 404;

export function useSopScenarios(bookId: string) {
  return useQuery({ queryKey: keys.list(bookId), queryFn: () => sopScenariosApi.list(bookId) });
}

export function useSopScenario(bookId: string, scenarioId: string) {
  return useQuery({
    queryKey: keys.scenario(bookId, scenarioId),
    queryFn: () => sopScenariosApi.get(bookId, scenarioId),
  });
}

/** 만들거나 고친다. `scenario` 가 null 이면 만든다. 실패는 부른 쪽이 코드로 가른다. */
export function useSaveScenario(bookId: string, onSaved: (saved: SopScenario) => void) {
  const t = useT();
  const queryClient = useQueryClient();
  const invalidate = useInvalidateScenarios(bookId);
  return useMutation({
    mutationFn: ({ scenarioId, revision, ...input }: SopScenarioCreateInput & { scenarioId: string | null; revision: number }) =>
      scenarioId === null
        ? sopScenariosApi.create(bookId, input)
        : sopScenariosApi.update(bookId, scenarioId, { ...input, expectedRevision: revision }),
    onSuccess: (saved) => {
      queryClient.setQueryData(keys.scenario(bookId, saved.id), saved);
      toast.success(t("procedureBooks.scenarios.saved"));
      onSaved(saved);
      invalidate();
    },
  });
}

export function useDeleteScenario(bookId: string, onDeleted: () => void) {
  const t = useT();
  const invalidate = useInvalidateScenarios(bookId);
  return useMutation({
    mutationFn: (scenarioId: string) => sopScenariosApi.remove(bookId, scenarioId),
    onSuccess: () => {
      toast.success(t("procedureBooks.scenarios.deleted"));
      onDeleted();
    },
    onError: () => toast.error(t("procedureBooks.scenarios.deleteFailed")),
    onSettled: invalidate,
  });
}

/** 실행을 요청한다. 받은 실행을 바로 캐시에 넣어 진행 상태를 이어 읽는다. */
export function useStartScenarioRun(bookId: string) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidateScenarios(bookId);
  return useMutation({
    mutationFn: (input: SopScenarioRunInput) => sopScenariosApi.startRun(bookId, input),
    onSuccess: (run) => queryClient.setQueryData(keys.run(bookId, run.id), run),
    onSettled: invalidate,
  });
}

/**
 * 실행 하나를 끝날 때까지 3초마다 읽는다. 끝나면 목록과 상세를 다시 읽어 새 결과를 보인다.
 *
 * 다른 사람이 시나리오나 절차집을 지우면 실행도 함께 지워져 404 가 온다. 그때는 읽기를 멈추고 `missing` 을 돌려준다.
 */
export function useScenarioRun(bookId: string, runId: string | null) {
  const invalidate = useInvalidateScenarios(bookId);
  const query = useQuery({
    queryKey: keys.run(bookId, runId),
    queryFn: () => sopScenariosApi.getRun(bookId, runId!),
    enabled: runId !== null,
    retry: (count, error) => !isNotFound(error) && count < 3,
    refetchInterval: ({ state }) => {
      if (isNotFound(state.error)) return false;
      return state.data && !isRunActive(state.data) ? false : SCENARIO_POLL_MS;
    },
  });
  const missing = isNotFound(query.error);
  const ended = missing || (query.data !== undefined && !isRunActive(query.data));
  useEffect(() => {
    if (runId !== null && ended) invalidate();
  }, [runId, ended, invalidate]);
  return { run: missing ? undefined : query.data, missing };
}

export function useCancelScenarioRun(bookId: string) {
  const t = useT();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) => sopScenariosApi.cancelRun(bookId, runId),
    onSuccess: (run: SopScenarioRun) => queryClient.setQueryData(keys.run(bookId, run.id), run),
    onError: () => toast.error(t("procedureBooks.scenarios.run.cancelFailed")),
  });
}

/** 끝난 결과는 바뀌지 않는다. 다시 읽지 않는다. */
export function useScenarioResult(bookId: string, resultId: string | null) {
  return useQuery({
    queryKey: keys.result(bookId, resultId),
    queryFn: () => sopScenariosApi.getResult(bookId, resultId!),
    enabled: resultId !== null,
    staleTime: Infinity,
  });
}
