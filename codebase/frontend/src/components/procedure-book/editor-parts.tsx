"use client";

import { useMemo, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT, type TranslationKey } from "@/lib/i18n";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import {
  isValidProcedureId,
  newItem,
  removeItem,
  setIn,
  updateItem,
  addItem,
  type Collection,
} from "./definition-edit";
import { Empty } from "./definition-views";
import type { DefinitionUpdate } from "./use-definition-editor";

/** 편집 폼 탭들이 함께 쓰는 조각. */

type KeysUnder<P extends string> = TranslationKey extends infer K ? (K extends `${P}.${infer R}` ? R : never) : never;
type DefinitionFieldKey = KeysUnder<"procedureBooks.definition.fields">;
type EditorFieldKey = KeysUnder<"procedureBooks.editor.fields">;

/** 필드 이름 번역. 읽기 전용 보기와 같은 이름은 `definition.fields`, 편집 폼에만 있는 이름은 `editor.fields` 다. */
export function useFieldLabels() {
  const t = useT();
  return {
    label: (key: DefinitionFieldKey) => t(`procedureBooks.definition.fields.${key}`),
    editorLabel: (key: EditorFieldKey) => t(`procedureBooks.editor.fields.${key}`),
  };
}

type Loose = Record<string, unknown>;

/** 컬렉션 항목 하나의 `path` 를 고치는 함수. 필수 문자열 칸은 `keepEmpty` 로 빈 문자열을 남긴다. */
export type ItemSetter = (index: number, path: string[], value: unknown, keepEmpty?: boolean) => void;

/** 컬렉션 항목을 고치는 함수. `update` 가 같으면 같은 함수라 memo 로 감싼 카드에 넘길 수 있다. */
export function useItemSetter(update: DefinitionUpdate, collection: Collection): ItemSetter {
  return useMemo<ItemSetter>(
    () => (index, path, value, keepEmpty) =>
      update((definition) =>
        updateItem(definition, collection, index, (item: Loose) => setIn(item, path, value, { keepEmpty })),
      ),
    [update, collection],
  );
}

/**
 * 컬렉션 목록 한 묶음(개념 체계의 섹션 · 절차 · 도구 · 안내 문서 탭). 「추가」 버튼과 빈 목록 문구를 두고
 * 항목 카드는 `children` 으로 받는다. `title` 이 있으면 제목 · 개수 줄 오른쪽에 버튼을 둔다(개념 체계 섹션).
 */
export function CollectionSection({
  title,
  count,
  add,
  emptyText,
  children,
}: {
  title?: string;
  count: number;
  add: ReactNode;
  emptyText: string;
  children: ReactNode;
}) {
  if (title === undefined) {
    return (
      <div className="space-y-3">
        {add}
        {count === 0 && <Empty>{emptyText}</Empty>}
        {children}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {title} <span className="text-[hsl(var(--muted-foreground))]">{count}</span>
        </h3>
        {add}
      </div>
      {count === 0 ? (
        <p className="text-xs text-[hsl(var(--muted-foreground))]">{emptyText}</p>
      ) : (
        <div className="space-y-2">{children}</div>
      )}
    </div>
  );
}

/** 컬렉션 맨 위의 「추가」 버튼. 만들 수 없는 상태면 그 이유를 보이고 버튼을 끈다. */
export function AddItemButton({
  definition,
  update,
  collection,
  label,
  blockedHint,
}: {
  definition: ProcedureBookDefinition;
  update: DefinitionUpdate;
  collection: Collection;
  label: string;
  blockedHint?: string;
}) {
  const candidate = newItem(definition, collection);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!candidate}
        onClick={() => {
          if (candidate) update((current) => addItem(current, collection, candidate));
        }}
      >
        <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
        {label}
      </Button>
      {!candidate && blockedHint && (
        <span className="text-xs text-[hsl(var(--muted-foreground))]">{blockedHint}</span>
      )}
    </div>
  );
}

export function RemoveItemButton({
  update,
  collection,
  index,
  name,
}: {
  update: DefinitionUpdate;
  collection: Collection;
  index: number;
  name: string;
}) {
  const t = useT();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="text-[hsl(var(--destructive))]"
      aria-label={t("procedureBooks.editor.removeItem", { name })}
      onClick={() => update((definition) => removeItem(definition, collection, index))}
    >
      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
    </Button>
  );
}

/** 작은 「추가」 · 「빼기」 버튼(실행 도구 · 결과 확인 · 안내 문서 검색 같은 선택 묶음). */
export function ToggleButton({
  label,
  onClick,
  disabled,
  remove,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  remove?: boolean;
}) {
  const Icon = remove ? Trash2 : Plus;
  return (
    <Button type="button" variant="outline" size="sm" onClick={onClick} disabled={disabled}>
      <Icon className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
      {label}
    </Button>
  );
}

/** 절차 ID 칸의 그 자리 검사. 32자 ASCII 를 넘어도 초안은 저장되고 승인 검증이 막는다. */
export function useProcedureIdRule() {
  const t = useT();
  return (text: string): string | null =>
    isValidProcedureId(text)
      ? null
      : t("procedureBooks.editor.procedureIdInvalid", { count: [...text].length });
}

export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function asRecord(value: unknown): Loose {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Loose) : {};
}
