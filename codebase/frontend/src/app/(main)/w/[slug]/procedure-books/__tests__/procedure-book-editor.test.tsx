import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Suspense, type ReactNode } from "react";
import { focusManager } from "@tanstack/react-query";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useNodeDefinitionsStore } from "@/lib/stores/node-definitions-store";
import type { ProcedureBookDefinition, ProcedureBookDetail } from "@/lib/api/procedure-books";
import {
  apiError,
  BOOK_ID,
  CHECK_WARNINGS_ONLY,
  CHECK_WITH_ISSUES,
  createWrapper,
  makeBook,
  setRole,
} from "@/components/procedure-book/__tests__/procedure-book-fixtures";

vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "team-1", id: BOOK_ID }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => `/w/team-1/procedure-books/${BOOK_ID}`,
  useSearchParams: () => new URLSearchParams(),
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", async () =>
  (await import("@/components/procedure-book/__tests__/procedure-book-fixtures")).mockSonnerModule({
    success: () => toastSuccess,
    error: () => toastError,
  }),
);

const downloadBlobMock = vi.fn();
vi.mock("@/components/procedure-book/download-blob", () => ({
  downloadBlob: (...args: unknown[]) => downloadBlobMock(...args),
}));

const getMock = vi.fn();
const checkMock = vi.fn();
const usagesMock = vi.fn();
const updateMock = vi.fn();
const listVersionsMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("@/components/procedure-book/__tests__/procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(
    await importActual<typeof import("@/lib/api/procedure-books")>(),
    {
      get: () => getMock,
      check: () => checkMock,
      usages: () => usagesMock,
      update: () => updateMock,
      listVersions: () => listVersionsMock,
    },
  );
});

import ProcedureBookDetailPage from "../[id]/page";

async function renderPage() {
  const Wrapper = createWrapper();
  await act(async () => {
    render(
      <Wrapper>
        <Suspense fallback={null}>
          <ProcedureBookDetailPage params={Promise.resolve({ id: BOOK_ID })} />
        </Suspense>
      </Wrapper> as ReactNode,
    );
  });
  await screen.findByTestId("check-tab-counts");
}

/**
 * 브라우저에서 누를 때처럼 `act` 없이 누르고 클릭이 바로 그린 화면까지만 기다린다. 뒤이은 렌더로 미룬 일은 남아 있다.
 *
 * 후보를 만드는 `useNamedOptions` 는 후보가 바뀔 때마다 미룬 렌더를 예약한다. 이 페이지는 `use(params)` 를 부르므로
 * `fireEvent` 의 기다리지 않는 `act` 가 그 렌더를 큐에 남긴 채 끝나고, 바로 이은 클릭은 늦게 반영된다.
 */
async function clickLikeBrowser(name: string) {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const button = screen.getByRole("button", { name });
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    button.click();
    await Promise.resolve();
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = true;
  }
}

function card(kind: string, id: string): HTMLElement {
  const element = document.getElementById(`procedure-book-${kind}-${encodeURIComponent(id)}`);
  if (!element) throw new Error(`card ${kind}/${id} not found`);
  return element;
}

function field(container: HTMLElement, path: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-field-path="${path}"]`);
  if (!element) throw new Error(`field ${path} not found`);
  return element;
}

function textbox(container: HTMLElement, path: string): HTMLInputElement {
  return within(field(container, path)).getByRole("textbox") as HTMLInputElement;
}

function select(container: HTMLElement, path: string): HTMLSelectElement {
  return within(field(container, path)).getByRole("combobox") as HTMLSelectElement;
}

function optionTexts(element: HTMLSelectElement): string[] {
  return Array.from(element.options).map((option) => option.textContent ?? "");
}

function saveButton(): HTMLButtonElement {
  return screen.getByTestId("procedure-book-save") as HTMLButtonElement;
}

function lastSaved(): { definition: ProcedureBookDefinition; expectedRevision: number } {
  return updateMock.mock.calls.at(-1)![1];
}

function procedures(definition: ProcedureBookDefinition): Record<string, unknown>[] {
  return definition.procedures as Record<string, unknown>[];
}

function savedBook(definition: ProcedureBookDefinition): ProcedureBookDetail & { check: typeof CHECK_WARNINGS_ONLY } {
  return {
    ...makeBook({ draft: { revision: 8, definition } }),
    check: CHECK_WARNINGS_ONLY,
  };
}

/** 절차 `base` 의 이름 칸을 고친다. 정의가 저장하지 않은 변경을 갖게 된다. */
function editBaseLabel(value = "공통") {
  fireEvent.change(textbox(card("procedure", "base"), "label"), { target: { value } });
}

describe("절차집 편집 폼", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    getMock.mockResolvedValue(makeBook());
    checkMock.mockResolvedValue(CHECK_WITH_ISSUES);
    usagesMock.mockResolvedValue([]);
    listVersionsMock.mockResolvedValue({ items: [], page: 1, totalItems: 0, totalPages: 0 });
    updateMock.mockImplementation(async (_id: string, input: { definition: ProcedureBookDefinition }) =>
      savedBook(input.definition),
    );
  });
  const originalNodeDefinitions = useNodeDefinitionsStore.getState();
  afterEach(() => {
    cleanup();
    useNodeDefinitionsStore.setState(originalNodeDefinitions);
  });

  it("고치면 저장하지 않은 변경을 알리고, 저장은 정의와 고치기 시작할 때 읽은 revision 을 PATCH 로 보내요", async () => {
    await renderPage();
    expect(saveButton()).toBeDisabled();

    editBaseLabel();
    expect(screen.getByTestId("procedure-book-unsaved")).toHaveTextContent("You have unsaved changes");
    expect(saveButton()).toBeEnabled();

    fireEvent.click(saveButton());

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock.mock.calls[0][0]).toBe(BOOK_ID);
    const { definition, expectedRevision } = lastSaved();
    expect(expectedRevision).toBe(7);
    expect(procedures(definition)[0]).toEqual({ id: "base", label: "공통", next: ["refund"] });
    // 저장 응답의 검증 결과로 탭의 오류 · 경고 수를 바꾼다.
    await waitFor(() =>
      expect(screen.getByTestId("check-tab-counts")).toHaveTextContent("0 errors · 1 warnings"),
    );
    expect(screen.queryByTestId("procedure-book-unsaved")).not.toBeInTheDocument();
    expect(toastSuccess).toHaveBeenCalledWith("Draft saved");
  });

  it("고치는 동안 조회가 새 초안을 받아 와도 저장은 고치기 시작할 때 읽은 revision 을 보내 남의 저장을 덮지 않아요", async () => {
    await renderPage();
    editBaseLabel();
    getMock.mockResolvedValue(makeBook({ draft: { ...makeBook().draft, revision: 8 } }));
    const loadsBefore = getMock.mock.calls.length;

    // 창에 다시 초점이 오면 상세 조회를 새로 받는다.
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(getMock.mock.calls.length).toBeGreaterThan(loadsBefore));
    // 새 revision 의 검증까지 받으면 상세 조회 결과가 화면에 실린 것이다.
    await waitFor(() => expect(checkMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    focusManager.setFocused(undefined);

    expect(textbox(card("procedure", "base"), "label").value).toBe("공통");
    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    expect(lastSaved().expectedRevision).toBe(7);
  });

  it("저장이 revision 충돌이면 대화상자를 띄우고 내 변경을 YAML 로 내려받거나 최신 초안을 다시 불러와요", async () => {
    updateMock.mockRejectedValue(
      apiError(409, { error: { code: "PROCEDURE_BOOK_REVISION_CONFLICT", details: { currentRevision: 8 } } }),
    );
    await renderPage();
    editBaseLabel();
    fireEvent.click(saveButton());

    const dialog = await screen.findByRole("dialog", { name: "The draft was saved elsewhere first" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Download my changes" }));
    expect(downloadBlobMock).toHaveBeenCalledTimes(1);
    const [blob, fileName] = downloadBlobMock.mock.calls[0] as [Blob, string];
    expect(fileName).toBe("CS 표준-unsaved.yaml");
    expect(await blob.text()).toContain('label: "공통"');
    // 내려받아도 내 변경은 그대로 남는다.
    expect(screen.getByTestId("procedure-book-unsaved")).toBeInTheDocument();

    getMock.mockResolvedValue(makeBook({ draft: { ...makeBook().draft, revision: 8 } }));
    const loadsBefore = getMock.mock.calls.length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

    await waitFor(() => expect(getMock.mock.calls.length).toBeGreaterThan(loadsBefore));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByTestId("procedure-book-unsaved")).not.toBeInTheDocument();
    expect(textbox(card("procedure", "base"), "label").value).toBe("기본");
  });

  it("정의 형식 오류로 저장하지 못하면 오류 목록을 보이고 변경은 남겨 둬요", async () => {
    updateMock.mockRejectedValue(
      apiError(400, {
        error: {
          code: "PROCEDURE_BOOK_DEFINITION_INVALID",
          details: {
            errors: [{ path: "procedures[0].label", code: "missing-required", message: "This field is required." }],
          },
        },
      }),
    );
    await renderPage();
    editBaseLabel();
    fireEvent.click(saveButton());

    expect(await screen.findByTestId("definition-errors")).toHaveTextContent("This field is required.");
    expect(screen.getByTestId("procedure-book-unsaved")).toBeInTheDocument();
  });

  it("다른 항목 ID 필드는 편집 중인 정의에서 모은 후보를 드롭다운으로 보이고 자기 자신은 빼요", async () => {
    await renderPage();
    const refund = card("procedure", "refund");

    expect(optionTexts(select(refund, "extends"))).toEqual(["(none)", "base · 기본"]);
    expect(select(refund, "extends").value).toBe("base");
    expect(optionTexts(select(refund, "action.toolId"))).toEqual(["refund.create"]);
  });

  it("실행 도구 계약을 고르면 그 계약의 type 으로 action.type 을 채워요", async () => {
    const book = makeBook();
    (book.draft.definition.tools as unknown[]).push({ id: "order.update", type: "update" });
    getMock.mockResolvedValue(book);
    await renderPage();
    const refund = card("procedure", "refund");

    fireEvent.change(select(refund, "action.toolId"), { target: { value: "order.update" } });

    expect(select(refund, "action.type").value).toBe("update");
  });

  it("입력 매핑은 키를 계약의 입력 필드에서, 값을 물려받은 것까지 포함한 필요한 값과 $principal.userId 에서 골라요", async () => {
    const book = makeBook();
    const definition = book.draft.definition as { procedures: Record<string, unknown>[]; tools: Record<string, unknown>[] };
    definition.procedures[0].needs = { customerId: { type: { kind: "string" } } };
    definition.procedures[1].needs = { orderNo: { type: { kind: "string" } } };
    definition.tools[0].input = { order_id: { type: "string" }, reason: { type: "string" } };
    getMock.mockResolvedValue(book);
    await renderPage();
    const params = field(card("procedure", "refund"), "action.params");

    fireEvent.click(within(params).getByRole("button", { name: "Add mapping" }));
    const key = within(params).getByRole("combobox", { name: "Input field order_id" }) as HTMLSelectElement;
    expect(optionTexts(key)).toEqual(["order_id", "reason"]);
    const value = within(params).getByRole("combobox", { name: "Value for order_id" }) as HTMLSelectElement;
    expect(optionTexts(value)).toEqual(["orderNo", "customerId", "$principal.userId"]);
    fireEvent.change(value, { target: { value: "$principal.userId" } });

    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    expect(procedures(lastSaved().definition)[1].action).toEqual({
      toolId: "refund.create",
      type: "create",
      params: { order_id: "$principal.userId" },
    });
  });

  it("필요한 값을 더하고 이름 · 얻는 방법을 고쳐요", async () => {
    await renderPage();
    const base = card("procedure", "base");
    fireEvent.click(within(base).getByRole("button", { name: "Add needed value" }));

    const need = field(base, "needs.value");
    const name = within(need).getByLabelText("Name");
    fireEvent.change(name, { target: { value: "orderNo" } });
    fireEvent.keyDown(name, { key: "Enter" });
    const renamed = field(card("procedure", "base"), "needs.orderNo");
    fireEvent.change(within(renamed).getByRole("combobox", { name: "Step 1" }), { target: { value: "extract" } });

    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    expect(procedures(lastSaved().definition)[0].needs).toEqual({
      orderNo: { type: { kind: "string" }, acquire: ["extract"] },
    });
  });

  it("가리키는 필드가 있는 ID 를 바꾸면 함께 바꿀지 묻고 「함께 바꾸기」면 참조도 바꿔요", async () => {
    await renderPage();
    const id = textbox(card("procedure", "base"), "id");
    fireEvent.change(id, { target: { value: "core" } });
    fireEvent.blur(id);

    const dialog = await screen.findByRole("dialog", { name: "Change the ID?" });
    expect(dialog).toHaveTextContent("1 fields point to “base”");
    fireEvent.click(within(dialog).getByRole("button", { name: "Change all" }));

    expect(select(card("procedure", "refund"), "extends").value).toBe("core");
    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    expect(procedures(lastSaved().definition).map((item) => [item.id, item.extends])).toEqual([
      ["core", undefined],
      ["refund", "core"],
    ]);
  });

  it("「ID 만 바꾸기」면 옛 ID 를 가리키는 필드는 목록에 없는 값으로 에러 표시와 함께 남아요", async () => {
    await renderPage();
    const id = textbox(card("procedure", "base"), "id");
    fireEvent.change(id, { target: { value: "core" } });
    fireEvent.blur(id);
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "Change the ID?" })).getByRole("button", {
        name: "Change ID only",
      }),
    );

    const extendsField = field(card("procedure", "refund"), "extends");
    const extendsSelect = within(extendsField).getByRole("combobox") as HTMLSelectElement;
    expect(extendsSelect.value).toBe("base");
    expect(extendsSelect.selectedOptions[0].textContent).toBe("base (not in list)");
    expect(extendsSelect).toHaveAttribute("aria-invalid", "true");
    expect(extendsField).toHaveTextContent("Some IDs aren't in the list");
  });

  it("ID 바꾸기를 취소하면 칸을 원래 ID 로 되돌려요", async () => {
    await renderPage();
    const id = textbox(card("procedure", "base"), "id");
    fireEvent.change(id, { target: { value: "core" } });
    fireEvent.blur(id);
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "Change the ID?" })).getByRole("button", { name: "Cancel" }),
    );

    expect(textbox(card("procedure", "base"), "id").value).toBe("base");
    expect(screen.queryByTestId("procedure-book-unsaved")).not.toBeInTheDocument();
  });

  it("절차 ID 칸 아래에 32자 ASCII 상한을 보이고 어기면 그 자리에서 에러를 붙여요", async () => {
    await renderPage();
    const idField = field(card("procedure", "refund"), "id");
    expect(idField).toHaveTextContent("Up to 32 printable ASCII characters");

    fireEvent.change(within(idField).getByRole("textbox"), { target: { value: "a".repeat(33) } });

    expect(idField).toHaveTextContent("Procedure IDs allow up to 32 printable ASCII characters (now 33)");
  });

  it("형식에 맞지 않는 ID 는 반영하지 않고 고칠 때까지 저장을 막아요", async () => {
    await renderPage();
    editBaseLabel();
    const id = textbox(card("guide", "policy"), "id");
    fireEvent.change(id, { target: { value: " policy" } });
    fireEvent.blur(id);

    expect(field(card("guide", "policy"), "id")).toHaveTextContent(
      "Use 1–100 characters with no leading or trailing spaces",
    );
    expect(saveButton()).toBeDisabled();
    expect(screen.getByTestId("procedure-book-unsaved")).toHaveTextContent("Fix the invalid fields before saving");

    fireEvent.change(id, { target: { value: "policy" } });
    expect(saveButton()).toBeEnabled();
  });

  it("조건식 JSON 에 문법 오류가 있으면 그 자리에서 알리고 저장을 막으며, 탭을 옮겨도 고치던 글은 남아요", async () => {
    await renderPage();
    editBaseLabel();
    const condition = () => textbox(card("procedure", "refund"), "condition");

    fireEvent.change(condition(), { target: { value: "{" } });
    expect(field(card("procedure", "refund"), "condition")).toHaveTextContent("JSON syntax error");
    expect(saveButton()).toBeDisabled();

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Tools" }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Procedures" }));
    expect(condition().value).toBe("{");
    expect(saveButton()).toBeDisabled();

    fireEvent.change(condition(), { target: { value: '{"==":[1,1]}' } });
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    expect(procedures(lastSaved().definition)[1].condition).toEqual({ "==": [1, 1] });
  });

  it("「검증」은 저장하지 않은 변경까지 담은 편집 내용을 검증 API 로 보내요", async () => {
    await renderPage();
    editBaseLabel();
    checkMock.mockResolvedValueOnce(CHECK_WARNINGS_ONLY);

    fireEvent.click(screen.getByRole("button", { name: "Check" }));

    await waitFor(() => expect(checkMock).toHaveBeenLastCalledWith(BOOK_ID, expect.any(Object)));
    const sent = checkMock.mock.calls.at(-1)![1] as ProcedureBookDefinition;
    expect(procedures(sent)[0].label).toBe("공통");
    expect(await screen.findByTestId("check-unsaved-note")).toHaveTextContent(
      "This result includes your unsaved changes",
    );
    expect(screen.getByTestId("check-tab-counts")).toHaveTextContent("0 errors · 1 warnings");
  });

  it("변경 취소는 저장된 초안으로 되돌려요", async () => {
    await renderPage();
    editBaseLabel();

    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));

    expect(screen.queryByTestId("procedure-book-unsaved")).not.toBeInTheDocument();
    expect(textbox(card("procedure", "base"), "label").value).toBe("기본");
  });

  it("저장하지 않은 변경이 있으면 승인 대화상자가 먼저 저장하라고 알리고 승인을 막아요", async () => {
    checkMock.mockResolvedValue(CHECK_WARNINGS_ONLY);
    await renderPage();
    editBaseLabel();

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByTestId("approve-unsaved-notice")).toHaveTextContent(
      "Approval uses the saved draft only",
    );
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Approve" })).toBeDisabled());
  });

  it("항목을 더하고 지울 수 있고, 이을 관계가 없으면 간선 추가를 끄고 이유를 알려요", async () => {
    await renderPage();

    await clickLikeBrowser("Add procedure");
    expect(card("procedure", "new-procedure")).toBeInTheDocument();
    await clickLikeBrowser("Delete new-procedure");
    expect(document.getElementById("procedure-book-procedure-new-procedure")).toBeNull();

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Ontology" }));
    expect(screen.getByRole("button", { name: "Add edge" })).toBeDisabled();
    expect(screen.getByText("Add a relation and a class, instance or procedure to connect first")).toBeInTheDocument();
  });

  it("도구 카드의 바인딩 편집기에서 HTTP 바인딩으로 바꿔 저장해요", async () => {
    useNodeDefinitionsStore.setState({ definitions: {}, order: [], status: "ready" });
    await renderPage();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Tools" }));

    const binding = field(card("tool", "refund.create"), "binding");
    const service = within(binding).getByLabelText("Service type") as HTMLSelectElement;
    expect(service.value).toBe("cafe24");
    fireEvent.change(service, { target: { value: "http" } });

    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    expect((lastSaved().definition.tools as Record<string, unknown>[])[0].binding).toEqual({
      service: "http",
      method: "POST",
    });
  });

  it("안내 문서 본문을 고치면 임베딩할 글자 수를 바로 다시 세요", async () => {
    await renderPage();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Guides" }));

    fireEvent.change(textbox(card("guide", "policy"), "body"), { target: { value: "가".repeat(10) } });

    // 제목 5자 + 빈 줄 2자 + 본문 10자
    expect(screen.getByTestId("guide-length-policy")).toHaveTextContent("17 / 3000");
  });

  it("뷰어에게는 편집 칸과 저장 버튼 없이 읽기 전용 보기를 보여요", async () => {
    setRole("viewer");
    const Wrapper = createWrapper();
    await act(async () => {
      render(
        <Wrapper>
          <Suspense fallback={null}>
            <ProcedureBookDetailPage params={Promise.resolve({ id: BOOK_ID })} />
          </Suspense>
        </Wrapper> as ReactNode,
      );
    });
    await screen.findByRole("heading", { name: "CS 표준" });

    expect(screen.queryByTestId("procedure-book-save")).not.toBeInTheDocument();
    expect(within(card("procedure", "base")).queryByRole("textbox")).not.toBeInTheDocument();
  });
});
