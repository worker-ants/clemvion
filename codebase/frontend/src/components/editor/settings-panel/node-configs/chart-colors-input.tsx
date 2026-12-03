"use client";

import { useId, useState } from "react";
import { Plus, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { isChartColor } from "@/components/editor/run-results/renderers/chart-series";
import { useT } from "@/lib/i18n";

/**
 * Chart 설정 화면 「그룹과 색상」 행의 Colors 입력(CLE-NODE-CHART 설정 화면).
 * 렌더러가 쓰지 않는 형식(REQ-CHART-020)은 넣을 때 막는다.
 * 이미 저장된 허용 밖 값은 지우지 않고 차트에 쓰지 않는다고 표시한다.
 */
export function ChartColorsInput({
  value,
  onChange,
}: {
  /** 저장된 `colors`. 배열이 아니면 빈 목록으로 본다. */
  value: unknown;
  onChange: (colors: unknown[]) => void;
}) {
  const t = useT();
  const inputId = useId();
  const errorId = useId();
  const [draft, setDraft] = useState("");
  const [rejected, setRejected] = useState(false);
  const colors: unknown[] = Array.isArray(value) ? value : [];
  const hasUnusable = colors.some((c) => !isChartColor(c));

  const add = () => {
    const color = draft.trim();
    if (color === "") return;
    if (!isChartColor(color)) {
      setRejected(true);
      return;
    }
    onChange([...colors, color]);
    setDraft("");
  };

  const remove = (index: number) => onChange(colors.filter((_, i) => i !== index));

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={inputId} className="text-xs">
        {t("nodeConfigs.presentation.chartColors")}
      </Label>
      {colors.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {colors.map((color, i) => {
            // 렌더러가 쓰는 값만 견본을 칠한다. 허용 밖 값은 style 에 넣지 않는다.
            const swatch = isChartColor(color) ? color.trim() : undefined;
            const usable = swatch !== undefined;
            const text = typeof color === "string" ? color : JSON.stringify(color);
            return (
              <span
                key={`${i}-${text}`}
                data-testid="chart-color-chip"
                data-usable={usable ? "true" : "false"}
                title={usable ? undefined : t("nodeConfigs.presentation.chartColorUnusable")}
                className="inline-flex items-center gap-1 rounded-full border border-[hsl(var(--border))] bg-[hsl(var(--muted))] px-2 py-0.5 text-[10px]"
              >
                {swatch !== undefined && (
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 rounded-full border border-[hsl(var(--border))]"
                    style={{ background: swatch }}
                  />
                )}
                <span className={usable ? undefined : "text-[hsl(var(--muted-foreground))] line-through"}>
                  {text}
                </span>
                <button
                  type="button"
                  onClick={() => remove(i)}
                  className="text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                  aria-label={t("nodeConfigs.presentation.chartColorRemoveAria", { value: text })}
                >
                  <X size={10} />
                </button>
              </span>
            );
          })}
        </div>
      )}
      <div className="flex items-center gap-1">
        <Input
          id={inputId}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setRejected(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder={t("nodeConfigs.presentation.chartColorPlaceholder")}
          aria-label={t("nodeConfigs.presentation.chartColorInputAria")}
          aria-invalid={rejected || undefined}
          aria-describedby={rejected ? errorId : undefined}
          className="h-7 flex-1 text-xs"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 w-7 shrink-0 p-0"
          onClick={add}
          aria-label={t("nodeConfigs.presentation.chartColorAdd")}
        >
          <Plus size={12} />
        </Button>
      </div>
      {rejected && (
        <span id={errorId} role="alert" className="text-[10px] text-red-500">
          {t("nodeConfigs.presentation.chartColorInvalid")}
        </span>
      )}
      {hasUnusable && (
        <span className="text-[10px] text-[hsl(var(--muted-foreground))]">
          {t("nodeConfigs.presentation.chartColorUnusableNotice")}
        </span>
      )}
      <span className="text-[10px] text-[hsl(var(--muted-foreground))]">
        {t("nodeConfigs.presentation.chartColorsHint")}
      </span>
    </div>
  );
}
