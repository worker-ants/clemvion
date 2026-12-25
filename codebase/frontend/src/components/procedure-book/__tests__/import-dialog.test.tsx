import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  apiError,
  BOOK_ID,
  CHECK_WARNINGS_ONLY,
  createWrapper,
  makeBook,
} from "./procedure-book-fixtures";

const toastSuccess = vi.fn();
vi.mock("sonner", async () =>
  (await import("./procedure-book-fixtures")).mockSonnerModule({ success: () => toastSuccess }),
);

const importMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("./procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(
    await importActual<typeof import("@/lib/api/procedure-books")>(),
    { importYaml: () => importMock },
  );
});

import { ImportDialog } from "../import-dialog";

type Props = Parameters<typeof ImportDialog>[0];

async function renderDialog() {
  const props: Props = {
    open: true,
    onOpenChange: vi.fn(),
    book: makeBook(),
    onImported: vi.fn(),
    onReload: vi.fn(),
  };
  await act(async () => {
    render(<ImportDialog {...props} />, { wrapper: createWrapper() });
  });
  return props;
}

function chooseFiles(...files: File[]) {
  fireEvent.change(screen.getByTestId("yaml-file-input"), { target: { files } });
}

const yaml = (name: string, content = "procedures: []\n") =>
  new File([content], name, { type: "application/yaml" });

async function submit() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
  });
}

describe("ImportDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
  });
  afterEach(cleanup);

  it("초안을 통째로 바꾼다고 경고하고 파일을 고르기 전에는 가져오기를 막아요", async () => {
    await renderDialog();

    expect(screen.getByText(/replaces the whole draft/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
  });

  it("YAML 이 아닌 파일은 받지 않아요", async () => {
    await renderDialog();

    chooseFiles(new File(["x"], "notes.txt"));

    expect(screen.getByRole("alert")).toHaveTextContent("notes.txt");
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
  });

  it("파일은 20개까지 받고 넘는 파일은 빼고 이름을 알려요", async () => {
    importMock.mockResolvedValue({
      ...makeBook(),
      draft: { revision: 8, definition: {} },
      check: CHECK_WARNINGS_ONLY,
    });
    await renderDialog();
    expect(screen.getByText(/up to 20 \.yaml or \.yml files/)).toBeInTheDocument();

    chooseFiles(...Array.from({ length: 19 }, (_, index) => yaml(`f${index}.yaml`)));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // 이미 고른 파일은 다시 골라도 자리를 차지하지 않는다.
    chooseFiles(yaml("f0.yaml"), yaml("last.yaml"), yaml("over-1.yaml"), yaml("over-2.yaml"));

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("over-1.yaml, over-2.yaml");
    expect(alert).not.toHaveTextContent("last.yaml");
    await submit();

    const sent = importMock.mock.calls[0][1] as { files: Array<{ name: string }> };
    expect(sent.files).toHaveLength(20);
    expect(sent.files.at(-1)?.name).toBe("last.yaml");
  });

  it("고른 파일을 읽어 화면이 읽은 revision 과 함께 보내고 결과를 넘겨요", async () => {
    const result = { ...makeBook(), draft: { revision: 8, definition: {} }, check: CHECK_WARNINGS_ONLY };
    importMock.mockResolvedValue(result);
    const props = await renderDialog();

    chooseFiles(yaml("book.yaml", "procedures: []\n"), yaml("tools.yml", "tools: []\n"));
    await submit();

    expect(importMock).toHaveBeenCalledWith(BOOK_ID, {
      files: [
        { name: "book.yaml", content: "procedures: []\n" },
        { name: "tools.yml", content: "tools: []\n" },
      ],
      expectedRevision: 7,
    });
    expect(toastSuccess).toHaveBeenCalledWith("Imported. 0 errors · 1 warnings");
    expect(props.onImported).toHaveBeenCalledWith(result);
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("정의 형식 오류는 파일 · 줄 · 위치와 함께 보이고 대화상자를 닫지 않아요", async () => {
    importMock.mockRejectedValue(
      apiError(400, {
        error: {
          code: "PROCEDURE_BOOK_DEFINITION_INVALID",
          details: {
            errors: [
              {
                file: "book.yaml",
                line: 3,
                column: 5,
                path: "procedures[0].id",
                code: "missing-required",
                message: "This field is required.",
              },
            ],
            totalErrors: 230,
            totalErrorsExact: true,
          },
        },
      }),
    );
    const props = await renderDialog();

    chooseFiles(yaml("book.yaml"));
    await submit();

    const list = screen.getByTestId("definition-errors");
    expect(list).toHaveTextContent("book.yaml");
    expect(list).toHaveTextContent("line 3, column 5");
    expect(list).toHaveTextContent("procedures[0].id");
    expect(list).toHaveTextContent("This field is required.");
    expect(screen.getByText("Showing the first 1 of 230 errors")).toBeInTheDocument();
    expect(props.onOpenChange).not.toHaveBeenCalled();
  });

  it("revision 이 어긋나면 다시 불러오라고 알려요", async () => {
    importMock.mockRejectedValue(
      apiError(409, {
        error: { code: "PROCEDURE_BOOK_REVISION_CONFLICT", details: { currentRevision: 9 } },
      }),
    );
    const props = await renderDialog();

    chooseFiles(yaml("book.yaml"));
    await submit();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));

    expect(props.onReload).toHaveBeenCalled();
  });

  it("413 이면 한 번에 보낼 수 있는 크기를 알려요", async () => {
    importMock.mockRejectedValue(apiError(413, { error: { code: "PAYLOAD_TOO_LARGE" } }));
    await renderDialog();

    chooseFiles(yaml("book.yaml"));
    await submit();

    expect(screen.getByText(/up to 1 MB at once/)).toBeInTheDocument();
  });

  it.each([
    [422, "PROCEDURE_BOOK_IMPORT_TIMEOUT", /Check for repeated keys or shorten the content/],
    [503, "SERVICE_UNAVAILABLE", /Try again in a moment/],
  ])("%i %s 면 다음에 할 일을 알리고 대화상자를 닫지 않아요", async (status, code, text) => {
    importMock.mockRejectedValue(apiError(status, { error: { code } }));
    const props = await renderDialog();

    chooseFiles(yaml("book.yaml"));
    await submit();

    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(props.onOpenChange).not.toHaveBeenCalled();
  });
});
