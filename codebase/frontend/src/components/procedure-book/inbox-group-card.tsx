"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { formatDate } from "@/lib/utils/date";
import {
  SOP_INBOX_RECLASSIFY_MAX,
  type SopInboxGroup,
  type SopInboxItem,
  type SopInboxKind,
  type SopInboxStatusChange,
} from "@/lib/api/sop-inbox";
import { InboxDismissDialog } from "./inbox-dismiss-dialog";
import { InboxItemRow } from "./inbox-item-row";
import { openItems, reclassifyTargets, referenceTexts, representativeItem } from "./inbox-model";
import { useChangeInboxStatus, useReclassifyInbox } from "./use-sop-inbox";

/** 편집 중인 초안에 빈 개념이나 절차를 더하고 그 탭으로 옮긴다. `texts` 는 참고로 보일 고객 글이다. */
export type InboxAddHandler = (kind: SopInboxKind, texts: string[]) => void;

interface InboxGroupCardProps {
  bookId: string;
  group: SopInboxGroup;
  latestVersion: number | null;
  canEdit: boolean;
  canAddConcept: boolean;
  onAdd: InboxAddHandler;
}

const changeOf = (items: SopInboxItem[]): SopInboxStatusChange["items"] =>
  items.map(({ id, status }) => ({ id, from: status }));

/** 비슷한 메시지 묶음 하나. 버튼은 묶음의 열린 항목에 하는 동작이라 열린 항목이 없으면 보이지 않는다. */
export function InboxGroupCard({
  bookId,
  group,
  latestVersion,
  canEdit,
  canAddConcept,
  onAdd,
}: InboxGroupCardProps) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const [expanded, setExpanded] = useState(false);
  const [dismissing, setDismissing] = useState<SopInboxItem[]>([]);
  const change = useChangeInboxStatus(bookId);
  const reclassify = useReclassifyInbox(bookId);
  const busy = change.isPending || reclassify.isPending;

  // 상태를 바꾸는 동안 초안이 고쳐질 수 있다. 응답이 온 뒤에는 그때의 초안에 더하는 함수를 부른다.
  const onAddRef = useRef(onAdd);
  useLayoutEffect(() => {
    onAddRef.current = onAdd;
  }, [onAdd]);

  const open = openItems(group);
  const { ids, remaining } = reclassifyTargets(group);
  const text = representativeItem(group).text;
  const isConcept = group.kind === "concept";
  const addBlocked = isConcept && !canAddConcept;

  const add = () => {
    const texts = referenceTexts(group);
    const fresh = open.filter((item) => item.status === "new");
    if (fresh.length === 0) {
      onAdd(group.kind, texts);
      return;
    }
    change.mutate(
      { items: changeOf(fresh), status: "reviewing" },
      { onSuccess: () => onAddRef.current(group.kind, texts) },
    );
  };

  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <li
      className="rounded-md border border-[hsl(var(--border))]"
      data-testid={`inbox-group-${representativeItem(group).id}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="flex min-w-0 flex-1 basis-64 items-start gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
        >
          <Chevron className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 space-y-1">
            {text ? (
              <span className="line-clamp-2 break-words text-sm font-medium">{text}</span>
            ) : (
              <span className="text-sm text-[hsl(var(--muted-foreground))]">
                {t("procedureBooks.inbox.textMissing")}
              </span>
            )}
            <span className="flex flex-wrap items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]">
              {!isConcept && (
                <Badge variant="outline">
                  {group.concept
                    ? group.concept.label || group.concept.id
                    : t("procedureBooks.inbox.conceptUnknown")}
                </Badge>
              )}
              <span>{t("procedureBooks.inbox.itemCount", { count: group.items.length })}</span>
              <span>
                {t("procedureBooks.inbox.lastAt", {
                  date: formatDate(group.items[0].at, "datetime", locale),
                })}
              </span>
            </span>
          </span>
        </button>
        {canEdit && open.length > 0 && (
          <div className="flex flex-col items-end gap-1">
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="outline" disabled={busy || addBlocked} onClick={add}>
                {isConcept
                  ? t("procedureBooks.inbox.addConcept")
                  : t("procedureBooks.inbox.addProcedure")}
              </Button>
              {latestVersion !== null && ids.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => reclassify.mutate(ids)}
                >
                  {reclassify.isPending && (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />
                  )}
                  {reclassify.isPending
                    ? t("procedureBooks.inbox.reclassifying")
                    : t("procedureBooks.inbox.reclassify", {
                        count: ids.length,
                        version: latestVersion,
                      })}
                </Button>
              )}
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setDismissing(open)}>
                {t("procedureBooks.inbox.dismiss")}
              </Button>
            </div>
            {addBlocked && (
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                {t("procedureBooks.editor.needsClass")}
              </p>
            )}
            {latestVersion !== null && remaining > 0 && (
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                {t("procedureBooks.inbox.reclassifyRemaining", {
                  max: SOP_INBOX_RECLASSIFY_MAX,
                  count: remaining,
                })}
              </p>
            )}
          </div>
        )}
      </div>
      {expanded && (
        <ul className="divide-y divide-[hsl(var(--border))] border-t border-[hsl(var(--border))]">
          {group.items.map((item) => (
            <InboxItemRow
              key={item.id}
              item={item}
              canEdit={canEdit}
              disabled={busy}
              onChangeStatus={(status) => {
                if (status === "dismissed") setDismissing([item]);
                else change.mutate({ items: changeOf([item]), status });
              }}
            />
          ))}
        </ul>
      )}
      <InboxDismissDialog
        count={dismissing.length}
        pending={change.isPending}
        onClose={() => setDismissing([])}
        onSubmit={(dismissReason) =>
          change.mutate(
            { items: changeOf(dismissing), status: "dismissed", dismissReason },
            { onSuccess: () => setDismissing([]) },
          )
        }
      />
    </li>
  );
}
