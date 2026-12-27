"use client";

import { memo, useId, useMemo, useState } from "react";
import {
  SHARED_TEMPLATE_REVIEW_KINDS,
  type SharedTemplateReviewItem,
  type SharedTemplateReviewKind,
} from "@/lib/api/shared-procedure-book-templates";
import { useT } from "@/lib/i18n";
import { clipText } from "./clip-text";

/** 접어 둔 값에서 보이는 분량. 응답 예시와 안내 문서 본문처럼 긴 값만 걸린다. */
const PREVIEW_CHARS = 200;
const PREVIEW_LINES = 4;

/** 접어 두고 보일 앞부분. 다 보여도 되는 값이면 `null` 이다. */
function previewOf(value: string): string | null {
  const head = value.split("\n", PREVIEW_LINES).join("\n");
  const preview = clipText(head, PREVIEW_CHARS);
  return preview.length < value.length ? preview : null;
}

interface ReviewGroup {
  /** 이 화면이 모르는 종류를 모은 묶음은 `null` 이다. 서버를 먼저 배포하는 동안에도 자리를 빠뜨리지 않는다. */
  kind: SharedTemplateReviewKind | null;
  items: SharedTemplateReviewItem[];
}

function groupByKind(items: SharedTemplateReviewItem[]): ReviewGroup[] {
  const known = new Set<string>(SHARED_TEMPLATE_REVIEW_KINDS);
  return [
    ...SHARED_TEMPLATE_REVIEW_KINDS.map((kind) => ({ kind, items: items.filter((item) => item.kind === kind) })),
    { kind: null, items: items.filter((item) => !known.has(item.kind)) },
  ].filter((group) => group.items.length > 0);
}

/**
 * 게시하기 전에 확인할 자리(CLE-SOP-TEMPLATE 「확인할 자리」). 종류별로 묶어 요소와 자리, 값을 보인다.
 * 값은 고치지 못한다. 자리가 많으면 목록 안에서 넘겨 본다. 이름을 적는 동안 다시 그리지 않도록 memo 로 감싼다.
 */
export const SharedTemplateReviewItems = memo(function SharedTemplateReviewItems({
  items,
}: {
  items: SharedTemplateReviewItem[];
}) {
  const t = useT();
  const titleId = useId();
  const groups = useMemo(() => groupByKind(items), [items]);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p id={titleId} className="text-sm font-medium">
          {t("procedureBooks.sharedTemplates.review.title")}
        </p>
        <span className="text-xs text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.sharedTemplates.review.total", { count: items.length })}
        </span>
      </div>
      <p className="text-xs text-[hsl(var(--muted-foreground))]">
        {t("procedureBooks.sharedTemplates.review.hint")}
      </p>
      <div
        role="region"
        aria-labelledby={titleId}
        tabIndex={0}
        className="max-h-80 space-y-4 overflow-y-auto rounded-md border border-[hsl(var(--border))] p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
      >
        {groups.length === 0 && (
          <p className="text-sm text-[hsl(var(--muted-foreground))]">
            {t("procedureBooks.sharedTemplates.review.empty")}
          </p>
        )}
        {groups.map(({ kind, items: grouped }) => (
          <section key={kind ?? "other"} className="space-y-2">
            <h3 className="text-sm font-medium">
              {t("procedureBooks.sharedTemplates.review.group", {
                kind: kind
                  ? t(`procedureBooks.sharedTemplates.review.kinds.${kind}`)
                  : t("procedureBooks.sharedTemplates.review.otherKind"),
                count: grouped.length,
              })}
            </h3>
            <ul className="space-y-2">
              {grouped.map((item, index) => (
                <ReviewItemRow key={`${item.element.type}-${item.element.id}-${item.path}-${index}`} item={item} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
});

function ReviewItemRow({ item: { element, path, value } }: { item: SharedTemplateReviewItem }) {
  const t = useT();
  const placeId = useId();
  const [expanded, setExpanded] = useState(false);
  const preview = previewOf(value);
  return (
    <li className="min-w-0 rounded border border-[hsl(var(--border))] px-2 py-1.5 text-sm">
      <p id={placeId} className="break-words text-xs text-[hsl(var(--muted-foreground))]">
        {t(`procedureBooks.sharedTemplates.review.elements.${element.type}`)} <span className="font-mono">{element.id}</span>
        {" · "}
        <span className="font-mono">{path || t("procedureBooks.sharedTemplates.review.idOnly")}</span>
      </p>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        {preview !== null && !expanded ? `${preview}…` : value}
      </p>
      {preview !== null && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-describedby={placeId}
          onClick={() => setExpanded((open) => !open)}
          className="text-xs font-medium underline"
        >
          {expanded
            ? t("procedureBooks.sharedTemplates.review.collapse")
            : t("procedureBooks.sharedTemplates.review.showAll", { count: value.length })}
        </button>
      )}
    </li>
  );
}
