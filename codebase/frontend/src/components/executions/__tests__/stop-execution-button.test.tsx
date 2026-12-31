import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";

const stopMock = vi.fn();
vi.mock("@/lib/api/executions", () => ({
  executionsApi: { stop: (...args: unknown[]) => stopMock(...args) },
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (m: string) => toastSuccess(m),
    error: (m: string) => toastError(m),
  },
}));

import { StopExecutionButton } from "../stop-execution-button";

function setRole(role: "viewer" | "editor") {
  useWorkspaceStore.setState({
    workspaces: [{ id: "ws-1", name: "T", type: "team", slug: "t", role }],
    currentWorkspaceId: "ws-1",
    loaded: true,
  });
}

describe("StopExecutionButton", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
  });

  it("응답이 올 때까지 다시 누를 수 없고 받은 응답을 화면에 넘긴다", async () => {
    const stopped = { id: "e1", status: "cancelled" };
    let answer!: (value: unknown) => void;
    stopMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const onStopped = vi.fn();
    render(<StopExecutionButton executionId="e1" onStopped={onStopped} />);

    const button = screen.getByRole("button", { name: "Stop" });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    fireEvent.click(button);
    expect(stopMock).toHaveBeenCalledTimes(1);
    expect(stopMock).toHaveBeenCalledWith("e1");
    expect(onStopped).not.toHaveBeenCalled();

    answer(stopped);
    await waitFor(() => expect(button).toBeEnabled());
    expect(onStopped).toHaveBeenCalledExactlyOnceWith(stopped);
    expect(toastSuccess).toHaveBeenCalledWith("Execution stopped");
  });

  it("실패하면 알리고 다시 누를 수 있다", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stopMock.mockRejectedValue(new Error("422"));
    const onStopped = vi.fn();
    render(<StopExecutionButton executionId="e1" onStopped={onStopped} />);

    const button = screen.getByRole("button", { name: "Stop" });
    fireEvent.click(button);
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Failed to stop"),
    );
    expect(onStopped).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(button).toBeEnabled();
  });

  it("뷰어에게는 그리지 않는다", () => {
    setRole("viewer");
    render(<StopExecutionButton executionId="e1" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
