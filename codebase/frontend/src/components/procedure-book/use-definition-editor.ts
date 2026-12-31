"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { useT } from "@/lib/i18n";
import { useLeaveGuard } from "./use-leave-guard";
import {
  PROCEDURE_BOOK_ERROR_CODES,
  procedureBooksApi,
  type ProcedureBookCheckResult,
  type ProcedureBookDefinition,
  type ProcedureBookDefinitionErrorList,
  type ProcedureBookDetail,
  type ProcedureBookSaveResult,
} from "@/lib/api/procedure-books";
import { readProcedureBookError } from "./procedure-book-errors";
import { useRenameItem, type PendingRename, type RenameChoice, type RenameItem } from "./use-rename-item";

type Definition = ProcedureBookDefinition;

export type { PendingRename } from "./use-rename-item";

/** 정의를 고치는 함수. 받은 정의를 바꾸지 않고 새 정의를 돌려준다. */
export type DefinitionUpdate = (change: (definition: Definition) => Definition) => void;

/**
 * 편집 폼이 쓰는 동작 묶음. 렌더마다 같은 객체다. 항목 카드를 memo 로 감싸고 이 묶음만 넘기면
 * 다른 항목을 고칠 때 그 카드는 다시 그리지 않는다. 같은 폼을 다른 화면(그래프 탭의 옆 패널)에 둘 때도
 * 이 묶음만 넘긴다.
 */
export interface DefinitionEditActions {
  update: DefinitionUpdate;
  renameItem: RenameItem;
  /** 칸의 형식 오류를 알린다. 오류가 있는 칸이 하나라도 있으면 저장하지 않는다. */
  reportFieldError: (fieldId: string, invalid: boolean) => void;
}

/** `useDefinitionEditor` 가 돌려주는 편집 상태와 동작. */
export interface DefinitionEditor extends DefinitionEditActions {
  /** 고치는 중인 정의. 고치기 전에는 저장된 초안이다. 책을 읽기 전에는 `null` 이다. */
  definition: Definition | null;
  dirty: boolean;
  /** 변경을 버릴 때마다 오른다. 편집 폼의 key 로 써서 칸에 남은 입력까지 새로 그린다. */
  generation: number;
  actions: DefinitionEditActions;
  discard: () => void;
  hasFieldErrors: boolean;
  canSave: boolean;
  saveDraft: () => void;
  isSaving: boolean;
  /** 저장하지 않은 변경까지 담은 지금 편집 내용을 검증한다. */
  checkDraft: () => void;
  isChecking: boolean;
  /** 저장 · 검증 요청이 400 으로 돌려준 정의 형식 오류. */
  saveErrors: ProcedureBookDefinitionErrorList | null;
  /** 저장이 409 로 막혔다. */
  conflict: boolean;
  closeConflict: () => void;
  /** 저장하지 않은 변경을 검증한 결과. 편집하면 비운다. */
  localCheck: ProcedureBookCheckResult | null;
  pendingRename: PendingRename | null;
  resolveRename: (choice: RenameChoice) => void;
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
export function useDefinitionEditor({ book, onSaved }: Options): DefinitionEditor {
  const t = useT();
  const [local, setLocal] = useState<LocalEdit | null>(null);
  const [fieldErrors, setFieldErrors] = useState<ReadonlySet<string>>(() => new Set());
  const [saveErrors, setSaveErrors] = useState<ProcedureBookDefinitionErrorList | null>(null);
  const [conflict, setConflict] = useState(false);
  const [localCheck, setLocalCheck] = useState<ProcedureBookCheckResult | null>(null);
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
  // 처음 고칠 때 시작점으로 삼을 초안. 조회가 책을 새로 받아 와도 `update` 가 같은 함수로 남도록 ref 로 읽는다.
  const bookRef = useRef(book);
  useLayoutEffect(() => {
    bookRef.current = book;
  }, [book]);

  const update = useCallback<DefinitionUpdate>((change) => {
    editVersionRef.current += 1;
    setLocal((previous) => {
      const loaded = bookRef.current;
      const current =
        previous ?? (loaded ? { definition: loaded.draft.definition, revision: loaded.draft.revision } : null);
      return current ? { definition: change(current.definition), revision: current.revision } : previous;
    });
    // 고친 정의로는 이전 검증 결과가 맞지 않는다.
    setLocalCheck(null);
  }, []);

  const { pendingRename, renameItem, resolveRename, resetRename } = useRenameItem(definition, update);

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
    resetRename();
    setGeneration((value) => value + 1);
  }, [resetRename]);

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
  const actions = useMemo(() => ({ update, renameItem, reportFieldError }), [update, renameItem, reportFieldError]);
  const closeConflict = useCallback(() => setConflict(false), []);

  return {
    definition,
    dirty,
    generation,
    actions,
    update,
    renameItem,
    reportFieldError,
    discard,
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
    closeConflict,
    localCheck,
    pendingRename,
    resolveRename,
  };
}
