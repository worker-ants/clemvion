import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils/cn";
import { formatDate } from "@/lib/utils/date";
import { ArrowRight, ExternalLink } from "lucide-react";

interface ButtonDef {
  id: string;
  label: string;
  type: "link" | "port";
  url?: string;
  style?: "primary" | "secondary" | "outline" | "danger";
}

interface ButtonBarProps {
  buttons: ButtonDef[];
  onPortButtonClick: (buttonId: string) => void;
  onLinkButtonClick: (url: string) => void;
  onContinueClick: () => void;
  /** 뷰어 화면이면 실행을 이어 가는 버튼만 끈다. 링크 버튼은 외부 주소만 열어서 남긴다(REQ-WSPACE-075). */
  isReadOnly?: boolean;
}

const STYLE_CLASSES: Record<string, string> = {
  primary:
    "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] hover:bg-[hsl(var(--primary))]/90",
  secondary:
    "bg-[hsl(var(--secondary))] text-[hsl(var(--secondary-foreground))] hover:bg-[hsl(var(--secondary))]/80",
  outline:
    "border border-[hsl(var(--input))] bg-transparent hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--accent-foreground))]",
  danger: "bg-red-600 text-white hover:bg-red-700",
};

function isSafeUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function ButtonBar({
  buttons,
  onPortButtonClick,
  onLinkButtonClick,
  onContinueClick,
  isReadOnly = false,
}: ButtonBarProps) {
  const [clicked, setClicked] = useState<{
    buttonId: string;
    label: string;
    at: string;
  } | null>(null);

  const hasOnlyLinkButtons = useMemo(
    () => buttons.length > 0 && buttons.every((b) => b.type === "link"),
    [buttons],
  );

  const handleClick = useCallback(
    (btn: ButtonDef) => {
      if (clicked) return;

      if (btn.type === "link") {
        if (btn.url && isSafeUrl(btn.url)) {
          onLinkButtonClick(btn.url);
        }
        return;
      }

      if (isReadOnly) return;
      setClicked({
        buttonId: btn.id,
        label: btn.label,
        at: new Date().toISOString(),
      });
      onPortButtonClick(btn.id);
    },
    [isReadOnly, clicked, onPortButtonClick, onLinkButtonClick],
  );

  const handleContinue = useCallback(() => {
    if (isReadOnly || clicked) return;
    setClicked({
      buttonId: "__continue__",
      label: "Continue",
      at: new Date().toISOString(),
    });
    onContinueClick();
  }, [isReadOnly, clicked, onContinueClick]);

  if (clicked) {
    return (
      <div className="mt-3 rounded border border-[hsl(var(--border))] bg-[hsl(var(--muted))] p-3">
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          Button clicked: <span className="font-medium text-[hsl(var(--foreground))]">{clicked.label}</span>
        </p>
        <p className="text-[10px] text-[hsl(var(--muted-foreground))] mt-0.5">
          {formatDate(clicked.at, "time")}
        </p>
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap gap-2">
        {/* Compound key — Presentation node ButtonBar is normally validated
            by backend zod, but defense-in-depth: a render_* tool wrapped by
            an LLM could feed duplicate / undefined btn.id into the same
            renderer. idx fallback ensures React key uniqueness. */}
        {buttons.map((btn, bi) => (
          <Button
            key={`${btn.id ?? ""}-${bi}`}
            variant="ghost"
            size="sm"
            disabled={
              btn.type === "link"
                ? !btn.url || !isSafeUrl(btn.url)
                : isReadOnly
            }
            className={cn(
              "h-7 text-xs gap-1.5",
              STYLE_CLASSES[btn.style ?? "secondary"],
            )}
            onClick={() => handleClick(btn)}
          >
            {btn.label || "Button"}
            {btn.type === "link" && <ExternalLink size={10} />}
          </Button>
        ))}

        {hasOnlyLinkButtons && (
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs gap-1"
            disabled={isReadOnly}
            onClick={handleContinue}
          >
            Continue <ArrowRight size={10} />
          </Button>
        )}
      </div>
    </div>
  );
}
