"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import {
  collectionItems,
  countReferences,
  renameReferences,
  setIn,
  updateItem,
  type Collection,
  type ReferenceKind,
} from "./definition-edit";

type Definition = ProcedureBookDefinition;

/** ID 를 바꿀 때 가리키는 필드도 함께 바꿀지 묻는 중인 요청. */
export interface PendingRename {
  kind: ReferenceKind;
  collection: Collection;
  index: number;
  from: string;
  to: string;
  count: number;
  revert: () => void;
}

export type RenameChoice = "all" | "only" | "cancel";

/** 항목 ID 칸을 반영한다. 그 ID 를 가리키는 필드가 있으면 함께 바꿀지 먼저 묻는다. */
export type RenameItem = (
  kind: ReferenceKind,
  collection: Collection,
  index: number,
  to: string,
  revert: () => void,
) => void;

const idKeyOf = (collection: Collection) => (collection === "relations" ? "name" : "id");

/**
 * ID 바꾸기 확인 상태(CLE-SOP-BOOK-UI 「ID 필드 드롭다운」). `renameItem` 이 묻는 요청을 `pendingRename` 에 두고
 * `resolveRename` 이 답을 반영한다.
 *
 * `renameItem` 은 렌더마다 같은 함수다. 항목 카드가 memo 로 감싸여도 마지막으로 그린 정의를 보도록
 * 정의는 ref 로 읽는다.
 */
export function useRenameItem(
  definition: Definition | null,
  update: (change: (definition: Definition) => Definition) => void,
) {
  const [pendingRename, setPendingRename] = useState<PendingRename | null>(null);
  const definitionRef = useRef(definition);
  useLayoutEffect(() => {
    definitionRef.current = definition;
  }, [definition]);

  const renameItem = useCallback<RenameItem>(
    (kind, collection, index, to, revert) => {
      const current = definitionRef.current;
      if (!current) return;
      const key = idKeyOf(collection);
      const from = collectionItems(current, collection)[index]?.[key];
      if (typeof from !== "string" || from === to) return;
      const count = countReferences(current, kind, from);
      if (count === 0) {
        update((latest) => updateItem(latest, collection, index, (item) => setIn(item, [key], to)));
        return;
      }
      setPendingRename({ kind, collection, index, from, to, count, revert });
    },
    [update],
  );

  const resolveRename = useCallback(
    (choice: RenameChoice) => {
      const pending = pendingRename;
      setPendingRename(null);
      if (!pending) return;
      if (choice === "cancel") {
        pending.revert();
        return;
      }
      const key = idKeyOf(pending.collection);
      update((latest) => {
        const renamed = updateItem(latest, pending.collection, pending.index, (item) =>
          setIn(item, [key], pending.to),
        );
        return choice === "all" ? renameReferences(renamed, pending.kind, pending.from, pending.to) : renamed;
      });
    },
    [pendingRename, update],
  );

  const resetRename = useCallback(() => setPendingRename(null), []);

  return { pendingRename, renameItem, resolveRename, resetRename };
}
