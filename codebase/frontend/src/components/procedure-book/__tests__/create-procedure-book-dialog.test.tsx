import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { apiError, BOOK_ID, createWrapper, makeBook } from "./procedure-book-fixtures";

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "team-1" }),
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const createMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api/procedure-books")>();
  return {
    ...actual,
    procedureBooksApi: {
      ...actual.procedureBooksApi,
      create: (...args: unknown[]) => createMock(...args),
    },
  };
});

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
          details: { errors: [{ file: "book.yaml", line: 2, path: "procedures", message: "배열이어야 해요" }] },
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

    expect(screen.getByTestId("definition-errors")).toHaveTextContent("배열이어야 해요");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
  });
});
