"use client";

import { memo, useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/i18n";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { collectionItems } from "./definition-edit";
import { isRecord, type IssueIndex } from "./definition-model";
import { Id, ItemCard } from "./definition-views";
import {
  AddItemButton,
  CollectionSection,
  RemoveItemButton,
  ToggleButton,
  asRecord,
  asString,
  useFieldLabels,
  useItemSetter,
  useProcedureIdRule,
} from "./editor-parts";
import {
  NO_OPTIONS,
  candidatesOf,
  useProcedureCandidates,
  type ProcedureCandidates,
} from "./editor-candidates";
import {
  CheckboxField,
  IdInputField,
  IdMultiField,
  IdSelectField,
  JsonField,
  NumberField,
  SelectField,
  TextField,
} from "./form-fields";
import { ActionEditor } from "./procedure-action-editor";
import { NeedsEditor } from "./procedure-needs-editor";
import type { DefinitionEditActions } from "./use-definition-editor";

/**
 * 절차 탭의 편집 폼(CLE-SOP-BOOK-UI 「상세」, 형식은 CLE-SOP-BOOK-SCHEMA 「절차」).
 *
 * 다른 항목을 가리키는 칸(`extends` · `next` · `failure.onBusiness` · `action.toolId` · `params` · 조회 단계
 * `api` · `guides`)은 드롭다운이다. 조건식(`condition` · `terminal` · `escalateTo` · `succeeded`)과
 * 드롭다운 표에 없는 자유 구조(`outputs` · `default` · `compose`)는 JSON 칸으로 고친다.
 * 필요한 값은 `procedure-needs-editor.tsx`, 실행 도구는 `procedure-action-editor.tsx` 가 맡는다.
 *
 * 절차 카드는 `React.memo` 다. 한 절차를 고치면 그 카드만 다시 그리고, 후보(다른 절차 · 안내 문서 · 계약
 * 목록)가 바뀔 때만 다른 카드를 다시 그린다.
 */

const AUTOMATION = ["auto", "confirm", "approve"] as const;

export function ProceduresEditor({
  definition,
  actions,
  issues,
}: {
  definition: ProcedureBookDefinition;
  actions: DefinitionEditActions;
  issues: IssueIndex;
}) {
  const t = useT();
  const procedures = collectionItems(definition, "procedures");
  const candidates = useProcedureCandidates(definition);
  return (
    <CollectionSection
      count={procedures.length}
      emptyText={t("procedureBooks.definition.empty.procedures")}
      add={
        <AddItemButton
          definition={definition}
          update={actions.update}
          collection="procedures"
          label={t("procedureBooks.editor.add.procedure")}
        />
      }
    >
      {procedures.map((procedure, index) => (
        <ProcedureCard
          key={index}
          procedure={procedure}
          index={index}
          issues={issues}
          actions={actions}
          candidates={candidates}
        />
      ))}
    </CollectionSection>
  );
}

const ProcedureCard = memo(function ProcedureCard({
  procedure,
  index,
  issues,
  actions,
  candidates,
}: {
  procedure: Record<string, unknown>;
  index: number;
  issues: IssueIndex;
  actions: DefinitionEditActions;
  candidates: ProcedureCandidates;
}) {
  const t = useT();
  const id = asString(procedure.id);
  return (
    <ItemCard
      kind="procedure"
      target={id}
      issues={issues}
      header={
        <>
          <Id>{id}</Id>
          {procedure.entry === true && <Badge variant="outline">{t("procedureBooks.definition.entry")}</Badge>}
          <RemoveItemButton update={actions.update} collection="procedures" index={index} name={id} />
        </>
      }
    >
      <ProcedureFields procedure={procedure} index={index} actions={actions} candidates={candidates} />
    </ItemCard>
  );
});

/**
 * 절차 하나의 편집 칸. 카드 틀(`ItemCard`)과 검증 항목 표시는 두르지 않는다. 그래프 탭의 옆 패널처럼 같은 폼을
 * 다른 자리에 둘 때 이 컴포넌트를 그대로 쓴다. 칸마다 `data-field-path` 를 달아 검증 항목에서 옮겨 올 수 있다.
 */
export function ProcedureFields({
  procedure,
  index,
  actions,
  candidates,
}: {
  procedure: Record<string, unknown>;
  /** 절차 목록 안 위치. 고칠 항목을 이 위치로 찾는다. */
  index: number;
  actions: DefinitionEditActions;
  candidates: ProcedureCandidates;
}) {
  const t = useT();
  const procedureIdRule = useProcedureIdRule();
  const { label, editorLabel } = useFieldLabels();
  const set = useItemSetter(actions.update, "procedures");
  const id = asString(procedure.id);
  const others = useMemo(
    () => candidates.procedures.filter((option) => option.value !== id),
    [candidates.procedures, id],
  );
  const needNames = candidatesOf(candidates.needNames, id) ?? NO_OPTIONS;
  const failure = asRecord(procedure.failure);
  const guides = asRecord(procedure.guides);
  const search = isRecord(guides.search) ? guides.search : undefined;
  return (
    <>
      <IdInputField
        label={label("id")}
        path="id"
        value={id}
        validate={procedureIdRule}
        hint={t("procedureBooks.editor.procedureIdHint")}
        onCommit={(next, revert) => actions.renameItem("procedure", "procedures", index, next, revert)}
      />
      <TextField
        label={label("label")}
        path="label"
        value={procedure.label}
        onChange={(v) => set(index, ["label"], v, true)}
      />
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
      <JsonField
        label={label("condition")}
        path="condition"
        value={procedure.condition}
        onChange={(v) => set(index, ["condition"], v)}
      />
      <TextField
        label={label("unavailable")}
        path="unavailable"
        value={procedure.unavailable}
        onChange={(v) => set(index, ["unavailable"], v)}
      />
      <NeedsEditor
        needs={procedure.needs}
        index={index}
        set={set}
        toolCalls={candidates.toolCalls}
        needNames={needNames}
      />
      <SelectField
        label={label("automation")}
        path="automation"
        value={procedure.automation ?? "auto"}
        options={AUTOMATION}
        onChange={(v) => set(index, ["automation"], v)}
      />
      <JsonField
        label={label("escalateTo")}
        path="escalateTo"
        value={procedure.escalateTo}
        onChange={(v) => set(index, ["escalateTo"], v)}
      />
      <ActionEditor
        action={procedure.action}
        index={index}
        set={set}
        toolCalls={candidates.toolCalls}
        needNames={needNames}
      />
      <JsonField
        label={label("outputs")}
        path="outputs"
        value={procedure.outputs}
        onChange={(v) => set(index, ["outputs"], v)}
      />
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
      <JsonField
        label={label("terminal")}
        path="terminal"
        value={procedure.terminal}
        onChange={(v) => set(index, ["terminal"], v)}
      />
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
        options={candidates.guides}
        onChange={(v) => set(index, ["guides", "inject"], v)}
      />
      {search ? (
        <>
          <IdSelectField
            label={editorLabel("searchTool")}
            path="guides.search.toolId"
            value={search.toolId}
            options={candidates.guideTools}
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
            <ToggleButton
              remove
              label={t("procedureBooks.editor.removeSearch")}
              onClick={() => set(index, ["guides", "search"], undefined)}
            />
          </div>
        </>
      ) : (
        <div className="px-1" data-field-path="guides.search" tabIndex={-1}>
          <ToggleButton
            label={t("procedureBooks.editor.addSearch")}
            onClick={() => set(index, ["guides", "search"], {})}
          />
        </div>
      )}
    </>
  );
}
