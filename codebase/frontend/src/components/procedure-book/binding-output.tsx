"use client";

import { Badge } from "@/components/ui/badge";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { useT } from "@/lib/i18n";
import { contractFieldNames, pathCandidates, plainRecord, putKey, setParam, type Binding, type BindingOperation } from "./binding-model";
import { isRecord } from "./definition-model";
import { BindingSection, ResponsePathField } from "./binding-fields";

/** 출력 매핑 · 목록 매핑. 계약의 출력 · 행 필드마다 응답 경로를 적는다. */
export function OutputMapping({
  tool,
  binding,
  operation,
  issues,
  onChange,
}: {
  tool: Record<string, unknown>;
  binding: Binding;
  operation: BindingOperation | undefined;
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (binding: Binding) => void;
}) {
  const t = useT();
  const candidates = pathCandidates(binding, operation);
  const output = plainRecord(binding.output);
  const outputNames = contractFieldNames(tool.output);
  const outputExtra = Object.keys(output).filter((key) => !outputNames.includes(key));
  const rows = isRecord(binding.rows) ? binding.rows : undefined;
  const rowNames = contractFieldNames(tool.rows);
  const rowFields = plainRecord(rows?.fields);
  const rowExtra = Object.keys(rowFields).filter((key) => !rowNames.includes(key));
  const showRows = rowNames.length > 0 || rows !== undefined;
  const setOutput = (name: string, value: string | undefined) => onChange(putKey(binding, "output", setParam(output, name, value)));
  const setRows = (next: Record<string, unknown>) => onChange(putKey(binding, "rows", next));

  return (
    <BindingSection title={t("procedureBooks.binding.output")} path="binding.output" hint={t("procedureBooks.binding.outputHint")} issues={issues}>
      {outputNames.length === 0 && outputExtra.length === 0 && !showRows && (
        <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.outputNone")}</p>
      )}
      {[...outputNames, ...outputExtra].map((name) => (
        <ResponsePathField
          key={name}
          label={<FieldName name={name} unknown={!outputNames.includes(name)} unknownLabel={t("procedureBooks.binding.unknownOutput")} />}
          path={`binding.output.${name}`}
          value={output[name]}
          candidates={candidates.output}
          issues={issues}
          onChange={(value) => setOutput(name, value === "" ? undefined : value)}
          disabled={output[name] === ""}
          extra={
            // 빈 경로는 결과 전체다. 글이나 값 하나를 돌려줄 수 있는 MCP · 워크플로우에서 고르고, 다른 서비스는 이미 그렇게 적힌 값만 보인다.
            (binding.service === "mcp" || binding.service === "workflow" || output[name] === "") && (
              <label className="flex shrink-0 items-center gap-1 text-xs text-[hsl(var(--muted-foreground))]">
                <input
                  type="checkbox"
                  checked={output[name] === ""}
                  onChange={(event) => setOutput(name, event.target.checked ? "" : undefined)}
                />
                {t("procedureBooks.binding.outputWhole")}
              </label>
            )
          }
        />
      ))}
      {showRows && (
        <>
          <ResponsePathField
            label={t("procedureBooks.binding.rowsPath")}
            path="binding.rows.path"
            value={rows?.path}
            candidates={candidates.rowsPath}
            issues={issues}
            onChange={(value) => setRows({ ...(rows ?? {}), path: value })}
            extra={<span className="text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.rowsPathHint")}</span>}
          />
          {[...rowNames, ...rowExtra].map((name) => (
            <ResponsePathField
              key={name}
              label={
                <FieldName
                  name={t("procedureBooks.binding.rowsFieldOf", { field: name })}
                  unknown={!rowNames.includes(name)}
                  unknownLabel={t("procedureBooks.binding.unknownOutput")}
                />
              }
              path={`binding.rows.fields.${name}`}
              value={rowFields[name]}
              candidates={candidates.rowItem}
              issues={issues}
              onChange={(value) =>
                setRows({ path: typeof rows?.path === "string" ? rows.path : "", fields: setParam(rowFields, name, value === "" ? undefined : value) })
              }
            />
          ))}
        </>
      )}
    </BindingSection>
  );
}

function FieldName({ name, unknown, unknownLabel }: { name: string; unknown: boolean; unknownLabel: string }) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span className="font-mono text-[hsl(var(--foreground))]">{name}</span>
      {unknown && <Badge variant="destructive">{unknownLabel}</Badge>}
    </span>
  );
}
