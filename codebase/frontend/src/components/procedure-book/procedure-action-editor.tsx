"use client";

import { memo, useMemo } from "react";
import { useT } from "@/lib/i18n";
import { isRecord } from "./definition-model";
import { ToggleButton, asString, useFieldLabels, type ItemSetter } from "./editor-parts";
import { NO_OPTIONS, candidatesOf, type ToolCallCandidates } from "./editor-candidates";
import { IdMultiField, IdSelectField, JsonField, ParamsField, SelectField } from "./form-fields";
import { withPrincipalUserId, type IdOption } from "./id-candidates";

/**
 * 절차의 실행 도구(`action`)와 결과 확인(`action.outcomeCheck`) 편집(CLE-SOP-BOOK-SCHEMA 「절차」).
 *
 * `action.toolId` 를 고르면 `action.type` 을 계약의 `type` 으로 채운다(CLE-SOP-BOOK-UI 「ID 필드 드롭다운」).
 * 절차의 다른 칸을 고쳐도 다시 그리지 않도록 `action` 과 후보만 받는다.
 */

const ACTION_TYPES = ["read", "create", "update", "delete"] as const;

export const ActionEditor = memo(function ActionEditor({
  action,
  index,
  set,
  toolCalls,
  needNames,
}: {
  /** 절차의 `action`. 없으면 「추가」 버튼만 보인다. */
  action: unknown;
  /** 절차 목록 안 위치. `set` 에 넘긴다. */
  index: number;
  set: ItemSetter;
  toolCalls: ToolCallCandidates;
  /** 그 절차의 필요한 값 이름. `idempotencyKey` 후보이고 `params` 값 후보의 앞부분이다. */
  needNames: IdOption[];
}) {
  const t = useT();
  const { editorLabel } = useFieldLabels();
  const { actionTools: tools, readDataTools: readTools, toolTypes, toolInputs } = toolCalls;
  const values = useMemo(() => withPrincipalUserId(needNames), [needNames]);
  if (!isRecord(action)) {
    return (
      <div className="px-1 py-1" data-field-path="action" tabIndex={-1}>
        <ToggleButton
          label={t("procedureBooks.editor.addAction")}
          disabled={tools.length === 0}
          onClick={() => {
            const toolId = tools[0].value;
            set(index, ["action"], { toolId, type: candidatesOf(toolTypes, toolId) ?? "read" });
          }}
        />
      </div>
    );
  }
  const toolId = asString(action.toolId);
  const outcome = isRecord(action.outcomeCheck) ? action.outcomeCheck : undefined;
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
          const type = candidatesOf(toolTypes, next);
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
        keyOptions={candidatesOf(toolInputs, toolId) ?? NO_OPTIONS}
        valueOptions={values}
        onChange={(v) => set(index, ["action", "params"], v)}
      />
      <IdMultiField
        label={editorLabel("idempotencyKey")}
        path="action.idempotencyKey"
        values={action.idempotencyKey}
        options={needNames}
        onChange={(v) => set(index, ["action", "idempotencyKey"], v)}
      />
      {outcome ? (
        <div
          data-field-path="action.outcomeCheck"
          tabIndex={-1}
          className="space-y-0.5 rounded border border-[hsl(var(--border))] p-2 outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
        >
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
            keyOptions={candidatesOf(toolInputs, asString(outcome.toolId)) ?? NO_OPTIONS}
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
        <ToggleButton
          remove
          label={t("procedureBooks.editor.removeAction")}
          onClick={() => set(index, ["action"], undefined)}
        />
      </div>
    </div>
  );
});
