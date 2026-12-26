import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { apiError, BOOK_ID, createWrapper, makeBook } from "./procedure-book-fixtures";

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
});
