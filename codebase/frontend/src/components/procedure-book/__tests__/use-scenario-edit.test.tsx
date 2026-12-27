import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { SopScenario } from "@/lib/api/sop-scenarios";
import { BOOK_ID, createWrapper } from "./procedure-book-fixtures";
import { makeDefinition, makeResult, makeScenario } from "./scenario-fixtures";

const toastSuccess = vi.fn();
vi.mock("sonner", async () =>
  (await import("./procedure-book-fixtures")).mockSonnerModule({ success: () => toastSuccess, error: () => vi.fn() }),
);

const updateMock = vi.fn();
vi.mock("@/lib/api/sop-scenarios", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api/sop-scenarios")>();
  return {
    ...actual,
    sopScenariosApi: { ...actual.sopScenariosApi, update: (...args: unknown[]) => updateMock(...args) },
  };
});

import { useScenarioEdit } from "../use-scenario-edit";

const stable = { bookId: BOOK_ID, canEdit: true, onSaved: vi.fn(), onDirtyChange: vi.fn() };

function setup(scenario = makeScenario()) {
  return renderHook((props: { scenario: SopScenario }) => useScenarioEdit({ ...stable, ...props }), {
    initialProps: { scenario },
    wrapper: createWrapper(),
  });
}

const theirs = makeScenario({ revision: 2, name: "Theirs", definition: makeDefinition({ now: "2026-12-26T10:00:00+09:00" }) });

describe("useScenarioEdit", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(cleanup);

  it("고친 것이 없으면 다른 사람이 저장한 새 revision 을 바로 보인다", () => {
    const { result, rerender } = setup();
    const { generation } = result.current;
    rerender({ scenario: theirs });
    expect(result.current.name).toBe("Theirs");
    expect(result.current.definition).toEqual(theirs.definition);
    expect(result.current.generation).toBe(generation + 1);
    expect(result.current.dirty).toBe(false);
  });

  it("고친 것이 있으면 새 revision 이 와도 적던 내용을 두고 저장할 때 읽은 revision 을 보낸다", async () => {
    updateMock.mockResolvedValue(makeScenario({ revision: 3, name: "Mine" }));
    const { result, rerender } = setup();
    act(() => result.current.setName("Mine"));
    rerender({ scenario: theirs });
    expect(result.current.name).toBe("Mine");
    expect(result.current.definition).toEqual(makeDefinition());

    act(() => result.current.save());
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock.mock.calls[0][2]).toMatchObject({ name: "Mine", expectedRevision: 1 });
  });

  it("저장하는 동안 채우기를 부르면 아무것도 바꾸지 않는다", async () => {
    let finish!: (saved: SopScenario) => void;
    updateMock.mockReturnValue(new Promise<SopScenario>((resolve) => (finish = resolve)));
    const { result } = setup();
    const [turn] = makeResult().turns;
    act(() => result.current.setName("Mine"));
    act(() => result.current.save());
    await waitFor(() => expect(result.current.isSaving).toBe(true));

    act(() => result.current.fill(0, turn));
    expect(result.current.definition).toEqual(makeDefinition());
    expect(toastSuccess).not.toHaveBeenCalled();

    await act(async () => finish(makeScenario({ revision: 2, name: "Mine" })));
    await waitFor(() => expect(result.current.isSaving).toBe(false));
    act(() => result.current.fill(0, turn));
    expect(result.current.definition.turns[0].expect).toMatchObject({ turnEnd: "asking" });
  });
});
