"use client";

import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  caseStatusLabel,
  errorClassLabel,
  formatTraceValue,
  handoffReasonLabel,
  toolCodeLabel,
  valueSourceLabel,
} from "@/components/editor/run-results/sop-trace/sop-trace-labels";
import { useT } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { formatDate } from "@/lib/utils/date";
import type {
  SopScenarioActualCase,
  SopScenarioFailure,
  SopScenarioResult,
  SopScenarioResultSummary,
  SopScenarioToolCall,
  SopScenarioTurn,
  SopScenarioTurnResult,
  SopScenarioTurnStop,
} from "@/lib/api/sop-scenarios";
import { JsonBlock } from "./definition-views";
import { Notice } from "./notice";
import { failureText, RESULT_STATUS_VARIANT, targetLabel, turnEndLabel, turnInputText } from "./scenario-labels";
import { resultStaleness, sameTurnInput, turnStatus } from "./scenario-model";
import { useScenarioResult } from "./use-sop-scenarios";

/** 결과의 턴으로 편집 중인 기대를 채운다. */
export type FillExpectationHandler = (index: number, turn: SopScenarioTurnResult) => void;

interface ScenarioResultsProps {
  bookId: string;
  /** 최근 결과. 새것부터. */
  results: readonly SopScenarioResultSummary[];
  draftRevision: number;
  scenarioRevision: number;
  /** 편집 중인 턴. 입력이 결과와 같은 턴만 기대를 채울 수 있다. */
  turns: readonly SopScenarioTurn[];
  /** 시나리오를 저장하는 중이다. 그동안 채운 기대는 저장 응답으로 덮이므로 채우지 못하게 한다. */
  isSaving: boolean;
  /** 뷰어에게는 주지 않는다. */
  onFill?: FillExpectationHandler;
}

/** 시나리오의 최근 결과(CLE-SOP-SCENARIO 「화면」 진행과 결과). 새 결과가 오면 그 결과로 옮긴다. */
export function ScenarioResults({
  bookId,
  results,
  draftRevision,
  scenarioRevision,
  turns,
  isSaving,
  onFill,
}: ScenarioResultsProps) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const [picked, setPicked] = useState<{ newest: string; id: string } | null>(null);
  const newest = results[0]?.id;
  const summary = results.find((item) => picked?.newest === newest && item.id === picked?.id) ?? results[0];
  const query = useScenarioResult(bookId, summary?.id ?? null);

  return (
    <section aria-label={t("procedureBooks.scenarios.result.title")} className="min-w-0 space-y-3">
      <h3 className="text-sm font-semibold">{t("procedureBooks.scenarios.result.title")}</h3>
      {!summary || !newest ? (
        <p className="text-sm text-[hsl(var(--muted-foreground))]">{t("procedureBooks.scenarios.result.none")}</p>
      ) : (
        <>
          <NativeSelect
            aria-label={t("procedureBooks.scenarios.result.pick")}
            value={summary.id}
            onChange={(event) => setPicked({ newest, id: event.target.value })}
          >
            {results.map((item) => (
              <option key={item.id} value={item.id}>
                {[
                  formatDate(item.requestedAt, "datetime", locale),
                  targetLabel(t, item.target),
                  t(`procedureBooks.scenarios.status.${item.status}`),
                ].join(" · ")}
              </option>
            ))}
          </NativeSelect>
          <StaleNotice summary={summary} draftRevision={draftRevision} scenarioRevision={scenarioRevision} />
          {query.data ? (
            <ResultTurns result={query.data} turns={turns} isSaving={isSaving} onFill={onFill} />
          ) : query.isError ? (
            <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
              {t("procedureBooks.scenarios.result.loadFailed")}
            </p>
          ) : (
            <div role="status" className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
              <span className="sr-only">{t("procedureBooks.scenarios.loading")}</span>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function StaleNotice({
  summary,
  draftRevision,
  scenarioRevision,
}: {
  summary: SopScenarioResultSummary;
  draftRevision: number;
  scenarioRevision: number;
}) {
  const t = useT();
  const stale = resultStaleness(summary, { draftRevision, scenarioRevision });
  if (!stale.draft && !stale.scenario) return null;
  return (
    <Notice tone="warning">
      {stale.draft && <p>{t("procedureBooks.scenarios.result.draftChanged")}</p>}
      {stale.scenario && <p>{t("procedureBooks.scenarios.result.scenarioChanged")}</p>}
    </Notice>
  );
}

function ResultTurns({
  result,
  turns,
  isSaving,
  onFill,
}: Pick<ScenarioResultsProps, "turns" | "isSaving" | "onFill"> & { result: SopScenarioResult }) {
  const t = useT();
  /** 결과로 기대를 채울 수 없는 이유. 채울 수 있으면 null 이다. */
  const fillBlocked = (index: number) => {
    if (isSaving) return t("procedureBooks.scenarios.result.fillSaving");
    return sameTurnInput(result.definition.turns[index]?.input, turns[index]?.input)
      ? null
      : t("procedureBooks.scenarios.result.fillChanged");
  };
  const notRun = result.definition.turns.length - result.turns.length;
  return (
    <div className="space-y-3">
      <p className="text-xs text-[hsl(var(--muted-foreground))]">{result.model}</p>
      {result.turns.length === 0 ? (
        <p className="text-sm text-[hsl(var(--muted-foreground))]">{t("procedureBooks.scenarios.result.noTurns")}</p>
      ) : (
        <ol className="space-y-3">
          {result.turns.map((turn, index) => {
            // 저장할 때 큰 필드가 빠질 수 있어 입력은 돌린 때의 정의에서 읽는다.
            const input = result.definition.turns[index]?.input;
            return (
              <TurnResult
                key={index}
                n={index + 1}
                turn={turn}
                customer={input ? turnInputText(t, input) : ""}
                fillBlocked={fillBlocked(index)}
                onFill={onFill && (() => onFill(index, turn))}
              />
            );
          })}
        </ol>
      )}
      {notRun > 0 && result.turns.length > 0 && (
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.scenarios.result.notRun", { count: notRun })}
        </p>
      )}
    </div>
  );
}

function TurnResult({
  n,
  turn,
  customer,
  fillBlocked,
  onFill,
}: {
  n: number;
  turn: SopScenarioTurnResult;
  customer: string;
  fillBlocked: string | null;
  onFill?: () => void;
}) {
  const t = useT();
  const { reply, actual, stop, failures, usage } = turn;
  const toolCalls = turn.toolCalls ?? [];
  const status = turnStatus(turn);
  return (
    <li className="space-y-2 rounded-md border border-[hsl(var(--border))] p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h4 className="font-medium">{t("procedureBooks.scenarios.turns.item", { n })}</h4>
          <Badge variant={RESULT_STATUS_VARIANT[status]}>{t(`procedureBooks.scenarios.status.${status}`)}</Badge>
        </div>
        {onFill && actual && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={fillBlocked !== null}
            title={fillBlocked ?? undefined}
            onClick={onFill}
          >
            {t("procedureBooks.scenarios.result.fill")}
          </Button>
        )}
      </div>

      <Line label={t("procedureBooks.scenarios.result.customer")}>{customer}</Line>
      {reply?.text && <Line label={t("procedureBooks.scenarios.result.reply")}>{reply.text}</Line>}
      {reply?.cards.map((card, index) => (
        <Line
          key={index}
          label={t("procedureBooks.scenarios.result.card", { name: card.procedureLabel || card.procedureId })}
        >
          {[card.summary, ...card.lines].filter(Boolean).join("\n")}
        </Line>
      ))}
      {reply?.choices.map((choice, index) => (
        <Line key={index} label={t("procedureBooks.scenarios.result.choices")}>
          {choice.options.map((option) => option.label || option.procedureId).join(" / ")}
        </Line>
      ))}

      {stop && <StopNotice stop={stop} />}
      {failures && failures.length > 0 && <Failures failures={failures} />}
      {failures === null && (
        <p className="text-xs text-[hsl(var(--destructive))]">{t("procedureBooks.scenarios.result.failuresDropped")}</p>
      )}
      {status !== "failed" && (
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          {status === "passed"
            ? t("procedureBooks.scenarios.result.noFailures")
            : t("procedureBooks.scenarios.result.unjudged")}
        </p>
      )}

      {actual && (
        <details className="rounded border border-[hsl(var(--border))] p-2">
          <summary className="cursor-pointer text-xs font-medium">
            {t("procedureBooks.scenarios.result.actual")}
            <span className="ml-1.5 font-normal text-[hsl(var(--muted-foreground))]">
              {turnEndLabel(t, actual.turnEnd)}
            </span>
          </summary>
          <div className="space-y-2 pt-2">
            {actual.cases.map((item, index) => (
              <ActualCase key={index} n={index + 1} item={item} />
            ))}
          </div>
        </details>
      )}
      {toolCalls.length > 0 && (
        <details className="rounded border border-[hsl(var(--border))] p-2">
          <summary className="cursor-pointer text-xs font-medium">
            {t("procedureBooks.scenarios.result.tools", { count: toolCalls.length })}
          </summary>
          <ul className="space-y-2 pt-2">
            {toolCalls.map((call, index) => (
              <ToolCall key={index} call={call} />
            ))}
          </ul>
        </details>
      )}
      <p className="text-xs text-[hsl(var(--muted-foreground))]">
        {[
          usage &&
            t("procedureBooks.scenarios.result.tokens", {
              input: usage.input.toLocaleString(),
              output: usage.output.toLocaleString(),
            }),
          turn.truncated.length > 0 && t("procedureBooks.scenarios.result.truncated"),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
    </li>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-xs text-[hsl(var(--muted-foreground))]">{label}</p>
      <p className="whitespace-pre-wrap break-words">{children}</p>
    </div>
  );
}

function StopNotice({ stop }: { stop: SopScenarioTurnStop }) {
  const t = useT();
  const details = [
    stop.contractId,
    stop.field && t("procedureBooks.scenarios.stop.field", { field: stop.field }),
    stop.problem && t(`procedureBooks.scenarios.stop.problem.${stop.problem}`),
  ].filter(Boolean);
  return (
    <Notice tone="error">
      <p className="font-medium">{t(`procedureBooks.scenarios.stop.${stop.reason}`)}</p>
      {details.length > 0 && <p className="break-words text-xs">{details.join(" · ")}</p>}
    </Notice>
  );
}

function Failures({ failures }: { failures: SopScenarioFailure[] }) {
  const t = useT();
  const title = t("procedureBooks.scenarios.result.failures");
  return (
    <div className="space-y-1 rounded-md border border-[hsl(var(--destructive)/0.4)] p-2">
      <p className="text-xs font-medium text-[hsl(var(--destructive))]">{title}</p>
      <ul aria-label={title} className="space-y-1 text-xs">
        {failures.map((failure, index) => {
          const { label, values } = failureText(t, failure);
          return (
            <li key={index} className="break-words">
              <span className="font-medium">{label}</span>
              {values && (
                <span className="block text-[hsl(var(--muted-foreground))]">
                  {t("procedureBooks.scenarios.result.expected")}: {values.expected} ·{" "}
                  {t("procedureBooks.scenarios.result.got")}: {values.actual}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ActualCase({ n, item }: { n: number; item: SopScenarioActualCase }) {
  const t = useT();
  const rows: [string, string][] = [
    [t("procedureBooks.scenarios.expect.concept"), item.concept ?? t("procedureBooks.scenarios.expect.noConcept")],
    [
      t("procedureBooks.scenarios.expect.procedure"),
      item.procedure ?? t("procedureBooks.scenarios.expect.noProcedure"),
    ],
    [t("procedureBooks.scenarios.expect.status"), caseStatusLabel(t, item.status)],
    [t("procedureBooks.scenarios.expect.asks"), item.asks.join(", ")],
    [t("procedureBooks.scenarios.expect.options"), item.options.join(", ")],
    [t("procedureBooks.scenarios.expect.handoff"), item.handoff ? handoffReasonLabel(t, item.handoff) : ""],
    [t("procedureBooks.scenarios.expect.pendingAction"), item.pendingAction?.toolContractId ?? ""],
    [
      t("procedureBooks.scenarios.expect.collected"),
      Object.entries(item.collected)
        .map(([name, { value, source }]) => {
          const text = `${name} = ${formatTraceValue(value)}`;
          return source === null ? text : `${text} (${valueSourceLabel(t, source)})`;
        })
        .join("\n"),
    ],
  ];
  return (
    <div>
      <p className="text-xs font-medium">{t("procedureBooks.scenarios.result.case", { n })}</p>
      <dl className="text-xs">
        {rows
          .filter(([, value]) => value !== "")
          .map(([label, value]) => (
            <div key={label} className="flex gap-2">
              <dt className="w-32 shrink-0 text-[hsl(var(--muted-foreground))]">{label}</dt>
              <dd className="min-w-0 whitespace-pre-wrap break-words">{value}</dd>
            </div>
          ))}
      </dl>
    </div>
  );
}

function ToolCall({ call }: { call: SopScenarioToolCall }) {
  const t = useT();
  const failure = [
    call.errorClass && errorClassLabel(t, call.errorClass),
    call.code && (toolCodeLabel(t, call.code) ?? call.code),
  ].filter(Boolean);
  return (
    <li className="space-y-1 text-xs">
      <p>
        <code className="font-mono font-medium">{call.contractId}</code>
        {call.valueIndex !== null && (
          <span className="ml-1.5 text-[hsl(var(--muted-foreground))]">
            {t("procedureBooks.scenarios.result.toolValue", { n: call.valueIndex + 1 })}
          </span>
        )}
        {failure.length > 0 && (
          <span className="ml-1.5 text-[hsl(var(--destructive))]">{failure.join(" · ")}</span>
        )}
      </p>
      {call.args && Object.keys(call.args).length > 0 && (
        <>
          <p className="text-[hsl(var(--muted-foreground))]">{t("procedureBooks.scenarios.result.toolArgs")}</p>
          <JsonBlock value={call.args} />
        </>
      )}
      {call.output && (
        <>
          <p className="text-[hsl(var(--muted-foreground))]">{t("procedureBooks.scenarios.result.toolOutput")}</p>
          <JsonBlock value={call.output} />
        </>
      )}
      {call.hiddenGuides && call.hiddenGuides.length > 0 && (
        <p>
          {t("procedureBooks.scenarios.result.hiddenGuides", {
            ids: call.hiddenGuides.map(({ guideId, roles }) => `${guideId} (${roles.join(", ")})`).join(", "),
          })}
        </p>
      )}
    </li>
  );
}
