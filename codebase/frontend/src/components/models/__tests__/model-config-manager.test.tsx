import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ModelConfigManager } from "../model-config-manager";
import { en } from "@/lib/i18n/dict/en";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";

// Mock ModelCombobox so tests can inject a model value without the real combobox logic.
vi.mock("@/components/llm-config/model-combobox", () => ({
  ModelCombobox: ({
    value,
    onChange,
    placeholder,
  }: {
    value: string;
    onChange: (v: string) => void;
    placeholder?: string;
  }) => (
    <input
      data-testid="model-combobox"
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

// --- Navigation mock (for usePageParam) ---
const mockReplace = vi.fn();
let currentSearchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: mockReplace, back: vi.fn() }),
  usePathname: () => "/models",
  useSearchParams: () => currentSearchParams,
}));

// --- API mock ---
const createMock = vi.fn();
const updateMock = vi.fn();
const removeMock = vi.fn();
const setDefaultMock = vi.fn();
const testConnectionMock = vi.fn();
const getAllMock = vi.fn();

vi.mock("@/lib/api/model-configs", async (orig) => {
  const actual = await orig<typeof import("@/lib/api/model-configs")>();
  return {
    ...actual,
    modelConfigsApi: {
      getAll: (...args: unknown[]) => getAllMock(...args),
      list: vi.fn(),
      create: (...args: unknown[]) => createMock(...args),
      update: (...args: unknown[]) => updateMock(...args),
      remove: (...args: unknown[]) => removeMock(...args),
      setDefault: (...args: unknown[]) => setDefaultMock(...args),
      testConnection: (...args: unknown[]) => testConnectionMock(...args),
      listModels: vi.fn().mockResolvedValue([]),
      previewModels: vi.fn().mockResolvedValue([]),
    },
  };
});

// --- Toast mock ---
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

// ---- Helpers ----
function setupStore() {
  useWorkspaceStore.setState({
    workspaces: [{ id: "ws-1", name: "Test", type: "team", slug: "t", role: "editor" }],
    currentWorkspaceId: "ws-1",
    loaded: true,
  });
}

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

const EMPTY_PAGE = {
  data: [],
  pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 },
};

const SINGLE_CHAT_CONFIG = {
  data: [
    {
      id: "cfg-1",
      kind: "chat" as const,
      provider: "openai",
      name: "GPT-4o Production",
      apiKey: "sk-****abcd",
      baseUrl: null,
      defaultModel: "gpt-4o",
      defaultParams: { temperature: 0.7, max_tokens: 4096 },
      dimension: null,
      isDefault: true,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ],
  pagination: { page: 1, limit: 20, totalItems: 1, totalPages: 1 },
};

// ---- Tests ----
describe("ModelConfigManager — handleSave validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    setupStore();
    cleanup();
  });

  it("Save button is disabled when model is not set (spec §B.2)", async () => {
    getAllMock.mockResolvedValue(EMPTY_PAGE);

    await act(async () => {
      render(<ModelConfigManager kind="chat" />, { wrapper: createWrapper() });
    });

    // Open dialog
    fireEvent.click(screen.getByText("Add Model"));
    expect(screen.getByText("Add Model", { selector: "h2" })).toBeInTheDocument();

    // Save button should be disabled when model is empty
    const createBtn = screen.getByText("Create");
    expect(createBtn).toBeDisabled();
    expect(createMock).not.toHaveBeenCalled();
  });

  it("shows required-fields error when model is set but name is empty", async () => {
    getAllMock.mockResolvedValue(EMPTY_PAGE);
    const { toast } = await import("sonner");

    await act(async () => {
      render(<ModelConfigManager kind="chat" />, { wrapper: createWrapper() });
    });

    fireEvent.click(screen.getByText("Add Model"));

    // Set model so button is enabled, but leave name empty
    const modelInput = screen.getByTestId("model-combobox");
    fireEvent.change(modelInput, { target: { value: "gpt-4o" } });

    // Save button should now be enabled
    await waitFor(() => expect(screen.getByText("Create")).not.toBeDisabled());

    // Attempt save with model but no name/provider
    fireEvent.click(screen.getByText("Create"));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("required"));
    });
    expect(createMock).not.toHaveBeenCalled();
  });

  it("shows apiKey-required error when non-local provider has no key on create", async () => {
    getAllMock.mockResolvedValue(EMPTY_PAGE);
    const { toast } = await import("sonner");

    await act(async () => {
      render(<ModelConfigManager kind="chat" />, { wrapper: createWrapper() });
    });

    fireEvent.click(screen.getByText("Add Model"));

    // Set provider + name + model but leave apiKey empty
    const providerSelect = screen.getByDisplayValue("Select a provider");
    fireEvent.change(providerSelect, { target: { value: "openai" } });

    const nameInput = screen.getByPlaceholderText("e.g. GPT-4o Production");
    fireEvent.change(nameInput, { target: { value: "My Config" } });

    // Set model so the Save button is enabled
    const modelInput = screen.getByTestId("model-combobox");
    fireEvent.change(modelInput, { target: { value: "gpt-4o" } });

    await waitFor(() => expect(screen.getByText("Create")).not.toBeDisabled());
    fireEvent.click(screen.getByText("Create"));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("API Key"));
    });
    expect(createMock).not.toHaveBeenCalled();
  });

  it("does NOT require apiKey for tei provider (self-hosted)", async () => {
    getAllMock.mockResolvedValue(EMPTY_PAGE);
    createMock.mockResolvedValue({ id: "new-cfg" });

    await act(async () => {
      render(<ModelConfigManager kind="rerank" />, { wrapper: createWrapper() });
    });

    fireEvent.click(screen.getByText("Add Model"));

    const providerSelect = screen.getByDisplayValue("Select a provider");
    fireEvent.change(providerSelect, { target: { value: "tei" } });

    // Wait for showApiKey to become false (cohere → hidden, tei → shown is false for rerank non-cohere)
    await waitFor(() => {
      expect(screen.queryByPlaceholderText(/Enter API Key/)).toBeNull();
    });
  });
});

describe("ModelConfigManager — kind-based render branches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    setupStore();
    cleanup();
  });

  it("chat kind shows Temperature/MaxTokens params", async () => {
    getAllMock.mockResolvedValue(EMPTY_PAGE);

    await act(async () => {
      render(<ModelConfigManager kind="chat" />, { wrapper: createWrapper() });
    });

    fireEvent.click(screen.getByText("Add Model"));

    expect(screen.getByText("Temperature")).toBeInTheDocument();
    expect(screen.getByText("Max Tokens")).toBeInTheDocument();
    expect(screen.queryByText("Dimension")).toBeNull();
  });

  it("chat kind — anthropic provider: Temperature disabled with a hint, value kept (REQ-MODELS-007)", async () => {
    getAllMock.mockResolvedValue(EMPTY_PAGE);

    await act(async () => {
      render(<ModelConfigManager kind="chat" />, { wrapper: createWrapper() });
    });

    fireEvent.click(screen.getByText("Add Model"));

    const temperatureInput = screen.getByLabelText("Temperature");
    expect(temperatureInput).not.toBeDisabled();
    expect(screen.queryByText("Anthropic models don't receive Temperature.")).toBeNull();

    fireEvent.change(temperatureInput, { target: { value: "0.3" } });
    const providerSelect = screen.getByDisplayValue("Select a provider");
    fireEvent.change(providerSelect, { target: { value: "anthropic" } });

    await waitFor(() => {
      expect(screen.getByLabelText("Temperature")).toBeDisabled();
    });
    const hint = screen.getByText("Anthropic models don't receive Temperature.");
    expect(screen.getByLabelText("Temperature")).toHaveAttribute(
      "aria-describedby",
      hint.id,
    );
    expect(screen.getByLabelText("Temperature")).toHaveValue(0.3);

    fireEvent.change(screen.getByDisplayValue("Anthropic"), {
      target: { value: "openai" },
    });
    await waitFor(() => {
      expect(screen.getByLabelText("Temperature")).not.toBeDisabled();
    });
    expect(screen.getByLabelText("Temperature")).toHaveValue(0.3);
    expect(screen.queryByText("Anthropic models don't receive Temperature.")).toBeNull();
  });

  it("embedding kind shows Dimension field, not Temperature/MaxTokens", async () => {
    getAllMock.mockResolvedValue(EMPTY_PAGE);

    await act(async () => {
      render(<ModelConfigManager kind="embedding" />, { wrapper: createWrapper() });
    });

    fireEvent.click(screen.getByText("Add Model"));

    expect(screen.getByText("Dimension")).toBeInTheDocument();
    expect(screen.queryByText("Temperature")).toBeNull();
  });

  it("rerank kind — tei provider: API Key field hidden", async () => {
    getAllMock.mockResolvedValue(EMPTY_PAGE);

    await act(async () => {
      render(<ModelConfigManager kind="rerank" />, { wrapper: createWrapper() });
    });

    fireEvent.click(screen.getByText("Add Model"));

    const providerSelect = screen.getByDisplayValue("Select a provider");
    fireEvent.change(providerSelect, { target: { value: "tei" } });

    await waitFor(() => {
      expect(screen.queryByPlaceholderText(/Enter API Key/)).toBeNull();
    });
  });

  it("rerank kind — cohere provider: API Key field visible", async () => {
    getAllMock.mockResolvedValue(EMPTY_PAGE);

    await act(async () => {
      render(<ModelConfigManager kind="rerank" />, { wrapper: createWrapper() });
    });

    fireEvent.click(screen.getByText("Add Model"));

    const providerSelect = screen.getByDisplayValue("Select a provider");
    fireEvent.change(providerSelect, { target: { value: "cohere" } });

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/Enter API Key/)).toBeInTheDocument();
    });
  });

  it("rerank kind — Test button hidden in list row", async () => {
    getAllMock.mockResolvedValue({
      data: [
        {
          id: "r-1",
          kind: "rerank",
          provider: "tei",
          name: "My Reranker",
          apiKey: null,
          baseUrl: "http://localhost:8080",
          defaultModel: "bge-reranker-v2-m3",
          defaultParams: null,
          dimension: null,
          isDefault: true,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ],
      pagination: { page: 1, limit: 20, totalItems: 1, totalPages: 1 },
    });

    await act(async () => {
      render(<ModelConfigManager kind="rerank" />, { wrapper: createWrapper() });
    });

    await waitFor(() => {
      expect(screen.getByText("My Reranker")).toBeInTheDocument();
    });

    expect(screen.queryByText("Test")).toBeNull();
  });

  it("chat kind — Test button visible in list row", async () => {
    getAllMock.mockResolvedValue(SINGLE_CHAT_CONFIG);

    await act(async () => {
      render(<ModelConfigManager kind="chat" />, { wrapper: createWrapper() });
    });

    await waitFor(() => {
      expect(screen.getByText("GPT-4o Production")).toBeInTheDocument();
    });

    expect(screen.getByText("Test")).toBeInTheDocument();
  });

  it("table renders apiKey as masked bullets when present", async () => {
    getAllMock.mockResolvedValue(SINGLE_CHAT_CONFIG);

    await act(async () => {
      render(<ModelConfigManager kind="chat" />, { wrapper: createWrapper() });
    });

    await waitFor(() => {
      expect(screen.getByText("GPT-4o Production")).toBeInTheDocument();
    });

    // Should show masked value, NOT the real key
    expect(screen.getByText("••••••••")).toBeInTheDocument();
    expect(screen.queryByText("sk-****abcd")).toBeNull();
  });
});

describe("ModelConfigManager — delete flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    setupStore();
    cleanup();
  });

  it("delete confirm dialog appears and removal is called on confirm", async () => {
    getAllMock.mockResolvedValue(SINGLE_CHAT_CONFIG);
    removeMock.mockResolvedValue(undefined);

    await act(async () => {
      render(<ModelConfigManager kind="chat" />, { wrapper: createWrapper() });
    });

    await waitFor(() => {
      expect(screen.getByText("GPT-4o Production")).toBeInTheDocument();
    });

    // Click the trash icon button (aria-label="Delete" in row actions)
    const deleteBtn = screen.getByRole("button", { name: "Delete" });
    fireEvent.click(deleteBtn);

    expect(screen.getByText("Delete Model Config")).toBeInTheDocument();

    // Confirm deletion — use stable testid on the confirm button
    const confirmBtn = screen.getByTestId("confirm-modal-confirm-btn");
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(removeMock).toHaveBeenCalledWith("cfg-1");
    });
  });
});

describe("ModelConfigManager — embedding dimension payload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    setupStore();
    cleanup();
  });

  it("includes dimension in create payload when embedding kind and dimension is entered", async () => {
    getAllMock.mockResolvedValue(EMPTY_PAGE);
    createMock.mockResolvedValue({ id: "new-emb" });

    await act(async () => {
      render(<ModelConfigManager kind="embedding" />, { wrapper: createWrapper() });
    });

    fireEvent.click(screen.getByText("Add Model"));

    const providerSelect = screen.getByDisplayValue("Select a provider");
    fireEvent.change(providerSelect, { target: { value: "openai" } });

    const nameInput = screen.getByPlaceholderText("e.g. GPT-4o Production");
    fireEvent.change(nameInput, { target: { value: "My Embedding" } });

    const apiKeyInput = screen.getByPlaceholderText(/Enter API Key/);
    fireEvent.change(apiKeyInput, { target: { value: "test-key-1234" } });

    // Set model via the mocked ModelCombobox
    const modelInput = screen.getByTestId("model-combobox");
    fireEvent.change(modelInput, { target: { value: "text-embedding-3-small" } });

    const dimensionInput = screen.getByPlaceholderText("e.g. 1536 or 3072");
    fireEvent.change(dimensionInput, { target: { value: "1536" } });

    // Save button is enabled once model is set
    const saveBtn = screen.getByText("Create");
    await waitFor(() => expect(saveBtn).not.toBeDisabled());
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(createMock).toHaveBeenCalledWith(
        expect.objectContaining({ dimension: 1536 }),
      );
    });
  });
});

// OpenAI embedding dimension constants — avoid magic literals in assertions.
// text-embedding-3-small: 1536, text-embedding-3-large: 3072
const OPENAI_SMALL_DIM = 1536; // text-embedding-3-small
const OPENAI_LARGE_DIM = 3072; // text-embedding-3-large

describe("ModelConfigManager — embedding connection test dimension auto-detect", () => {
  const EMBEDDING_CONFIG_NO_DIM = {
    data: [
      {
        id: "emb-1",
        kind: "embedding" as const,
        provider: "openai",
        name: "My Embedding",
        apiKey: "sk-****abcd",
        baseUrl: null,
        defaultModel: "text-embedding-3-small",
        dimension: null,
        isDefault: false,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ],
    pagination: { page: 1, limit: 20, totalItems: 1, totalPages: 1 },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    setupStore();
    cleanup();
  });

  // ── 연결 실패 토스트 — **이 PR 이 고친 증상이 바로 여기서 보인다** ─────────────
  //
  // 백엔드가 `error`, 선언 DTO·API 클라이언트가 `message` 를 쓰던 동안 이 자리의
  // `result.message ?? ""` 가 빈 문자열을 집어 토스트가 `"Connection failed: "` 로
  // **콜론 뒤가 비어** 나갔다. 그런데 이 컴포넌트의 테스트는 `success: true` 케이스만
  // 셋 갖고 있었다 — 즉 사용자-가시 증상이 있는 층에 실패 경로 테스트가 **0건**이었고,
  // 백엔드 계약 테스트·API 클라이언트 픽스처 테스트는 이 파일을 로드하지 않으므로
  // 그 공백을 **원리적으로** 못 본다.
  it("failed test surfaces the reason in the toast (not an empty suffix)", async () => {
    getAllMock.mockResolvedValue(EMBEDDING_CONFIG_NO_DIM);
    testConnectionMock.mockResolvedValue({
      success: false,
      message: "Authentication failed. Please check your API key.",
    });
    const { toast } = await import("sonner");

    await act(async () => {
      render(<ModelConfigManager kind="embedding" />, {
        wrapper: createWrapper(),
      });
    });

    fireEvent.click(await screen.findByText("Test"));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "Connection failed: Authentication failed. Please check your API key.",
      );
    });
    // 실패 경로는 차원 저장까지 가지 않는다 — 성공 케이스와 갈리는 지점.
    expect(updateMock).not.toHaveBeenCalled();
  });

  // 대조군 — 이름이 어긋나면 접미가 빈다. 위 단언이 `stringContaining("Connection failed")`
  // 같은 느슨한 형태였다면 **버그가 있는 채로도 통과**했다(그게 종전 상태다).
  it("[대조군] 사유 필드가 비면 토스트 접미도 빈다", async () => {
    getAllMock.mockResolvedValue(EMBEDDING_CONFIG_NO_DIM);
    testConnectionMock.mockResolvedValue({ success: false });
    const { toast } = await import("sonner");

    await act(async () => {
      render(<ModelConfigManager kind="embedding" />, {
        wrapper: createWrapper(),
      });
    });

    fireEvent.click(await screen.findByText("Test"));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Connection failed: ");
    });
  });

  it("persists detected dimension and shows it in the toast on successful test", async () => {
    getAllMock.mockResolvedValue(EMBEDDING_CONFIG_NO_DIM);
    testConnectionMock.mockResolvedValue({ success: true, dimension: OPENAI_SMALL_DIM });
    updateMock.mockResolvedValue({ id: "emb-1" });
    const { toast } = await import("sonner");

    await act(async () => {
      render(<ModelConfigManager kind="embedding" />, {
        wrapper: createWrapper(),
      });
    });

    fireEvent.click(await screen.findByText("Test"));

    await waitFor(() => {
      // detected dimension is persisted back to the config via PATCH (best-effort)
      expect(updateMock).toHaveBeenCalledWith("emb-1", { dimension: OPENAI_SMALL_DIM });
    });
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringContaining(String(OPENAI_SMALL_DIM)),
    );
  });

  it("does not persist when detected dimension equals stored dimension", async () => {
    getAllMock.mockResolvedValue({
      ...EMBEDDING_CONFIG_NO_DIM,
      data: [{ ...EMBEDDING_CONFIG_NO_DIM.data[0], dimension: OPENAI_SMALL_DIM }],
    });
    testConnectionMock.mockResolvedValue({ success: true, dimension: OPENAI_SMALL_DIM });
    const { toast } = await import("sonner");

    await act(async () => {
      render(<ModelConfigManager kind="embedding" />, {
        wrapper: createWrapper(),
      });
    });

    fireEvent.click(await screen.findByText("Test"));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringContaining(String(OPENAI_SMALL_DIM)),
      );
    });
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("still reports success when dimension auto-persist fails (e.g. permission)", async () => {
    getAllMock.mockResolvedValue(EMBEDDING_CONFIG_NO_DIM);
    testConnectionMock.mockResolvedValue({ success: true, dimension: OPENAI_LARGE_DIM });
    updateMock.mockRejectedValue(new Error("403 Forbidden"));
    const { toast } = await import("sonner");

    await act(async () => {
      render(<ModelConfigManager kind="embedding" />, {
        wrapper: createWrapper(),
      });
    });

    fireEvent.click(await screen.findByText("Test"));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringContaining(String(OPENAI_LARGE_DIM)),
      );
    });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("renders the dimension field read-only when editing a config that already has a dimension", async () => {
    getAllMock.mockResolvedValue({
      ...EMBEDDING_CONFIG_NO_DIM,
      data: [{ ...EMBEDDING_CONFIG_NO_DIM.data[0], dimension: OPENAI_SMALL_DIM }],
    });

    await act(async () => {
      render(<ModelConfigManager kind="embedding" />, {
        wrapper: createWrapper(),
      });
    });

    fireEvent.click(await screen.findByLabelText("Edit"));

    const dimensionInput = screen.getByPlaceholderText("e.g. 1536 or 3072");
    expect(dimensionInput).toHaveValue(OPENAI_SMALL_DIM);
    expect(dimensionInput).toHaveAttribute("readonly");
  });

  it("renders the dimension field writable when editing a config with no dimension (INFO #15)", async () => {
    // dimension=null のとき readOnly でないことを検証 (INFO #15 — 反対ケース).
    getAllMock.mockResolvedValue(EMBEDDING_CONFIG_NO_DIM); // dimension: null

    await act(async () => {
      render(<ModelConfigManager kind="embedding" />, {
        wrapper: createWrapper(),
      });
    });

    fireEvent.click(await screen.findByLabelText("Edit"));

    const dimensionInput = screen.getByPlaceholderText("e.g. 1536 or 3072");
    expect(dimensionInput).toHaveValue(null); // no saved dimension
    expect(dimensionInput).not.toHaveAttribute("readonly");
  });
});

// 범위를 벗어난 `?page=` 는 마지막 페이지로 옮기고 0건이면 그대로 둔다(CLE-T-4D54B5).
describe("ModelConfigManager — 범위를 벗어난 ?page=", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setupStore();
    currentSearchParams = new URLSearchParams("page=99&keep=1");
    cleanup();
  });

  it.each([
    ["3페이지까지 있으면 3페이지로 옮긴다", 45, 3, [["/models?page=3&keep=1"]]],
    ["0건이면 주소를 그대로 둔다", 0, 0, []],
  ])("%s", async (_label, totalItems, totalPages, calls) => {
    getAllMock.mockResolvedValue({
      data: [],
      pagination: { page: 99, limit: 20, totalItems, totalPages },
    });
    await act(async () => {
      render(<ModelConfigManager kind="chat" />, { wrapper: createWrapper() });
    });
    await screen.findByText(en.models.noConfigs);
    expect(mockReplace.mock.calls).toEqual(calls);
  });
});
