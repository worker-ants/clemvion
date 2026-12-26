"use client";

import { useEffect, useId, useState } from "react";
import { ClipboardCheck, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { NativeSelect } from "@/components/ui/native-select";
import { Pagination } from "@/components/ui/pagination";
import {
  SOP_APPROVAL_REQUEST_STATUSES,
  type SopApprovalRequest,
  type SopApprovalRequestListParams,
  type SopApprovalRequestStatusFilter,
} from "@/lib/api/sop-approval-requests";
import { useT } from "@/lib/i18n";
import { ApprovalRequestCard, type ApprovalDecision } from "./approval-request-card";
import { ApprovalRequestDialog, type ApprovalDecisionTarget } from "./approval-request-dialog";
import { decideFailure } from "./approval-request-model";
import {
  useDecideSopApprovalRequest,
  useSopApprovalRequest,
  useSopApprovalRequests,
} from "./use-sop-approval-requests";

const STATUS_FILTERS: readonly SopApprovalRequestStatusFilter[] = [
  ...SOP_APPROVAL_REQUEST_STATUSES,
  "all",
];
/** 남은 시간은 분 단위로 보인다. */
const CLOCK_TICK_MS = 30_000;

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

interface CardListContext {
  bookId: string;
  active: boolean;
  now: number;
  onDecide: (request: SopApprovalRequest, decision: ApprovalDecision) => void;
}

interface SopApprovalRequestsPanelProps {
  bookId: string;
  /** 탭이 보이는지. 감춘 동안에는 서버에 묻지 않는다. */
  active: boolean;
  /** 알림이 가리킨 승인 요청. 있으면 상태와 관계없이 그 요청만 보인다. */
  approvalRequestId: string | null;
  onShowList: () => void;
}

/**
 * 「고객 요청 승인」 탭(CLE-SOP-APPROVAL 「화면」). 고객이 확정했고 담당자의 승인을 기다리는 action 을 승인하거나
 * 거절한다.
 */
export function SopApprovalRequestsPanel({
  bookId,
  active,
  approvalRequestId,
  onShowList,
}: SopApprovalRequestsPanelProps) {
  const t = useT();
  const now = useNow();
  const [target, setTarget] = useState<ApprovalDecisionTarget | null>(null);
  // 결정한 요청은 승인 대기 목록에서 바로 빠진다. 처리 결과까지 볼 수 있게 따로 남긴다.
  const [recentIds, setRecentIds] = useState<readonly string[]>([]);
  const decide = useDecideSopApprovalRequest(bookId, {
    onChanged: (id) => setRecentIds((ids) => [id, ...ids.filter((value) => value !== id)]),
    onClose: () => setTarget(null),
  });

  const context: CardListContext = {
    bookId,
    active,
    now,
    onDecide: (request, decision) => {
      decide.reset();
      setTarget({ request, decision });
    },
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-[hsl(var(--muted-foreground))]">
        {t("procedureBooks.approvalRequests.description")}
      </p>
      {approvalRequestId ? (
        <>
          <Button variant="outline" size="sm" onClick={onShowList}>
            {t("procedureBooks.approvalRequests.backToList")}
          </Button>
          <SingleRequest id={approvalRequestId} context={context} />
        </>
      ) : (
        <RequestList
          recentIds={recentIds}
          onFilterChange={() => setRecentIds([])}
          context={context}
        />
      )}
      <ApprovalRequestDialog
        target={target}
        pending={decide.isPending}
        error={decide.isError ? decideFailure(t, decide.error).message : null}
        onClose={() => setTarget(null)}
        onSubmit={(input) => target && decide.mutate({ request: target.request, input })}
      />
    </div>
  );
}

function RequestList({
  recentIds,
  onFilterChange,
  context,
}: {
  recentIds: readonly string[];
  onFilterChange: () => void;
  context: CardListContext;
}) {
  const t = useT();
  const { bookId, active, ...card } = context;
  const [params, setParams] = useState<SopApprovalRequestListParams>({ status: "pending", page: 1 });
  const query = useSopApprovalRequests(bookId, params, active);
  const page = query.data;
  // 마지막 페이지의 요청을 모두 결정하면 그 페이지가 없어진다.
  const lastPage = page ? Math.max(1, page.totalPages) : params.page;
  if (params.page > lastPage) setParams({ ...params, page: lastPage });

  const listed = new Set(page?.items.map(({ id }) => id));
  const recent = page ? recentIds.filter((id) => !listed.has(id)) : [];

  return (
    <>
      <NativeSelect
        className="w-auto"
        aria-label={t("procedureBooks.approvalRequests.statusFilter")}
        value={params.status}
        onChange={(e) => {
          setParams({ status: e.target.value as SopApprovalRequestStatusFilter, page: 1 });
          onFilterChange();
        }}
      >
        {STATUS_FILTERS.map((status) => (
          <option key={status} value={status}>
            {status === "all"
              ? t("procedureBooks.approvalRequests.filterAll")
              : t(`procedureBooks.approvalRequests.status.${status}`)}
          </option>
        ))}
      </NativeSelect>
      {recent.length > 0 && <RecentRequests ids={recent} context={context} />}
      {page ? (
        page.items.length > 0 ? (
          <>
            <ul className="space-y-3">
              {page.items.map((request) => (
                <ApprovalRequestCard key={request.id} request={request} {...card} />
              ))}
            </ul>
            <Pagination
              page={params.page}
              totalPages={page.totalPages}
              onPageChange={(next) => setParams({ ...params, page: next })}
            />
          </>
        ) : params.status === "pending" ? (
          <EmptyState
            icon={ClipboardCheck}
            title={t("procedureBooks.approvalRequests.empty")}
            description={t("procedureBooks.approvalRequests.emptyDescription")}
          />
        ) : (
          <EmptyState
            icon={ClipboardCheck}
            title={t("procedureBooks.approvalRequests.emptyFiltered")}
          />
        )
      ) : (
        <LoadState failed={query.isError} />
      )}
    </>
  );
}

function RecentRequests({ ids, context }: { ids: string[]; context: CardListContext }) {
  const t = useT();
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="space-y-2">
      <h2 id={titleId} className="text-sm font-medium">
        {t("procedureBooks.approvalRequests.recent")}
      </h2>
      <ul className="space-y-3">
        {ids.map((id) => (
          <RecentRequest key={id} id={id} context={context} />
        ))}
      </ul>
    </section>
  );
}

function RecentRequest({ id, context }: { id: string; context: CardListContext }) {
  const { bookId, active, ...card } = context;
  const { data } = useSopApprovalRequest(bookId, id, active);
  return data ? <ApprovalRequestCard request={data} {...card} /> : null;
}

function SingleRequest({ id, context }: { id: string; context: CardListContext }) {
  const t = useT();
  const { bookId, active, ...card } = context;
  const query = useSopApprovalRequest(bookId, id, active);
  if (query.data) {
    return (
      <ul>
        <ApprovalRequestCard request={query.data} {...card} />
      </ul>
    );
  }
  if (query.data === null) {
    return (
      <EmptyState
        icon={ClipboardCheck}
        title={t("procedureBooks.approvalRequests.notFound")}
        description={t("procedureBooks.approvalRequests.notFoundDescription")}
      />
    );
  }
  return <LoadState failed={query.isError} />;
}

function LoadState({ failed }: { failed: boolean }) {
  const t = useT();
  if (failed) {
    return (
      <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
        {t("procedureBooks.approvalRequests.loadFailed")}
      </p>
    );
  }
  return (
    <div role="status" className="flex justify-center py-10">
      <Loader2
        className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]"
        aria-hidden="true"
      />
      <span className="sr-only">{t("procedureBooks.approvalRequests.loading")}</span>
    </div>
  );
}
