import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocaleStore } from "@/lib/stores/locale-store";

const { getEntities, getRelations } = vi.hoisted(() => ({
  getEntities: vi.fn(),
  getRelations: vi.fn(),
}));

vi.mock("@/lib/api/knowledge-bases", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/lib/api/knowledge-bases")>();
  return {
    ...original,
    knowledgeBasesApi: {
      ...original.knowledgeBasesApi,
      getEntities,
      getRelations,
    },
  };
});

import { EntityList } from "../entity-list";
import { RelationList } from "../relation-list";

function page(data: unknown[], totalPages = 1) {
  return {
    data,
    pagination: { page: 1, limit: 20, totalItems: data.length, totalPages },
  };
}

const entity = {
  id: "e-1",
  name: "alice",
  displayName: "Alice",
  type: "person",
  mentionCount: 3,
};

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return client;
}

/** 다시 불러오기를 끝내고, react-query 가 다음 틱으로 미룬 화면 갱신까지 기다린다. */
async function refetchAndFlush(client: QueryClient) {
  await act(async () => {
    await client.refetchQueries();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useLocaleStore.setState({ locale: "en" });
  getEntities.mockResolvedValue(page([entity], 3));
  getRelations.mockResolvedValue(page([]));
});

describe("EntityList", () => {
  it("처음에는 등장 많은 순으로 부르고 유형은 보내지 않는다", async () => {
    renderWithClient(<EntityList kbId="kb-1" />);
    expect(await screen.findByText("Alice")).toBeInTheDocument();
    expect(getEntities).toHaveBeenCalledExactlyOnceWith("kb-1", {
      page: 1,
      limit: 20,
      search: undefined,
      type: undefined,
      sort: "mention_count",
      order: "desc",
    });
  });

  it("유형을 고르면 그 유형으로 첫 페이지를 부른다", async () => {
    renderWithClient(<EntityList kbId="kb-1" />);
    await screen.findByText("Alice");
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    await waitFor(() =>
      expect(getEntities).toHaveBeenLastCalledWith(
        "kb-1",
        expect.objectContaining({ page: 2 }),
      ),
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Type filter" }), {
      target: { value: "concept" },
    });
    await waitFor(() =>
      expect(getEntities).toHaveBeenLastCalledWith(
        "kb-1",
        expect.objectContaining({ page: 1, type: "concept" }),
      ),
    );
  });

  it.each([
    ["Name", "name"],
    ["Type", "type"],
  ])("정렬 %s 을 고르면 sort=%s asc 로 첫 페이지를 부른다", async (label, sort) => {
    renderWithClient(<EntityList kbId="kb-1" />);
    await screen.findByText("Alice");
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    await waitFor(() =>
      expect(getEntities).toHaveBeenLastCalledWith(
        "kb-1",
        expect.objectContaining({ page: 2 }),
      ),
    );

    const select = screen.getByRole("combobox", { name: "Sort" });
    const option = screen.getByRole<HTMLOptionElement>("option", {
      name: label,
    });
    fireEvent.change(select, { target: { value: option.value } });
    await waitFor(() =>
      expect(getEntities).toHaveBeenLastCalledWith(
        "kb-1",
        expect.objectContaining({ page: 1, sort, order: "asc" }),
      ),
    );
  });

  it("불러오지 못하면 빈 목록 안내 대신 오류를 보여 준다", async () => {
    getEntities.mockRejectedValue(new Error("400"));
    renderWithClient(<EntityList kbId="kb-1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Failed to load entities",
    );
    expect(screen.queryByText(/No entities yet/)).toBeNull();
  });

  it("목록이 보이는 상태에서 다시 불러오기에 실패하면 보던 목록을 남긴다", async () => {
    const client = renderWithClient(<EntityList kbId="kb-1" />);
    await screen.findByText("Alice");
    getEntities.mockRejectedValue(new Error("500"));
    await refetchAndFlush(client);
    expect(client.getQueryCache().getAll()[0].state.status).toBe("error");
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("RelationList", () => {
  it("관계가 없으면 빈 목록 안내를 보여 준다", async () => {
    renderWithClient(<RelationList kbId="kb-1" />);
    expect(await screen.findByText("No relations yet.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("불러오지 못하면 빈 목록 안내 대신 오류를 보여 준다", async () => {
    getRelations.mockRejectedValue(new Error("500"));
    renderWithClient(<RelationList kbId="kb-1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Failed to load relations",
    );
    expect(screen.queryByText("No relations yet.")).toBeNull();
  });

  it("목록이 보이는 상태에서 다시 불러오기에 실패하면 보던 목록을 남긴다", async () => {
    const client = renderWithClient(<RelationList kbId="kb-1" />);
    await screen.findByText("No relations yet.");
    getRelations.mockRejectedValue(new Error("500"));
    await refetchAndFlush(client);
    expect(client.getQueryCache().getAll()[0].state.status).toBe("error");
    expect(screen.getByText("No relations yet.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
