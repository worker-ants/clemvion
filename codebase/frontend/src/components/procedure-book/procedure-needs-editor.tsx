"use client";

import { memo, useMemo } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { useT } from "@/lib/i18n";
import { uniqueId } from "./definition-edit";
import { isRecord } from "./definition-model";
import { ToggleButton, asRecord, asString, useFieldLabels, type ItemSetter } from "./editor-parts";
import { NO_OPTIONS, candidatesOf, type ToolCallCandidates } from "./editor-candidates";
import {
  CheckboxField,
  IdInputField,
  IdSelect,
  JsonField,
  ParamsField,
  SelectField,
  StringListField,
  TextField,
} from "./form-fields";
import { withPrincipalUserId, type IdOption } from "./id-candidates";

/**
 * 절차의 필요한 값(`needs`) 편집(CLE-SOP-BOOK-SCHEMA 「절차」). 값마다 이름 · 종류 · 얻는 단계(`acquire`)를
 * 고친다. 조회 단계(`{ api, params, path, select, pick }`)는 `returns: data` 인 `read` 계약을 고른다.
 * 절차의 다른 칸을 고쳐도 다시 그리지 않도록 `needs` 와 후보만 받는다.
 */

type Loose = Record<string, unknown>;

const FIELD_KINDS = ["string", "number", "boolean", "enum", "text"] as const;
const GROUNDING = ["strict", "loose"] as const;
const ACQUIRE_KEYWORDS = ["ask", "extract", "classify", "compose", "default", "previous-output"] as const;
const ACQUIRE_API = "api";

/** 조회 단계가 쓰는 후보. 계약 후보와 그 절차의 `params` 값 후보다. */
interface AcquireCandidates {
  readTools: IdOption[];
  toolInputs: Record<string, IdOption[]>;
  paramValues: IdOption[];
}

export const NeedsEditor = memo(function NeedsEditor({
  needs: value,
  index,
  set,
  toolCalls,
  needNames,
}: {
  /** 절차의 `needs`. */
  needs: unknown;
  /** 절차 목록 안 위치. `set` 에 넘긴다. */
  index: number;
  set: ItemSetter;
  toolCalls: ToolCallCandidates;
  /** 그 절차의 필요한 값 이름(물려받은 것 포함). `params` 값 후보의 앞부분이다. */
  needNames: IdOption[];
}) {
  const t = useT();
  const needs = asRecord(value);
  const names = Object.keys(needs);
  const writeNeeds = (next: Loose) => set(index, ["needs"], next);
  const acquire = useMemo<AcquireCandidates>(
    () => ({
      readTools: toolCalls.readDataTools,
      toolInputs: toolCalls.toolInputs,
      paramValues: withPrincipalUserId(needNames),
    }),
    [toolCalls, needNames],
  );
  return (
    <div
      data-field-path="needs"
      tabIndex={-1}
      className="my-1 space-y-2 rounded px-1 py-1 outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
    >
      <p className="text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.definition.fields.needs")}</p>
      {names.map((name) => (
        <NeedEditor
          key={name}
          name={name}
          need={asRecord(needs[name])}
          names={names}
          candidates={acquire}
          onChange={(need) => writeNeeds({ ...needs, [name]: need })}
          onRename={(nextName) =>
            writeNeeds(
              Object.fromEntries(
                Object.entries(needs).map(([key, need]) => [key === name ? nextName : key, need]),
              ),
            )
          }
          onRemove={() => writeNeeds(Object.fromEntries(Object.entries(needs).filter(([key]) => key !== name)))}
        />
      ))}
      <ToggleButton
        label={t("procedureBooks.editor.add.need")}
        onClick={() => writeNeeds({ ...needs, [uniqueId(names, "value")]: { type: { kind: "string" } } })}
      />
    </div>
  );
});

function NeedEditor({
  name,
  need,
  names,
  candidates,
  onChange,
  onRename,
  onRemove,
}: {
  name: string;
  need: Loose;
  names: string[];
  candidates: AcquireCandidates;
  onChange: (need: Loose) => void;
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  const t = useT();
  const { editorLabel } = useFieldLabels();
  const type = asRecord(need.type);
  const path = `needs.${name}`;
  const put = (key: string, value: unknown) => {
    const next = { ...need };
    if (value === undefined || value === "") delete next[key];
    else next[key] = value;
    onChange(next);
  };
  return (
    <div
      data-field-path={path}
      tabIndex={-1}
      className="space-y-0.5 rounded-md border border-[hsl(var(--border))] p-2 outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <code className="font-mono text-xs">{name}</code>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-[hsl(var(--destructive))]"
          aria-label={t("procedureBooks.editor.removeItem", { name })}
          onClick={onRemove}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
      <IdInputField
        label={editorLabel("needName")}
        path={path}
        value={name}
        validate={(text) => (text !== name && names.includes(text) ? t("procedureBooks.editor.nameTaken") : null)}
        onCommit={(next, revert) => {
          if (names.includes(next)) revert();
          else onRename(next);
        }}
      />
      <SelectField
        label={editorLabel("kind")}
        path={`${path}.type.kind`}
        value={type.kind}
        options={FIELD_KINDS}
        onChange={(v) => put("type", { ...type, kind: v })}
      />
      {(type.kind === "enum" || Array.isArray(type.values)) && (
        <StringListField
          label={editorLabel("values")}
          path={`${path}.type.values`}
          values={type.values}
          onChange={(v) => {
            const next = { ...type };
            if (v.length === 0) delete next.values;
            else next.values = v;
            put("type", next);
          }}
        />
      )}
      <CheckboxField
        label={editorLabel("required")}
        path={`${path}.required`}
        checked={need.required !== false}
        onChange={(v) => put("required", v)}
      />
      <SelectField
        label={editorLabel("grounding")}
        path={`${path}.grounding`}
        value={need.grounding ?? "loose"}
        options={GROUNDING}
        onChange={(v) => put("grounding", v)}
      />
      <TextField
        label={t("procedureBooks.definition.fields.description")}
        path={`${path}.description`}
        value={need.description}
        onChange={(v) => put("description", v)}
      />
      <AcquireEditor
        path={`${path}.acquire`}
        steps={Array.isArray(need.acquire) ? need.acquire : ["ask"]}
        candidates={candidates}
        onChange={(steps) => put("acquire", steps)}
      />
      <JsonField
        label={editorLabel("default")}
        path={`${path}.default`}
        value={need.default}
        onChange={(v) => put("default", v)}
      />
      <JsonField
        label={editorLabel("compose")}
        path={`${path}.compose`}
        value={need.compose}
        onChange={(v) => put("compose", v)}
      />
    </div>
  );
}

/** 값을 얻는 단계 목록. 이름 단계(`ask` 등)나 조회 단계(`{ api, params, path, select, pick }`)다. */
function AcquireEditor({
  path,
  steps,
  candidates,
  onChange,
}: {
  path: string;
  steps: unknown[];
  candidates: AcquireCandidates;
  onChange: (steps: unknown[]) => void;
}) {
  const t = useT();
  const { editorLabel } = useFieldLabels();
  const { readTools } = candidates;
  const replace = (stepIndex: number, step: unknown) =>
    onChange(steps.map((item, i) => (i === stepIndex ? step : item)));
  return (
    <div
      data-field-path={path}
      tabIndex={-1}
      className="space-y-1.5 rounded px-1 py-1 outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
    >
      <p className="text-xs text-[hsl(var(--muted-foreground))]">{editorLabel("acquire")}</p>
      {steps.map((step, stepIndex) => {
        const api = isRecord(step) ? step : undefined;
        const kind = api ? ACQUIRE_API : typeof step === "string" ? step : "";
        const stepLabel = t("procedureBooks.editor.fields.step", { n: stepIndex + 1 });
        return (
          <div
            key={stepIndex}
            data-field-path={`${path}[${stepIndex}]`}
            tabIndex={-1}
            className="space-y-1 rounded border border-[hsl(var(--border))] p-1.5 outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
          >
            <div className="flex items-center gap-1.5">
              <NativeSelect
                aria-label={stepLabel}
                value={kind}
                onChange={(event) => {
                  const next = event.target.value;
                  if (next === ACQUIRE_API) replace(stepIndex, { api: readTools[0]?.value ?? "" });
                  else replace(stepIndex, next);
                }}
                className="w-44 font-mono text-xs"
              >
                {kind === "" && <option value="">{t("procedureBooks.editor.choose")}</option>}
                {ACQUIRE_KEYWORDS.map((keyword) => (
                  <option key={keyword} value={keyword}>
                    {keyword}
                  </option>
                ))}
                <option value={ACQUIRE_API} disabled={readTools.length === 0 && !api}>
                  {ACQUIRE_API}
                </option>
              </NativeSelect>
              {api && (
                <IdSelect
                  ariaLabel={editorLabel("api")}
                  value={asString(api.api)}
                  options={readTools}
                  onChange={(v) => v && replace(stepIndex, { ...api, api: v })}
                  className="w-48"
                />
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t("procedureBooks.editor.removeValue", { value: stepLabel })}
                onClick={() => onChange(steps.filter((_, i) => i !== stepIndex))}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
            {api && (
              <AcquireApiStep
                path={`${path}[${stepIndex}]`}
                step={api}
                candidates={candidates}
                onChange={(next) => replace(stepIndex, next)}
              />
            )}
          </div>
        );
      })}
      <ToggleButton label={t("procedureBooks.editor.add.step")} onClick={() => onChange([...steps, "ask"])} />
    </div>
  );
}

function AcquireApiStep({
  path,
  step,
  candidates,
  onChange,
}: {
  path: string;
  step: Loose;
  candidates: AcquireCandidates;
  onChange: (step: Loose) => void;
}) {
  const { editorLabel } = useFieldLabels();
  const put = (key: string, value: unknown) => {
    const next = { ...step };
    if (value === undefined || value === "" || value === false) delete next[key];
    else next[key] = value;
    onChange(next);
  };
  return (
    <div className="space-y-0.5">
      <ParamsField
        label={editorLabel("params")}
        path={`${path}.params`}
        value={step.params}
        keyOptions={candidatesOf(candidates.toolInputs, asString(step.api)) ?? NO_OPTIONS}
        valueOptions={candidates.paramValues}
        onChange={(v) => put("params", Object.keys(v).length > 0 ? v : undefined)}
      />
      <TextField
        label={editorLabel("path")}
        path={`${path}.path`}
        value={step.path}
        mono
        onChange={(v) => put("path", v)}
      />
      <CheckboxField
        label={editorLabel("select")}
        path={`${path}.select`}
        checked={step.select === true}
        onChange={(v) => put("select", v)}
      />
      <TextField
        label={editorLabel("pick")}
        path={`${path}.pick`}
        value={step.pick}
        mono
        onChange={(v) => put("pick", v)}
      />
    </div>
  );
}
