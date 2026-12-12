"use client";

import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils/cn";
import { useT } from "@/lib/i18n";
import { collectionItems } from "./definition-edit";
import {
  GUIDE_EMBEDDING_MAX_CHARS,
  edgeTargetId,
  definitionAnchorId,
  guideEmbeddingLength,
  isRecord,
  type IssueIndex,
} from "./definition-model";
import { Empty, Id, ItemCard } from "./definition-views";
import { BindingEditor } from "./binding-editor";
import {
  AddItemButton,
  RemoveItemButton,
  asRecord,
  asString,
  itemSetter,
  useFieldLabels,
} from "./editor-parts";
import {
  CheckboxField,
  FieldRow,
  IdInputField,
  IdMultiField,
  IdSelect,
  IdSelectField,
  JsonField,
  SelectField,
  StringListField,
  TextField,
} from "./form-fields";
import {
  classOptions,
  classPropertyOptions,
  edgeNodeOptions,
  guideOptions,
  readDataToolOptions,
  relationOptions,
} from "./id-candidates";
import type { DefinitionEditor } from "./use-definition-editor";

export { ProceduresEditor } from "./procedure-editor";

/**
 * 개념 체계 · 도구 · 안내 문서 탭의 편집 폼(CLE-SOP-BOOK-UI 「상세」, 형식은 CLE-SOP-BOOK-SCHEMA).
 * 절차 탭은 `procedure-editor.tsx` 다. 도구 계약의 바인딩은 `binding-editor.tsx` 가 맡는다.
 */

const DIRECTIONS = ["out", "both"] as const;
const TOOL_TYPES = ["read", "create", "update", "delete"] as const;
const ACCESS = ["public", "owner", "role"] as const;
const RETURNS = ["data", "guides"] as const;

function Section({ title, count, action, children }: { title: string; count: number; action: ReactNode; children: ReactNode }) {
  const t = useT();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {title} <span className="text-[hsl(var(--muted-foreground))]">{count}</span>
        </h3>
        {action}
      </div>
      {count === 0 ? (
        <p className="text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.definition.empty.section")}</p>
      ) : (
        <div className="space-y-2">{children}</div>
      )}
    </div>
  );
}

export function OntologyEditor({ editor, issues }: { editor: DefinitionEditor; issues: IssueIndex }) {
  const t = useT();
  const definition = editor.definition;
  const { label } = useFieldLabels();
  if (!definition) return null;
  const classes = collectionItems(definition, "classes");
  const instances = collectionItems(definition, "instances");
  const relations = collectionItems(definition, "relations");
  const edges = collectionItems(definition, "edges");
  const setClass = itemSetter(editor, "classes");
  const setInstance = itemSetter(editor, "instances");
  const setRelation = itemSetter(editor, "relations");
  const setEdge = itemSetter(editor, "edges");
  const allClasses = classOptions(definition);
  const nodes = edgeNodeOptions(definition);
  const relationList = relationOptions(definition);
  return (
    <div className="space-y-6">
      <Section
        title={t("procedureBooks.definition.ontology.classes")}
        count={classes.length}
        action={<AddItemButton editor={editor} collection="classes" label={t("procedureBooks.editor.add.class")} />}
      >
        {classes.map((item, index) => {
          const id = asString(item.id);
          const properties = classPropertyOptions(definition, id);
          return (
            <ItemCard
              key={index}
              kind="class"
              target={id}
              issues={issues}
              header={
                <>
                  <Id>{id}</Id>
                  <RemoveItemButton editor={editor} collection="classes" index={index} name={id} />
                </>
              }
            >
              <IdInputField
                label={label("id")}
                path="id"
                value={id}
                onCommit={(next, revert) => editor.renameItem("class", "classes", index, next, revert)}
              />
              <TextField label={label("label")} path="label" value={item.label} onChange={(v) => setClass(index, ["label"], v)} />
              <IdSelectField
                label={label("parent")}
                path="parent"
                value={item.parent}
                options={allClasses.filter((option) => option.value !== id)}
                allowEmpty
                onChange={(v) => setClass(index, ["parent"], v)}
              />
              <CheckboxField label={label("anchorable")} path="anchorable" checked={item.anchorable === true} onChange={(v) => setClass(index, ["anchorable"], v)} />
              <StringListField label={label("properties")} path="properties" values={item.properties} onChange={(v) => setClass(index, ["properties"], v)} />
              <IdSelectField label={label("identifier")} path="identifier" value={item.identifier} options={properties} allowEmpty onChange={(v) => setClass(index, ["identifier"], v)} />
              <IdSelectField label={label("owner")} path="owner" value={item.owner} options={properties} allowEmpty onChange={(v) => setClass(index, ["owner"], v)} />
              <IdSelectField
                label={label("verifyTool")}
                path="verifyTool"
                value={item.verifyTool}
                options={readDataToolOptions(definition)}
                allowEmpty
                onChange={(v) => setClass(index, ["verifyTool"], v)}
              />
            </ItemCard>
          );
        })}
      </Section>

      <Section
        title={t("procedureBooks.definition.ontology.instances")}
        count={instances.length}
        action={
          <AddItemButton
            editor={editor}
            collection="instances"
            label={t("procedureBooks.editor.add.instance")}
            blockedHint={t("procedureBooks.editor.needsClass")}
          />
        }
      >
        {instances.map((item, index) => {
          const id = asString(item.id);
          return (
            <ItemCard
              key={index}
              kind="instance"
              target={id}
              issues={issues}
              header={
                <>
                  <Id>{id}</Id>
                  <RemoveItemButton editor={editor} collection="instances" index={index} name={id} />
                </>
              }
            >
              <IdInputField
                label={label("id")}
                path="id"
                value={id}
                onCommit={(next, revert) => editor.renameItem("instance", "instances", index, next, revert)}
              />
              <IdSelectField label={label("classId")} path="classId" value={item.classId} options={allClasses} onChange={(v) => v && setInstance(index, ["classId"], v)} />
              <TextField label={label("label")} path="label" value={item.label} onChange={(v) => setInstance(index, ["label"], v, true)} />
              <TextField label={label("description")} path="description" value={item.description} onChange={(v) => setInstance(index, ["description"], v)} />
              <IdMultiField label={label("guides")} path="guides" values={item.guides} options={guideOptions(definition)} onChange={(v) => setInstance(index, ["guides"], v)} />
            </ItemCard>
          );
        })}
      </Section>

      <Section
        title={t("procedureBooks.definition.ontology.relations")}
        count={relations.length}
        action={<AddItemButton editor={editor} collection="relations" label={t("procedureBooks.editor.add.relation")} />}
      >
        {relations.map((item, index) => {
          const name = asString(item.name);
          return (
            <ItemCard
              key={index}
              kind="relation"
              target={name}
              issues={issues}
              header={
                <>
                  <Id>{name}</Id>
                  <RemoveItemButton editor={editor} collection="relations" index={index} name={name} />
                </>
              }
            >
              <IdInputField
                label={label("name")}
                path="name"
                value={name}
                onCommit={(next, revert) => editor.renameItem("relation", "relations", index, next, revert)}
              />
              <CheckboxField label={label("traversable")} path="traversable" checked={item.traversable === true} onChange={(v) => setRelation(index, ["traversable"], v)} />
              <SelectField label={label("direction")} path="direction" value={item.direction ?? "out"} options={DIRECTIONS} onChange={(v) => setRelation(index, ["direction"], v)} />
              <TextField label={label("description")} path="description" value={item.description} onChange={(v) => setRelation(index, ["description"], v)} />
            </ItemCard>
          );
        })}
      </Section>

      <Section
        title={t("procedureBooks.definition.ontology.edges")}
        count={edges.length}
        action={
          <AddItemButton
            editor={editor}
            collection="edges"
            label={t("procedureBooks.editor.add.edge")}
            blockedHint={t("procedureBooks.editor.needsRelation")}
          />
        }
      >
        {edges.map((item, index) => {
          const edge = { from: asString(item.from), name: asString(item.name), to: asString(item.to) };
          const unknown =
            [edge.from, edge.to].some((value) => !nodes.some((option) => option.value === value)) ||
            !relationList.some((option) => option.value === edge.name);
          return (
            <ItemCard
              key={index}
              kind="edge"
              target={edgeTargetId(edge)}
              issues={issues}
              header={<RemoveItemButton editor={editor} collection="edges" index={index} name={edgeTargetId(edge)} />}
            >
              <FieldRow label={t("procedureBooks.editor.fields.edge")} path="from" error={unknown ? t("procedureBooks.editor.unknownId") : null}>
                {(controlId) => (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <IdSelect id={controlId} ariaLabel={label("from")} value={edge.from} options={nodes} onChange={(v) => v && setEdge(index, ["from"], v)} className="w-40" />
                    <IdSelect ariaLabel={label("name")} value={edge.name} options={relationList} onChange={(v) => v && setEdge(index, ["name"], v)} className="w-40" />
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    <IdSelect ariaLabel={label("to")} value={edge.to} options={nodes} onChange={(v) => v && setEdge(index, ["to"], v)} className="w-40" />
                  </div>
                )}
              </FieldRow>
            </ItemCard>
          );
        })}
      </Section>
    </div>
  );
}

export function ToolsEditor({ editor, issues }: { editor: DefinitionEditor; issues: IssueIndex }) {
  const t = useT();
  const definition = editor.definition;
  const { label, editorLabel } = useFieldLabels();
  if (!definition) return null;
  const tools = collectionItems(definition, "tools");
  const set = itemSetter(editor, "tools");
  const allClasses = classOptions(definition);
  return (
    <div className="space-y-3">
      <AddItemButton editor={editor} collection="tools" label={t("procedureBooks.editor.add.tool")} />
      {tools.length === 0 && <Empty>{t("procedureBooks.definition.empty.tools")}</Empty>}
      {tools.map((tool, index) => {
        const id = asString(tool.id);
        const owner = isRecord(tool.owner) ? tool.owner : undefined;
        const ownerClass = asString(owner?.class);
        const binding = isRecord(tool.binding) ? tool.binding : undefined;
        return (
          <ItemCard
            key={index}
            kind="tool"
            target={id}
            issues={issues}
            header={
              <>
                <Id>{id}</Id>
                {binding && typeof binding.service === "string" && (
                  <Badge variant="outline" className="font-mono">
                    {binding.service}
                  </Badge>
                )}
                <RemoveItemButton editor={editor} collection="tools" index={index} name={id} />
              </>
            }
          >
            <IdInputField
              label={label("id")}
              path="id"
              value={id}
              onCommit={(next, revert) => editor.renameItem("tool", "tools", index, next, revert)}
            />
            <SelectField label={label("type")} path="type" value={tool.type} options={TOOL_TYPES} onChange={(v) => v && set(index, ["type"], v)} />
            <TextField label={label("description")} path="description" value={tool.description} multiline onChange={(v) => set(index, ["description"], v)} />
            <SelectField label={label("access")} path="access" value={tool.access ?? "public"} options={ACCESS} onChange={(v) => set(index, ["access"], v)} />
            <IdSelectField
              label={editorLabel("ownerClass")}
              path="owner.class"
              value={ownerClass}
              options={allClasses}
              allowEmpty
              onChange={(next) => {
                if (!next) {
                  set(index, ["owner"], undefined);
                  return;
                }
                const properties = classPropertyOptions(definition, next).map((option) => option.value);
                const via = asString(owner?.via);
                set(index, ["owner"], { class: next, via: properties.includes(via) ? via : (properties[0] ?? via) });
              }}
            />
            {owner && (
              <IdSelectField
                label={editorLabel("ownerVia")}
                path="owner.via"
                value={owner.via}
                options={classPropertyOptions(definition, ownerClass)}
                onChange={(v) => v && set(index, ["owner", "via"], v)}
              />
            )}
            <StringListField label={label("requiredRoles")} path="requiredRoles" values={tool.requiredRoles} onChange={(v) => set(index, ["requiredRoles"], v)} />
            <JsonField label={label("input")} path="input" value={tool.input} onChange={(v) => set(index, ["input"], v)} />
            <JsonField label={label("output")} path="output" value={tool.output} onChange={(v) => set(index, ["output"], v)} />
            <JsonField label={label("rows")} path="rows" value={tool.rows} onChange={(v) => set(index, ["rows"], v)} />
            <SelectField label={label("returns")} path="returns" value={tool.returns ?? "data"} options={RETURNS} onChange={(v) => set(index, ["returns"], v)} />
            {(tool.returns ?? "data") !== "guides" && (
              <BindingEditor
                definition={definition}
                tool={tool}
                issues={issues.get(definitionAnchorId("tool", id))}
                onChange={(next) => set(index, ["binding"], next)}
              />
            )}
          </ItemCard>
        );
      })}
    </div>
  );
}

export function GuidesEditor({ editor, issues }: { editor: DefinitionEditor; issues: IssueIndex }) {
  const t = useT();
  const definition = editor.definition;
  const { label } = useFieldLabels();
  if (!definition) return null;
  const guides = collectionItems(definition, "guides");
  const set = itemSetter(editor, "guides");
  return (
    <div className="space-y-3">
      <AddItemButton editor={editor} collection="guides" label={t("procedureBooks.editor.add.guide")} />
      {guides.length === 0 && <Empty>{t("procedureBooks.definition.empty.guides")}</Empty>}
      {guides.map((guide, index) => {
        const id = asString(guide.id);
        const title = asString(guide.title);
        const body = asString(guide.body);
        const length = guideEmbeddingLength(title, body);
        const tooLong = length > GUIDE_EMBEDDING_MAX_CHARS;
        return (
          <ItemCard
            key={index}
            kind="guide"
            target={id}
            issues={issues}
            header={
              <>
                <Id>{id}</Id>
                <RemoveItemButton editor={editor} collection="guides" index={index} name={id} />
              </>
            }
          >
            <IdInputField
              label={label("id")}
              path="id"
              value={id}
              onCommit={(next, revert) => editor.renameItem("guide", "guides", index, next, revert)}
            />
            <TextField label={label("title")} path="title" value={title} onChange={(v) => set(index, ["title"], v, true)} />
            <TextField label={label("body")} path="body" value={body} multiline onChange={(v) => set(index, ["body"], v, true)} />
            <StringListField label={label("acl")} path="acl.roles" values={asRecord(guide.acl).roles} onChange={(v) => set(index, ["acl", "roles"], v)} />
            <p
              className={cn(
                "px-1 pt-1 text-xs",
                tooLong ? "text-[hsl(var(--destructive))]" : "text-[hsl(var(--muted-foreground))]",
              )}
              data-testid={`guide-length-${id}`}
            >
              {t("procedureBooks.definition.guideLength", { count: length, max: GUIDE_EMBEDDING_MAX_CHARS })}
              {tooLong && ` · ${t("procedureBooks.definition.guideTooLong")}`}
            </p>
          </ItemCard>
        );
      })}
    </div>
  );
}
