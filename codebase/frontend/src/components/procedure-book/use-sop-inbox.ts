import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { isSopRangeTooLong } from "@/components/statistics/sop-range";
import { useT } from "@/lib/i18n";
import {
  SOP_INBOX_EMBED_MAX,
  sopInboxApi,
  sopInboxQueryKey,
  sopInboxQueryPrefix,
  type SopInbox,
  type SopInboxListParams,
  type SopInboxReclassifyItem,
  type SopInboxStatusChange,
} from "@/lib/api/sop-inbox";
import { chunkIds, embeddableIds } from "./inbox-model";

function useInvalidateInbox(bookId: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: sopInboxQueryPrefix(bookId) });
}

/** 비슷한 글을 묶는 데 쓸 임베딩의 상태. `partial` 은 아직 계산하지 않은 항목이 남은 상태다. */
export type InboxSimilarityState = "ready" | "computing" | "partial" | "failed" | "unavailable";

/** 직접 고른 기간이 상한보다 길면 서버가 거절하므로 조회하지 않는다. */
export function useSopInbox(bookId: string, params: SopInboxListParams, canEdit: boolean) {
  const rangeTooLong = params.period === "custom" && isSopRangeTooLong(params);
  const query = useQuery({
    queryKey: sopInboxQueryKey(bookId, params),
    queryFn: () => sopInboxApi.list(bookId, params),
    enabled: !rangeTooLong,
  });
  const similarity = useInboxEmbedding(bookId, query.data, canEdit);
  return { query, rangeTooLong, similarity };
}

interface EmbedRequest {
  ids: number[];
  missing: number;
  version: number | null;
}

/**
 * 편집자가 화면을 열면 임베딩이 없는 항목을 100건씩 이어서 계산하게 한다(CLE-SOP-INBOX 「임베딩」).
 *
 * 목록에는 어느 항목에 임베딩이 없는지가 없다. 그래서 목록의 항목을 최신부터 보내고 없던 수만큼 만들면 멈춘다.
 * 한 번 보낸 항목은 같은 승인 버전에서 다시 보내지 않는다. 실패하면 그 버전에서는 더 요청하지 않는다.
 */
function useInboxEmbedding(
  bookId: string,
  inbox: SopInbox | undefined,
  canEdit: boolean,
): InboxSimilarityState {
  const invalidate = useInvalidateInbox(bookId);
  const requested = useRef(new Set<string>());
  const { mutate, isPending, isError, data, variables } = useMutation({
    mutationFn: async ({ ids, missing }: EmbedRequest) => {
      let embedded = 0;
      for (const chunk of chunkIds(ids, SOP_INBOX_EMBED_MAX)) {
        const result = await sopInboxApi.embed(bookId, chunk);
        if (result.state !== "done") return result.state;
        embedded += result.embedded;
        if (embedded >= missing) break;
      }
      return "done" as const;
    },
    onSettled: () => void invalidate(),
  });

  const version = inbox?.latestVersion ?? null;
  const failed = (isError || data === "failed") && variables?.version === version;

  useEffect(() => {
    if (!canEdit || !inbox || isPending || failed) return;
    if (inbox.similarity.state !== "pending") return;
    const keyOf = (id: number) => `${version}:${id}`;
    const ids = embeddableIds(inbox.groups).filter((id) => !requested.current.has(keyOf(id)));
    if (ids.length === 0) return;
    for (const id of ids) requested.current.add(keyOf(id));
    mutate({ ids, missing: inbox.similarity.missing ?? ids.length, version });
  }, [canEdit, inbox, isPending, failed, version, mutate]);

  if (inbox?.similarity.state !== "pending") return inbox?.similarity.state ?? "ready";
  if (isPending) return "computing";
  return failed ? "failed" : "partial";
}

/** 상태 변경. 다른 사람이 먼저 바꿔 건너뛴 항목은 알리고 목록을 다시 불러온다. */
export function useChangeInboxStatus(bookId: string) {
  const t = useT();
  const invalidate = useInvalidateInbox(bookId);
  return useMutation({
    mutationFn: (change: SopInboxStatusChange) => sopInboxApi.changeStatus(bookId, change),
    onSuccess: ({ skipped }) => {
      if (skipped.length > 0) {
        toast.error(t("procedureBooks.inbox.changeSkipped", { count: skipped.length }));
      }
    },
    onError: () => toast.error(t("procedureBooks.inbox.changeFailed")),
    onSettled: () => void invalidate(),
  });
}

/** 최신 승인 버전으로 다시 분류한다. 끝나면 결과를 건수로 알리고 목록을 다시 불러온다. */
export function useReclassifyInbox(bookId: string) {
  const t = useT();
  const invalidate = useInvalidateInbox(bookId);
  return useMutation({
    mutationFn: (ids: number[]) => sopInboxApi.reclassify(bookId, ids),
    onSuccess: ({ version, items }) => {
      const { lines, judged } = summarizeReclassify(items);
      const description = lines
        .map(({ key, count, reasons }) => {
          const line = t(`procedureBooks.inbox.summary.${key}`, { count });
          const names = reasons.map((reason) => t(`procedureBooks.inbox.reason.${reason}`));
          return names.length > 0 ? `${line} (${names.join(", ")})` : line;
        })
        .join(" · ");
      if (judged) {
        toast.success(t("procedureBooks.inbox.reclassified", { version: version ?? 0 }), { description });
      } else {
        toast.error(t("procedureBooks.inbox.reclassifyNone"), { description });
      }
    },
    onError: () => toast.error(t("procedureBooks.inbox.reclassifyFailed")),
    onSettled: () => void invalidate(),
  });
}

const SUMMARY_KEYS = ["resolved", "open", "failed", "skipped"] as const;
type SummaryKey = (typeof SUMMARY_KEYS)[number];

function summaryKeyOf({ outcome }: SopInboxReclassifyItem): SummaryKey {
  if (outcome === "procedure_found" || outcome === "undecided") return "resolved";
  if (outcome === "failed" || outcome === "skipped") return outcome;
  return "open";
}

/** `judged` 는 하나라도 판정을 마쳤는지다. 모두 실패했거나 건너뛰었으면 false 다. */
function summarizeReclassify(items: SopInboxReclassifyItem[]) {
  const lines = SUMMARY_KEYS.map((key) => {
    const matched = items.filter((item) => summaryKeyOf(item) === key);
    const reasons = new Set(matched.flatMap((item) => (item.reason ? [item.reason] : [])));
    return { key, count: matched.length, reasons: [...reasons] };
  }).filter((line) => line.count > 0);
  return { lines, judged: lines.some(({ key }) => key === "resolved" || key === "open") };
}
