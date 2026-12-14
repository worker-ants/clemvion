"use client";

import { memo, useMemo, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { collectionItems, type Collection } from "./definition-edit";
import { edgeTargetId, type IssueIndex } from "./definition-model";
import { Id, ItemCard } from "./definition-views";
import {
  AddItemButton,
  CollectionSection,
  RemoveItemButton,
  asString,
  useFieldLabels,
  useItemSetter,
} from "./editor-parts";
import {
  NO_OPTIONS,
  candidatesOf,
  useOntologyCandidates,
  type ClassCandidates,
  type EdgeCandidates,
  type InstanceCandidates,
} from "./editor-candidates";
import {
  CheckboxField,
  FieldRow,
  IdInputField,
  IdMultiField,
  IdSelect,
  IdSelectField,
  SelectField,
  StringListField,
  TextField,
} from "./form-fields";
import type { DefinitionEditActions } from "./use-definition-editor";

/**
 * 개념 체계 탭의 편집 폼(CLE-SOP-BOOK-UI 「상세」, 형식은 CLE-SOP-BOOK-SCHEMA 「개념 체계」). 클래스 · 인스턴스 ·
 * 관계 · 간선 네 섹션이다.
 *
 * 섹션마다 항목 카드는 `React.memo` 이고 그 섹션이 쓰는 후보만 받는다. `ClassFields` · `InstanceFields` ·
 * `RelationFields` · `EdgeFields` 는 카드 틀 없는 칸 묶음이라 그래프 탭의 옆 패널에 그대로 둘 수 있다.
 */

type Loose = Record<string, unknown>;

const DIRECTIONS = ["out", "both"] as const;

export function OntologyEditor({
  definition,
  actions,
  issues,
}: {
  definition: ProcedureBookDefinition;
  actions: DefinitionEditActions;
  issues: IssueIndex;
}) {
  const t = useT();
  const candidates = useOntologyCandidates(definition);
  const classes = collectionItems(definition, "classes");
  const instances = collectionItems(definition, "instances");
  const relations = collectionItems(definition, "relations");
  const edges = collectionItems(definition, "edges");
  const section = (collection: Collection, title: string, addLabel: string, blockedHint?: string) => ({
    title,
    emptyText: t("procedureBooks.definition.empty.section"),
    add: (
      <AddItemButton
        definition={definition}
        update={actions.update}
        collection={collection}
        label={addLabel}
        blockedHint={blockedHint}
      />
    ),
  });
  return (
    <div className="space-y-6">
      <CollectionSection
        count={classes.length}
        {...section("classes", t("procedureBooks.definition.ontology.classes"), t("procedureBooks.editor.add.class"))}
      >
        {classes.map((item, index) => (
          <ClassCard
            key={index}
            item={item}
            index={index}
            issues={issues}
            actions={actions}
            candidates={candidates.classes}
          />
        ))}
      </CollectionSection>

      <CollectionSection
        count={instances.length}
        {...section(
          "instances",
          t("procedureBooks.definition.ontology.instances"),
          t("procedureBooks.editor.add.instance"),
          t("procedureBooks.editor.needsClass"),
        )}
      >
        {instances.map((item, index) => (
          <InstanceCard
            key={index}
            item={item}
            index={index}
            issues={issues}
            actions={actions}
            candidates={candidates.instances}
          />
        ))}
      </CollectionSection>

      <CollectionSection
        count={relations.length}
        {...section(
          "relations",
          t("procedureBooks.definition.ontology.relations"),
          t("procedureBooks.editor.add.relation"),
        )}
      >
        {relations.map((item, index) => (
          <RelationCard key={index} item={item} index={index} issues={issues} actions={actions} />
        ))}
      </CollectionSection>

      <CollectionSection
        count={edges.length}
        {...section(
          "edges",
          t("procedureBooks.definition.ontology.edges"),
          t("procedureBooks.editor.add.edge"),
          t("procedureBooks.editor.needsRelation"),
        )}
      >
        {edges.map((item, index) => (
          <EdgeCard
            key={index}
            item={item}
            index={index}
            issues={issues}
            actions={actions}
            candidates={candidates.edges}
          />
        ))}
      </CollectionSection>
    </div>
  );
}

/** 섹션 카드의 머리. ID(간선은 없음)와 지우기 버튼이다. */
function CardHeader({
  id,
  collection,
  index,
  name,
  actions,
}: {
  id?: string;
  collection: Collection;
  index: number;
  name: string;
  actions: DefinitionEditActions;
}): ReactNode {
  return (
    <>
      {id !== undefined && <Id>{id}</Id>}
      <RemoveItemButton update={actions.update} collection={collection} index={index} name={name} />
    </>
  );
}

/** 칸 묶음이 받는 것. 항목과 그 위치(고칠 항목을 이 위치로 찾는다), 편집 동작이다. */
interface FieldsProps {
  item: Loose;
  index: number;
  actions: DefinitionEditActions;
}

interface CardProps extends FieldsProps {
  issues: IssueIndex;
}

type WithCandidates<P, C> = P & { candidates: C };

// ── 클래스 ──

const ClassCard = memo(function ClassCard({ item, index, issues, actions, candidates }: WithCandidates<CardProps, ClassCandidates>) {
  const id = asString(item.id);
  return (
    <ItemCard
      kind="class"
      target={id}
      issues={issues}
      header={<CardHeader id={id} collection="classes" index={index} name={id} actions={actions} />}
    >
      <ClassFields item={item} index={index} actions={actions} candidates={candidates} />
    </ItemCard>
  );
});

/** 클래스 하나의 편집 칸. 카드 틀은 두르지 않는다. */
export function ClassFields({ item, index, actions, candidates }: WithCandidates<FieldsProps, ClassCandidates>) {
  const { label } = useFieldLabels();
  const set = useItemSetter(actions.update, "classes");
  const id = asString(item.id);
  const parents = useMemo(
    () => candidates.classes.filter((option) => option.value !== id),
    [candidates.classes, id],
  );
  const properties = candidatesOf(candidates.classProperties, id) ?? NO_OPTIONS;
  return (
    <>
      <IdInputField
        label={label("id")}
        path="id"
        value={id}
        onCommit={(next, revert) => actions.renameItem("class", "classes", index, next, revert)}
      />
      <TextField label={label("label")} path="label" value={item.label} onChange={(v) => set(index, ["label"], v)} />
      <IdSelectField
        label={label("parent")}
        path="parent"
        value={item.parent}
        options={parents}
        allowEmpty
        onChange={(v) => set(index, ["parent"], v)}
      />
      <CheckboxField
        label={label("anchorable")}
        path="anchorable"
        checked={item.anchorable === true}
        onChange={(v) => set(index, ["anchorable"], v)}
      />
      <StringListField
        label={label("properties")}
        path="properties"
        values={item.properties}
        onChange={(v) => set(index, ["properties"], v)}
      />
      <IdSelectField
        label={label("identifier")}
        path="identifier"
        value={item.identifier}
        options={properties}
        allowEmpty
        onChange={(v) => set(index, ["identifier"], v)}
      />
      <IdSelectField
        label={label("owner")}
        path="owner"
        value={item.owner}
        options={properties}
        allowEmpty
        onChange={(v) => set(index, ["owner"], v)}
      />
      <IdSelectField
        label={label("verifyTool")}
        path="verifyTool"
        value={item.verifyTool}
        options={candidates.readDataTools}
        allowEmpty
        onChange={(v) => set(index, ["verifyTool"], v)}
      />
    </>
  );
}

// ── 인스턴스 ──

const InstanceCard = memo(function InstanceCard({
  item,
  index,
  issues,
  actions,
  candidates,
}: WithCandidates<CardProps, InstanceCandidates>) {
  const id = asString(item.id);
  return (
    <ItemCard
      kind="instance"
      target={id}
      issues={issues}
      header={<CardHeader id={id} collection="instances" index={index} name={id} actions={actions} />}
    >
      <InstanceFields item={item} index={index} actions={actions} candidates={candidates} />
    </ItemCard>
  );
});

/** 인스턴스 하나의 편집 칸. 카드 틀은 두르지 않는다. */
export function InstanceFields({ item, index, actions, candidates }: WithCandidates<FieldsProps, InstanceCandidates>) {
  const { label } = useFieldLabels();
  const set = useItemSetter(actions.update, "instances");
  const id = asString(item.id);
  return (
    <>
      <IdInputField
        label={label("id")}
        path="id"
        value={id}
        onCommit={(next, revert) => actions.renameItem("instance", "instances", index, next, revert)}
      />
      <IdSelectField
        label={label("classId")}
        path="classId"
        value={item.classId}
        options={candidates.classes}
        onChange={(v) => v && set(index, ["classId"], v)}
      />
      <TextField
        label={label("label")}
        path="label"
        value={item.label}
        onChange={(v) => set(index, ["label"], v, true)}
      />
      <TextField
        label={label("description")}
        path="description"
        value={item.description}
        onChange={(v) => set(index, ["description"], v)}
      />
      <IdMultiField
        label={label("guides")}
        path="guides"
        values={item.guides}
        options={candidates.guides}
        onChange={(v) => set(index, ["guides"], v)}
      />
    </>
  );
}

// ── 관계 ──

const RelationCard = memo(function RelationCard({ item, index, issues, actions }: CardProps) {
  const name = asString(item.name);
  return (
    <ItemCard
      kind="relation"
      target={name}
      issues={issues}
      header={<CardHeader id={name} collection="relations" index={index} name={name} actions={actions} />}
    >
      <RelationFields item={item} index={index} actions={actions} />
    </ItemCard>
  );
});

/** 관계 하나의 편집 칸. 카드 틀은 두르지 않는다. */
export function RelationFields({ item, index, actions }: FieldsProps) {
  const { label } = useFieldLabels();
  const set = useItemSetter(actions.update, "relations");
  const name = asString(item.name);
  return (
    <>
      <IdInputField
        label={label("name")}
        path="name"
        value={name}
        onCommit={(next, revert) => actions.renameItem("relation", "relations", index, next, revert)}
      />
      <CheckboxField
        label={label("traversable")}
        path="traversable"
        checked={item.traversable === true}
        onChange={(v) => set(index, ["traversable"], v)}
      />
      <SelectField
        label={label("direction")}
        path="direction"
        value={item.direction ?? "out"}
        options={DIRECTIONS}
        onChange={(v) => set(index, ["direction"], v)}
      />
      <TextField
        label={label("description")}
        path="description"
        value={item.description}
        onChange={(v) => set(index, ["description"], v)}
      />
    </>
  );
}

// ── 간선 ──

const EdgeCard = memo(function EdgeCard({ item, index, issues, actions, candidates }: WithCandidates<CardProps, EdgeCandidates>) {
  const target = edgeTargetId({ from: asString(item.from), name: asString(item.name), to: asString(item.to) });
  return (
    <ItemCard
      kind="edge"
      target={target}
      issues={issues}
      header={<CardHeader collection="edges" index={index} name={target} actions={actions} />}
    >
      <EdgeFields item={item} index={index} actions={actions} candidates={candidates} />
    </ItemCard>
  );
});

/** 간선 하나의 편집 칸(`from` · `name` · `to`). 후보에 없는 값이면 에러 표시를 붙인다. 카드 틀은 두르지 않는다. */
export function EdgeFields({ item, index, actions, candidates }: WithCandidates<FieldsProps, EdgeCandidates>) {
  const t = useT();
  const { label } = useFieldLabels();
  const set = useItemSetter(actions.update, "edges");
  const { edgeNodes: nodes, relations } = candidates;
  const edge = { from: asString(item.from), name: asString(item.name), to: asString(item.to) };
  const unknown =
    [edge.from, edge.to].some((value) => !nodes.some((option) => option.value === value)) ||
    !relations.some((option) => option.value === edge.name);
  return (
    <FieldRow
      label={t("procedureBooks.editor.fields.edge")}
      path="from"
      error={unknown ? t("procedureBooks.editor.unknownId") : null}
    >
      {(controlId) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <IdSelect
            id={controlId}
            ariaLabel={label("from")}
            value={edge.from}
            options={nodes}
            onChange={(v) => v && set(index, ["from"], v)}
            className="w-40"
          />
          <IdSelect
            ariaLabel={label("name")}
            value={edge.name}
            options={relations}
            onChange={(v) => v && set(index, ["name"], v)}
            className="w-40"
          />
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          <IdSelect
            ariaLabel={label("to")}
            value={edge.to}
            options={nodes}
            onChange={(v) => v && set(index, ["to"], v)}
            className="w-40"
          />
        </div>
      )}
    </FieldRow>
  );
}
