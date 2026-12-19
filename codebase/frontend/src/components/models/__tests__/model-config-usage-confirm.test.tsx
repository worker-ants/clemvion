import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ModelConfigManager } from "../model-config-manager";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import type {
  ModelConfigKind,
  ModelConfigUsage,
} from "@/lib/api/model-configs";

// 근거: NERV `CLE-AI-MODELS` 「SOP 절차집이 쓰는 설정」, REQ-MODELS-039.
// 절차집이 쓰는 임베딩 설정을 지우거나 프로바이더 · Base URL · 기본 모델을 바꿔 저장하기 전에 확인 창을 띄운다.

vi.mock("@/components/llm-config/model-combobox", () => ({
  ModelCombobox: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (v: string) => void;
  }) => (
    <input
      data-testid="model-combobox"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/models",
  useSearchParams: () => new URLSearchParams(),
}));

const updateMock = vi.fn();
const removeMock = vi.fn();
const getAllMock = vi.fn();
const usagesMock = vi.fn();

vi.mock("@/lib/api/model-configs", async (orig) => {
  const actual = await orig<typeof import("@/lib/api/model-configs")>();
  return {
    ...actual,
    modelConfigsApi: {
      ...actual.modelConfigsApi,
      getAll: (...args: unknown[]) => getAllMock(...args),
      update: (...args: unknown[]) => updateMock(...args),
      remove: (...args: unknown[]) => removeMock(...args),
      usages: (...args: unknown[]) => usagesMock(...args),
    },
  };
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const CONFIG_ID = "emb-1";
const BOOKS: ModelConfigUsage[] = [
  { procedureBookId: "b-1", procedureBookName: "Exchange steps", version: 2 },
  { procedureBookId: "b-2", procedureBookName: "Refund steps", version: 5 },
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function renderManager(kind: ModelConfigKind = "embedding") {
  getAllMock.mockResolvedValue({
    data: [
      {
        id: CONFIG_ID,
        kind,
        provider: "local",
        name: "Embed server",
        apiKey: null,
        baseUrl: "http://embed-a:8080/v1",
        defaultModel: "bge-m3",
        dimension: null,
        isDefault: true,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ],
    pagination: { page: 1, limit: 20, totalItems: 1, totalPages: 1 },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ModelConfigManager kind={kind} />
    </QueryClientProvider>,
  );
  await screen.findByText("Embed server");
}

beforeEach(() => {
  vi.clearAllMocks();
  useLocaleStore.setState({ locale: "en" });
  useWorkspaceStore.setState({
    workspaces: [
      { id: "ws-1", name: "Test", type: "team", slug: "t", role: "editor" },
    ],
    currentWorkspaceId: "ws-1",
    loaded: true,
  });
  updateMock.mockResolvedValue({});
  removeMock.mockResolvedValue(undefined);
  usagesMock.mockResolvedValue(BOOKS);
});

describe("deleting an embedding config", () => {
  const confirmButton = () => screen.getByTestId("confirm-modal-confirm-btn");

  async function openDelete() {
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByText("Delete Model Config");
  }

  it("lists the procedure books and the recovery steps, then deletes on confirm", async () => {
    await renderManager();
    await openDelete();

    expect(await screen.findByText("Exchange steps")).toBeInTheDocument();
    expect(screen.getByText("Refund steps")).toBeInTheDocument();
    expect(screen.getByText("v5")).toBeInTheDocument();
    expect(
      screen.getByText(/latest approved version uses this config: 2/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/If you delete this config, stored embeddings/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/approve the procedure books again/),
    ).toBeInTheDocument();
    expect(usagesMock).toHaveBeenCalledWith(CONFIG_ID);
    expect(removeMock).not.toHaveBeenCalled();

    fireEvent.click(confirmButton());
    await waitFor(() => expect(removeMock).toHaveBeenCalledWith(CONFIG_ID));
  });

  it("keeps the confirm button disabled until the list arrives", async () => {
    const list = deferred<ModelConfigUsage[]>();
    usagesMock.mockReturnValue(list.promise);
    await renderManager();
    await openDelete();

    expect(screen.getByText(/Checking whether procedure books/)).toBeVisible();
    expect(confirmButton()).toBeDisabled();

    list.resolve([]);
    await waitFor(() => expect(confirmButton()).toBeEnabled());
    expect(
      screen.queryByText(/Checking whether procedure books/),
    ).not.toBeInTheDocument();
  });

  it("shows only the plain message when no procedure book uses the config", async () => {
    usagesMock.mockResolvedValue([]);
    await renderManager();
    await openDelete();

    await waitFor(() => expect(confirmButton()).toBeEnabled());
    expect(
      screen.getByText("Delete this model config? This cannot be undone."),
    ).toBeInTheDocument();
    expect(screen.queryByText("How to recover")).not.toBeInTheDocument();
  });

  it("says the list could not be loaded and still deletes on confirm", async () => {
    usagesMock.mockRejectedValue(new Error("boom"));
    await renderManager();
    await openDelete();

    expect(
      await screen.findByText(/Couldn't check whether procedure books/),
    ).toBeInTheDocument();
    expect(screen.getByText("How to recover")).toBeInTheDocument();

    fireEvent.click(confirmButton());
    await waitFor(() => expect(removeMock).toHaveBeenCalledWith(CONFIG_ID));
  });

  it("does not delete when cancelled", async () => {
    await renderManager();
    await openDelete();
    await screen.findByText("Exchange steps");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByText("Delete Model Config")).not.toBeInTheDocument();
    expect(removeMock).not.toHaveBeenCalled();
  });

  it.each(["chat", "rerank"] as const)(
    "does not look up procedure books for a %s config",
    async (kind) => {
      await renderManager(kind);
      await openDelete();

      expect(confirmButton()).toBeEnabled();
      expect(usagesMock).not.toHaveBeenCalled();
    },
  );

  it("looks the list up again each time the dialog opens", async () => {
    await renderManager();
    await openDelete();
    await screen.findByText("Exchange steps");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByText("Delete Model Config")).not.toBeInTheDocument(),
    );

    // 창을 닫은 사이에 Exchange steps 가 다른 설정으로 다시 승인됐다.
    const list = deferred<ModelConfigUsage[]>();
    usagesMock.mockReturnValue(list.promise);
    await openDelete();
    expect(usagesMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Exchange steps")).not.toBeInTheDocument();
    expect(confirmButton()).toBeDisabled();

    list.resolve([BOOKS[1]]);
    expect(await screen.findByText("Refund steps")).toBeInTheDocument();
    expect(screen.queryByText("Exchange steps")).not.toBeInTheDocument();
    expect(confirmButton()).toBeEnabled();
  });
});

describe("saving an embedding config", () => {
  const SAVE_ANYWAY = "Save anyway";

  async function openEdit() {
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await screen.findByText("Edit Model");
  }
  const setModel = (value: string) =>
    fireEvent.change(screen.getByTestId("model-combobox"), {
      target: { value },
    });
  const setBaseUrl = (value: string) =>
    fireEvent.change(screen.getByDisplayValue("http://embed-a:8080/v1"), {
      target: { value },
    });
  const setProvider = (value: string) =>
    fireEvent.change(screen.getByRole("combobox"), { target: { value } });
  const save = () =>
    fireEvent.click(screen.getByRole("button", { name: "Update" }));

  it("asks before saving a new default model and sends the same values on confirm", async () => {
    await renderManager();
    await openEdit();
    setModel("bge-large");
    save();

    const dialog = await screen.findByRole("dialog", {
      name: "Check before you save",
    });
    expect(within(dialog).getByText("Refund steps")).toBeInTheDocument();
    expect(
      within(dialog).getByText(/You can also restore the original model/),
    ).toBeInTheDocument();
    expect(usagesMock).toHaveBeenCalledWith(CONFIG_ID);
    expect(updateMock).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: SAVE_ANYWAY }));
    await waitFor(() =>
      expect(updateMock).toHaveBeenCalledWith(
        CONFIG_ID,
        expect.objectContaining({
          provider: "local",
          defaultModel: "bge-large",
          baseUrl: "http://embed-a:8080/v1",
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByText("Edit Model")).not.toBeInTheDocument(),
    );
  });

  it.each([
    ["the base URL", () => setBaseUrl("http://embed-b:8080/v1")],
    ["the provider", () => setProvider("azure")],
  ])("shows the endpoint guidance when %s changes", async (_title, change) => {
    await renderManager();
    await openEdit();
    change();
    save();

    const dialog = await screen.findByRole("dialog", {
      name: "Check before you save",
    });
    expect(
      within(dialog).getByText(/If the same model answers, nothing changes/),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/Restore the original values/),
    ).toBeInTheDocument();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("shows the combined guidance when the model and the base URL change", async () => {
    await renderManager();
    await openEdit();
    setModel("bge-large");
    setBaseUrl("http://embed-b:8080/v1");
    save();

    const dialog = await screen.findByRole("dialog", {
      name: "Check before you save",
    });
    expect(
      within(dialog).getByText(
        /You can also restore all the values you changed/,
      ),
    ).toBeInTheDocument();
  });

  it("goes back to the form with the entered values when cancelled", async () => {
    await renderManager();
    await openEdit();
    setModel("bge-large");
    save();

    const dialog = await screen.findByRole("dialog", {
      name: "Check before you save",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(
        screen.queryByText("Check before you save"),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("model-combobox")).toHaveValue("bge-large");
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("saves without asking when only the name, API key or dimension changes", async () => {
    await renderManager();
    await openEdit();
    fireEvent.change(screen.getByDisplayValue("Embed server"), {
      target: { value: "Renamed" },
    });
    fireEvent.change(screen.getByPlaceholderText(/Enter only to change/), {
      target: { value: "new-key" },
    });
    fireEvent.change(screen.getByPlaceholderText("e.g. 1536 or 3072"), {
      target: { value: "1024" },
    });
    save();

    await waitFor(() =>
      expect(updateMock).toHaveBeenCalledWith(
        CONFIG_ID,
        expect.objectContaining({
          name: "Renamed",
          apiKey: "new-key",
          dimension: 1024,
        }),
      ),
    );
    expect(usagesMock).not.toHaveBeenCalled();
  });

  it("saves without asking when no procedure book uses the config", async () => {
    usagesMock.mockResolvedValue([]);
    await renderManager();
    await openEdit();
    setModel("bge-large");
    save();

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Check before you save")).not.toBeInTheDocument();
  });

  it("says the list could not be loaded and still saves on confirm", async () => {
    usagesMock.mockRejectedValue(new Error("boom"));
    await renderManager();
    await openEdit();
    setModel("bge-large");
    save();

    const dialog = await screen.findByRole("dialog", {
      name: "Check before you save",
    });
    expect(
      within(dialog).getByText(/Couldn't check whether procedure books/),
    ).toBeInTheDocument();
    expect(updateMock).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: SAVE_ANYWAY }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
  });

  it("drops the save when the form is closed before the list arrives", async () => {
    const list = deferred<ModelConfigUsage[]>();
    usagesMock.mockReturnValue(list.promise);
    await renderManager();
    await openEdit();
    setModel("bge-large");
    save();
    await waitFor(() => expect(usagesMock).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Update" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    list.resolve([]);
    await list.promise;
    await new Promise((r) => setTimeout(r, 0));

    expect(updateMock).not.toHaveBeenCalled();
    expect(screen.queryByText("Check before you save")).not.toBeInTheDocument();

    // 다시 열면 저장 버튼이 조회 중으로 남아 있지 않다.
    await openEdit();
    expect(screen.getByRole("button", { name: "Update" })).toBeEnabled();
  });

  it("does not look up procedure books for a chat config", async () => {
    await renderManager("chat");
    await openEdit();
    setModel("another-model");
    save();

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(usagesMock).not.toHaveBeenCalled();
  });
});
