import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { apiError, createWrapper, makeBook } from "./procedure-book-fixtures";

vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "team-1" }),
  useRouter: () => ({ push: vi.fn() }),
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", async () =>
  (await import("./procedure-book-fixtures")).mockSonnerModule({ success: () => toastSuccess, error: () => toastError }),
);

const updateMock = vi.fn();
const checkMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("./procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(
    await importActual<typeof import("@/lib/api/procedure-books")>(),
    { update: () => updateMock, check: () => checkMock },
  );
});

import { useDefinitionEditor } from "../use-definition-editor";
import { collectionItems, updateItem } from "../definition-edit";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";

const book = makeBook();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function relabel(label: string) {
  return (definition: ProcedureBookDefinition): ProcedureBookDefinition =>
    updateItem(definition, "procedures", 0, (procedure) => ({ ...procedure, label }));
}

function setup() {
  const onSaved = vi.fn();
  const hook = renderHook(() => useDefinitionEditor({ book, onSaved }), { wrapper: createWrapper() });
  return { ...hook, onSaved };
}

/** 조회가 같은 초안을 다시 받아 온 것처럼 정의 참조만 새로 만든 책. */
const refetched = () => ({ ...book, draft: { ...book.draft, definition: { ...book.draft.definition } } });

function setupWithBookProp() {
  return renderHook((props: { book: typeof book }) => useDefinitionEditor({ book: props.book, onSaved: vi.fn() }), {
    initialProps: { book },
    wrapper: createWrapper(),
  });
}

const label = (definition: ProcedureBookDefinition | null) =>
  definition ? collectionItems(definition, "procedures")[0]?.label : undefined;

describe("useDefinitionEditor", () => {
  beforeEach(() => {
    updateMock.mockReset();
    checkMock.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(cleanup);

  it("고친 뒤 저장하면 고치기 시작할 때 읽은 revision 을 보내고 성공하면 편집을 비워요", async () => {
    const { result, onSaved } = setup();
    act(() => result.current.update(relabel("첫째")));
    expect(result.current.dirty).toBe(true);

    updateMock.mockResolvedValue({ ...book, draft: { ...book.draft, revision: 8 }, check: {} });
    act(() => result.current.saveDraft());
    await waitFor(() => expect(result.current.dirty).toBe(false));

    expect(updateMock).toHaveBeenCalledWith(book.id, {
      definition: expect.objectContaining({ procedures: expect.any(Array) }),
      expectedRevision: book.draft.revision,
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("저장하는 동안 더 고친 입력은 저장이 성공해도 남기고 새 revision 으로 이어 저장해요", async () => {
    const { result, onSaved } = setup();
    act(() => result.current.update(relabel("첫째")));
    const pending = deferred<unknown>();
    updateMock.mockReturnValueOnce(pending.promise);
    act(() => result.current.saveDraft());

    act(() => result.current.update(relabel("둘째")));
    pending.resolve({ ...book, draft: { ...book.draft, revision: 8 }, check: {} });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());

    expect(result.current.dirty).toBe(true);
    expect(label(result.current.definition)).toBe("둘째");
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(result.current.saveErrors).toBeNull();
    expect(result.current.localCheck).toBeNull();

    updateMock.mockResolvedValueOnce({ ...book, draft: { ...book.draft, revision: 9 }, check: {} });
    act(() => result.current.saveDraft());
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(2));
    expect(updateMock.mock.calls[1][1].expectedRevision).toBe(8);
  });

  it("늦게 온 검증 응답은 그 사이 편집이 바뀌었으면 반영하지 않아요", async () => {
    const { result } = setup();
    act(() => result.current.update(relabel("첫째")));
    const pending = deferred<unknown>();
    checkMock.mockReturnValueOnce(pending.promise);
    act(() => result.current.checkDraft());

    act(() => result.current.update(relabel("둘째")));
    await waitFor(() => expect(result.current.isChecking).toBe(true));
    pending.resolve({ ok: true, issues: [] });
    await waitFor(() => expect(result.current.isChecking).toBe(false));

    expect(result.current.localCheck).toBeNull();
  });

  it("같은 act 안에서 검증을 요청하고 바로 고쳐도 낡은 검증 응답은 반영하지 않아요", async () => {
    const { result } = setup();
    act(() => result.current.update(relabel("첫째")));
    const pending = deferred<unknown>();
    checkMock.mockReturnValueOnce(pending.promise);
    act(() => {
      result.current.checkDraft();
      result.current.update(relabel("둘째"));
    });
    await waitFor(() => expect(result.current.isChecking).toBe(true));
    pending.resolve({ ok: true, issues: [] });
    await waitFor(() => expect(result.current.isChecking).toBe(false));

    expect(result.current.localCheck).toBeNull();
  });

  it("편집 중에 낸 검증 결과는 조회가 초안을 다시 받아 와도 남겨요", async () => {
    const { result, rerender } = setupWithBookProp();
    act(() => result.current.update(relabel("첫째")));
    const pending = deferred<unknown>();
    checkMock.mockReturnValueOnce(pending.promise);
    act(() => result.current.checkDraft());
    await waitFor(() => expect(result.current.isChecking).toBe(true));

    rerender({ book: refetched() });
    const checked = { ok: true, issues: [] };
    pending.resolve(checked);
    await waitFor(() => expect(result.current.isChecking).toBe(false));

    expect(result.current.localCheck).toEqual(checked);
    expect(label(result.current.definition)).toBe("첫째");
  });

  it("편집 없이 낸 검증 결과는 조회가 초안을 다시 받아 오지 않았으면 실어요", async () => {
    const { result } = setupWithBookProp();
    const pending = deferred<unknown>();
    checkMock.mockReturnValueOnce(pending.promise);
    act(() => result.current.checkDraft());
    await waitFor(() => expect(result.current.isChecking).toBe(true));

    const checked = { ok: true, issues: [] };
    pending.resolve(checked);
    await waitFor(() => expect(result.current.isChecking).toBe(false));

    expect(result.current.dirty).toBe(false);
    expect(result.current.localCheck).toEqual(checked);
  });

  it("편집 없이 낸 검증 결과는 그 사이 조회가 초안을 다시 받아 오면 반영하지 않아요", async () => {
    const { result, rerender } = setupWithBookProp();
    const pending = deferred<unknown>();
    checkMock.mockReturnValueOnce(pending.promise);
    act(() => result.current.checkDraft());
    await waitFor(() => expect(result.current.isChecking).toBe(true));

    rerender({ book: refetched() });
    pending.resolve({ ok: true, issues: [] });
    await waitFor(() => expect(result.current.isChecking).toBe(false));

    expect(result.current.localCheck).toBeNull();
  });

  it("저장하는 동안 검증 결과가 와도 저장 성공이 편집을 지울 때 함께 비워요", async () => {
    const { result } = setup();
    act(() => result.current.update(relabel("첫째")));
    const saving = deferred<unknown>();
    const checking = deferred<unknown>();
    updateMock.mockReturnValueOnce(saving.promise);
    checkMock.mockReturnValueOnce(checking.promise);
    act(() => {
      result.current.saveDraft();
      result.current.checkDraft();
    });
    await waitFor(() => expect(result.current.isChecking).toBe(true));
    checking.resolve({ ok: true, issues: [] });
    await waitFor(() => expect(result.current.localCheck).not.toBeNull());

    saving.resolve({ ...book, draft: { ...book.draft, revision: 8 }, check: {} });
    await waitFor(() => expect(result.current.dirty).toBe(false));
    expect(result.current.localCheck).toBeNull();
  });

  it("편집이 그대로면 검증 결과를 싣고 고치면 비워요", async () => {
    const { result } = setup();
    act(() => result.current.update(relabel("첫째")));
    const checked = { ok: true, issues: [] };
    checkMock.mockResolvedValueOnce(checked);
    act(() => result.current.checkDraft());
    await waitFor(() => expect(result.current.localCheck).toEqual(checked));

    act(() => result.current.update(relabel("둘째")));
    expect(result.current.localCheck).toBeNull();
  });

  it("변경을 버리면 검증 결과도 비워요", async () => {
    const { result } = setup();
    act(() => result.current.update(relabel("첫째")));
    checkMock.mockResolvedValueOnce({ ok: true, issues: [] });
    act(() => result.current.checkDraft());
    await waitFor(() => expect(result.current.localCheck).not.toBeNull());

    act(() => result.current.discard());
    expect(result.current.localCheck).toBeNull();
    expect(result.current.dirty).toBe(false);
  });

  it("편집해도 폼이 쓰는 동작 묶음은 같은 객체로 남아요", () => {
    const { result } = setup();
    const before = result.current.actions;
    expect(before?.update).toBeTypeOf("function");
    act(() => result.current.update(relabel("첫째")));
    act(() => result.current.update(relabel("둘째")));
    expect(result.current.actions).toBe(before);
  });

  it("조회가 책을 새로 받아 와도 동작 묶음은 같고, 처음 고칠 때는 새로 받은 초안에서 시작해요", async () => {
    const { result, rerender } = setupWithBookProp();
    const before = result.current.actions;
    const reloaded = { ...book, draft: { ...book.draft, revision: 9 } };
    rerender({ book: reloaded });
    expect(result.current.actions).toBe(before);

    updateMock.mockResolvedValue({ ...reloaded, check: {} });
    act(() => result.current.actions.update(relabel("첫째")));
    act(() => result.current.saveDraft());
    await waitFor(() =>
      expect(updateMock).toHaveBeenCalledWith(book.id, expect.objectContaining({ expectedRevision: 9 })),
    );
  });

  it("ID 를 바꿀 때 방금 고친 정의에서 가리키는 필드를 세고, 모두 바꾸면 함께 바꿔요", () => {
    const { result } = setup();
    // 먼저 refund.next 에 base 를 넣는다. 이름을 바꿀 때 이 편집까지 보고 refund.extends 와 함께 둘을 센다.
    act(() =>
      result.current.actions.update((definition) =>
        updateItem(definition, "procedures", 1, (item) => ({ ...item, next: ["base"] })),
      ),
    );
    const revert = vi.fn();
    act(() => result.current.actions.renameItem("procedure", "procedures", 0, "root", revert));
    expect(result.current.pendingRename).toMatchObject({ from: "base", to: "root", count: 2 });

    act(() => result.current.resolveRename("all"));
    const procedures = collectionItems(result.current.definition!, "procedures");
    expect(procedures[0].id).toBe("root");
    expect(procedures[1]).toMatchObject({ extends: "root", next: ["root"] });
    expect(revert).not.toHaveBeenCalled();
    expect(result.current.pendingRename).toBeNull();
  });

  it("가리키는 필드가 없으면 묻지 않고 바꾸고, 취소하면 칸을 되돌려요", () => {
    const { result } = setup();
    act(() => result.current.actions.renameItem("guide", "guides", 0, "refund-policy", vi.fn()));
    expect(result.current.pendingRename).toBeNull();
    expect(collectionItems(result.current.definition!, "guides")[0].id).toBe("refund-policy");

    const revert = vi.fn();
    act(() => result.current.actions.renameItem("procedure", "procedures", 1, "refund-2", revert));
    expect(result.current.pendingRename).toMatchObject({ count: 1 });
    act(() => result.current.resolveRename("cancel"));
    expect(revert).toHaveBeenCalledOnce();
    expect(collectionItems(result.current.definition!, "procedures")[1].id).toBe("refund");
  });

  it("ID 만 바꾸기를 고르면 가리키는 필드는 그대로 두고 ID 칸만 바꿔요", () => {
    const { result } = setup();
    const revert = vi.fn();
    act(() => result.current.actions.renameItem("procedure", "procedures", 0, "root", revert));
    act(() => result.current.resolveRename("only"));
    const procedures = collectionItems(result.current.definition!, "procedures");
    expect(procedures[0].id).toBe("root");
    expect(procedures[1]).toMatchObject({ extends: "base" });
    expect(revert).not.toHaveBeenCalled();
  });

  it("같은 값을 다시 넣으면 아무것도 묻거나 바꾸지 않고, 변경을 버리면 묻는 중인 요청도 지워요", () => {
    const { result } = setup();
    act(() => result.current.actions.renameItem("procedure", "procedures", 0, "base", vi.fn()));
    expect(result.current.pendingRename).toBeNull();
    expect(result.current.dirty).toBe(false);

    act(() => result.current.actions.renameItem("procedure", "procedures", 0, "root", vi.fn()));
    expect(result.current.pendingRename).not.toBeNull();
    act(() => result.current.discard());
    expect(result.current.pendingRename).toBeNull();
    expect(collectionItems(result.current.definition!, "procedures")[0].id).toBe("base");
  });

  it("409 면 저장 충돌을 알리고 그 밖의 실패는 토스트를 보여요. 둘 다 편집은 남아요", async () => {
    const { result } = setup();
    act(() => result.current.update(relabel("첫째")));
    updateMock.mockRejectedValueOnce(apiError(409, { code: "PROCEDURE_BOOK_REVISION_CONFLICT" }));
    act(() => result.current.saveDraft());
    await waitFor(() => expect(result.current.conflict).toBe(true));
    expect(result.current.dirty).toBe(true);

    updateMock.mockRejectedValueOnce(apiError(500, {}));
    act(() => result.current.saveDraft());
    await waitFor(() => expect(toastError).toHaveBeenCalled());
  });
});
