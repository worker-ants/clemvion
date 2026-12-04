"use client";

import { useId } from "react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";
import type { WebChatIdentityMode } from "@/lib/types/trigger";

const MODE_OPTIONS = [
  {
    value: "off",
    label: "webChat.identity.mode.off",
    hint: "webChat.identity.mode.offHint",
  },
  {
    value: "optional",
    label: "webChat.identity.mode.optional",
    hint: "webChat.identity.mode.optionalHint",
  },
  {
    value: "required",
    label: "webChat.identity.mode.required",
    hint: "webChat.identity.mode.requiredHint",
  },
] as const satisfies readonly {
  value: WebChatIdentityMode;
  label: string;
  hint: string;
}[];

interface Props {
  mode: WebChatIdentityMode;
  onChange: (mode: WebChatIdentityMode) => void;
  canEdit: boolean;
  /** 시크릿이 없으면 선택 · 필수를 끈다. */
  hasSecret: boolean;
}

/** 고객 식별 검증 모드 라디오(끔 · 선택 · 필수). */
export function IdentityModeField({
  mode,
  onChange,
  canEdit,
  hasSecret,
}: Props) {
  const t = useT();
  const name = useId();
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-medium">
        {t("webChat.identity.mode.label")}
      </legend>
      {MODE_OPTIONS.map((option) => {
        const disabled = !canEdit || (!hasSecret && option.value !== "off");
        return (
          <label
            key={option.value}
            className={cn(
              "flex items-start gap-2 rounded-md border border-[hsl(var(--border))] p-3 text-sm",
              disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
              mode === option.value && "border-[hsl(var(--primary))]",
            )}
          >
            <input
              type="radio"
              className="mt-0.5"
              name={name}
              value={option.value}
              checked={mode === option.value}
              disabled={disabled}
              onChange={() => onChange(option.value)}
            />
            <span className="space-y-0.5">
              <span className="block font-medium">{t(option.label)}</span>
              <span className="block text-xs text-[hsl(var(--muted-foreground))]">
                {t(option.hint)}
              </span>
            </span>
          </label>
        );
      })}
      {!hasSecret && (
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          {t("webChat.identity.mode.needsSecret")}
        </p>
      )}
    </fieldset>
  );
}
