"use client";

import { NativeSelect } from "@/components/ui/native-select";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { useT } from "@/lib/i18n";
import { HTTP_METHODS, expressionRows, issuesAt, pathPlaceholders, plainRecord, putKey, setParam, type Binding } from "./binding-model";
import { AddNameField, BindingSection, IssueNotes, ParamMappingRows } from "./binding-fields";
import { FieldRow, JsonField, TextField } from "./form-fields";

/** HTTP 요청 칸. 메서드 · 경로 템플릿 · 경로 값 · 쿼리 값 · 본문 · 응답 예시다. */
export function HttpRequest({
  binding,
  inputFields,
  issues,
  onChange,
}: {
  binding: Binding;
  inputFields: readonly string[];
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (binding: Binding) => void;
}) {
  const t = useT();
  const params = plainRecord(binding.params);
  const method = typeof binding.method === "string" ? binding.method : "";
  const setPart = (part: "path" | "query" | "body", value: unknown) => onChange(putKey(binding, "params", putKey(params, part, value)));
  const placeholders = pathPlaceholders(binding.path);
  const pathRows = expressionRows(placeholders, params.path, () => true, true);
  // 쿼리 행은 매핑을 빼도 이름을 남길 곳이 없어 적힌 키만 보인다. 새 이름은 아래 칸으로 더한다.
  const queryNames = Object.keys(plainRecord(params.query));
  const queryRows = expressionRows(queryNames, params.query, () => false);
  const showBody = (method !== "GET" && method !== "HEAD") || params.body !== undefined;

  return (
    <BindingSection title={t("procedureBooks.binding.httpRequest")} path="binding.params" issues={issues}>
      <FieldRow label={t("procedureBooks.binding.httpMethod")} path="binding.method" notes={<IssueNotes issues={issuesAt(issues, "binding.method")} />}>
        {(id, describedBy) => (
          <NativeSelect
            id={id}
            aria-describedby={describedBy}
            value={method}
            onChange={(event) => onChange(putKey(binding, "method", event.target.value || undefined))}
            className="w-32 font-mono text-xs"
          >
            {!HTTP_METHODS.some((item) => item === method) && <option value={method}>{method || "—"}</option>}
            {HTTP_METHODS.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </NativeSelect>
        )}
      </FieldRow>
      <TextField
        label={t("procedureBooks.binding.httpPath")}
        path="binding.path"
        value={binding.path}
        mono
        hint={t("procedureBooks.binding.httpPathHint")}
        onChange={(value) => onChange(putKey(binding, "path", value === "" ? undefined : value))}
        notes={<IssueNotes issues={issuesAt(issues, "binding.path")} />}
      />
      <BindingSection title={t("procedureBooks.binding.httpPathParams")} path="binding.params.path" issues={issues}>
        {pathRows.length === 0 && <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.httpPathParamsNone")}</p>}
        <ParamMappingRows
          rows={pathRows}
          basePath="binding.params.path"
          inputFields={inputFields}
          allowPrincipal
          issues={issues}
          onChange={(name, value) => setPart("path", setParam(params.path, name, value))}
        />
      </BindingSection>
      <BindingSection title={t("procedureBooks.binding.httpQuery")} path="binding.params.query" issues={issues}>
        <ParamMappingRows
          rows={queryRows}
          basePath="binding.params.query"
          inputFields={inputFields}
          allowPrincipal
          issues={issues}
          onChange={(name, value) => setPart("query", setParam(params.query, name, value))}
        />
        <AddNameField
          label={t("procedureBooks.binding.httpQueryName")}
          buttonLabel={t("procedureBooks.binding.httpAddQuery")}
          taken={queryNames}
          onAdd={(name) => setPart("query", setParam(params.query, name, ""))}
        />
      </BindingSection>
      {showBody && (
        <JsonField
          label={t("procedureBooks.binding.httpBody")}
          path="binding.params.body"
          value={params.body}
          hint={t("procedureBooks.binding.httpBodyHint")}
          onChange={(value) => setPart("body", value)}
          notes={<IssueNotes issues={issuesAt(issues, "binding.params.body")} />}
        />
      )}
      <JsonField
        label={t("procedureBooks.binding.responseExample")}
        path="binding.responseExample"
        value={binding.responseExample}
        required
        rows={6}
        hint={t("procedureBooks.binding.responseExampleHint")}
        onChange={(value) => onChange(putKey(binding, "responseExample", value))}
        notes={<IssueNotes issues={issuesAt(issues, "binding.responseExample")} />}
      />
    </BindingSection>
  );
}

