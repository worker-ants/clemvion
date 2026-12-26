import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const getMock = vi.fn();

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: (...args: unknown[]) => getMock(...args) },
}));

import { workflowOptionsQuery } from "@/lib/api/workflows";
import { useWorkflowOptions } from "../use-web-chat";

// SOP 에이전트 노드 설정도 워크플로우 목록을 캐시에 둔다. 이 창의 값은 배열이고 그쪽은 `{ items }` 라서
// 같은 키를 쓰면 나중에 연 화면이 다른 모양을 읽고 깨진다.
it("SOP 에이전트 노드 설정의 워크플로우 목록과 캐시를 나눠 써요", async () => {
  getMock.mockResolvedValue({ data: { data: [{ id: "w1", name: "w1" }] } });
  const client = new QueryClient();
  const { result } = renderHook(() => useWorkflowOptions(), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));

  expect(client.getQueryData(workflowOptionsQuery.queryKey)).toBeUndefined();
});
