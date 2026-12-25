"use client";

import {
  caseStatusLabel,
  handoffReasonLabel,
  valueSourceLabel,
} from "@/components/editor/run-results/sop-trace/sop-trace-labels";
import { useT } from "@/lib/i18n";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import {
  SOP_SCENARIO_CASE_STATUSES,
  SOP_SCENARIO_HANDOFF_REASONS,
  SOP_SCENARIO_TURN_ENDS,
  SOP_SCENARIO_VALUE_SOURCES,
  type SopScenarioExpect,
  type SopScenarioExpectedCase,
} from "@/lib/api/sop-scenarios";
import { ToggleButton } from "./editor-parts";
import { CheckboxField, IdMultiField, IdSelect, IdSelectField, TextField } from "./form-fields";
import { actionToolOptions, instanceOptions, procedureOptions, type IdOption } from "./id-candidates";
import { turnEndLabel } from "./scenario-labels";
import { isBooleanNeed, needOptions } from "./scenario-model";
import { RemoveButton } from "./scenario-tool-values";

/** 기대의 `null`(개념 없음 · 절차 없음)을 고르는 값. ID 는 앞 공백을 쓸 수 없어 겹치지 않는다. */
const NULL_CHOICE = " null";

const toChoice = (value: string | null | undefined) => (value === null ? NULL_CHOICE : (value ?? ""));
const fromChoice = (value: string | undefined) => (value === NULL_CHOICE ? null : value);

interface ScenarioExpectFieldsProps {
  /** `turns[0].expect` */
  path: string;
  book: ProcedureBookDefinition;
  expect: SopScenarioExpect | undefined;
  onChange: (expect: SopScenarioExpect) => void;
  readOnly: boolean;
}

/** 턴 하나의 기대(CLE-SOP-SCENARIO 「기대」). 적은 항목만 견준다. */
export function ScenarioExpectFields({ path, book, expect = {}, onChange, readOnly }: ScenarioExpectFieldsProps) {
  const t = useT();
  const cases = expect.cases ?? [];
  const set = (patch: Partial<SopScenarioExpect>) => onChange({ ...expect, ...patch });
  const skip = t("procedureBooks.scenarios.expect.skip");
  return (
    <div className="space-y-2">
      <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.scenarios.expect.hint")}</p>
      <dl>
        <IdSelectField
          label={t("procedureBooks.scenarios.expect.turnEnd")}
          path={`${path}.turnEnd`}
          value={expect.turnEnd}
          options={SOP_SCENARIO_TURN_ENDS.map((value) => ({ value, label: turnEndLabel(t, value) }))}
          allowEmpty
          emptyLabel={skip}
          onChange={(turnEnd) => set({ turnEnd })}
        />
        <IdSelectField
          label={t("procedureBooks.scenarios.expect.conceptNone")}
          path={`${path}.conceptNone`}
          value={expect.conceptNone === undefined ? "" : String(expect.conceptNone)}
          options={[
            { value: "true", label: t("procedureBooks.scenarios.expect.conceptNoneYes") },
            { value: "false", label: t("procedureBooks.scenarios.expect.conceptNoneNo") },
          ]}
          allowEmpty
          emptyLabel={skip}
          onChange={(value) => set({ conceptNone: value === undefined ? undefined : value === "true" })}
        />
        <CheckboxField
          label={t("procedureBooks.scenarios.expect.noToolCalls")}
          path={`${path}.noToolCalls`}
          hint={t("procedureBooks.scenarios.expect.noToolCallsHint")}
          checked={expect.noToolCalls === true}
          onChange={(checked) => set({ noToolCalls: checked || undefined })}
        />
      </dl>
      {cases.map((item, index) => (
        <ExpectedCase
          key={index}
          n={index + 1}
          path={`${path}.cases[${index}]`}
          book={book}
          value={item}
          onChange={(next) => set({ cases: cases.map((current, i) => (i === index ? next : current)) })}
          onRemove={() => set({ cases: cases.filter((_, i) => i !== index) })}
          readOnly={readOnly}
        />
      ))}
      {!readOnly && (
        <ToggleButton
          label={t("procedureBooks.scenarios.expect.addCase")}
          onClick={() => set({ cases: [...cases, {}] })}
        />
      )}
    </div>
  );
}

function ExpectedCase({
  n,
  path,
  book,
  value,
  onChange,
  onRemove,
  readOnly,
}: {
  n: number;
  path: string;
  book: ProcedureBookDefinition;
  value: SopScenarioExpectedCase;
  onChange: (value: SopScenarioExpectedCase) => void;
  onRemove: () => void;
  readOnly: boolean;
}) {
  const t = useT();
  const set = (patch: Partial<SopScenarioExpectedCase>) => onChange({ ...value, ...patch });
  const title = t("procedureBooks.scenarios.expect.case", { n });
  const skip = t("procedureBooks.scenarios.expect.skip");
  const unknownError = t("procedureBooks.scenarios.unknownId");
  const needs = needOptions(book, value.procedure);
  /** 고르거나 「견주지 않음」으로 두는 칸 */
  const choice = (
    field: "status" | "handoff",
    values: readonly string[],
    label: (item: string) => string,
  ) => (
    <IdSelectField
      label={t(`procedureBooks.scenarios.expect.${field}`)}
      path={`${path}.${field}`}
      value={value[field]}
      options={values.map((item) => ({ value: item, label: label(item) }))}
      allowEmpty
      emptyLabel={skip}
      onChange={(next) => set({ [field]: next })}
    />
  );
  /** 여러 개를 고르는 칸. 모두 빼면 견주지 않는다. */
  const list = (field: "asks" | "options", options: IdOption[]) => (
    <IdMultiField
      label={t(`procedureBooks.scenarios.expect.${field}`)}
      path={`${path}.${field}`}
      values={value[field]}
      options={options}
      unknownError={unknownError}
      onChange={(next) => set({ [field]: next.length > 0 ? next : undefined })}
    />
  );

  return (
    <section aria-label={title} className="rounded-md border border-dashed border-[hsl(var(--border))] p-2">
      <div className="flex items-center justify-between gap-2">
        <h5 className="text-xs font-medium">{title}</h5>
        {!readOnly && (
          <RemoveButton label={t("procedureBooks.scenarios.expect.removeCase", { n })} onClick={onRemove} />
        )}
      </div>
      <dl>
        <IdSelectField
          label={t("procedureBooks.scenarios.expect.concept")}
          path={`${path}.concept`}
          value={toChoice(value.concept)}
          options={[
            { value: NULL_CHOICE, label: t("procedureBooks.scenarios.expect.noConcept") },
            ...instanceOptions(book),
          ]}
          allowEmpty
          emptyLabel={t("procedureBooks.scenarios.expect.sameOrder")}
          unknownError={unknownError}
          onChange={(next) => set({ concept: fromChoice(next) })}
        />
        <IdSelectField
          label={t("procedureBooks.scenarios.expect.procedure")}
          path={`${path}.procedure`}
          value={toChoice(value.procedure)}
          options={[
            { value: NULL_CHOICE, label: t("procedureBooks.scenarios.expect.noProcedure") },
            ...procedureOptions(book),
          ]}
          allowEmpty
          emptyLabel={skip}
          unknownError={unknownError}
          onChange={(next) => set({ procedure: fromChoice(next) })}
        />
        {choice("status", SOP_SCENARIO_CASE_STATUSES, (item) => caseStatusLabel(t, item))}
        {list("asks", needs)}
        {list("options", procedureOptions(book))}
        {choice("handoff", SOP_SCENARIO_HANDOFF_REASONS, (item) => handoffReasonLabel(t, item))}
        <IdSelectField
          label={t("procedureBooks.scenarios.expect.pendingAction")}
          path={`${path}.pendingAction`}
          value={value.pendingAction?.toolContractId}
          options={actionToolOptions(book)}
          allowEmpty
          emptyLabel={skip}
          unknownError={unknownError}
          onChange={(toolContractId) => set({ pendingAction: toolContractId ? { toolContractId } : undefined })}
        />
      </dl>
      <CollectedFields
        path={`${path}.collected`}
        book={book}
        options={needs}
        collected={value.collected ?? {}}
        onChange={(next) => set({ collected: Object.keys(next).length > 0 ? next : undefined })}
        readOnly={readOnly}
      />
    </section>
  );
}

type Collected = NonNullable<SopScenarioExpectedCase["collected"]>;

/** 받은 값과 출처. 값을 비우면 받았는지만 본다. */
function CollectedFields({
  path,
  book,
  options,
  collected,
  onChange,
  readOnly,
}: {
  path: string;
  book: ProcedureBookDefinition;
  options: IdOption[];
  collected: Collected;
  onChange: (collected: Collected) => void;
  readOnly: boolean;
}) {
  const t = useT();
  const remaining = options.filter((item) => !Object.hasOwn(collected, item.value));
  const setItem = (name: string, patch: Collected[string]) =>
    onChange({ ...collected, [name]: { ...collected[name], ...patch } });
  return (
    <div className="space-y-1 px-1 pt-1">
      <p className="text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.scenarios.expect.collected")}</p>
      {Object.entries(collected).map(([name, want]) => {
        const label = t("procedureBooks.scenarios.expect.collectedValue", { name });
        return (
          <div key={name} className="flex items-start gap-1 border-l-2 border-[hsl(var(--border))] pl-2">
            <dl className="min-w-0 flex-1">
              {typeof want.value === "boolean" || isBooleanNeed(book, name) ? (
                <IdSelectField
                  label={label}
                  path={`${path}.${name}.value`}
                  value={want.value === undefined ? "" : String(want.value)}
                  options={[
                    { value: "true", label: t("procedureBooks.definition.yes") },
                    { value: "false", label: t("procedureBooks.definition.no") },
                  ]}
                  allowEmpty
                  emptyLabel={t("procedureBooks.scenarios.expect.skip")}
                  onChange={(next) => setItem(name, { value: next === undefined ? undefined : next === "true" })}
                />
              ) : (
                <TextField
                  label={label}
                  path={`${path}.${name}.value`}
                  value={want.value === undefined ? "" : String(want.value)}
                  hint={t("procedureBooks.scenarios.expect.collectedValueAny")}
                  onChange={(next) => setItem(name, { value: next === "" ? undefined : next })}
                />
              )}
              <IdSelectField
                label={t("procedureBooks.scenarios.expect.collectedSource", { name })}
                path={`${path}.${name}.source`}
                value={want.source}
                options={SOP_SCENARIO_VALUE_SOURCES.map((value) => ({ value, label: valueSourceLabel(t, value) }))}
                allowEmpty
                emptyLabel={t("procedureBooks.scenarios.expect.anySource")}
                onChange={(source) => setItem(name, { source })}
              />
            </dl>
            {!readOnly && (
              <RemoveButton
                label={t("procedureBooks.scenarios.expect.removeCollected", { name })}
                onClick={() =>
                  onChange(Object.fromEntries(Object.entries(collected).filter(([key]) => key !== name)))
                }
              />
            )}
          </div>
        );
      })}
      {!readOnly && remaining.length > 0 && (
        <IdSelect
          value=""
          options={remaining}
          allowEmpty
          emptyLabel={t("procedureBooks.scenarios.expect.addCollected")}
          ariaLabel={t("procedureBooks.scenarios.expect.addCollected")}
          onChange={(name) => {
            if (name) onChange({ ...collected, [name]: {} });
          }}
          className="max-w-md"
        />
      )}
    </div>
  );
}
