"use client";

import { useId, useMemo, useState } from "react";
import { AlertCircle, AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import {
  SOP_AUTHORING_ITEM_KINDS,
  type SopAuthoringNeededTool,
  type SopAuthoringProposal,
} from "@/lib/api/sop-authoring";
import { useT } from "@/lib/i18n";
import { translateProcedureBookCheckIssue } from "@/lib/i18n/procedure-book-check-labels";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { AuthoringItemCard } from "./authoring-item-card";
import { placeLabel } from "./authoring-labels";
import { itemName, mergeProposal, sameNameKeys, toggleSelection } from "./authoring-merge";
import { collectionItems } from "./definition-edit";
import { Notice } from "./notice";
import type { DefinitionUpdate } from "./use-definition-editor";
import { useCheckAddition, type AdditionCheck } from "./use-sop-authoring";

const NOTHING: ReadonlySet<string> = new Set();

/** 제안을 보고 항목을 골라 편집 중인 초안에 더한다. 서버에 저장하지 않는다. */
export function AuthoringProposal({
  bookId,
  proposal: { items, neededTools, droppedItemCount, unreadParts },
  definition,
  onUpdate,
  onAdded,
}: {
  bookId: string;
  proposal: SopAuthoringProposal;
  /** 편집 중인 정의 */
  definition: ProcedureBookDefinition;
  onUpdate: DefinitionUpdate;
  onAdded: () => void;
}) {
  const t = useT();
  const headingId = useId();
  const [selected, setSelected] = useState(NOTHING);
  const check = useCheckAddition(bookId);
  // 검사한 뒤 초안을 고쳤으면 그 결과는 지금 초안의 것이 아니다.
  const checkStatus = check.variables?.before === definition ? check.status : "idle";
  const names = useMemo(() => new Map(items.map((item) => [item.key, itemName(item)])), [items]);
  const sameNames = useMemo(() => sameNameKeys(definition, items), [definition, items]);
  const draftConcepts = useMemo(
    () => new Map(collectionItems(definition, "instances").map(({ id, label }) => [String(id), String(label ?? id)])),
    [definition],
  );
  const count = selected.size;

  const toggle = (key: string, checked: boolean) => {
    setSelected(toggleSelection(items, selected, key, checked));
    // 고른 것이 바뀌면 앞의 검사 결과는 맞지 않는다.
    check.reset();
  };
  const merged = (base: ProcedureBookDefinition) =>
    mergeProposal(base, items, selected, {
      conceptClass: t("procedureBooks.authoring.add.conceptClass"),
      answeredBy: t("procedureBooks.authoring.add.answeredBy"),
    });
  const add = () => {
    onUpdate(merged);
    toast.success(t("procedureBooks.authoring.add.added", { count }));
    setSelected(NOTHING);
    check.reset();
    onAdded();
  };

  return (
    <div className="space-y-4">
      {unreadParts.length > 0 && (
        <Notice tone="warning">
          <p>
            {t("procedureBooks.authoring.proposal.unread", {
              parts: unreadParts
                .map((part) => placeLabel(t, part) || t("procedureBooks.authoring.proposal.unreadUntitled"))
                .join(", "),
            })}
          </p>
        </Notice>
      )}
      {droppedItemCount > 0 && (
        <Notice tone="warning">
          <p>{t("procedureBooks.authoring.proposal.dropped", { count: droppedItemCount })}</p>
        </Notice>
      )}
      {items.length === 0 ? (
        <p className="py-6 text-sm text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.authoring.proposal.empty")}
        </p>
      ) : (
        <>
          {items.some(({ kind }) => kind === "procedure") && (
            <Notice tone="info">
              <p>{t("procedureBooks.authoring.proposal.blanks")}</p>
              <p>{t("procedureBooks.authoring.proposal.blanksCheck")}</p>
            </Notice>
          )}
          {SOP_AUTHORING_ITEM_KINDS.map((kind) => {
            const group = items.filter((item) => item.kind === kind);
            if (group.length === 0) return null;
            return (
              <section key={kind} aria-labelledby={`${headingId}-${kind}`} className="space-y-2">
                <h3 id={`${headingId}-${kind}`} className="text-sm font-semibold">
                  {t(`procedureBooks.authoring.kinds.${kind}`)} {group.length}
                </h3>
                <ul className="space-y-2">
                  {group.map((item) => (
                    <AuthoringItemCard
                      key={item.key}
                      item={item}
                      names={names}
                      draftConcepts={draftConcepts}
                      checked={selected.has(item.key)}
                      sameName={sameNames.has(item.key)}
                      onToggle={(checked) => toggle(item.key, checked)}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </>
      )}
      {neededTools.length > 0 && <NeededTools tools={neededTools} names={names} />}
      {items.length > 0 && (
        <div className="sticky -bottom-6 -mx-6 -mb-6 space-y-3 border-t border-[hsl(var(--border))] bg-[hsl(var(--background))] px-6 py-4">
          <div role="status" className="max-h-60 overflow-y-auto empty:hidden">
            {checkStatus === "success" && check.data && <NewIssues {...check.data} />}
            {checkStatus === "error" && (
              <Notice tone="warning">
                <p>{t("procedureBooks.authoring.add.checkFailed")}</p>
              </Notice>
            )}
          </div>
          {checkStatus === "success" || checkStatus === "error" ? (
            <Button onClick={add}>{t("procedureBooks.authoring.add.submit", { count })}</Button>
          ) : (
            <Button
              onClick={() => check.mutate({ before: definition, after: merged(definition) })}
              disabled={count === 0 || checkStatus === "pending"}
            >
              {checkStatus === "pending" && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {checkStatus === "pending"
                ? t("procedureBooks.authoring.add.checking")
                : t("procedureBooks.authoring.add.check", { count })}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function NeededTools({
  tools,
  names,
}: {
  tools: readonly SopAuthoringNeededTool[];
  names: ReadonlyMap<string, string>;
}) {
  const t = useT();
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h3 id={headingId} className="text-sm font-semibold">
        {t("procedureBooks.authoring.proposal.neededTools")} {tools.length}
      </h3>
      <p className="text-xs text-[hsl(var(--muted-foreground))]">
        {t("procedureBooks.authoring.proposal.neededToolsHint")}
      </p>
      <ul className="space-y-2">
        {tools.map(({ name, purpose, itemKeys }) => (
          <li key={name} className="space-y-0.5 rounded-lg border border-[hsl(var(--border))] p-3 text-sm">
            <p className="font-medium">{name}</p>
            {purpose && <p>{purpose}</p>}
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              {t("procedureBooks.authoring.proposal.neededFor", {
                names: itemKeys.map((key) => names.get(key) ?? key).join(", "),
              })}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 더하면 새로 생기는 오류와 경고. 견준 결과가 일부뿐이면 새 문제가 없다고 하지 않는다. */
function NewIssues({ issues, partial }: AdditionCheck) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  if (issues.length === 0 && !partial) {
    return <p className="text-sm">{t("procedureBooks.authoring.add.noIssues")}</p>;
  }
  const errors = issues.filter(({ severity }) => severity === "error");
  const warnings = issues.filter(({ severity }) => severity !== "error");
  return (
    <div className="space-y-3 text-sm">
      {partial && (
        <div data-testid="authoring-partial-check">
          <Notice tone="warning">
            <p>{t("procedureBooks.authoring.add.partial")}</p>
          </Notice>
        </div>
      )}
      {[
        { list: errors, title: "newErrors", Icon: AlertCircle, color: "text-[hsl(var(--destructive))]" } as const,
        { list: warnings, title: "newWarnings", Icon: AlertTriangle, color: "text-amber-700 dark:text-amber-400" } as const,
      ]
        .filter(({ list }) => list.length > 0)
        .map(({ list, title, Icon, color }) => (
          <div key={title}>
            <p className={`flex items-center gap-1.5 font-medium ${color}`}>
              <Icon className="h-4 w-4" aria-hidden="true" />
              {t(`procedureBooks.authoring.add.${title}`, { count: list.length })}
            </p>
            <ul className="mt-1 space-y-1 text-xs">
              {list.map((issue, index) => (
                <li key={index}>
                  <span className="font-mono">{issue.target}</span> {translateProcedureBookCheckIssue(issue, locale)}
                </li>
              ))}
            </ul>
          </div>
        ))}
    </div>
  );
}
