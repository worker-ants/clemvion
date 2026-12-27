import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import { apiError, BOOK_ID, createWrapper, makeBook } from "./procedure-book-fixtures";
import {
  makeReceivedTemplate,
  makeSharedTemplate,
  REFRESHED_KEYS,
  setWorkspaces,
  spyOnRefresh,
  TEMPLATE_ID,
} from "./shared-template-fixtures";

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "team-1" }),
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("sonner", async () =>
  (await import("./procedure-book-fixtures")).mockSonnerModule(),
);

const createMock = vi.fn();
const templatesMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("./procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(
    await importActual<typeof import("@/lib/api/procedure-books")>(),
    { create: () => createMock, templates: () => templatesMock },
  );
});

const shared = vi.hoisted(() => ({ list: vi.fn(), leave: vi.fn() }));
vi.mock("@/lib/api/shared-procedure-book-templates", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/shared-procedure-book-templates")>()),
  sharedProcedureBookTemplatesApi: shared,
}));

const CAFE24_TEMPLATE = {
  key: "cafe24-cs-standard",
  name: "Cafe24 쇼핑몰 CS 표준 절차집",
  services: ["cafe24"],
};
const OTHER_TEMPLATE = { key: "other-template", name: "다른 템플릿", services: [] };

import { CreateProcedureBookDialog } from "../create-procedure-book-dialog";

async function renderDialog() {
  const onOpenChange = vi.fn();
  await act(async () => {
    render(<CreateProcedureBookDialog open onOpenChange={onOpenChange} />, {
      wrapper: createWrapper(),
    });
  });
  return { onOpenChange };
}

async function submit() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
  });
}

describe("CreateProcedureBookDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    createMock.mockResolvedValue(makeBook());
    templatesMock.mockResolvedValue([CAFE24_TEMPLATE]);
    setWorkspaces("editor");
    shared.list.mockResolvedValue([]);
    shared.leave.mockResolvedValue(undefined);
  });
  afterEach(cleanup);

  it("이름이 없으면 만들 수 없어요", async () => {
    await renderDialog();

    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
  });

  it("빈 정의로 만들면 상세 화면으로 옮겨 가요", async () => {
    const { onOpenChange } = await renderDialog();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: " CS 표준 " } });
    await submit();

    expect(createMock).toHaveBeenCalledWith({ name: "CS 표준", description: null, files: undefined });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(pushMock).toHaveBeenCalledWith(`/w/team-1/procedure-books/${BOOK_ID}`);
  });

  it("YAML 로 시작하면 파일을 골라야 만들 수 있고 고른 파일 내용을 보내요", async () => {
    await renderDialog();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "CS 표준" } });
    fireEvent.click(screen.getByRole("radio", { name: /YAML files/ }));
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();

    fireEvent.change(screen.getByTestId("yaml-file-input"), {
      target: { files: [new File(["procedures: []\n"], "book.yaml")] },
    });
    await submit();

    expect(createMock).toHaveBeenCalledWith({
      name: "CS 표준",
      description: null,
      files: [{ name: "book.yaml", content: "procedures: []\n" }],
    });
  });

  it("YAML 이 정의 형식에 맞지 않으면 위치와 함께 보이고 대화상자를 닫지 않아요", async () => {
    createMock.mockRejectedValue(
      apiError(400, {
        error: {
          code: "PROCEDURE_BOOK_DEFINITION_INVALID",
          details: {
            errors: [
              {
                file: "book.yaml",
                line: 2,
                path: "procedures",
                code: "wrong-type",
                message: "The value must be of type array (received: number).",
                params: { expected: "array", received: "number" },
              },
            ],
            totalErrors: 201,
            totalErrorsExact: false,
          },
        },
      }),
    );
    const { onOpenChange } = await renderDialog();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "CS 표준" } });
    fireEvent.click(screen.getByRole("radio", { name: /YAML files/ }));
    fireEvent.change(screen.getByTestId("yaml-file-input"), {
      target: { files: [new File(["procedures: 1\n"], "book.yaml")] },
    });
    await submit();

    expect(screen.getByTestId("definition-errors")).toHaveTextContent(
      "The value must be of type array (received: number).",
    );
    expect(screen.getByText("Showing the first 1 of at least 201 errors")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
  });

  it.each([
    [413, "PAYLOAD_TOO_LARGE", /up to 1 MB at once/],
    [422, "PROCEDURE_BOOK_IMPORT_TIMEOUT", /Check for repeated keys or shorten the content/],
    [503, "SERVICE_UNAVAILABLE", /Try again in a moment/],
  ])("YAML 로 만들 때 %i %s 면 다음에 할 일을 알려요", async (status, code, text) => {
    createMock.mockRejectedValue(apiError(status, { error: { code } }));
    const { onOpenChange } = await renderDialog();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "CS 표준" } });
    fireEvent.click(screen.getByRole("radio", { name: /YAML files/ }));
    fireEvent.change(screen.getByTestId("yaml-file-input"), {
      target: { files: [new File(["procedures: []\n"], "book.yaml")] },
    });
    await submit();

    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
  });

  async function chooseTemplateStart() {
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "CS 표준" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: /^Template/ }));
    });
  }

  it("템플릿을 고르기 전에는 목록을 부르지 않아요", async () => {
    await renderDialog();

    expect(templatesMock).not.toHaveBeenCalled();
    expect(shared.list).not.toHaveBeenCalled();
  });

  it("템플릿이 하나면 미리 골라 두고 Cafe24 권한 안내와 함께 templateKey 로 만들어요", async () => {
    const { onOpenChange } = await renderDialog();

    await chooseTemplateStart();

    const option = await screen.findByRole("radio", { name: /Cafe24 쇼핑몰 CS 표준 절차집/ });
    // 목록을 그린 다음 렌더에서 고르므로 기다린다
    await waitFor(() => expect(option).toBeChecked());
    expect(screen.getByText("Services: cafe24")).toBeInTheDocument();
    expect(screen.getByText(/mall\.read_order, mall\.write_order, mall\.read_product/)).toBeInTheDocument();
    await submit();

    expect(createMock).toHaveBeenCalledWith({
      name: "CS 표준",
      description: null,
      templateKey: "cafe24-cs-standard",
      files: undefined,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("템플릿이 여럿이면 하나를 골라야 만들 수 있어요", async () => {
    templatesMock.mockResolvedValue([CAFE24_TEMPLATE, OTHER_TEMPLATE]);
    await renderDialog();

    await chooseTemplateStart();
    await screen.findByRole("radio", { name: /다른 템플릿/ });
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
    expect(screen.queryByText(/mall\.read_order/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: /다른 템플릿/ }));
    await submit();

    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ templateKey: "other-template" }));
  });

  it("다른 시작 방법으로 바꾸면 templateKey 를 보내지 않아요", async () => {
    await renderDialog();

    await chooseTemplateStart();
    fireEvent.click(screen.getByRole("radio", { name: /Empty definition/ }));
    await submit();

    expect(createMock).toHaveBeenCalledWith({ name: "CS 표준", description: null, files: undefined });
  });

  it("템플릿 목록을 불러오지 못하면 알리고 만들 수 없어요", async () => {
    templatesMock.mockRejectedValue(apiError(500, { error: { code: "INTERNAL_ERROR" } }));
    await renderDialog();

    await chooseTemplateStart();

    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to load templates");
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
  });

  it("고른 템플릿이 서버에 없으면 알리고 다시 고르게 해요", async () => {
    createMock.mockRejectedValue(apiError(404, { error: { code: "RESOURCE_NOT_FOUND" } }));
    templatesMock.mockResolvedValue([CAFE24_TEMPLATE, OTHER_TEMPLATE]);
    const { onOpenChange } = await renderDialog();

    await chooseTemplateStart();
    fireEvent.click(await screen.findByRole("radio", { name: /다른 템플릿/ }));
    await submit();

    expect(screen.getByRole("alert")).toHaveTextContent("The template wasn't found");
    expect(screen.getByRole("radio", { name: /다른 템플릿/ })).not.toBeChecked();
    await vi.waitFor(() => expect(templatesMock).toHaveBeenCalledTimes(2));
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  describe("공유 템플릿", () => {
    const sharedRadio = () => screen.findByRole("radio", { name: /본사 CS 표준/ });

    it("공유 템플릿이 없으면 기본 템플릿 묶음만 보여요", async () => {
      await renderDialog();
      await chooseTemplateStart();

      expect(await screen.findByRole("group", { name: "Built-in templates" })).toBeInTheDocument();
      expect(screen.queryByRole("group", { name: "Shared templates" })).not.toBeInTheDocument();
    });

    it("두 묶음으로 나누고 공유 템플릿으로 만들면 sharedTemplateId 만 보내요", async () => {
      shared.list.mockResolvedValue([makeReceivedTemplate()]);
      await renderDialog();
      await chooseTemplateStart();

      const group = await screen.findByRole("group", { name: "Shared templates" });
      const builtIn = screen.getByRole("group", { name: "Built-in templates" });
      expect(within(builtIn).getAllByRole("radio")).toHaveLength(1);
      // 묶음마다 하나씩이라 모두 합치면 둘이다. 미리 고르지 않는다.
      for (const radio of [...within(builtIn).getAllByRole("radio"), ...within(group).getAllByRole("radio")]) {
        expect(radio).not.toBeChecked();
      }
      expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();

      fireEvent.click(within(group).getByRole("radio"));
      expect(within(builtIn).getByRole("radio")).not.toBeChecked();
      await submit();

      expect(createMock).toHaveBeenCalledWith({
        name: "CS 표준",
        description: null,
        sharedTemplateId: TEMPLATE_ID,
        files: undefined,
      });
    });

    it("게시한 워크스페이스 · 설명 · 게시 시각 · 이어야 할 것을 보여요", async () => {
      shared.list.mockResolvedValue([
        makeReceivedTemplate({
          services: ["cafe24", "slack"],
          workflowLabels: ["환불 승인"],
          usesKnowledgeBase: true,
        }),
        makeReceivedTemplate({ id: "t-2", name: "이을 것 없음", description: null, services: [] }),
      ]);
      await renderDialog();
      await chooseTemplateStart();

      const item = (await sharedRadio()).closest("li")!;
      expect(item).toHaveTextContent("환불 정책까지 담았어요");
      expect(item).toHaveTextContent(/본사 · Published version 3 · Published .*2026/);
      expect(item).toHaveTextContent(
        "To connect after creating: services cafe24, slack · workflows 환불 승인 · knowledge base",
      );
      const plain = screen.getByRole("radio", { name: /이을 것 없음/ }).closest("li")!;
      expect(plain).not.toHaveTextContent("To connect after creating");
    });

    it("고를 템플릿이 공유 템플릿 하나뿐이면 미리 골라요", async () => {
      templatesMock.mockResolvedValue([]);
      shared.list.mockResolvedValue([makeReceivedTemplate()]);
      await renderDialog();
      await chooseTemplateStart();

      const option = await sharedRadio();
      await waitFor(() => expect(option).toBeChecked());
      expect(screen.queryByText("No templates are available")).not.toBeInTheDocument();
    });

    it("공유 템플릿 목록을 받기 전에는 하나로 세지 않아요", async () => {
      let resolveShared: (value: unknown[]) => void = () => {};
      shared.list.mockReturnValue(new Promise((resolve) => (resolveShared = resolve)));
      await renderDialog();
      await chooseTemplateStart();

      const option = await screen.findByRole("radio", { name: /Cafe24 쇼핑몰 CS 표준 절차집/ });
      expect(screen.getByText("Loading shared templates")).toBeInTheDocument();
      expect(option).not.toBeChecked();
      expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();

      await act(async () => resolveShared([]));
      await waitFor(() => expect(option).toBeChecked());
    });

    it("다시 열었을 때 전에 받아 둔 공유 템플릿 목록만으로는 하나로 세지 않아요", async () => {
      templatesMock.mockResolvedValue([]);
      shared.list.mockResolvedValueOnce([makeReceivedTemplate()]);
      const dialog = (open: boolean) => <CreateProcedureBookDialog open={open} onOpenChange={vi.fn()} />;
      const { rerender } = render(dialog(true), { wrapper: createWrapper() });
      await chooseTemplateStart();
      await sharedRadio();
      rerender(dialog(false));

      let resolveShared: (value: unknown[]) => void = () => {};
      shared.list.mockReturnValue(new Promise((resolve) => (resolveShared = resolve)));
      rerender(dialog(true));
      await chooseTemplateStart();
      expect(await sharedRadio()).not.toBeChecked();

      await act(async () =>
        resolveShared([makeReceivedTemplate(), makeReceivedTemplate({ id: "t-2", name: "그사이 받은 것" })]),
      );
      expect(await screen.findByRole("radio", { name: /그사이 받은 것/ })).not.toBeChecked();
      expect(await sharedRadio()).not.toBeChecked();
    });

    it("공유 템플릿 목록을 받지 못하면 알리고 기본 템플릿은 골라서 쓸 수 있어요", async () => {
      shared.list.mockRejectedValue(apiError(500, { error: { code: "INTERNAL_ERROR" } }));
      await renderDialog();
      await chooseTemplateStart();

      expect(await screen.findByRole("alert")).toHaveTextContent("Failed to load shared templates");
      const option = screen.getByRole("radio", { name: /Cafe24 쇼핑몰 CS 표준 절차집/ });
      expect(option).not.toBeChecked();
      fireEvent.click(option);
      await submit();

      expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ templateKey: "cafe24-cs-standard" }));
    });

    it("기본 템플릿 목록을 받지 못해도 공유 템플릿은 골라서 쓸 수 있어요", async () => {
      templatesMock.mockRejectedValue(apiError(500, { error: { code: "INTERNAL_ERROR" } }));
      shared.list.mockResolvedValue([makeReceivedTemplate()]);
      await renderDialog();
      await chooseTemplateStart();

      fireEvent.click(await sharedRadio());
      expect(screen.getByRole("alert")).toHaveTextContent("Failed to load templates");
      await submit();

      expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ sharedTemplateId: TEMPLATE_ID }));
    });

    it("게시를 거둔 템플릿이면 알리고 공유 템플릿 목록을 다시 받아요", async () => {
      createMock.mockRejectedValue(apiError(404, { error: { code: "RESOURCE_NOT_FOUND" } }));
      shared.list.mockResolvedValue([makeReceivedTemplate()]);
      await renderDialog();
      await chooseTemplateStart();
      fireEvent.click(await sharedRadio());
      shared.list.mockResolvedValue([]);
      await submit();

      expect(screen.getByRole("alert")).toHaveTextContent("withdrawn or is no longer shared");
      await waitFor(() =>
        expect(screen.queryByRole("group", { name: "Shared templates" })).not.toBeInTheDocument(),
      );
      expect(createMock).toHaveBeenCalledTimes(1);
    });

    it("지금 형식에 맞지 않는 템플릿이면 게시한 쪽에서 다시 게시해야 한다고 알려요", async () => {
      createMock.mockRejectedValue(
        apiError(422, { error: { code: "PROCEDURE_BOOK_SHARED_TEMPLATE_DEFINITION_INVALID" } }),
      );
      shared.list.mockResolvedValue([makeReceivedTemplate()]);
      const { onOpenChange } = await renderDialog();
      await chooseTemplateStart();
      fireEvent.click(await sharedRadio());
      await submit();

      expect(screen.getByRole("alert")).toHaveTextContent("The publishing workspace has to publish it again");
      expect(onOpenChange).not.toHaveBeenCalled();
    });

    it("공유 끊기는 관리자 이상이 공유받은 템플릿에서만 해요", async () => {
      shared.list.mockResolvedValue([
        makeReceivedTemplate(),
        makeSharedTemplate({ id: "t-own", name: "우리가 게시한 것" }),
      ]);
      await renderDialog();
      await chooseTemplateStart();
      await sharedRadio();
      expect(screen.queryByRole("button", { name: /^Stop sharing/ })).not.toBeInTheDocument();

      cleanup();
      setWorkspaces("admin");
      await renderDialog();
      await chooseTemplateStart();
      await sharedRadio();
      expect(screen.getAllByRole("button", { name: /^Stop sharing/ }).map((b) => b.getAttribute("aria-label"))).toEqual([
        'Stop sharing "본사 CS 표준"',
      ]);
    });

    it("공유를 끊기 전에 확인하고 끊으면 목록에서 빼요", async () => {
      setWorkspaces("admin");
      shared.list.mockResolvedValue([makeReceivedTemplate()]);
      const { onOpenChange } = await renderDialog();
      await chooseTemplateStart();
      fireEvent.click(await sharedRadio());
      fireEvent.click(screen.getByRole("button", { name: 'Stop sharing "본사 CS 표준"' }));

      const dialog = await screen.findByRole("dialog", { name: 'Stop sharing "본사 CS 표준"?' });
      expect(dialog).toHaveTextContent("already created from this template stay as they are");
      expect(dialog).toHaveTextContent("the publishing workspace has to share it again");
      expect(shared.leave).not.toHaveBeenCalled();
      shared.list.mockResolvedValue([]);
      const refreshed = spyOnRefresh();
      await act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: "Stop sharing" }));
      });
      expect(refreshed()).toEqual(REFRESHED_KEYS);

      expect(shared.leave).toHaveBeenCalledWith(TEMPLATE_ID);
      await waitFor(() =>
        expect(screen.queryByRole("group", { name: "Shared templates" })).not.toBeInTheDocument(),
      );
      // 만들기 창은 그대로 두고, 끊은 템플릿으로는 만들지 않는다.
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(createMock).not.toHaveBeenCalled();
      await submit();
      expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ templateKey: "cafe24-cs-standard" }));
    });

    it("워크스페이스를 바꾸면 그 워크스페이스의 목록을 다시 받아요", async () => {
      shared.list.mockResolvedValueOnce([makeReceivedTemplate()]);
      await renderDialog();
      await chooseTemplateStart();
      await sharedRadio();

      shared.list.mockReturnValue(new Promise(() => {}));
      await act(async () => useWorkspaceStore.setState({ currentWorkspaceId: "ws-shop" }));

      expect(shared.list).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("radio", { name: /본사 CS 표준/ })).not.toBeInTheDocument();
    });
  });
});
