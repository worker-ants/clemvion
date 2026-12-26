import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useT } from "@/lib/i18n";
import {
  sopApprovalRequestQueryKey,
  sopApprovalRequestsApi,
  sopApprovalRequestsQueryKey,
  sopApprovalRequestsQueryPrefix,
  type SopApprovalRequest,
  type SopApprovalRequestDecideInput,
  type SopApprovalRequestListParams,
} from "@/lib/api/sop-approval-requests";
import { decideFailure, isApprovalInProgress } from "./approval-request-model";
import { readProcedureBookError } from "./procedure-book-errors";

/** 처리 중인 요청이 화면에 있을 때 다시 불러오는 간격 */
export const APPROVAL_POLL_MS = 3_000;

/** 보이는 요청 가운데 처리 중인 것이 있을 때만 되풀이한다. 절차집이 지워졌으면 멈춘다. */
function pollInterval(requests: (SopApprovalRequest | null | undefined)[], error: unknown) {
  if (readProcedureBookError(error).status === 404) return false;
  return requests.some((request) => request && isApprovalInProgress(request))
    ? APPROVAL_POLL_MS
    : false;
}

/**
 * 승인 요청 목록. `active` 는 탭이 보이는지다. 감춘 동안에는 묻지 않고, 그 사이 고객이 취소하거나 시한이 지날 수 있어
 * 다시 열면 새로 불러온다(`staleTime: 0`).
 */
export function useSopApprovalRequests(
  bookId: string,
  params: SopApprovalRequestListParams,
  active: boolean,
) {
  return useQuery({
    queryKey: sopApprovalRequestsQueryKey(bookId, params),
    queryFn: () => sopApprovalRequestsApi.list(bookId, params),
    enabled: active,
    staleTime: 0,
    refetchInterval: ({ state }) => pollInterval(state.data?.items ?? [], state.error),
  });
}

/** 승인 요청 하나. 상태와 관계없이 읽고 이 절차집에 없으면 `null` 이다. */
export function useSopApprovalRequest(bookId: string, approvalRequestId: string, active: boolean) {
  return useQuery({
    queryKey: sopApprovalRequestQueryKey(bookId, approvalRequestId),
    queryFn: () => sopApprovalRequestsApi.get(bookId, approvalRequestId),
    enabled: active,
    staleTime: 0,
    refetchInterval: ({ state }) => pollInterval([state.data], state.error),
  });
}

interface DecideVariables {
  request: SopApprovalRequest;
  input: SopApprovalRequestDecideInput;
}

interface DecideOptions {
  /** 결정했거나 다른 담당자가 먼저 결정했다. 승인 대기 목록에서 빠져도 화면에 남길 요청이다. */
  onChanged: (approvalRequestId: string) => void;
  onClose: () => void;
}

/**
 * 승인 · 거절. 서버는 결정만 저장하고 action 의 실행 결과를 기다리지 않는다. 결과는 처리 중인 요청을 다시 불러와
 * 보인다. 실패해도 저장됐을 수 있어 목록을 다시 불러온다.
 */
export function useDecideSopApprovalRequest(bookId: string, { onChanged, onClose }: DecideOptions) {
  const t = useT();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ request, input }: DecideVariables) =>
      sopApprovalRequestsApi.decide(bookId, request.id, input),
    onSuccess: (saved, { input }) => {
      queryClient.setQueryData(sopApprovalRequestQueryKey(bookId, saved.id), saved);
      toast.success(
        input.decision === "approve"
          ? t("procedureBooks.approvalRequests.approvedToast")
          : t("procedureBooks.approvalRequests.rejectedToast"),
      );
      onChanged(saved.id);
      onClose();
    },
    onError: (error, { request }) => {
      const { message, close, showLatest } = decideFailure(t, error);
      if (showLatest) onChanged(request.id);
      // 창을 열어 두는 실패는 창 안에 보인다.
      if (!close) return;
      toast.error(message);
      onClose();
    },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: sopApprovalRequestsQueryPrefix(bookId) }),
  });
}
