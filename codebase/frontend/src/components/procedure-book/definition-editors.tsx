"use client";

import { memo } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils/cn";
import { useT } from "@/lib/i18n";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { collectionItems } from "./definition-edit";
import {
  GUIDE_EMBEDDING_MAX_CHARS,
  definitionAnchorId,
  guideEmbeddingLength,
  isRecord,
  type IssueIndex,
} from "./definition-model";
import { Id, ItemCard } from "./definition-views";
import { BindingEditor } from "./binding-editor";
import {
  AddItemButton,
  CollectionSection,
  RemoveItemButton,
  asRecord,
  asString,
  useFieldLabels,
  useItemSetter,
} from "./editor-parts";
import { NO_OPTIONS, candidatesOf, useToolCandidates, type ToolCandidates } from "./editor-candidates";
import { IdInputField, IdSelectField, JsonField, SelectField, StringListField, TextField } from "./form-fields";
import type { DefinitionEditActions } from "./use-definition-editor";

export { OntologyEditor } from "./ontology-editor";
export { ProceduresEditor } from "./procedure-editor";

/**
 * 도구 · 안내 문서 탭의 편집 폼(CLE-SOP-BOOK-UI 「상세」, 형식은 CLE-SOP-BOOK-SCHEMA). 절차 탭은
 * `procedure-editor.tsx`, 개념 체계 탭은 `ontology-editor.tsx` 다. 도구 계약의 바인딩은 `binding-editor.tsx` 가 맡는다.
 *
 * 항목 카드는 `React.memo` 다. `ToolFields` · `GuideFields` 는 카드 틀 없는 칸 묶음이라 다른 화면에 그대로 둘 수 있다.
 */

type Loose = Record<string, unknown>;

const TOOL_TYPES = ["read", "create", "update", "delete"] as const;
const ACCESS = ["public", "owner", "role"] as const;
const RETURNS = ["data", "guides"] as const;
const SOURCES = ["knowledge_base"] as const;

interface TabProps {
  definition: ProcedureBookDefinition;
  actions: DefinitionEditActions;
  issues: IssueIndex;
}

// ── 도구 ──

export function ToolsEditor({ definition, actions, issues }: TabProps) {
  const t = useT();
  const tools = collectionItems(definition, "tools");
  const candidates = useToolCandidates(definition);
  return (
    <CollectionSection
      count={tools.length}
      emptyText={t("procedureBooks.definition.empty.tools")}
      add={
        <AddItemButton
          definition={definition}
          update={actions.update}
          collection="tools"
          label={t("procedureBooks.editor.add.tool")}
        />
      }
    >
      {tools.map((tool, index) => (
        <ToolCard key={index} tool={tool} index={index} issues={issues} actions={actions} candidates={candidates} />
      ))}
    </CollectionSection>
  );
}

const ToolCard = memo(function ToolCard({
  tool,
  index,
  issues,
  actions,
  candidates,
}: {
  tool: Loose;
  index: number;
  issues: IssueIndex;
  actions: DefinitionEditActions;
  candidates: ToolCandidates;
}) {
  const id = asString(tool.id);
  const binding = isRecord(tool.binding) ? tool.binding : undefined;
  return (
    <ItemCard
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
          <RemoveItemButton update={actions.update} collection="tools" index={index} name={id} />
        </>
      }
    >
      <ToolFields tool={tool} index={index} issues={issues} actions={actions} candidates={candidates} />
    </ItemCard>
  );
});

/**
 * 도구 계약 하나의 편집 칸과 바인딩 편집기. 카드 틀은 두르지 않는다. 바인딩 편집기는 이 계약의 승인 검증
 * 항목을 해당 칸 아래에 보이므로 `issues` 를 받는다.
 */
export function ToolFields({
  tool,
  index,
  issues,
  actions,
  candidates,
}: {
  tool: Loose;
  index: number;
  issues: IssueIndex;
  actions: DefinitionEditActions;
  candidates: ToolCandidates;
}) {
  const t = useT();
  const { label, editorLabel } = useFieldLabels();
  const set = useItemSetter(actions.update, "tools");
  const id = asString(tool.id);
  const searchesGuides = tool.returns === "guides";
  const owner = isRecord(tool.owner) ? tool.owner : undefined;
  const ownerClass = asString(owner?.class);
  const propertiesOf = (classId: string) => candidatesOf(candidates.classProperties, classId) ?? NO_OPTIONS;
  return (
    <>
      <IdInputField
        label={label("id")}
        path="id"
        value={id}
        onCommit={(next, revert) => actions.renameItem("tool", "tools", index, next, revert)}
      />
      <SelectField
        label={label("type")}
        path="type"
        value={tool.type}
        options={TOOL_TYPES}
        onChange={(v) => v && set(index, ["type"], v)}
      />
      <TextField
        label={label("description")}
        path="description"
        value={tool.description}
        multiline
        onChange={(v) => set(index, ["description"], v)}
      />
      <SelectField
        label={label("access")}
        path="access"
        value={tool.access ?? "public"}
        options={ACCESS}
        onChange={(v) => set(index, ["access"], v)}
      />
      <IdSelectField
        label={editorLabel("ownerClass")}
        path="owner.class"
        value={ownerClass}
        options={candidates.classes}
        allowEmpty
        onChange={(next) => {
          if (!next) {
            set(index, ["owner"], undefined);
            return;
          }
          const properties = propertiesOf(next).map((option) => option.value);
          const via = asString(owner?.via);
          set(index, ["owner"], { class: next, via: properties.includes(via) ? via : (properties[0] ?? via) });
        }}
      />
      {owner && (
        <IdSelectField
          label={editorLabel("ownerVia")}
          path="owner.via"
          value={owner.via}
          options={propertiesOf(ownerClass)}
          onChange={(v) => v && set(index, ["owner", "via"], v)}
        />
      )}
      <StringListField
        label={label("requiredRoles")}
        path="requiredRoles"
        values={tool.requiredRoles}
        onChange={(v) => set(index, ["requiredRoles"], v)}
      />
      <JsonField label={label("input")} path="input" value={tool.input} onChange={(v) => set(index, ["input"], v)} />
      <JsonField label={label("output")} path="output" value={tool.output} onChange={(v) => set(index, ["output"], v)} />
      <JsonField label={label("rows")} path="rows" value={tool.rows} onChange={(v) => set(index, ["rows"], v)} />
      <SelectField
        label={label("returns")}
        path="returns"
        value={tool.returns ?? "data"}
        options={RETURNS}
        onChange={(v) => {
          set(index, ["returns"], v);
          // 찾을 곳은 안내 문서 검색 계약에만 쓴다. 남겨 두면 승인 검증에서 오류가 난다.
          if (v !== "guides") set(index, ["source"], undefined);
        }}
      />
      {searchesGuides ? (
        <SelectField
          label={label("source")}
          path="source"
          value={tool.source}
          options={SOURCES}
          optionLabel={() => t("procedureBooks.definition.sources.knowledgeBase")}
          emptyLabel={t("procedureBooks.definition.sources.book")}
          hint={
            tool.source === "knowledge_base" ? t("procedureBooks.editor.knowledgeBaseSourceHint") : undefined
          }
          onChange={(v) => set(index, ["source"], v)}
        />
      ) : (
        <BindingEditor
          tools={candidates.tools}
          tool={tool}
          issues={issues.get(definitionAnchorId("tool", id))}
          onChange={(next) => set(index, ["binding"], next)}
        />
      )}
    </>
  );
}

// ── 안내 문서 ──

export function GuidesEditor({ definition, actions, issues }: TabProps) {
  const t = useT();
  const guides = collectionItems(definition, "guides");
  return (
    <CollectionSection
      count={guides.length}
      emptyText={t("procedureBooks.definition.empty.guides")}
      add={
        <AddItemButton
          definition={definition}
          update={actions.update}
          collection="guides"
          label={t("procedureBooks.editor.add.guide")}
        />
      }
    >
      {guides.map((guide, index) => (
        <GuideCard key={index} guide={guide} index={index} issues={issues} actions={actions} />
      ))}
    </CollectionSection>
  );
}

const GuideCard = memo(function GuideCard({
  guide,
  index,
  issues,
  actions,
}: {
  guide: Loose;
  index: number;
  issues: IssueIndex;
  actions: DefinitionEditActions;
}) {
  const id = asString(guide.id);
  return (
    <ItemCard
      kind="guide"
      target={id}
      issues={issues}
      header={
        <>
          <Id>{id}</Id>
          <RemoveItemButton update={actions.update} collection="guides" index={index} name={id} />
        </>
      }
    >
      <GuideFields guide={guide} index={index} actions={actions} />
    </ItemCard>
  );
});

/** 안내 문서 하나의 편집 칸과 임베딩할 글 길이. 카드 틀은 두르지 않는다. */
export function GuideFields({
  guide,
  index,
  actions,
}: {
  guide: Loose;
  index: number;
  actions: DefinitionEditActions;
}) {
  const t = useT();
  const { label } = useFieldLabels();
  const set = useItemSetter(actions.update, "guides");
  const id = asString(guide.id);
  const title = asString(guide.title);
  const body = asString(guide.body);
  const length = guideEmbeddingLength(title, body);
  const tooLong = length > GUIDE_EMBEDDING_MAX_CHARS;
  return (
    <>
      <IdInputField
        label={label("id")}
        path="id"
        value={id}
        onCommit={(next, revert) => actions.renameItem("guide", "guides", index, next, revert)}
      />
      <TextField label={label("title")} path="title" value={title} onChange={(v) => set(index, ["title"], v, true)} />
      <TextField
        label={label("body")}
        path="body"
        value={body}
        multiline
        onChange={(v) => set(index, ["body"], v, true)}
      />
      <StringListField
        label={label("acl")}
        path="acl.roles"
        values={asRecord(guide.acl).roles}
        onChange={(v) => set(index, ["acl", "roles"], v)}
      />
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
    </>
  );
}
