"use client";

import { X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { useT } from "@/lib/i18n";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { collectionItems, uniqueId } from "./definition-edit";
import { isRecord, type IssueIndex } from "./definition-model";
import { Empty, Id, ItemCard } from "./definition-views";
import {
  AddItemButton,
  RemoveItemButton,
  ToggleButton,
  asRecord,
  asString,
  itemSetter,
  useFieldLabels,
  useProcedureIdRule,
  type ItemSetter,
} from "./editor-parts";
import {
  CheckboxField,
  IdInputField,
  IdMultiField,
  IdSelect,
  IdSelectField,
  JsonField,
  NumberField,
  ParamsField,
  SelectField,
  StringListField,
  TextField,
} from "./form-fields";
import {
  actionToolOptions,
  guideOptions,
  guideToolOptions,
  needNameOptions,
  otherProcedureOptions,
  paramValueOptions,
  readDataToolOptions,
  toolInputOptions,
  toolTypeOf,
} from "./id-candidates";
import type { DefinitionEditor } from "./use-definition-editor";

/**
 * 절차 탭의 편집 폼(CLE-SOP-BOOK-UI 「상세」, 형식은 CLE-SOP-BOOK-SCHEMA 「절차」).
 *
 * 다른 항목을 가리키는 칸(`extends` · `next` · `failure.onBusiness` · `action.toolId` · `params` · 조회 단계
 * `api` · `guides`)은 드롭다운이다. 조건식(`condition` · `terminal` · `escalateTo` · `succeeded`)과
 * 드롭다운 표에 없는 자유 구조(`outputs` · `default` · `compose`)는 JSON 칸으로 고친다.
 */

type Definition = ProcedureBookDefinition;
type Loose = Record<string, unknown>;

const AUTOMATION = ["auto", "confirm", "approve"] as const;
const ACTION_TYPES = ["read", "create", "update", "delete"] as const;
const FIELD_KINDS = ["string", "number", "boolean", "enum", "text"] as const;
const GROUNDING = ["strict", "loose"] as const;
const ACQUIRE_KEYWORDS = ["ask", "extract", "classify", "compose", "default", "previous-output"] as const;
const ACQUIRE_API = "api";

export function ProceduresEditor({ editor, issues }: { editor: DefinitionEditor; issues: IssueIndex }) {
  const t = useT();
  const definition = editor.definition;
  if (!definition) return null;
  const procedures = collectionItems(definition, "procedures");
  const set = itemSetter(editor, "procedures");
  return (
    <div className="space-y-3">
      <AddItemButton editor={editor} collection="procedures" label={t("procedureBooks.editor.add.procedure")} />
      {procedures.length === 0 && <Empty>{t("procedureBooks.definition.empty.procedures")}</Empty>}
      {procedures.map((procedure, index) => (
        <ProcedureCard
          key={index}
          editor={editor}
          definition={definition}
          procedure={procedure}
          index={index}
          issues={issues}
          set={set}
        />
      ))}
    </div>
  );
}

function ProcedureCard({
  editor,
  definition,
  procedure,
  index,
  issues,
  set,
}: {
  editor: DefinitionEditor;
  definition: Definition;
  procedure: Loose;
  index: number;
  issues: IssueIndex;
  set: ItemSetter;
}) {
  const t = useT();
  const procedureIdRule = useProcedureIdRule();
  const id = asString(procedure.id);
  const others = otherProcedureOptions(definition, id);
  const failure = asRecord(procedure.failure);
  const guides = asRecord(procedure.guides);
  const search = isRecord(guides.search) ? guides.search : undefined;
  const { label, editorLabel } = useFieldLabels();
  return (
    <ItemCard
      kind="procedure"
      target={id}
      issues={issues}
      header={
        <>
          <Id>{id}</Id>
          {procedure.entry === true && <Badge variant="outline">{t("procedureBooks.definition.entry")}</Badge>}
          <RemoveItemButton editor={editor} collection="procedures" index={index} name={id} />
        </>
      }
    >
      <IdInputField
        label={label("id")}
        path="id"
        value={id}
        validate={procedureIdRule}
        hint={t("procedureBooks.editor.procedureIdHint")}
        onCommit={(next, revert) => editor.renameItem("procedure", "procedures", index, next, revert)}
      />
      <TextField label={label("label")} path="label" value={procedure.label} onChange={(v) => set(index, ["label"], v, true)} />
      <CheckboxField
        label={editorLabel("entry")}
        path="entry"
        checked={procedure.entry === true}
        onChange={(v) => set(index, ["entry"], v)}
      />
      <IdSelectField
        label={editorLabel("extends")}
        path="extends"
        value={procedure.extends}
        options={others}
        allowEmpty
        onChange={(v) => set(index, ["extends"], v)}
      />
      <TextField
        label={label("semanticCondition")}
        path="semanticCondition"
        value={procedure.semanticCondition}
        multiline
        onChange={(v) => set(index, ["semanticCondition"], v)}
      />
      <JsonField label={label("condition")} path="condition" value={procedure.condition} onChange={(v) => set(index, ["condition"], v)} />
      <TextField label={label("unavailable")} path="unavailable" value={procedure.unavailable} onChange={(v) => set(index, ["unavailable"], v)} />
      <NeedsEditor definition={definition} procedure={procedure} index={index} set={set} />
      <SelectField
        label={label("automation")}
        path="automation"
        value={procedure.automation ?? "auto"}
        options={AUTOMATION}
        onChange={(v) => set(index, ["automation"], v)}
      />
      <JsonField label={label("escalateTo")} path="escalateTo" value={procedure.escalateTo} onChange={(v) => set(index, ["escalateTo"], v)} />
      <ActionEditor definition={definition} procedure={procedure} index={index} set={set} />
      <JsonField label={label("outputs")} path="outputs" value={procedure.outputs} onChange={(v) => set(index, ["outputs"], v)} />
      <NumberField
        label={editorLabel("retries")}
        path="failure.retries"
        value={failure.retries}
        min={0}
        onChange={(v) => set(index, ["failure", "retries"], v)}
      />
      <IdSelectField
        label={editorLabel("onBusiness")}
        path="failure.onBusiness"
        value={failure.onBusiness}
        options={others}
        allowEmpty
        onChange={(v) => set(index, ["failure", "onBusiness"], v)}
      />
      <JsonField label={label("terminal")} path="terminal" value={procedure.terminal} onChange={(v) => set(index, ["terminal"], v)} />
      <IdMultiField
        label={editorLabel("next")}
        path="next"
        values={procedure.next}
        options={others}
        onChange={(v) => set(index, ["next"], v)}
      />
      <IdMultiField
        label={editorLabel("inject")}
        path="guides.inject"
        values={guides.inject}
        options={guideOptions(definition)}
        onChange={(v) => set(index, ["guides", "inject"], v)}
      />
      {search ? (
        <>
          <IdSelectField
            label={editorLabel("searchTool")}
            path="guides.search.toolId"
            value={search.toolId}
            options={guideToolOptions(definition)}
            allowEmpty
            onChange={(v) => set(index, ["guides", "search", "toolId"], v)}
          />
          <NumberField
            label={editorLabel("topK")}
            path="guides.search.topK"
            value={search.topK}
            min={1}
            max={10}
            onChange={(v) => set(index, ["guides", "search", "topK"], v)}
          />
          <div className="px-1">
            <ToggleButton remove label={t("procedureBooks.editor.removeSearch")} onClick={() => set(index, ["guides", "search"], undefined)} />
          </div>
        </>
      ) : (
        <div className="px-1" data-field-path="guides.search" tabIndex={-1}>
          <ToggleButton label={t("procedureBooks.editor.addSearch")} onClick={() => set(index, ["guides", "search"], {})} />
        </div>
      )}
    </ItemCard>
  );
}

// ── 실행 도구 ──

function ActionEditor({
  definition,
  procedure,
  index,
  set,
}: {
  definition: Definition;
  procedure: Loose;
  index: number;
  set: ItemSetter;
}) {
  const t = useT();
  const { editorLabel } = useFieldLabels();
  const procedureId = asString(procedure.id);
  const tools = actionToolOptions(definition);
  const readTools = readDataToolOptions(definition);
  if (!isRecord(procedure.action)) {
    return (
      <div className="px-1 py-1" data-field-path="action" tabIndex={-1}>
        <ToggleButton
          label={t("procedureBooks.editor.addAction")}
          disabled={tools.length === 0}
          onClick={() => {
            const toolId = tools[0].value;
            set(index, ["action"], { toolId, type: toolTypeOf(definition, toolId) ?? "read" });
          }}
        />
      </div>
    );
  }
  const action = procedure.action;
  const toolId = asString(action.toolId);
  const outcome = isRecord(action.outcomeCheck) ? action.outcomeCheck : undefined;
  const values = paramValueOptions(definition, procedureId);
  return (
    <div
      data-field-path="action"
      tabIndex={-1}
      className="my-1 space-y-0.5 rounded-md border border-dashed border-[hsl(var(--border))] p-2 outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
    >
      <p className="px-1 text-xs font-medium">{t("procedureBooks.definition.fields.action")}</p>
      <IdSelectField
        label={editorLabel("toolId")}
        path="action.toolId"
        value={toolId}
        options={tools}
        onChange={(next) => {
          if (!next) return;
          set(index, ["action", "toolId"], next);
          const type = toolTypeOf(definition, next);
          if (type) set(index, ["action", "type"], type);
        }}
      />
      <SelectField
        label={t("procedureBooks.definition.fields.type")}
        path="action.type"
        value={action.type}
        options={ACTION_TYPES}
        onChange={(v) => set(index, ["action", "type"], v)}
      />
      <ParamsField
        label={editorLabel("params")}
        path="action.params"
        value={action.params}
        keyOptions={toolInputOptions(definition, toolId)}
        valueOptions={values}
        onChange={(v) => set(index, ["action", "params"], v)}
      />
      <IdMultiField
        label={editorLabel("idempotencyKey")}
        path="action.idempotencyKey"
        values={action.idempotencyKey}
        options={needNameOptions(definition, procedureId)}
        onChange={(v) => set(index, ["action", "idempotencyKey"], v)}
      />
      {outcome ? (
        <div data-field-path="action.outcomeCheck" tabIndex={-1} className="space-y-0.5 rounded border border-[hsl(var(--border))] p-2 outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]">
          <p className="px-1 text-xs font-medium">{editorLabel("outcomeCheck")}</p>
          <IdSelectField
            label={editorLabel("toolId")}
            path="action.outcomeCheck.toolId"
            value={outcome.toolId}
            options={readTools}
            onChange={(v) => v && set(index, ["action", "outcomeCheck", "toolId"], v)}
          />
          <ParamsField
            label={editorLabel("params")}
            path="action.outcomeCheck.params"
            value={outcome.params}
            keyOptions={toolInputOptions(definition, asString(outcome.toolId))}
            valueOptions={values}
            onChange={(v) => set(index, ["action", "outcomeCheck", "params"], v)}
          />
          <JsonField
            label={editorLabel("succeeded")}
            path="action.outcomeCheck.succeeded"
            value={outcome.succeeded}
            required
            onChange={(v) => set(index, ["action", "outcomeCheck", "succeeded"], v)}
          />
          <JsonField
            label={editorLabel("outcomeOutputs")}
            path="action.outcomeCheck.outputs"
            value={outcome.outputs}
            onChange={(v) => set(index, ["action", "outcomeCheck", "outputs"], v)}
          />
          <div className="px-1">
            <ToggleButton
              remove
              label={t("procedureBooks.editor.removeOutcomeCheck")}
              onClick={() => set(index, ["action", "outcomeCheck"], undefined)}
            />
          </div>
        </div>
      ) : (
        <div className="px-1">
          <ToggleButton
            label={t("procedureBooks.editor.addOutcomeCheck")}
            disabled={readTools.length === 0}
            onClick={() =>
              set(index, ["action", "outcomeCheck"], { toolId: readTools[0].value, succeeded: true })
            }
          />
        </div>
      )}
      <div className="px-1 pt-1">
        <ToggleButton remove label={t("procedureBooks.editor.removeAction")} onClick={() => set(index, ["action"], undefined)} />
      </div>
    </div>
  );
}

// ── 필요한 값 ──

function NeedsEditor({
  definition,
  procedure,
  index,
  set,
}: {
  definition: Definition;
  procedure: Loose;
  index: number;
  set: ItemSetter;
}) {
  const t = useT();
  const needs = asRecord(procedure.needs);
  const names = Object.keys(needs);
  const writeNeeds = (next: Loose) => set(index, ["needs"], next);
  return (
    <div data-field-path="needs" tabIndex={-1} className="my-1 space-y-2 rounded px-1 py-1 outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]">
      <p className="text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.definition.fields.needs")}</p>
      {names.map((name) => (
        <NeedEditor
          key={name}
          definition={definition}
          procedureId={asString(procedure.id)}
          name={name}
          need={asRecord(needs[name])}
          names={names}
          onChange={(need) => writeNeeds({ ...needs, [name]: need })}
          onRename={(nextName) =>
            writeNeeds(Object.fromEntries(Object.entries(needs).map(([key, value]) => [key === name ? nextName : key, value])))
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
}

function NeedEditor({
  definition,
  procedureId,
  name,
  need,
  names,
  onChange,
  onRename,
  onRemove,
}: {
  definition: Definition;
  procedureId: string;
  name: string;
  need: Loose;
  names: string[];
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
        definition={definition}
        procedureId={procedureId}
        path={`${path}.acquire`}
        steps={Array.isArray(need.acquire) ? need.acquire : ["ask"]}
        onChange={(steps) => put("acquire", steps)}
      />
      <JsonField label={editorLabel("default")} path={`${path}.default`} value={need.default} onChange={(v) => put("default", v)} />
      <JsonField label={editorLabel("compose")} path={`${path}.compose`} value={need.compose} onChange={(v) => put("compose", v)} />
    </div>
  );
}

/** 값을 얻는 단계 목록. 이름 단계(`ask` 등)나 조회 단계(`{ api, params, path, select, pick }`)다. */
function AcquireEditor({
  definition,
  procedureId,
  path,
  steps,
  onChange,
}: {
  definition: Definition;
  procedureId: string;
  path: string;
  steps: unknown[];
  onChange: (steps: unknown[]) => void;
}) {
  const t = useT();
  const { editorLabel } = useFieldLabels();
  const readTools = readDataToolOptions(definition);
  const replace = (stepIndex: number, step: unknown) =>
    onChange(steps.map((item, i) => (i === stepIndex ? step : item)));
  return (
    <div data-field-path={path} tabIndex={-1} className="space-y-1.5 rounded px-1 py-1 outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]">
      <p className="text-xs text-[hsl(var(--muted-foreground))]">{editorLabel("acquire")}</p>
      {steps.map((step, stepIndex) => {
        const api = isRecord(step) ? step : undefined;
        const kind = api ? ACQUIRE_API : typeof step === "string" ? step : "";
        const stepLabel = t("procedureBooks.editor.fields.step", { n: stepIndex + 1 });
        return (
          <div key={stepIndex} data-field-path={`${path}[${stepIndex}]`} tabIndex={-1} className="space-y-1 rounded border border-[hsl(var(--border))] p-1.5 outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]">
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
                definition={definition}
                procedureId={procedureId}
                path={`${path}[${stepIndex}]`}
                step={api}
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
  definition,
  procedureId,
  path,
  step,
  onChange,
}: {
  definition: Definition;
  procedureId: string;
  path: string;
  step: Loose;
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
        keyOptions={toolInputOptions(definition, asString(step.api))}
        valueOptions={paramValueOptions(definition, procedureId)}
        onChange={(v) => put("params", Object.keys(v).length > 0 ? v : undefined)}
      />
      <TextField label={editorLabel("path")} path={`${path}.path`} value={step.path} mono onChange={(v) => put("path", v)} />
      <CheckboxField label={editorLabel("select")} path={`${path}.select`} checked={step.select === true} onChange={(v) => put("select", v)} />
      <TextField label={editorLabel("pick")} path={`${path}.pick`} value={step.pick} mono onChange={(v) => put("pick", v)} />
    </div>
  );
}
