import type { ReactNode } from "react";
import { AlertCircle, AlertTriangle, Info } from "lucide-react";

/** 대화상자와 패널의 알림 상자. 에러는 나타날 때 읽어 준다(`role="alert"`). */
export function Notice({
  tone,
  children,
}: {
  tone: "error" | "warning" | "info";
  children: ReactNode;
}) {
  const Icon = tone === "error" ? AlertCircle : tone === "warning" ? AlertTriangle : Info;
  const color =
    tone === "error"
      ? "border-[hsl(var(--destructive)/0.4)] bg-[hsl(var(--destructive)/0.06)] text-[hsl(var(--destructive))]"
      : tone === "warning"
        ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"
        : "border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.5)] text-[hsl(var(--foreground))]";
  return (
    <div
      role={tone === "error" ? "alert" : undefined}
      className={`flex gap-2 rounded-md border p-3 text-sm ${color}`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 space-y-1">{children}</div>
    </div>
  );
}
