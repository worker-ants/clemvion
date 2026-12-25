"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/native-select";
import {
  alertsApi,
  isSopAlertRuleType,
  type AlertRule,
  type AlertRuleType,
} from "@/lib/api/alerts";
import {
  procedureBooksApi,
  procedureBooksListQueryKey,
  PROCEDURE_BOOK_OPTIONS_PARAMS,
} from "@/lib/api/procedure-books";
import { useHasRole } from "@/components/auth/role-gate";
import { useT, type TFunction, type TranslationKey } from "@/lib/i18n";

const TYPE_LABEL_KEY: Record<AlertRuleType, TranslationKey> = {
  failure_rate: "profile.alerts.typeFailureRate",
  duration: "profile.alerts.typeDuration",
  llm_cost: "profile.alerts.typeLlmCost",
  sop_violation: "profile.alerts.typeSopViolation",
  sop_tool_failure_rate: "profile.alerts.typeSopToolFailureRate",
};
const ALERT_RULE_TYPES = Object.keys(TYPE_LABEL_KEY) as AlertRuleType[];

/** SOP 1단계 위반은 한 건도 없어야 하는 기준이라 0 을 넘으면 알린다. */
const defaultThreshold = (type: AlertRuleType) =>
  type === "sop_violation" ? "0" : "10";

function targetLabel(
  t: TFunction,
  rule: AlertRule,
  bookNames: ReadonlyMap<string, string>,
): string {
  if (rule.procedureBookId) {
    return (
      bookNames.get(rule.procedureBookId) ??
      t("profile.alerts.targetBook", { id: rule.procedureBookId.slice(0, 8) })
    );
  }
  return t(
    rule.workflowId
      ? "profile.alerts.targetWorkflow"
      : "profile.alerts.targetWorkspace",
  );
}

export default function AlertsPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const isAdmin = useHasRole("admin");
  const [type, setType] = useState<AlertRuleType>("failure_rate");
  const [threshold, setThreshold] = useState(defaultThreshold("failure_rate"));
  const [procedureBookId, setProcedureBookId] = useState("");
  const [windowSpec, setWindowSpec] = useState("PT1H");

  const rulesQuery = useQuery<AlertRule[]>({
    queryKey: ["alerts", "list"],
    queryFn: () => alertsApi.list(),
  });

  const isSopType = isSopAlertRuleType(type);
  const booksQuery = useQuery({
    queryKey: procedureBooksListQueryKey(PROCEDURE_BOOK_OPTIONS_PARAMS),
    queryFn: () => procedureBooksApi.list(PROCEDURE_BOOK_OPTIONS_PARAMS),
    enabled:
      isSopType || !!rulesQuery.data?.some((rule) => rule.procedureBookId),
  });
  const books = booksQuery.data?.items ?? [];
  const bookNames = new Map(books.map((book) => [book.id, book.name]));

  const createMutation = useMutation({
    mutationFn: () =>
      alertsApi.create({
        type,
        threshold: Number(threshold),
        window: windowSpec,
        ...(isSopType && procedureBookId ? { procedureBookId } : {}),
      }),
    onSuccess: () => {
      toast.success(t("profile.alerts.createdToast"));
      setThreshold(defaultThreshold(type));
      queryClient.invalidateQueries({ queryKey: ["alerts", "list"] });
    },
    onError: () => toast.error(t("profile.alerts.createFailedToast")),
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => alertsApi.remove(id),
    onSuccess: () => {
      toast.success(t("profile.alerts.deletedToast"));
      queryClient.invalidateQueries({ queryKey: ["alerts", "list"] });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      alertsApi.update(id, { enabled }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["alerts", "list"] }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">{t("profile.alerts.pageTitle")}</h1>
        <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">
          {t("profile.alerts.pageDescription")}
        </p>
      </div>

      {isAdmin && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-semibold">{t("profile.alerts.newRule")}</CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="flex flex-col gap-2 sm:flex-row sm:items-end"
              onSubmit={(e) => {
                e.preventDefault();
                if (!Number.isFinite(Number(threshold))) {
                  toast.error(t("profile.alerts.thresholdMustBeNumber"));
                  return;
                }
                createMutation.mutate();
              }}
            >
              <NativeSelect
                value={type}
                aria-label={t("profile.alerts.columnType")}
                onChange={(e) => {
                  const next = e.target.value as AlertRuleType;
                  setType(next);
                  setThreshold(defaultThreshold(next));
                }}
                className="sm:w-auto"
              >
                {ALERT_RULE_TYPES.map((value) => (
                  <option key={value} value={value}>
                    {t(TYPE_LABEL_KEY[value])}
                  </option>
                ))}
              </NativeSelect>
              {isSopType && (
                <NativeSelect
                  value={procedureBookId}
                  aria-label={t("profile.alerts.columnTarget")}
                  onChange={(e) => setProcedureBookId(e.target.value)}
                  className="sm:w-auto sm:max-w-[220px]"
                >
                  <option value="">{t("profile.alerts.targetAllBooks")}</option>
                  {books.map((book) => (
                    <option key={book.id} value={book.id}>
                      {book.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
              <Input
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                placeholder={t("profile.alerts.thresholdPlaceholderInput")}
                className="sm:max-w-[140px]"
              />
              <Input
                value={windowSpec}
                onChange={(e) => setWindowSpec(e.target.value)}
                placeholder={t("profile.alerts.windowPlaceholder")}
                className="sm:max-w-[180px]"
              />
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : null}
                {t("profile.alerts.createBtn")}
              </Button>
            </form>
            {isSopType && (
              <p className="mt-2 text-xs text-[hsl(var(--muted-foreground))]">
                {t("profile.alerts.sopWindowHint")}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base font-semibold">{t("profile.alerts.rulesList")}</CardTitle>
        </CardHeader>
        <CardContent>
          {rulesQuery.isLoading ? (
            <div className="flex h-24 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" />
            </div>
          ) : !rulesQuery.data?.length ? (
            <p className="text-sm text-[hsl(var(--muted-foreground))]">
              {t("profile.alerts.noneYet")}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[hsl(var(--border))]">
                    <th className="py-2 pr-4 text-left font-medium text-[hsl(var(--muted-foreground))]">{t("profile.alerts.columnType")}</th>
                    <th className="py-2 pr-4 text-left font-medium text-[hsl(var(--muted-foreground))]">{t("profile.alerts.columnTarget")}</th>
                    <th className="py-2 pr-4 text-right font-medium text-[hsl(var(--muted-foreground))]">{t("profile.alerts.columnThreshold")}</th>
                    <th className="py-2 pr-4 text-left font-medium text-[hsl(var(--muted-foreground))]">{t("profile.alerts.columnWindow")}</th>
                    <th className="py-2 pr-4 text-left font-medium text-[hsl(var(--muted-foreground))]">{t("profile.alerts.columnStatus")}</th>
                    <th className="py-2 text-right font-medium text-[hsl(var(--muted-foreground))]"></th>
                  </tr>
                </thead>
                <tbody>
                  {rulesQuery.data.map((r) => (
                    <tr
                      key={r.id}
                      className="border-b border-[hsl(var(--border))] last:border-b-0"
                    >
                      <td className="py-2 pr-4">{t(TYPE_LABEL_KEY[r.type])}</td>
                      <td className="py-2 pr-4">{targetLabel(t, r, bookNames)}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{r.threshold}</td>
                      <td className="py-2 pr-4 font-mono text-xs">{r.window}</td>
                      <td className="py-2 pr-4">
                        {isAdmin ? (
                          <button
                            type="button"
                            onClick={() =>
                              toggleMutation.mutate({
                                id: r.id,
                                enabled: !r.enabled,
                              })
                            }
                          >
                            <Badge variant={r.enabled ? "success" : "outline"}>
                              {r.enabled ? t("profile.alerts.statusEnabled") : t("profile.alerts.statusDisabled")}
                            </Badge>
                          </button>
                        ) : (
                          <Badge variant="outline">
                            {r.enabled ? t("profile.alerts.statusEnabled") : t("profile.alerts.statusDisabled")}
                          </Badge>
                        )}
                      </td>
                      <td className="py-2 text-right">
                        {isAdmin && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() => removeMutation.mutate(r.id)}
                            title={t("profile.alerts.deleteTooltip")}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
