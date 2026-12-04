"use client";

import { useId } from "react";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useT } from "@/lib/i18n";
import { useOrgCafe24Integrations } from "./use-web-chat-identity";

interface Props {
  sourceId: string;
  onChange: (sourceId: string) => void;
  canEdit: boolean;
}

/** 회원 ID 출처(조직 Cafe24 통합) 선택. 목록에 없는 저장값은 따로 한 줄로 보여 준다. */
export function IdentityMemberSourceField({
  sourceId,
  onChange,
  canEdit,
}: Props) {
  const t = useT();
  const id = useId();
  const sources = useOrgCafe24Integrations();
  const sourceOptions = sources.data ?? [];
  const missingSourceId =
    sourceId !== "" && !sourceOptions.some((s) => s.id === sourceId)
      ? sourceId
      : null;

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{t("webChat.identity.memberSource.label")}</Label>
      <NativeSelect
        id={id}
        value={sourceId}
        disabled={!canEdit}
        aria-busy={sources.isPending}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{t("webChat.identity.memberSource.none")}</option>
        {sourceOptions.map((source) => (
          <option key={source.id} value={source.id}>
            {source.name}
          </option>
        ))}
        {missingSourceId && (
          <option value={missingSourceId}>
            {sources.isSuccess
              ? t("webChat.identity.memberSource.missing", {
                  id: missingSourceId,
                })
              : missingSourceId}
          </option>
        )}
      </NativeSelect>
      <p className="text-xs text-[hsl(var(--muted-foreground))]">
        {t("webChat.identity.memberSource.hint")}
      </p>
      {sources.isError && (
        <p className="text-xs text-[hsl(var(--destructive))]">
          {t("webChat.identity.memberSource.loadError")}
        </p>
      )}
    </div>
  );
}
