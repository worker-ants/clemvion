"use client";

import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { RoleGate } from "@/components/auth/role-gate";
import { Button } from "@/components/ui/button";
import { procedureBooksApi, procedureBookTemplatesQueryKey } from "@/lib/api/procedure-books";
import type { SharedProcedureBookTemplate } from "@/lib/api/shared-procedure-book-templates";
import { useT, type TranslationKey } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { formatDate } from "@/lib/utils/date";
import { SharedTemplateConfirmDialog } from "./shared-template-confirm-dialog";
import { useSharedTemplates } from "./use-shared-templates";

/**
 * 기본 템플릿마다 고르기 전에 알려 줄 말의 i18n 키. 템플릿이 쓰는 외부 서비스 권한처럼 목록 API 에 없는 안내다
 * (CLE-SOP-BOOK-UI 「템플릿」). 없는 템플릿은 안내 없이 보인다.
 */
const TEMPLATE_NOTES: Record<string, TranslationKey> = {
  "cafe24-cs-standard": "procedureBooks.create.templateNoteCafe24",
};

/** 고른 템플릿. 기본 템플릿은 `key`, 공유 템플릿은 템플릿 ID 로 가리킨다. */
export interface TemplateChoice {
  source: "builtIn" | "shared";
  id: string;
}

function isSame(a: TemplateChoice | null, b: TemplateChoice): boolean {
  return a !== null && a.source === b.source && a.id === b.id;
}

/**
 * 새 절차집을 시작할 템플릿 고르기. 기본 템플릿과 공유 템플릿의 두 목록을 읽는다.
 * 고를 템플릿이 모두 합쳐 하나일 때만 미리 고른다. 두 목록을 모두 받기 전에는 세지 않는다. 전에 받아 둔 공유 템플릿
 * 목록만으로도 세지 않는다. 고른 템플릿이 목록에서 사라지면 고르지 않은 것이 된다.
 */
export function useTemplateChoice(enabled: boolean) {
  const [picked, setPicked] = useState<TemplateChoice | null>(null);
  const builtIn = useQuery({
    queryKey: procedureBookTemplatesQueryKey(),
    queryFn: () => procedureBooksApi.templates(),
    staleTime: Infinity,
    enabled,
  });
  const shared = useSharedTemplates({ enabled });

  const choices: TemplateChoice[] = [
    ...(builtIn.data ?? []).map(({ key }) => ({ source: "builtIn" as const, id: key })),
    ...(shared.data ?? []).map(({ id }) => ({ source: "shared" as const, id })),
  ];
  const loaded = builtIn.isSuccess && shared.isSuccess && shared.isFetchedAfterMount;
  const only = loaded && choices.length === 1 ? choices[0] : null;
  const selected = choices.find((choice) => isSame(picked, choice)) ?? only;

  return { builtIn, shared, selected, pick: setPicked, empty: loaded && choices.length === 0 };
}

/** 템플릿 목록을 「기본 템플릿」과 「공유 템플릿」으로 나눠 보인다(CLE-SOP-TEMPLATE 「화면」). 빈 묶음은 보이지 않는다. */
export function TemplatePicker({
  choice: { builtIn, shared, selected, pick, empty },
  disabled,
}: {
  choice: ReturnType<typeof useTemplateChoice>;
  disabled: boolean;
}) {
  const t = useT();
  const [leaving, setLeaving] = useState<SharedProcedureBookTemplate | null>(null);
  const note = selected?.source === "builtIn" ? TEMPLATE_NOTES[selected.id] : undefined;
  const radioProps = (choice: TemplateChoice) => ({
    checked: isSame(selected, choice),
    onSelect: () => pick(choice),
  });

  return (
    <div className="space-y-4">
      {builtIn.isPending && <MutedText>{t("procedureBooks.create.templatesLoading")}</MutedText>}
      {builtIn.isError && <ErrorText>{t("procedureBooks.create.templatesFailed")}</ErrorText>}
      {builtIn.data && builtIn.data.length > 0 && (
        <TemplateGroup title={t("procedureBooks.create.template")} disabled={disabled}>
          {builtIn.data.map(({ key, name, services }) => (
            <TemplateItem key={key} name={name} {...radioProps({ source: "builtIn", id: key })}>
              {services.length > 0 && (
                <span className="block">
                  {t("procedureBooks.create.templateServices", { services: services.join(", ") })}
                </span>
              )}
            </TemplateItem>
          ))}
        </TemplateGroup>
      )}
      {note && <p className="text-xs text-[hsl(var(--muted-foreground))]">{t(note)}</p>}

      {shared.isPending && <MutedText>{t("procedureBooks.sharedTemplates.pick.loading")}</MutedText>}
      {shared.isError && <ErrorText>{t("procedureBooks.sharedTemplates.pick.loadFailed")}</ErrorText>}
      {shared.data && shared.data.length > 0 && (
        <TemplateGroup title={t("procedureBooks.sharedTemplates.pick.group")} disabled={disabled}>
          {shared.data.map((template) => (
            <TemplateItem
              key={template.id}
              name={template.name}
              {...radioProps({ source: "shared", id: template.id })}
              action={
                !template.owned && (
                  <RoleGate minRole="admin">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setLeaving(template)}
                      aria-label={t("procedureBooks.sharedTemplates.pick.leaveAria", { name: template.name })}
                    >
                      {t("procedureBooks.sharedTemplates.pick.leave")}
                    </Button>
                  </RoleGate>
                )
              }
            >
              <SharedTemplateSummary template={template} />
            </TemplateItem>
          ))}
        </TemplateGroup>
      )}

      {empty && <MutedText>{t("procedureBooks.create.templatesEmpty")}</MutedText>}
      <SharedTemplateConfirmDialog action="leave" template={leaving} onClose={() => setLeaving(null)} />
    </div>
  );
}

/** 공유 템플릿의 설명 · 게시한 워크스페이스 · 게시 시각과, 만든 뒤 이어야 할 것 */
function SharedTemplateSummary({ template }: { template: SharedProcedureBookTemplate }) {
  const t = useT();
  const locale = useLocaleStore((state) => state.locale);
  const { description, publisherName, publishVersion, publishedAt, services, workflowLabels, usesKnowledgeBase } =
    template;
  const needs = [
    services.length > 0 &&
      t("procedureBooks.sharedTemplates.pick.needsServices", { services: services.join(", ") }),
    workflowLabels.length > 0 &&
      t("procedureBooks.sharedTemplates.pick.needsWorkflows", { labels: workflowLabels.join(", ") }),
    usesKnowledgeBase && t("procedureBooks.sharedTemplates.pick.needsKnowledgeBase"),
  ].filter(Boolean);
  return (
    <>
      {description && <span className="block whitespace-pre-line">{description}</span>}
      <span className="block">
        {t("procedureBooks.sharedTemplates.pick.publisher", {
          publisher: publisherName,
          version: publishVersion,
          date: formatDate(publishedAt, "datetime", locale),
        })}
      </span>
      {needs.length > 0 && (
        <span className="block">
          {t("procedureBooks.sharedTemplates.pick.needs", { needs: needs.join(" · ") })}
        </span>
      )}
    </>
  );
}

function TemplateGroup({ title, disabled, children }: { title: string; disabled: boolean; children: ReactNode }) {
  return (
    <fieldset className="min-w-0" disabled={disabled}>
      <legend className="mb-1 text-sm font-medium">{title}</legend>
      <ul className="space-y-2">{children}</ul>
    </fieldset>
  );
}

function TemplateItem({
  name,
  checked,
  onSelect,
  action,
  children,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex items-start gap-2 rounded-md border border-[hsl(var(--border))] p-2 text-sm has-[:checked]:border-[hsl(var(--primary))]">
      <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
        <input
          type="radio"
          name="procedure-book-template"
          checked={checked}
          onChange={onSelect}
          className="mt-1"
        />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <span className="block font-medium">{name}</span>
          <span className="block space-y-0.5 text-xs text-[hsl(var(--muted-foreground))]">{children}</span>
        </span>
      </label>
      {action}
    </li>
  );
}

function MutedText({ children }: { children: ReactNode }) {
  return <p className="text-sm text-[hsl(var(--muted-foreground))]">{children}</p>;
}

function ErrorText({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
      {children}
    </p>
  );
}
