"use client";

import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { useT } from "@/lib/i18n";
import { AddNameField, BindingSection, IssueNotes, ParamMappingRows } from "./binding-fields";
import { issuesAt, putKey, setParam, workflowParamRows, type Binding } from "./binding-model";
import { JsonField, TextField } from "./form-fields";

/**
 * 워크플로우 칸. 절차집에는 이름표와 파라미터만 적고 실제로 부를 워크플로우는 SOP 에이전트 노드가 이름표마다 고른다. 편집기는
 * 워크플로우 목록을 읽지 않으므로 파라미터는 이름을 손으로 적어 더한다.
 */
export function WorkflowRequest({
  binding,
  isRead,
  inputFields,
  issues,
  onChange,
}: {
  binding: Binding;
  isRead: boolean;
  inputFields: readonly string[];
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (binding: Binding) => void;
}) {
  const t = useT();
  const rows = workflowParamRows(binding.params);
  const setParameter = (name: string, value: unknown) => onChange(putKey(binding, "params", setParam(binding.params, name, value)));

  return (
    <BindingSection
      title={t("procedureBooks.binding.workflowRequest")}
      hint={isRead ? t("procedureBooks.binding.workflowReadHint") : undefined}
    >
      <TextField
        label={t("procedureBooks.binding.workflowLabel")}
        path="binding.operation"
        value={binding.operation}
        hint={t("procedureBooks.binding.workflowLabelHint")}
        onChange={(value) => onChange(putKey(binding, "operation", value === "" ? undefined : value))}
        notes={<IssueNotes issues={issuesAt(issues, "binding.operation")} />}
      />
      <BindingSection
        title={t("procedureBooks.binding.workflowParams")}
        path="binding.params"
        hint={t("procedureBooks.binding.workflowParamsHint")}
        issues={issues}
      >
        {rows.length === 0 && (
          <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.workflowParamsNone")}</p>
        )}
        <ParamMappingRows
          rows={rows}
          basePath="binding.params"
          inputFields={inputFields}
          allowPrincipal
          allowJson
          issues={issues}
          onChange={setParameter}
        />
        <AddNameField
          label={t("procedureBooks.binding.workflowParamName")}
          buttonLabel={t("procedureBooks.binding.workflowAddParam")}
          taken={rows.map((row) => row.name)}
          onAdd={(name) => setParameter(name, "")}
        />
      </BindingSection>
      <JsonField
        label={t("procedureBooks.binding.responseExample")}
        path="binding.responseExample"
        value={binding.responseExample}
        rows={6}
        hint={t("procedureBooks.binding.workflowResponseExampleHint")}
        onChange={(value) => onChange(putKey(binding, "responseExample", value))}
        notes={<IssueNotes issues={issuesAt(issues, "binding.responseExample")} />}
      />
    </BindingSection>
  );
}
