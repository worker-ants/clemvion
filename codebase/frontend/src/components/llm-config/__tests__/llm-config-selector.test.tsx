import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { LlmConfigSelector } from "../llm-config-selector";
import { modelConfigsApi } from "@/lib/api/model-configs";

vi.mock("@/lib/api/model-configs", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/model-configs")>(
    "@/lib/api/model-configs",
  );
  return {
    ...actual,
    modelConfigsApi: {
      // selector 는 `list()` 만 호출한다. `list()` 는 내부 구현 세부사항(apiClient.get
      // 직접 호출)을 캡슐화하므로 테스트에서는 `list` 만 mock 하면 충분하다.
      list: vi.fn(),
    },
  };
});

// 기본 dictionary 가 한국어이므로 정규식이 ko/en 둘 다 매치하도록 작성한다.
// 별도 i18n provider 가 없어도 테스트가 안정적으로 돌아가도록 useT 를 mock 처리.
vi.mock("@/lib/i18n", () => ({
  useT:
    () =>
    (key: string, vars?: Record<string, string | number>): string => {
      switch (key) {
        case "nodeConfigs.llmConfigSelector.label":
          return "LLM Provider";
        case "nodeConfigs.llmConfigSelector.defaultOption":
          return "Default provider";
        case "nodeConfigs.llmConfigSelector.defaultOptionWithResolved":
          return `Default provider (currently: ${String(vars?.name ?? "")})`;
        case "nodeConfigs.llmConfigSelector.noDefaultHint":
          return "No workspace default LLM is configured.";
        default:
          return key;
      }
    },
}));

function wrap(ui: ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

const baseConfig = {
  kind: "chat" as const,
  provider: "openai",
  apiKey: "***",
  defaultModel: "gpt-4o",
  defaultParams: {},
  isDefault: false,
  createdAt: "2026-05-01T00:00:00Z",
  updatedAt: "2026-05-01T00:00:00Z",
};

describe("LlmConfigSelector", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows the resolved default LLM name on the empty option when a default exists", async () => {
    (modelConfigsApi.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...baseConfig, id: "c1", name: "Prod OpenAI", isDefault: true },
      { ...baseConfig, id: "c2", name: "Backup", isDefault: false },
    ]);

    wrap(<LlmConfigSelector value="" onChange={vi.fn()} />);

    await waitFor(() => {
      const options = screen.getAllByRole("option") as HTMLOptionElement[];
      expect(options.length).toBe(3);
      expect(options[0].value).toBe("");
      expect(options[0].textContent).toMatch(/Prod OpenAI/);
    });

    const options = screen.getAllByRole("option") as HTMLOptionElement[];
    expect(options[0].textContent).toMatch(/현재|currently/i);
  });

  it("falls back to the bare default label and shows the no-default hint when no default exists", async () => {
    (modelConfigsApi.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...baseConfig, id: "c1", name: "Custom", isDefault: false },
    ]);

    wrap(<LlmConfigSelector value="" onChange={vi.fn()} />);

    await waitFor(() => {
      const options = screen.getAllByRole("option");
      expect(options[0].textContent).not.toMatch(/currently|현재/i);
      expect(
        screen.getByText(/workspace default LLM|워크스페이스 기본 LLM/i),
      ).toBeInTheDocument();
    });
  });

  it("does not show the no-default hint when a specific config is selected", async () => {
    (modelConfigsApi.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...baseConfig, id: "c1", name: "Custom", isDefault: false },
    ]);

    wrap(<LlmConfigSelector value="c1" onChange={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole("option", { name: /Custom/i })).toBeInTheDocument();
    });

    expect(
      screen.queryByText(/workspace default LLM|워크스페이스 기본 LLM/i),
    ).not.toBeInTheDocument();
  });

  it("replaces the empty option label and hides the no-default hint when emptyOptionLabel is given", async () => {
    // SOP 에이전트 노드의 응답 작성용 모델 설정처럼 빈 값이 "워크스페이스 기본"이 아니라
    // "다른 필드 값을 따른다"는 뜻일 때 쓴다(CLE-NODE-SOP-CONFIG 「설정 필드」 replyLlmConfigId).
    (modelConfigsApi.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...baseConfig, id: "c1", name: "Custom", isDefault: false },
    ]);

    wrap(
      <LlmConfigSelector
        value=""
        onChange={vi.fn()}
        emptyOptionLabel="Use the decision model config"
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByRole("option")).toHaveLength(2);
    });
    const options = screen.getAllByRole("option") as HTMLOptionElement[];
    expect(options[0].value).toBe("");
    expect(options[0].textContent).toBe("Use the decision model config");
    expect(
      screen.queryByText(/workspace default LLM|워크스페이스 기본 LLM/i),
    ).not.toBeInTheDocument();
  });

  it("links the label to the select so the field has an accessible name", async () => {
    (modelConfigsApi.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    wrap(<LlmConfigSelector value="" onChange={vi.fn()} label="Decision model config" />);

    expect(
      screen.getByRole("combobox", { name: "Decision model config" }),
    ).toBeInTheDocument();
  });

  it("does not flash the no-default hint while the query is still loading", async () => {
    // 쿼리가 영원히 pending 상태인 상황 — isLoading=true 동안 hint 가
    // 깜빡이지 않아야 한다.
    (modelConfigsApi.list as ReturnType<typeof vi.fn>).mockReturnValue(
      new Promise(() => {
        /* never resolves */
      }),
    );

    wrap(<LlmConfigSelector value="" onChange={vi.fn()} />);

    expect(
      screen.queryByText(/workspace default LLM|워크스페이스 기본 LLM/i),
    ).not.toBeInTheDocument();
  });
});
