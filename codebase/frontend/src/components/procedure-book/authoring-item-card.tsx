"use client";

import { useId, type ReactNode } from "react";
import type { SopAuthoringItem } from "@/lib/api/sop-authoring";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";
import { placeLabel } from "./authoring-labels";
import { isSelectable, itemName } from "./authoring-merge";
import { isRecord } from "./definition-model";
import { Id } from "./definition-views";

/** 제안 항목 하나. 내용 · 근거 문장 · 고를 수 없는 이유를 보인다(CLE-SOP-AUTHOR 「화면」 제안). */
export function AuthoringItemCard({
  item,
  names,
  draftConcepts,
  checked,
  sameName,
  onToggle,
}: {
  item: SopAuthoringItem;
  /** 제안 항목의 `key` 에서 이름으로 */
  names: ReadonlyMap<string, string>;
  /** 편집 중인 초안에 있는 개념의 ID 에서 이름으로 */
  draftConcepts: ReadonlyMap<string, string>;
  checked: boolean;
  /** 이름이 같은 항목이 편집 중인 초안에 있다. */
  sameName: boolean;
  onToggle: (checked: boolean) => void;
}) {
  const t = useT();
  const notesId = useId();
  const name = itemName(item);
  const selectable = isSelectable(item);
  const linked = (keys: readonly string[]) => keys.map((key) => names.get(key) ?? key);
  const concepts = [
    ...item.existingConceptIds.flatMap((id) => draftConcepts.get(id) ?? []),
    ...linked(item.conceptKeys),
  ];
  return (
    <li
      className={cn(
        "space-y-2 rounded-lg border border-[hsl(var(--border))] p-3 text-sm",
        !selectable && "bg-[hsl(var(--muted)/0.4)]",
      )}
    >
      <label className="flex items-start gap-2 font-medium">
        <input
          type="checkbox"
          className="mt-1"
          aria-label={t("procedureBooks.authoring.proposal.select", { name })}
          aria-describedby={notesId}
          checked={checked}
          disabled={!selectable}
          onChange={(event) => onToggle(event.target.checked)}
        />
        <span className="min-w-0 break-words">{name}</span>
      </label>
      <div id={notesId} className="space-y-1 empty:hidden">
        {item.problems.map(({ code, params }) => (
          <p key={code} className="text-xs text-[hsl(var(--destructive))]">
            {t(`procedureBooks.authoring.proposal.problem.${code}`, { numbers: (params.numbers ?? []).join(", ") })}
          </p>
        ))}
        {sameName && <Warning>{t("procedureBooks.authoring.proposal.sameName")}</Warning>}
        {item.definition.automation === "approve" && (
          <Warning>{t("procedureBooks.authoring.proposal.approve")}</Warning>
        )}
        {item.truncated && <Warning>{t("procedureBooks.authoring.proposal.truncated")}</Warning>}
      </div>
      <dl className="space-y-1.5 empty:hidden">
        <ItemContent item={item} />
        {concepts.length > 0 && (
          <Row label={t("procedureBooks.authoring.proposal.concepts")}>{concepts.join(", ")}</Row>
        )}
        {item.guideKeys.length > 0 && (
          <Row label={t("procedureBooks.authoring.proposal.guides")}>{linked(item.guideKeys).join(", ")}</Row>
        )}
      </dl>
      {item.evidence.length > 0 && (
        <details open={item.kind !== "guide"}>
          <summary className="cursor-pointer text-xs text-[hsl(var(--muted-foreground))]">
            {t("procedureBooks.authoring.proposal.evidence")}
          </summary>
          <ul className="mt-1 space-y-1">
            {item.evidence.map((evidence, index) => {
              const place = placeLabel(t, evidence);
              return (
                <li key={index} className="border-l-2 border-[hsl(var(--border))] pl-2 text-xs">
                  <q className="whitespace-pre-wrap break-words">{evidence.text}</q>
                  {place && <span className="ml-1 text-[hsl(var(--muted-foreground))]">{place}</span>}
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {item.droppedQuoteCount > 0 && (
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.authoring.proposal.droppedQuotes", { count: item.droppedQuoteCount })}
        </p>
      )}
    </li>
  );
}

const Warning = ({ children }: { children: ReactNode }) => (
  <p className="text-xs text-amber-700 dark:text-amber-400">{children}</p>
);

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-[hsl(var(--muted-foreground))]">{label}</dt>
      <dd className="whitespace-pre-wrap break-words">{children}</dd>
    </div>
  );
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** 제안이 채운 칸만 보인다. 비워 둔 칸은 목록 위에 한 번 알린다. */
function ItemContent({ item: { kind, definition } }: { item: SopAuthoringItem }) {
  const t = useT();
  if (kind === "guide") {
    return <Row label={t("procedureBooks.definition.fields.body")}>{text(definition.body)}</Row>;
  }
  if (kind === "concept") {
    const description = text(definition.description);
    return description && <Row label={t("procedureBooks.definition.fields.description")}>{description}</Row>;
  }
  const condition = text(definition.semanticCondition);
  const needs = isRecord(definition.needs) ? Object.entries(definition.needs) : [];
  const action = isRecord(definition.action) ? definition.action : null;
  const params = isRecord(action?.params) ? Object.entries(action.params) : [];
  return (
    <>
      {condition && <Row label={t("procedureBooks.definition.fields.semanticCondition")}>{condition}</Row>}
      {needs.length > 0 && (
        <Row label={t("procedureBooks.definition.fields.needs")}>
          <ul className="space-y-0.5">
            {needs.map(([name, need]) => (
              <li key={name}>{needText(name, need)}</li>
            ))}
          </ul>
        </Row>
      )}
      {action && (
        <Row label={t("procedureBooks.definition.fields.action")}>
          <Id>{text(action.toolId)}</Id> {text(action.type)}
          {params.map(([input, value]) => (
            <span key={input} className="block font-mono text-xs">
              {input} ← {String(value)}
            </span>
          ))}
        </Row>
      )}
    </>
  );
}

/** 값 이름, 종류와 고를 값, 설명을 한 줄로 쓴 것 */
function needText(name: string, need: unknown): string {
  const { type, description } = isRecord(need) ? need : {};
  const { kind, values } = isRecord(type) ? type : {};
  const choices = Array.isArray(values) ? `: ${values.join(", ")}` : "";
  return [`${name} (${text(kind)}${choices})`, text(description)].filter(Boolean).join(" · ");
}
