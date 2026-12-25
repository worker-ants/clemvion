"use client";

import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import type { SopScenarioRun } from "@/lib/api/sop-scenarios";
import { Notice } from "./notice";
import { RESULT_STATUS_VARIANT, targetLabel } from "./scenario-labels";
import { finishedCount, isRunActive } from "./scenario-model";

interface ScenarioRunProgressProps {
  run: SopScenarioRun;
  canEdit: boolean;
  onCancel: () => void;
  cancelling: boolean;
  onDismiss: () => void;
  onOpenScenario: (scenarioId: string) => void;
}

/** 시나리오 실행 하나의 진행과 끝난 뒤의 토큰 합계(CLE-SOP-SCENARIO 「화면」 진행과 결과). */
export function ScenarioRunProgress({
  run,
  canEdit,
  onCancel,
  cancelling,
  onDismiss,
  onOpenScenario,
}: ScenarioRunProgressProps) {
  const t = useT();
  const active = isRunActive(run);
  const waitingCancel = cancelling || run.cancelRequested;
  return (
    <section
      aria-label={t("procedureBooks.scenarios.run.title")}
      className="space-y-2 rounded-lg border border-[hsl(var(--border))] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          {active && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          <span className="font-medium">{t(`procedureBooks.scenarios.runStatus.${run.status}`)}</span>
          <span>
            {t("procedureBooks.scenarios.run.progress", { total: run.results.length, done: finishedCount(run) })}
          </span>
        </div>
        {active
          ? canEdit && (
              <Button type="button" variant="outline" size="sm" disabled={waitingCancel} onClick={onCancel}>
                {waitingCancel
                  ? t("procedureBooks.scenarios.run.cancelling")
                  : t("procedureBooks.scenarios.run.cancel")}
              </Button>
            )
          : (
              <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
                {t("procedureBooks.scenarios.run.dismiss")}
              </Button>
            )}
      </div>
      <p className="text-xs text-[hsl(var(--muted-foreground))]">
        {targetLabel(t, run.target)} · {run.model}
      </p>
      {run.failureReason && (
        <Notice tone="error">
          <p>{t(`procedureBooks.scenarios.runFailure.${run.failureReason}`)}</p>
        </Notice>
      )}
      <ul className="divide-y divide-[hsl(var(--border))] text-sm">
        {run.results.map((item) => (
          <li key={item.resultId} className="flex flex-wrap items-center gap-2 py-1.5">
            <button
              type="button"
              className="min-w-0 truncate hover:underline"
              aria-label={t("procedureBooks.scenarios.run.openResult", { name: item.scenarioName })}
              onClick={() => onOpenScenario(item.scenarioId)}
            >
              {item.scenarioName}
            </button>
            <Badge variant={RESULT_STATUS_VARIANT[item.status]}>
              {t(`procedureBooks.scenarios.status.${item.status}`)}
            </Badge>
            <span className="text-xs text-[hsl(var(--muted-foreground))]">
              {t("procedureBooks.scenarios.run.turns", { done: item.finishedTurns, total: item.turnCount })}
            </span>
          </li>
        ))}
      </ul>
      {!active && (
        <p className="text-sm">
          {t("procedureBooks.scenarios.run.tokens", {
            input: run.inputTokens.toLocaleString(),
            output: run.outputTokens.toLocaleString(),
          })}
        </p>
      )}
    </section>
  );
}
