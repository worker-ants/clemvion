import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { useQuery, QueryClient } from "@tanstack/react-query";

import { Providers } from "../providers";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { dismissSaveFailure, notifySaveFailure } from "@/lib/stores/save-failure";

// switchWorkspace 는 이제 /switch 로 토큰을 재발급받은 뒤 currentWorkspaceId 를 갱신한다.
// 그 API 호출을 스텁해 전환이 성공적으로 완료되게 한다(캐시 무효화 구독 트리거).
vi.mock("@/lib/api/auth", () => ({
  switchWorkspaceApi: vi.fn().mockResolvedValue(undefined),
}));

const WORKSPACE_A = {
  id: "ws-a",
  name: "A",
  type: "personal" as const,
  slug: "a",
  role: "owner" as const,
};

const WORKSPACE_B = {
  id: "ws-b",
  name: "B",
  type: "team" as const,
  slug: "b",
  role: "editor" as const,
};

function Probe({
  onRender,
  responder,
}: {
  onRender: (data: string | undefined) => void;
  responder: () => Promise<string>;
}) {
  const query = useQuery<string>({
    queryKey: ["probe"],
    queryFn: responder,
    staleTime: Infinity,
  });
  onRender(query.data);
  return null;
}

describe("Providers workspace switch invalidation", () => {
  let resetSpy: ReturnType<typeof vi.spyOn>;
  let cancelSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    useWorkspaceStore.setState({
      workspaces: [WORKSPACE_A, WORKSPACE_B],
      currentWorkspaceId: WORKSPACE_A.id,
      loaded: true,
    });
    resetSpy = vi.spyOn(QueryClient.prototype, "resetQueries");
    cancelSpy = vi.spyOn(QueryClient.prototype, "cancelQueries");
  });

  afterEach(() => {
    cleanup();
    useWorkspaceStore.getState().reset();
    vi.restoreAllMocks();
  });

  it("resets active queries so the currently-open page loses stale data immediately", async () => {
    const onRender = vi.fn();
    let resolveFetch: ((value: string) => void) | null = null;
    const responder = vi.fn(async () => {
      if (resolveFetch) {
        return new Promise<string>((resolve) => {
          resolveFetch = resolve;
        });
      }
      return "A-data";
    });

    render(
      <Providers>
        <Probe onRender={onRender} responder={responder} />
      </Providers>,
    );

    await waitFor(() => {
      expect(onRender).toHaveBeenCalledWith("A-data");
    });

    // 다음 fetch는 응답을 보류시켜, reset 직후의 중간 상태를 관찰
    resolveFetch = () => {};

    await act(async () => {
      await useWorkspaceStore.getState().switchWorkspace(WORKSPACE_B.id);
    });

    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(resetSpy).toHaveBeenCalledTimes(1);

    // reset 직후, refetch가 아직 끝나지 않은 상태에서 Probe의 data는 undefined여야 한다.
    // (= 열린 페이지에서 이전 workspace의 목록이 즉시 사라진다)
    await waitFor(() => {
      expect(onRender.mock.calls.at(-1)?.[0]).toBeUndefined();
    });
  });

  it("does not reset cache when workspace id is set to the same value", async () => {
    const onRender = vi.fn();
    render(
      <Providers>
        <Probe onRender={onRender} responder={async () => "A-data"} />
      </Providers>,
    );

    await waitFor(() => expect(onRender).toHaveBeenCalledWith("A-data"));
    resetSpy.mockClear();
    cancelSpy.mockClear();

    await act(async () => {
      useWorkspaceStore.getState().switchWorkspace(WORKSPACE_A.id);
    });

    expect(resetSpy).not.toHaveBeenCalled();
    expect(cancelSpy).not.toHaveBeenCalled();
  });

  it("does not reset cache on initial workspace load (null → id)", async () => {
    useWorkspaceStore.setState({
      workspaces: [WORKSPACE_A, WORKSPACE_B],
      currentWorkspaceId: null,
      loaded: false,
    });

    const onRender = vi.fn();
    render(
      <Providers>
        <Probe onRender={onRender} responder={async () => "A-data"} />
      </Providers>,
    );
    await waitFor(() => expect(onRender).toHaveBeenCalledWith("A-data"));
    resetSpy.mockClear();
    cancelSpy.mockClear();

    await act(async () => {
      useWorkspaceStore.setState({
        currentWorkspaceId: WORKSPACE_A.id,
        loaded: true,
      });
    });

    expect(resetSpy).not.toHaveBeenCalled();
    expect(cancelSpy).not.toHaveBeenCalled();
  });
});

// 실제 sonner 로 본다. 토스트를 닫는 길이 sonner 와 `Providers` 두 곳에 있어 mock 으로는 확인할 수 없다.
describe("Providers 와 저장 실패 토스트", () => {
  const sent = {
    nodes: [{ id: "n-1", type: "code", label: "정리" }],
    edges: [],
  };
  const rejected = (field: string) => ({
    isAxiosError: true,
    response: {
      status: 400,
      data: {
        error: {
          code: "VALIDATION_ERROR",
          message: "Input validation failed",
          details: [{ field, message: "bad", code: "INVALID_FIELD" }],
        },
      },
    },
  });

  beforeEach(() => {
    useLocaleStore.setState({ locale: "ko" });
    render(
      <Providers>
        <p>화면</p>
      </Providers>,
    );
  });
  // sonner 는 닫은 토스트를 200ms 뒤 `setTimeout` 으로 지우고, 언마운트해도 그 타이머를 취소하지 않는다.
  // 기다리지 않고 정리하면 타이머가 jsdom 이 내려간 뒤에 돌아 `window is not defined` 로 실행이 실패한다.
  // 닫기 버튼을 누르면 sonner 와 `Providers` 가 타이머를 하나씩 건다. 앞 타이머가 토스트를 지운 뒤에도
  // 뒤 타이머가 남으므로 토스트가 사라진 다음 200ms 보다 길게 한 번 더 기다린다.
  afterEach(async () => {
    act(() => dismissSaveFailure());
    await waitFor(() =>
      expect(document.querySelector("[data-sonner-toast]")).toBeNull(),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
    cleanup();
  });

  it("「노드 보기」를 눌러도 이유가 남고 닫기 버튼으로 닫힌다", async () => {
    const viewNode = vi.fn();
    act(() => notifySaveFailure(rejected("nodes[0].type"), sent, { workflowId: "wf-1", workflowName: "주문 처리", viewNode }));
    expect(await screen.findByText("저장하지 못했어요")).toBeInTheDocument();
    expect(screen.getByText("정리: bad")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "노드 보기" }));
    expect(viewNode).toHaveBeenCalledExactlyOnceWith("n-1");
    // 닫히는 토스트는 사라지는 동안에도 글자가 남는다. 그래서 글자가 아니라 닫히는 중인지를 본다.
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(
      screen.getByText("정리: bad").closest("[data-sonner-toast]"),
    ).toHaveAttribute("data-removed", "false");

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    await waitFor(() =>
      expect(screen.queryByText("정리: bad")).not.toBeInTheDocument(),
    );
  });

  it("다시 실패하면 같은 토스트가 새 이유로 바뀌고 앞 이유의 버튼은 사라진다", async () => {
    act(() => notifySaveFailure(rejected("nodes[0].type"), sent, { workflowId: "wf-1", workflowName: "주문 처리", viewNode: vi.fn() }));
    expect(
      await screen.findByRole("button", { name: "노드 보기" }),
    ).toBeInTheDocument();

    act(() => notifySaveFailure(rejected("name"), sent, { workflowId: "wf-1", workflowName: "주문 처리", viewNode: vi.fn() }));
    expect(await screen.findByText("name: bad")).toBeInTheDocument();
    expect(screen.queryByText("정리: bad")).not.toBeInTheDocument();
    expect(screen.getAllByText("저장하지 못했어요")).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "노드 보기" }),
    ).not.toBeInTheDocument();
  });
});
