"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { useT } from "@/lib/i18n";
import { useLeaveGuard } from "./use-leave-guard";
import {
  PROCEDURE_BOOK_ERROR_CODES,
  procedureBooksApi,
  type ProcedureBookCheckResult,
  type ProcedureBookDefinition,
  type ProcedureBookDefinitionError,
  type ProcedureBookDetail,
  type ProcedureBookSaveResult,
} from "@/lib/api/procedure-books";
import {
  collectionItems,
  countReferences,
  renameReferences,
  setIn,
  updateItem,
  type Collection,
  type ReferenceKind,
} from "./definition-edit";
import { readProcedureBookError } from "./procedure-book-errors";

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

/** 고치는 중인 정의와 고치기 시작할 때 읽은 초안 revision. 저장할 때 그 revision 을 보낸다. */
interface LocalEdit {
  definition: Definition;
  revision: number;
}

interface Options {
  book: ProcedureBookDetail | undefined;
  /** 저장 응답의 새 초안 · 검증 결과를 화면에 싣는다. */
  onSaved: (result: ProcedureBookSaveResult) => void;
}

/**
 * 절차집 초안 폼 편집 상태(CLE-SOP-BOOK-UI 「상세」).
 *
 * - 편집 상태는 정의 JSON 이다. 고치기 전에는 저장된 초안을 그대로 보인다.
 * - 저장 버튼을 눌러야 저장한다(`PATCH`). 자동 저장은 없다. 고치기 시작할 때 읽은 revision 을 보내므로
 *   그사이 조회가 새 초안을 받아 와도 다른 사람의 저장을 덮지 않고 409 로 알린다.
 * - 409 면 저장 충돌 대화상자를, 400 이면 정의 형식 오류 목록을 보인다.
 * - 「검증」은 저장하지 않은 변경이 있으면 지금 편집 내용을 검증 API 로 보낸다.
 * - 저장하는 동안 더 고친 입력은 저장이 성공해도 남기고, 다음 저장은 방금 저장된 revision 을 기준으로 보낸다.
 * - 검증을 요청한 뒤 편집이 바뀌었거나, 편집 없이 검증한 초안을 조회가 새로 받아 왔으면 늦게 온 검증 응답은 반영하지 않는다.
 * - 저장하지 않은 변경이 있으면 화면을 떠날 때 묻는다.
 */
export function useDefinitionEditor({ book, onSaved }: Options) {
  const t = useT();
  const [local, setLocal] = useState<LocalEdit | null>(null);
  const [fieldErrors, setFieldErrors] = useState<ReadonlySet<string>>(() => new Set());
  const [saveErrors, setSaveErrors] = useState<ProcedureBookDefinitionError[] | null>(null);
  const [conflict, setConflict] = useState(false);
  const [localCheck, setLocalCheck] = useState<ProcedureBookCheckResult | null>(null);
  const [pendingRename, setPendingRename] = useState<PendingRename | null>(null);
  // 변경을 버릴 때마다 올린다. 편집 폼이 이 값을 key 로 써서 칸에 남은 입력까지 새로 그린다.
  const [generation, setGeneration] = useState(0);

  const definition = local?.definition ?? book?.draft.definition ?? null;
  const dirty = local !== null;

  useLeaveGuard(dirty, t("procedureBooks.editor.leaveConfirm"));

  // 저장 · 검증 응답은 요청 뒤에 도착한다. 요청할 때 이 값을 잡아 두고 응답 때 비교해 그 사이 편집이 있었는지 안다.
  // `update` · `discard` 가 동기로 올리므로 렌더나 effect 를 기다리지 않는다(같은 act 안의 요청 → 편집도 잡는다).
  const editVersionRef = useRef(0);
  // 지금 읽어 온 초안. 편집 없이 이 초안을 검증하는 동안 조회가 새 초안을 받아 오면 그 결과는 새 초안의 것이 아니라 폐기한다.
  // 편집 중에 낸 검증은 편집 내용을 검증한 것이라 조회가 초안을 다시 받아 와도 남긴다.
  const loadedDraftRef = useRef<Definition | null>(null);
  useEffect(() => {
    loadedDraftRef.current = book?.draft.definition ?? null;
  }, [book]);

  const update = useCallback(
    (change: (definition: Definition) => Definition) => {
      editVersionRef.current += 1;
      setLocal((previous) => {
        const current = previous ?? (book ? { definition: book.draft.definition, revision: book.draft.revision } : null);
        return current ? { definition: change(current.definition), revision: current.revision } : previous;
      });
      // 고친 정의로는 이전 검증 결과가 맞지 않는다.
      setLocalCheck(null);
    },
    [book],
  );

  const reportFieldError = useCallback((fieldId: string, invalid: boolean) => {
    setFieldErrors((previous) => {
      if (previous.has(fieldId) === invalid) return previous;
      const next = new Set(previous);
      if (invalid) next.add(fieldId);
      else next.delete(fieldId);
      return next;
    });
  }, []);

  /** 저장하지 않은 변경을 버리고 저장된 초안을 다시 보인다. */
  const discard = useCallback(() => {
    editVersionRef.current += 1;
    setLocal(null);
    setSaveErrors(null);
    setConflict(false);
    setLocalCheck(null);
    setPendingRename(null);
    setGeneration((value) => value + 1);
  }, []);

  /**
   * 항목 ID 칸을 반영한다. 그 ID 를 가리키는 필드가 있으면 함께 바꿀지 먼저 묻는다
   * (`pendingRename` → `resolveRename`).
   */
  const renameItem = (
    kind: ReferenceKind,
    collection: Collection,
    index: number,
    to: string,
    revert: () => void,
  ) => {
    if (!definition) return;
    const key = collection === "relations" ? "name" : "id";
    const from = collectionItems(definition, collection)[index]?.[key];
    if (typeof from !== "string" || from === to) return;
    const count = countReferences(definition, kind, from);
    if (count === 0) {
      update((current) => updateItem(current, collection, index, (item) => setIn(item, [key], to)));
      return;
    }
    setPendingRename({ kind, collection, index, from, to, count, revert });
  };

  const resolveRename = (choice: "all" | "only" | "cancel") => {
    const pending = pendingRename;
    setPendingRename(null);
    if (!pending) return;
    if (choice === "cancel") {
      pending.revert();
      return;
    }
    const key = pending.collection === "relations" ? "name" : "id";
    update((current) => {
      const renamed = updateItem(current, pending.collection, pending.index, (item) =>
        setIn(item, [key], pending.to),
      );
      return choice === "all"
        ? renameReferences(renamed, pending.kind, pending.from, pending.to)
        : renamed;
    });
  };

  /** 저장하는 동안 더 고친 입력은 남기고 다음 저장의 기준 revision 만 방금 저장된 값으로 옮긴다. */
  const keepEditsAfterSave = (revision: number) => {
    setLocalCheck(null);
    setLocal((previous) => (previous ? { definition: previous.definition, revision } : previous));
  };

  const save = useMutation({
    mutationFn: ({ definition, expectedRevision }: { definition: Definition; expectedRevision: number; editVersion: number }) =>
      procedureBooksApi.update(book!.id, { definition, expectedRevision }),
    onMutate: () => setSaveErrors(null),
    onSuccess: (result, input) => {
      onSaved(result);
      if (editVersionRef.current === input.editVersion) {
        discard();
      } else {
        keepEditsAfterSave(result.draft.revision);
      }
      toast.success(t("procedureBooks.editor.saved"));
    },
    onError: (error) => {
      const { code, definitionErrors } = readProcedureBookError(error);
      if (code === PROCEDURE_BOOK_ERROR_CODES.revisionConflict) {
        setConflict(true);
      } else if (code === PROCEDURE_BOOK_ERROR_CODES.definitionInvalid && definitionErrors) {
        setSaveErrors(definitionErrors);
      } else {
        toast.error(t("procedureBooks.editor.saveFailed"));
      }
    },
  });

  const check = useMutation({
    // loadedDraft: 편집 없이 읽어 온 초안을 검증할 때만 그 초안, 편집 중이면 null.
    mutationFn: (input: { definition: Definition; editVersion: number; loadedDraft: Definition | null }) =>
      procedureBooksApi.check(book!.id, input.definition),
    onMutate: () => setSaveErrors(null),
    onSuccess: (result, input) => {
      // 검증을 요청한 뒤 편집이 바뀌었거나, 편집 없이 검증한 초안을 조회가 새로 받아 왔으면 낡은 결과라 반영하지 않는다.
      const draftReloaded = input.loadedDraft !== null && loadedDraftRef.current !== input.loadedDraft;
      if (editVersionRef.current === input.editVersion && !draftReloaded) {
        setLocalCheck(result);
      }
    },
    onError: (error) => {
      const { code, definitionErrors } = readProcedureBookError(error);
      if (code === PROCEDURE_BOOK_ERROR_CODES.definitionInvalid && definitionErrors) {
        setSaveErrors(definitionErrors);
      } else {
        toast.error(t("procedureBooks.editor.checkFailed"));
      }
    },
  });

  const hasFieldErrors = fieldErrors.size > 0;

  return {
    definition,
    dirty,
    generation,
    update,
    discard,
    reportFieldError,
    hasFieldErrors,
    canSave: dirty && !hasFieldErrors && !save.isPending,
    saveDraft: () => {
      if (!book || !local || hasFieldErrors) return;
      save.mutate({
        definition: local.definition,
        expectedRevision: local.revision,
        editVersion: editVersionRef.current,
      });
    },
    isSaving: save.isPending,
    /** 저장하지 않은 변경까지 담은 지금 편집 내용을 검증한다. */
    checkDraft: () => {
      if (definition) {
        check.mutate({
          definition,
          editVersion: editVersionRef.current,
          loadedDraft: local ? null : loadedDraftRef.current,
        });
      }
    },
    isChecking: check.isPending,
    saveErrors,
    conflict,
    closeConflict: () => setConflict(false),
    localCheck,
    pendingRename,
    renameItem,
    resolveRename,
  };
}

export type DefinitionEditor = ReturnType<typeof useDefinitionEditor>;
