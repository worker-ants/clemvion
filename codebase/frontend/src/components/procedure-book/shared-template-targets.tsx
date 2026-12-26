"use client";

import { SHARED_TEMPLATE_TARGET_LIMIT } from "@/lib/api/shared-procedure-book-templates";
import { useT } from "@/lib/i18n";
import type { SharedTemplateTargetRow } from "./use-shared-templates";

/** 이름을 모르는 워크스페이스가 여럿이면 앞자리로 가른다. */
const SHORT_ID_LENGTH = 8;

/** 공유 대상 고르기(CLE-SOP-TEMPLATE 「게시하기」 3). 게시 대화상자와 「공유 대상 변경」이 함께 쓴다. */
export function SharedTemplateTargets({
  rows,
  count,
  onToggle,
  disabled,
}: {
  rows: SharedTemplateTargetRow[];
  count: number;
  onToggle: (workspaceId: string, checked: boolean) => void;
  disabled: boolean;
}) {
  const t = useT();
  return (
    <fieldset className="min-w-0 space-y-1.5" disabled={disabled}>
      <legend className="text-sm font-medium">{t("procedureBooks.sharedTemplates.targets.title")}</legend>
      <p className="text-xs text-[hsl(var(--muted-foreground))]">
        {t("procedureBooks.sharedTemplates.targets.hint")}
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.sharedTemplates.targets.empty")}
        </p>
      ) : (
        <>
          <ul className="max-h-48 overflow-y-auto rounded-md border border-[hsl(var(--border))] p-2">
            {rows.map(({ workspaceId, name, checked }) => (
              <li key={workspaceId}>
                <label className="flex cursor-pointer items-start gap-2 py-1 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={checked}
                    onChange={(event) => onToggle(workspaceId, event.target.checked)}
                  />
                  <span className="min-w-0 break-words">
                    {name ??
                      t("procedureBooks.sharedTemplates.targets.unknownWorkspace", {
                        id: workspaceId.slice(0, SHORT_ID_LENGTH),
                      })}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <p className="text-right text-xs text-[hsl(var(--muted-foreground))]">
            {t("procedureBooks.sharedTemplates.targets.count", { count, max: SHARED_TEMPLATE_TARGET_LIMIT })}
          </p>
        </>
      )}
      {count > SHARED_TEMPLATE_TARGET_LIMIT && (
        <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
          {t("procedureBooks.sharedTemplates.targets.overLimit", { max: SHARED_TEMPLATE_TARGET_LIMIT })}
        </p>
      )}
    </fieldset>
  );
}
