/** 임베딩 테스트 버튼의 실패 문구. NERV Task CLE-T-PRB4D3. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocaleStore } from "@/lib/stores/locale-store";

const probeMock = vi.fn();
vi.mock("@/lib/api/knowledge-bases", () => ({
  knowledgeBasesApi: { probeEmbedding: (...args: unknown[]) => probeMock(...args) },
}));

import { EmbeddingTestButton } from "../embedding-test-button";

describe("EmbeddingTestButton — 실패 문구", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "ko" });
  });
  afterEach(() => cleanup());

  async function failWith(error: unknown) {
    probeMock.mockRejectedValue(error);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EmbeddingTestButton embeddingModel="text-embedding-3-small" />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button"));
    return screen.findByText(/^테스트 실패:/);
  }

  it("에러 봉투의 문구를 보인다", async () => {
    const result = await failWith({
      message: "Request failed with status code 400",
      response: {
        status: 400,
        data: { error: { code: "SOME_CODE", message: "model not found" } },
      },
    });
    expect(result).toHaveTextContent("테스트 실패: model not found");
  });

  it("응답이 없으면 axios 의 영문 문구 대신 기본 문구를 보인다", async () => {
    const result = await failWith(new Error("Network Error"));
    expect(result).toHaveTextContent("테스트 실패: 오류가 발생했어요");
  });
});
