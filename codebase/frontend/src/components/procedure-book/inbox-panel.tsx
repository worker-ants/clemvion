"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Inbox, Loader2 } from "lucide-react";
import { useHasRole } from "@/components/auth/role-gate";
import { StatisticsTimezoneNote } from "@/components/statistics/statistics-timezone-note";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useT, type TranslationKey } from "@/lib/i18n";
import {
  SOP_INBOX_LIST_MAX,
  type SopInbox,
  type SopInboxItem,
  type SopInboxKind,
  type SopInboxListParams,
  type SopInboxPeriod,
  type SopInboxStatusFilter,
} from "@/lib/api/sop-inbox";
import { InboxDismissDialog } from "./inbox-dismiss-dialog";
import { InboxGroupCard, type InboxAddHandler } from "./inbox-group-card";
import { changeItems, countItems, reclassifyTargets, representativeItem } from "./inbox-model";
import { readProcedureBookError } from "./procedure-book-errors";
import { useChangeInboxStatus, useSopInbox, type InboxSimilarityState } from "./use-sop-inbox";

const KINDS: readonly SopInboxKind[] = ["concept", "procedure"];
const STATUS_FILTERS: readonly SopInboxStatusFilter[] = ["open", "resolved", "dismissed", "all"];
const PERIODS: readonly { value: SopInboxPeriod; label: TranslationKey }[] = [
  { value: "1d", label: "statistics.periodToday" },
  { value: "7d", label: "statistics.period7d" },
  { value: "30d", label: "statistics.period30d" },
  { value: "90d", label: "statistics.period90d" },
];

interface SopInboxPanelProps {
  bookId: string;
  /** 승인 안 된 변경이 있다. 다시 분류는 승인한 버전만 쓰므로 알린다. */
  hasUnapprovedChanges: boolean;
  /** 초안에 클래스가 있어 개념을 더할 수 있다. */
  canAddConcept: boolean;
  onAdd: InboxAddHandler;
}

/**
 * 「보강함」 탭(CLE-SOP-INBOX 「화면」). 절차집이 받지 못한 고객 메시지를 비슷한 것끼리 모아 보인다.
 * 뷰어는 읽기만 한다.
 */
export function SopInboxPanel({
  bookId,
  hasUnapprovedChanges,
  canAddConcept,
  onAdd,
}: SopInboxPanelProps) {
  const t = useT();
  const canEdit = useHasRole("editor");
  const [params, setParams] = useState<SopInboxListParams>({ period: "30d", status: "open" });
  // 묶음 카드에 두면 사유를 적는 동안 목록이 바뀔 때 대화상자가 닫힌다.
  const [dismissing, setDismissing] = useState<SopInboxItem[]>([]);
  const dismiss = useChangeInboxStatus(bookId);
  const { query, rangeTooLong, similarity } = useSopInbox(bookId, params, canEdit);
  const inbox = query.data;

  // 상태를 바꾸는 동안 초안이 고쳐질 수 있어 응답이 온 때의 함수를 부른다. 묶음 카드는 목록이 바뀌면 사라지므로
  // 여기에 둔다. 이 화면을 떠났으면 부르지 않는다.
  const onAddRef = useRef<InboxAddHandler | null>(null);
  useLayoutEffect(() => {
    onAddRef.current = onAdd;
    return () => {
      onAddRef.current = null;
    };
  }, [onAdd]);
  const addToDraft = useCallback<InboxAddHandler>(
    (kind, texts) => onAddRef.current?.(kind, texts),
    [],
  );

  return (
    <div className="space-y-4">
      <p className="text-sm text-[hsl(var(--muted-foreground))]">
        {t("procedureBooks.inbox.description")}
      </p>
      <div className="space-y-2">
        <InboxFilters params={params} onChange={setParams} />
        <StatisticsTimezoneNote />
      </div>
      {inbox ? (
        <>
          <InboxNotices
            inbox={inbox}
            similarity={similarity}
            hasUnapprovedChanges={canEdit && hasUnapprovedChanges}
          />
          {inbox.groups.length === 0 ? (
            <EmptyState
              icon={Inbox}
              title={t("procedureBooks.inbox.empty")}
              description={t("procedureBooks.inbox.emptyDescription")}
            />
          ) : (
            <Tabs defaultValue="concept">
              <TabsList>
                {KINDS.map((kind) => (
                  <TabsTrigger key={kind} value={kind}>
                    {t(`procedureBooks.inbox.kind.${kind}`)}
                    <span className="ml-1.5 text-xs">{countItems(inbox.groups, kind)}</span>
                  </TabsTrigger>
                ))}
              </TabsList>
              {KINDS.map((kind) => {
                const groups = inbox.groups.filter((group) => group.kind === kind);
                return (
                  <TabsContent key={kind} value={kind} className="space-y-3">
                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                      {groups.length > 0
                        ? t(`procedureBooks.inbox.kindHint.${kind}`)
                        : t("procedureBooks.inbox.emptyKind")}
                    </p>
                    <ul className="space-y-3">
                      {groups.map((group) => (
                        <InboxGroupCard
                          key={representativeItem(group).id}
                          bookId={bookId}
                          group={group}
                          latestVersion={inbox.latestVersion}
                          canEdit={canEdit}
                          canAddConcept={canAddConcept}
                          onAdd={addToDraft}
                          onDismiss={setDismissing}
                        />
                      ))}
                    </ul>
                  </TabsContent>
                );
              })}
            </Tabs>
          )}
        </>
      ) : rangeTooLong || query.isError ? (
        <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
          {rangeTooLong || readProcedureBookError(query.error).status === 400
            ? t("procedureBooks.inbox.rangeInvalid")
            : t("procedureBooks.inbox.loadFailed")}
        </p>
      ) : (
        <div role="status" className="flex justify-center py-10">
          <Loader2
            className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]"
            aria-hidden="true"
          />
          <span className="sr-only">{t("procedureBooks.inbox.loading")}</span>
        </div>
      )}
      <InboxDismissDialog
        count={dismissing.length}
        pending={dismiss.isPending}
        onClose={() => setDismissing([])}
        onSubmit={(dismissReason) =>
          dismiss.mutate(
            { items: changeItems(dismissing), status: "dismissed", dismissReason },
            { onSuccess: () => setDismissing([]) },
          )
        }
      />
    </div>
  );
}

function InboxFilters({
  params,
  onChange,
}: {
  params: SopInboxListParams;
  onChange: (params: SopInboxListParams) => void;
}) {
  const t = useT();
  const [period, setPeriod] = useState<SopInboxPeriod | "custom">("30d");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");

  const selectPeriod = (next: SopInboxPeriod | "custom") => {
    setPeriod(next);
    // 직접 고르는 기간은 「적용」을 눌러야 조회한다.
    if (next !== "custom") onChange({ period: next, status: params.status });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <NativeSelect
        className="w-auto"
        aria-label={t("procedureBooks.inbox.periodFilter")}
        value={period}
        onChange={(e) => selectPeriod(e.target.value as SopInboxPeriod | "custom")}
      >
        {PERIODS.map(({ value, label }) => (
          <option key={value} value={value}>
            {t(label)}
          </option>
        ))}
        <option value="custom">{t("statistics.periodCustom")}</option>
      </NativeSelect>
      {period === "custom" && (
        <>
          <Input
            type="date"
            aria-label={t("statistics.customRangeStart")}
            className="h-9 w-auto text-sm"
            value={start}
            max={end || undefined}
            onChange={(e) => setStart(e.target.value)}
          />
          <span className="text-sm text-[hsl(var(--muted-foreground))]">–</span>
          <Input
            type="date"
            aria-label={t("statistics.customRangeEnd")}
            className="h-9 w-auto text-sm"
            value={end}
            min={start || undefined}
            onChange={(e) => setEnd(e.target.value)}
          />
          <Button
            variant="outline"
            size="sm"
            disabled={!start || !end}
            onClick={() =>
              onChange({ period: "custom", startDate: start, endDate: end, status: params.status })
            }
          >
            {t("statistics.customRangeApply")}
          </Button>
        </>
      )}
      <NativeSelect
        className="w-auto"
        aria-label={t("procedureBooks.inbox.statusFilter")}
        value={params.status}
        onChange={(e) => onChange({ ...params, status: e.target.value as SopInboxStatusFilter })}
      >
        {STATUS_FILTERS.map((status) => (
          <option key={status} value={status}>
            {t(`procedureBooks.inbox.filter.${status}`)}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

const SIMILARITY_NOTICES: Partial<Record<InboxSimilarityState, TranslationKey>> = {
  computing: "procedureBooks.inbox.similarityComputing",
  partial: "procedureBooks.inbox.similarityPartial",
  failed: "procedureBooks.inbox.similarityFailed",
  unavailable: "procedureBooks.inbox.similarityUnavailable",
};

/** 목록 위의 알림. 비슷한 글을 묶지 못했거나, 최신 300건만 실었거나, 초안의 변경이 다시 분류에 쓰이지 않을 때 보인다. */
function InboxNotices({
  inbox,
  similarity,
  hasUnapprovedChanges,
}: {
  inbox: SopInbox;
  similarity: InboxSimilarityState;
  hasUnapprovedChanges: boolean;
}) {
  const t = useT();
  const hasItems = inbox.groups.length > 0;
  const similarityNotice = hasItems ? SIMILARITY_NOTICES[similarity] : undefined;
  const canReclassify =
    inbox.latestVersion !== null &&
    inbox.groups.some((group) => reclassifyTargets(group).ids.length > 0);
  const notices = [
    inbox.limited && t("procedureBooks.inbox.limited", { max: SOP_INBOX_LIST_MAX }),
    similarityNotice && t(similarityNotice),
    hasUnapprovedChanges &&
      canReclassify &&
      t("procedureBooks.inbox.unapprovedNotUsed", { version: inbox.latestVersion ?? 0 }),
  ].filter((notice): notice is string => !!notice);
  if (notices.length === 0) return null;
  return (
    <div className="space-y-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
      {notices.map((notice) => (
        <p key={notice}>{notice}</p>
      ))}
    </div>
  );
}
