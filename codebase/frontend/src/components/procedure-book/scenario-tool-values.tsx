"use client";

import { useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { errorClassLabel } from "@/components/editor/run-results/sop-trace/sop-trace-labels";
import { useT } from "@/lib/i18n";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import {
  SOP_SCENARIO_DOCUMENT_LIMIT,
  SOP_SCENARIO_FAILURE_CLASSES,
  SOP_SCENARIO_ROW_LIMIT,
  SOP_SCENARIO_TOOL_VALUE_LIMIT,
  type SopScenarioDefinition,
  type SopScenarioDocument,
  type SopScenarioFailureClass,
  type SopScenarioFields,
  type SopScenarioScalar,
  type SopScenarioToolValue,
} from "@/lib/api/sop-scenarios";
import { ToggleButton } from "./editor-parts";
import { IdMultiField, IdSelect, IdSelectField, NumberField, TextField } from "./form-fields";
import { guideOptions } from "./id-candidates";
import {
  emptyFields,
  emptyToolValue,
  scenarioToolSpecs,
  type ScenarioFieldSpec,
  type ScenarioToolSpec,
} from "./scenario-model";

type ToolValues = SopScenarioDefinition["tools"];

interface ScenarioToolValuesProps {
  /** 저장된 초안. 계약과 안내 문서 후보를 읽는다. */
  book: ProcedureBookDefinition;
  tools: ToolValues;
  onChange: (tools: ToolValues) => void;
  /** 그 칸의 저장 전 문제. 없으면 `null` 이다. */
  problemAt: (path: string) => string | null;
  readOnly: boolean;
}

/** 도구가 돌려줄 값(CLE-SOP-SCENARIO 「도구 값」). 도구를 고르면 계약의 출력 규격으로 빈 틀을 넣는다. */
export function ScenarioToolValues({ book, tools, onChange, problemAt, readOnly }: ScenarioToolValuesProps) {
  const t = useT();
  const specs = scenarioToolSpecs(book);
  const remaining = specs.filter((spec) => !tools[spec.id]);
  const setValues = (id: string, values: SopScenarioToolValue[]) => {
    if (values.length > 0) return onChange({ ...tools, [id]: values });
    onChange(Object.fromEntries(Object.entries(tools).filter(([key]) => key !== id)));
  };

  return (
    <div className="space-y-3">
      {Object.entries(tools).map(([id, values]) => (
        <ToolCard
          key={id}
          id={id}
          spec={specs.find((spec) => spec.id === id)}
          values={values}
          book={book}
          onChange={(next) => setValues(id, next)}
          problemAt={problemAt}
          readOnly={readOnly}
        />
      ))}
      {specs.length === 0 ? (
        <p className="text-sm text-[hsl(var(--muted-foreground))]">{t("procedureBooks.scenarios.tools.none")}</p>
      ) : (
        !readOnly &&
        remaining.length > 0 && (
          <IdSelect
            value=""
            options={remaining.map(({ id }) => ({ value: id, label: id }))}
            allowEmpty
            emptyLabel={t("procedureBooks.scenarios.tools.add")}
            ariaLabel={t("procedureBooks.scenarios.tools.add")}
            onChange={(id) => {
              const spec = specs.find((item) => item.id === id);
              if (spec) setValues(spec.id, [emptyToolValue(spec)]);
            }}
            className="max-w-md"
          />
        )
      )}
    </div>
  );
}

function ToolCard({
  id,
  spec,
  values,
  book,
  onChange,
  problemAt,
  readOnly,
}: {
  id: string;
  spec: ScenarioToolSpec | undefined;
  values: SopScenarioToolValue[];
  book: ProcedureBookDefinition;
  onChange: (values: SopScenarioToolValue[]) => void;
  problemAt: (path: string) => string | null;
  readOnly: boolean;
}) {
  const t = useT();
  /** 실패로 바꾸기 전에 적던 성공 값. `values` 와 같은 자리에 두고 값을 지울 때 함께 지운다. */
  const [successes, setSuccesses] = useState<(SopScenarioToolValue | undefined)[]>([]);
  const replace = (index: number, next: SopScenarioToolValue) =>
    onChange(values.map((item, i) => (i === index ? next : item)));
  const remove = (index: number) => {
    setSuccesses(successes.filter((_, i) => i !== index));
    onChange(values.filter((_, i) => i !== index));
  };
  const setFailed = (index: number, failed: boolean) => {
    if (failed) {
      setSuccesses(values.map((item, i) => (i === index ? item : successes[i])));
      replace(index, { kind: "failure", errorClass: SOP_SCENARIO_FAILURE_CLASSES[0] });
    } else if (spec) {
      const kept = successes[index];
      replace(index, kept?.kind === spec.kind ? kept : emptyToolValue(spec));
    }
  };

  return (
    <section aria-label={id} className="space-y-2 rounded-md border border-[hsl(var(--border))] p-3">
      <h4 className="font-mono text-xs font-medium">{id}</h4>
      {!spec && (
        <p className="text-xs text-[hsl(var(--destructive))]">{t("procedureBooks.scenarios.tools.unknownTool")}</p>
      )}
      {values.map((value, index) => (
        <div key={index} className="rounded border border-dashed border-[hsl(var(--border))] p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-[hsl(var(--muted-foreground))]">
              {t("procedureBooks.scenarios.tools.value", { n: index + 1 })}
            </span>
            {!readOnly && (
              <RemoveButton
                label={t("procedureBooks.scenarios.tools.removeValue", { tool: id, n: index + 1 })}
                onClick={() => remove(index)}
              />
            )}
          </div>
          <ToolValue
            path={`tools.${id}[${index}]`}
            spec={spec}
            value={value}
            book={book}
            onChange={(next) => replace(index, next)}
            onFailedChange={(failed) => setFailed(index, failed)}
            problemAt={problemAt}
            readOnly={readOnly}
          />
        </div>
      ))}
      {!readOnly && spec && values.length < SOP_SCENARIO_TOOL_VALUE_LIMIT && (
        <ToggleButton
          label={t("procedureBooks.scenarios.tools.addValue")}
          onClick={() => onChange([...values, emptyToolValue(spec)])}
        />
      )}
    </section>
  );
}

export function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={label}
      className="text-[hsl(var(--destructive))]"
      onClick={onClick}
    >
      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
    </Button>
  );
}

function ToolValue({
  path,
  spec,
  value,
  book,
  onChange,
  onFailedChange,
  problemAt,
  readOnly,
}: {
  path: string;
  spec: ScenarioToolSpec | undefined;
  value: SopScenarioToolValue;
  book: ProcedureBookDefinition;
  onChange: (value: SopScenarioToolValue) => void;
  /** 성공과 실패를 바꾼다. */
  onFailedChange: (failed: boolean) => void;
  problemAt: (path: string) => string | null;
  readOnly: boolean;
}) {
  const t = useT();
  const mismatched = spec !== undefined && value.kind !== "failure" && value.kind !== spec.kind;
  const successKind = spec?.kind ?? (value.kind === "failure" ? "output" : value.kind);

  return (
    <dl>
      <IdSelectField
        label={t("procedureBooks.scenarios.tools.kind")}
        path={`${path}.kind`}
        value={value.kind === "failure" ? "failure" : successKind}
        options={[successKind, "failure" as const].map((kind) => ({
          value: kind,
          label: t(`procedureBooks.scenarios.tools.kinds.${kind}`),
        }))}
        onChange={(kind) => onFailedChange(kind === "failure")}
      />
      {value.kind === "failure" ? (
        <IdSelectField
          label={t("procedureBooks.scenarios.tools.errorClass")}
          path={`${path}.errorClass`}
          value={value.errorClass}
          options={SOP_SCENARIO_FAILURE_CLASSES.map((item) => ({ value: item, label: errorClassLabel(t, item) }))}
          onChange={(errorClass) =>
            onChange({ kind: "failure", errorClass: errorClass as SopScenarioFailureClass })
          }
        />
      ) : mismatched ? (
        <p className="px-1 text-xs text-[hsl(var(--destructive))]">
          {t("procedureBooks.scenarios.tools.kindMismatch")}
        </p>
      ) : value.kind === "guides" ? (
        <IdMultiField
          label={t("procedureBooks.scenarios.tools.guides")}
          path={`${path}.guideIds`}
          values={value.guideIds}
          options={guideOptions(book)}
          unknownError={t("procedureBooks.scenarios.unknownId")}
          onChange={(guideIds) => onChange({ kind: "guides", guideIds })}
        />
      ) : value.kind === "documents" ? (
        <DocumentsValue
          path={path}
          documents={value.documents}
          onChange={(documents) => onChange({ kind: "documents", documents })}
          problemAt={problemAt}
          readOnly={readOnly}
        />
      ) : value.kind === "rows" ? (
        <RowsValue path={path} spec={spec} value={value} onChange={onChange} readOnly={readOnly} />
      ) : (
        <Fields
          path={`${path}.output`}
          specs={spec?.output ?? []}
          fields={value.output}
          onChange={(output) => onChange({ kind: "output", output })}
        />
      )}
    </dl>
  );
}

/** 지식 저장소에서 찾는 계약이 돌려줄 문서. 저장소를 찾지 않으므로 제목과 본문을 직접 적는다. */
function DocumentsValue({
  path,
  documents,
  onChange,
  problemAt,
  readOnly,
}: {
  path: string;
  documents: SopScenarioDocument[];
  onChange: (documents: SopScenarioDocument[]) => void;
  problemAt: (path: string) => string | null;
  readOnly: boolean;
}) {
  const t = useT();
  return (
    <>
      {documents.length === 0 && (
        <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.scenarios.tools.emptyDocuments")}
        </p>
      )}
      {documents.map((document, index) => {
        const documentPath = `${path}.documents[${index}]`;
        const replace = (patch: Partial<SopScenarioDocument>) =>
          onChange(documents.map((item, i) => (i === index ? { ...item, ...patch } : item)));
        return (
          <ValueGroup
            key={index}
            label={t("procedureBooks.scenarios.tools.document", { n: index + 1 })}
            removeLabel={t("procedureBooks.scenarios.tools.removeDocument", { n: index + 1 })}
            onRemove={() => onChange(documents.filter((_, i) => i !== index))}
            readOnly={readOnly}
          >
            <TextField
              label={t("procedureBooks.scenarios.tools.documentTitle")}
              path={`${documentPath}.title`}
              value={document.title}
              error={problemAt(`${documentPath}.title`)}
              onChange={(title) => replace({ title })}
            />
            <TextField
              label={t("procedureBooks.scenarios.tools.documentBody")}
              path={`${documentPath}.body`}
              value={document.body}
              multiline
              error={problemAt(`${documentPath}.body`)}
              onChange={(body) => replace({ body })}
            />
          </ValueGroup>
        );
      })}
      {!readOnly && documents.length < SOP_SCENARIO_DOCUMENT_LIMIT && (
        <ToggleButton
          label={t("procedureBooks.scenarios.tools.addDocument")}
          onClick={() => onChange([...documents, { title: "", body: "" }])}
        />
      )}
    </>
  );
}

/** 행 하나 · 문서 하나의 틀. 이름과 지우기 버튼을 위에 둔다. */
function ValueGroup({
  label,
  removeLabel,
  onRemove,
  readOnly,
  children,
}: {
  label: string;
  removeLabel: string;
  onRemove: () => void;
  readOnly: boolean;
  children: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="my-1 border-l-2 border-[hsl(var(--border))] pl-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-[hsl(var(--muted-foreground))]">{label}</span>
        {!readOnly && <RemoveButton label={removeLabel} onClick={onRemove} />}
      </div>
      {children}
    </div>
  );
}

function RowsValue({
  path,
  spec,
  value,
  onChange,
  readOnly,
}: {
  path: string;
  spec: ScenarioToolSpec | undefined;
  value: Extract<SopScenarioToolValue, { kind: "rows" }>;
  onChange: (value: SopScenarioToolValue) => void;
  readOnly: boolean;
}) {
  const t = useT();
  const { rows, output } = value;
  return (
    <>
      {rows.length === 0 && (
        <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.scenarios.tools.emptyRows")}
        </p>
      )}
      {rows.map((row, index) => (
        <ValueGroup
          key={index}
          label={t("procedureBooks.scenarios.tools.row", { n: index + 1 })}
          removeLabel={t("procedureBooks.scenarios.tools.removeRow", { n: index + 1 })}
          onRemove={() => onChange({ ...value, rows: rows.filter((_, i) => i !== index) })}
          readOnly={readOnly}
        >
          <Fields
            path={`${path}.rows[${index}]`}
            specs={spec?.rows ?? []}
            fields={row}
            onChange={(next) => onChange({ ...value, rows: rows.map((item, i) => (i === index ? next : item)) })}
          />
        </ValueGroup>
      ))}
      {!readOnly && spec && rows.length < SOP_SCENARIO_ROW_LIMIT && (
        <ToggleButton
          label={t("procedureBooks.scenarios.tools.addRow")}
          onClick={() => onChange({ ...value, rows: [...rows, emptyFields(spec.rows)] })}
        />
      )}
      {spec && spec.output.length > 0 && (
        <Fields
          path={`${path}.output`}
          specs={spec.output}
          fields={output ?? {}}
          onChange={(next) => onChange({ ...value, output: next })}
        />
      )}
    </>
  );
}

/** 규격의 필드마다 칸 하나. 규격에 없는 필드는 지우지 않고 이름만 알린다. */
function Fields({
  path,
  specs,
  fields,
  onChange,
}: {
  path: string;
  specs: ScenarioFieldSpec[];
  fields: SopScenarioFields;
  onChange: (fields: SopScenarioFields) => void;
}) {
  const t = useT();
  const unknown = Object.keys(fields).filter((name) => !specs.some((spec) => spec.name === name));
  return (
    <>
      {specs.length === 0 && (
        <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.scenarios.tools.noFields")}
        </p>
      )}
      {specs.map((spec) => (
        <ValueField
          key={spec.name}
          path={`${path}.${spec.name}`}
          spec={spec}
          value={fields[spec.name] ?? null}
          onChange={(value) => onChange({ ...fields, [spec.name]: value })}
        />
      ))}
      {unknown.length > 0 && (
        <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.scenarios.tools.unknownField", { names: unknown.join(", ") })}
        </p>
      )}
    </>
  );
}

function ValueField({
  path,
  spec,
  value,
  onChange,
}: {
  path: string;
  spec: ScenarioFieldSpec;
  value: SopScenarioScalar;
  onChange: (value: SopScenarioScalar) => void;
}) {
  const t = useT();
  const label = spec.optional ? t("procedureBooks.scenarios.tools.optional", { name: spec.name }) : spec.name;
  if (spec.kind === "number") {
    return <NumberField label={label} path={path} value={value} onChange={(next) => onChange(next ?? null)} />;
  }
  if (spec.kind === "boolean" || spec.kind === "enum") {
    const boolean = spec.kind === "boolean";
    const options = boolean
      ? [
          { value: "true", label: t("procedureBooks.definition.yes") },
          { value: "false", label: t("procedureBooks.definition.no") },
        ]
      : spec.values.map((item) => ({ value: item, label: item }));
    return (
      <IdSelectField
        label={label}
        path={path}
        value={value === null ? "" : String(value)}
        options={options}
        allowEmpty={spec.optional || value === null}
        emptyLabel={t("procedureBooks.scenarios.tools.noValue")}
        unknownError={t("procedureBooks.scenarios.unknownId")}
        onChange={(next) => onChange(next === undefined ? null : boolean ? next === "true" : next)}
      />
    );
  }
  return (
    <TextField
      label={label}
      path={path}
      value={value === null ? "" : String(value)}
      // 선택 필드를 비우면 값이 없는 것으로 보낸다. 꼭 있어야 하는 필드는 빈 글을 그대로 보낸다.
      onChange={(next) => onChange(next === "" && spec.optional ? null : next)}
    />
  );
}
