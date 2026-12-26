import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { NodeResult } from "@/lib/stores/execution-store";
import type { SopTraceEvent } from "@/lib/sop-trace/sop-trace-events";
import { useSopTraceStore } from "@/lib/stores/sop-trace-store";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { SopTraceTab } from "../sop-trace-tab";

const { listAll } = vi.hoisted(() => ({ listAll: vi.fn() }));
vi.mock("@/lib/api/sop-trace", () => ({
  sopTraceApi: { listAll },
}));

const EXEC = "exec-1";
const SESSION = "11111111-1111-4111-8111-111111111111";
const NODE_EXEC = "22222222-2222-4222-8222-222222222222";

let nextAt = 0;
function ev(
  id: number,
  type: string,
  turnIndex: number,
  data: Record<string, unknown> = {},
  caseId: string | null = null,
): SopTraceEvent {
  nextAt += 1;
  return {
    id,
    type,
    executionId: EXEC,
    nodeId: "sop-1",
    nodeExecutionId: NODE_EXEC,
    sessionId: SESSION,
    turnIndex,
    caseId,
    bookId: "book-1",
    bookVersion: 3,
    at: new Date(Date.UTC(2026, 11, 11, 0, 0, nextAt)).toISOString(),
    data,
  };
}

function sopResult(outputData: unknown = null): NodeResult {
  return {
    nodeExecutionId: NODE_EXEC,
    nodeId: "sop-1",
    nodeLabel: "SOP",
    nodeType: "sop_agent",
    nodeCategory: "ai",
    status: "running",
    outputData,
  } as NodeResult;
}

// 노드 출력은 `{ config, output, meta }` 구조다(output-shape.ts 「unwrapNodeOutput」).
const finishedOutput = {
  config: {},
  output: {
    result: {
      sessionId: SESSION,
      endReason: "handoff",
      definitionVersion: 3,
      turnCount: 2,
      cases: [
        { caseId: "c-1", concept: "주문 취소", status: "done" },
        { caseId: "c-2", concept: "배송 조회", status: "handed_off" },
      ],
      handoff: { reason: "tool_failed" },
      principal: { userId: "u-1" },
    },
  },
};

const turn1 = [
  ev(1, "turn_start", 1, {
    input: { kind: "message", text: "주문 취소하고 배송도 알려 주세요" },
    identity: { userId: "u-1", verified: true, method: "token" },
  }),
  ev(2, "llm", 1, { op: "classify", model: "m-1", usage: { input: 10, output: 5 }, durationMs: 40, callIndex: 0 }),
  ev(3, "case", 1, { status: "active", concept: "주문 취소" }, "c-1"),
  ev(4, "acquire", 1, { field: "orderId", ok: true, source: "llm-composed", value: "O-9" }, "c-1"),
  ev(5, "tool_call", 1, {
    contractId: "cafe24.order.cancel",
    operation: "cancelOrder",
    ok: true,
    durationMs: 120,
    dryRun: true,
  }, "c-1"),
  ev(6, "reply", 1, { text: "주문을 취소했어요" }),
  ev(7, "turn_end", 1, { reason: "replied", timings: { totalMs: 300 } }),
];

const turn2 = [
  ev(8, "turn_start", 2, { input: { kind: "message", text: "배송은요?" } }),
  ev(9, "case", 2, { status: "active", concept: "배송 조회" }, "c-2"),
  ev(10, "tool_call", 2, {
    contractId: "cafe24.shipment.get",
    ok: false,
    errorClass: "upstream",
    code: "503",
  }, "c-2"),
  ev(11, "handoff", 2, { reason: "tool_failed" }),
  ev(12, "turn_end", 2, { reason: "handoff" }),
  ev(13, "node_end", 2, { port: "handoff", handoffReason: "tool_failed", turns: 2 }),
];

describe("SopTraceTab", () => {
  beforeEach(() => {
    listAll.mockReset();
    useSopTraceStore.getState().reset();
    useLocaleStore.setState({ locale: "ko" });
  });

  it("처음 열 때 조회 API 로 대화의 이벤트를 읽어 머리와 턴을 보인다", async () => {
    listAll.mockResolvedValue([...turn1, ...turn2]);
    render(<SopTraceTab executionId={EXEC} result={sopResult(finishedOutput)} />);

    await screen.findByTestId("sop-trace-tab");
    expect(listAll).toHaveBeenCalledWith(EXEC, { sessionId: SESSION });

    const header = screen.getByTestId("sop-trace-header");
    expect(header).toHaveTextContent("v3");
    expect(header).toHaveTextContent("처리 넘김");
    expect(header).toHaveTextContent("서비스 호출 실패");
    expect(header).toHaveTextContent("검증된 고객");

    expect(screen.getByTestId("sop-trace-turn-1")).toHaveTextContent(
      "주문 취소하고 배송도 알려 주세요",
    );
    expect(screen.getByTestId("sop-trace-turn-1")).toHaveTextContent("주문을 취소했어요");
    // 마지막 턴은 펼쳐져 있고 끝에 처리 넘김 · 노드 종료가 강조된다.
    const highlights = within(screen.getByTestId("sop-trace-turn-2")).getByTestId(
      "sop-trace-highlights",
    );
    expect(highlights).toHaveTextContent("처리 넘김: 서비스 호출 실패");
    expect(highlights).toHaveTextContent("노드 종료");
  });

  it("턴을 펼치면 다섯 묶음 중 기록이 있는 묶음과 출처 · AI 표시 · 모의 응답 표시가 보인다", async () => {
    listAll.mockResolvedValue([...turn1, ...turn2]);
    const user = userEvent.setup();
    render(<SopTraceTab executionId={EXEC} result={sopResult(finishedOutput)} />);

    const turnEl = await screen.findByTestId("sop-trace-turn-1");
    expect(within(turnEl).queryByTestId("sop-trace-bundle-tools")).toBeNull();
    await user.click(within(turnEl).getByRole("button", { name: /턴 1 단계 펼치기/ }));

    expect(within(turnEl).getByTestId("sop-trace-bundle-cases")).toBeInTheDocument();
    const values = within(turnEl).getByTestId("sop-trace-bundle-values");
    expect(values).toHaveTextContent("orderId = O-9");
    expect(within(values).getByTestId("sop-trace-source-chip")).toHaveTextContent("AI 작성");
    expect(within(values).getByTestId("sop-trace-ai-made")).toBeInTheDocument();
    const tools = within(turnEl).getByTestId("sop-trace-bundle-tools");
    expect(tools).toHaveTextContent("cafe24.order.cancel");
    expect(within(tools).getByTestId("sop-trace-mocked")).toHaveTextContent("모의 응답");
    // classify LLM 호출은 그 뒤의 요청 건 묶음에 붙는다.
    expect(within(turnEl).getByTestId("sop-trace-bundle-cases")).toHaveTextContent("classify");
  });

  it("요청 건 필터를 고르면 그 건의 기록이 있는 턴만 남는다", async () => {
    listAll.mockResolvedValue([...turn1, ...turn2]);
    const user = userEvent.setup();
    render(<SopTraceTab executionId={EXEC} result={sopResult(finishedOutput)} />);
    await screen.findByTestId("sop-trace-tab");

    await user.click(screen.getByRole("button", { name: /배송 조회/ }));
    expect(screen.queryByTestId("sop-trace-turn-1")).toBeNull();
    expect(screen.getByTestId("sop-trace-turn-2")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "전체" }));
    expect(screen.getByTestId("sop-trace-turn-1")).toBeInTheDocument();
  });

  it("담당자의 결정으로 시작한 턴은 고객 입력으로 보이지 않고 요청 건 칩에 승인 결과를 보인다", async () => {
    listAll.mockResolvedValue([
      ev(1, "turn_start", 1, { input: { kind: "confirmation", decision: "confirm" } }),
      ev(2, "case", 1, { status: "awaiting_approval", concept: "주문 취소" }, "c-1"),
      ev(3, "approval", 1, { approvalRequestId: "ar-1", status: "pending" }, "c-1"),
      ev(4, "case", 1, { status: "awaiting_approval", concept: "환불" }, "c-2"),
      ev(5, "approval", 1, { approvalRequestId: "ar-2", status: "pending" }, "c-2"),
      ev(6, "turn_end", 1, { reason: "awaiting_approval" }),
      ev(7, "turn_start", 2, { input: { kind: "approval", approvalRequestId: "ar-1", decision: "rejected" } }),
      ev(8, "case", 2, { status: "cancelled", prev: "awaiting_approval" }, "c-1"),
      ev(9, "approval", 2, { approvalRequestId: "ar-1", status: "rejected" }, "c-1"),
      ev(10, "turn_end", 2, { reason: "awaiting_approval" }),
    ]);
    render(<SopTraceTab executionId={EXEC} result={sopResult()} />);

    const turn = await screen.findByTestId("sop-trace-turn-2");
    expect(turn).toHaveTextContent("승인 결정: 거절");
    expect(turn).not.toHaveTextContent("고객: ");
    expect(within(turn).getByTestId("sop-trace-bundle-validation")).toHaveTextContent(
      "고객 요청 승인: 거절",
    );

    const filter = screen.getByRole("group", { name: "요청 건 필터" });
    expect(within(filter).getByRole("button", { name: /주문 취소/ })).toHaveTextContent(
      "주문 취소 · 취소 · 승인 결과: 거절",
    );
    // 기다리는 동안에는 상태가 이미 「승인 대기」라 승인 결과를 덧붙이지 않는다.
    expect(within(filter).getByRole("button", { name: /환불/ }).textContent).toBe("환불 · 승인 대기");
  });

  it("대화 중 WebSocket 으로 온 이벤트를 id 중복 없이 덧붙인다", async () => {
    listAll.mockResolvedValue(turn1);
    render(<SopTraceTab executionId={EXEC} result={sopResult({ config: {}, output: { result: { sessionId: SESSION } } })} />);
    await screen.findByTestId("sop-trace-turn-1");
    expect(screen.queryByTestId("sop-trace-turn-2")).toBeNull();

    act(() => {
      // 이미 받은 7번이 섞여 와도 한 번만 보인다.
      useSopTraceStore.getState().append(EXEC, [turn1[6], ...turn2.slice(0, 2)]);
    });
    expect(screen.getByTestId("sop-trace-turn-2")).toHaveTextContent("배송은요?");
    expect(useSopTraceStore.getState().eventsByExecution[EXEC]).toHaveLength(9);
  });

  it("다른 대화의 이벤트는 보이지 않는다", async () => {
    listAll.mockResolvedValue([]);
    render(<SopTraceTab executionId={EXEC} result={sopResult({ config: {}, output: { result: { sessionId: SESSION } } })} />);
    await screen.findByTestId("sop-trace-empty");
    act(() => {
      useSopTraceStore.getState().append(EXEC, [
        { ...ev(50, "turn_start", 1, { input: { kind: "message", text: "남의 대화" } }), sessionId: "33333333-3333-4333-8333-333333333333" },
      ]);
    });
    expect(screen.getByTestId("sop-trace-empty")).toHaveTextContent("아직 기록이 없어요");
  });

  it("대화 ID 가 아직 없으면 노드 실행 ID 로 읽는다", async () => {
    listAll.mockResolvedValue(turn1);
    render(<SopTraceTab executionId={EXEC} result={sopResult(null)} />);
    await screen.findByTestId("sop-trace-turn-1");
    expect(listAll).toHaveBeenCalledWith(EXEC, { nodeExecutionId: NODE_EXEC });
  });

  it("재구독 보충 요청이 오면 그때의 마지막 id 뒤로 다시 읽는다", async () => {
    listAll.mockResolvedValueOnce(turn1);
    render(<SopTraceTab executionId={EXEC} result={sopResult({ config: {}, output: { result: { sessionId: SESSION } } })} />);
    await screen.findByTestId("sop-trace-turn-1");

    listAll.mockResolvedValueOnce(turn2.slice(0, 2));
    act(() => {
      useSopTraceStore.getState().requestResync(EXEC);
    });
    await screen.findByTestId("sop-trace-turn-2");
    expect(listAll).toHaveBeenLastCalledWith(EXEC, { sessionId: SESSION, afterId: 7 });
  });

  it("보충 읽기가 실패해도 받은 턴을 유지하고 에러를 보이지 않는다", async () => {
    listAll.mockResolvedValueOnce(turn1);
    render(<SopTraceTab executionId={EXEC} result={sopResult({ config: {}, output: { result: { sessionId: SESSION } } })} />);
    await screen.findByTestId("sop-trace-turn-1");

    listAll.mockRejectedValueOnce(new Error("resync boom"));
    act(() => {
      useSopTraceStore.getState().requestResync(EXEC);
    });
    await waitFor(() => expect(listAll).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("sop-trace-turn-1")).toBeInTheDocument();
    expect(screen.queryByText("추적 기록을 불러오지 못했어요.")).toBeNull();
  });

  it("첫 읽기 중 언마운트하면 늦은 응답을 store 에 합치지 않는다", async () => {
    let resolve!: (v: SopTraceEvent[]) => void;
    listAll.mockReturnValueOnce(new Promise<SopTraceEvent[]>((r) => { resolve = r; }));
    const { unmount } = render(
      <SopTraceTab executionId={EXEC} result={sopResult({ config: {}, output: { result: { sessionId: SESSION } } })} />,
    );
    await waitFor(() => expect(listAll).toHaveBeenCalledTimes(1));
    unmount();
    await act(async () => {
      resolve(turn1);
    });
    expect(useSopTraceStore.getState().eventsByExecution[EXEC] ?? []).toHaveLength(0);
  });

  it("executionId 가 바뀌면 이전 실행의 늦은 응답을 버린다", async () => {
    let resolve!: (v: SopTraceEvent[]) => void;
    listAll.mockReturnValueOnce(new Promise<SopTraceEvent[]>((r) => { resolve = r; }));
    const output = { config: {}, output: { result: { sessionId: SESSION } } };
    const { rerender } = render(<SopTraceTab executionId={EXEC} result={sopResult(output)} />);
    await waitFor(() => expect(listAll).toHaveBeenCalledTimes(1));

    listAll.mockResolvedValueOnce([]);
    rerender(<SopTraceTab executionId="exec-2" result={sopResult(output)} />);
    await screen.findByTestId("sop-trace-empty");
    await act(async () => {
      resolve(turn1);
    });
    expect(useSopTraceStore.getState().eventsByExecution[EXEC] ?? []).toHaveLength(0);
    expect(screen.queryByTestId("sop-trace-turn-1")).toBeNull();
    expect(useSopTraceStore.getState().eventsByExecution["exec-2"] ?? []).toHaveLength(0);
  });

  it("보충 요청마다 그때의 마지막 id 로 afterId 를 갱신하고 같은 차수는 다시 읽지 않는다", async () => {
    listAll.mockResolvedValueOnce(turn1);
    render(<SopTraceTab executionId={EXEC} result={sopResult({ config: {}, output: { result: { sessionId: SESSION } } })} />);
    await screen.findByTestId("sop-trace-turn-1");

    listAll.mockResolvedValueOnce(turn2.slice(0, 2));
    act(() => {
      useSopTraceStore.getState().requestResync(EXEC);
    });
    await screen.findByTestId("sop-trace-turn-2");
    expect(listAll).toHaveBeenCalledTimes(2);
    expect(listAll).toHaveBeenLastCalledWith(EXEC, { sessionId: SESSION, afterId: 7 });

    listAll.mockResolvedValueOnce(turn2.slice(2, 4));
    act(() => {
      useSopTraceStore.getState().requestResync(EXEC);
    });
    await waitFor(() => expect(listAll).toHaveBeenCalledTimes(3));
    expect(listAll).toHaveBeenLastCalledWith(EXEC, { sessionId: SESSION, afterId: 9 });

    // 이벤트만 더해져 다시 그려져도 새 보충 읽기는 없다.
    await act(async () => {
      useSopTraceStore.getState().append(EXEC, turn2.slice(4));
    });
    // 덧붙임으로 다시 그려진 뒤 effect 가 돌 틈을 준다. 그 사이 새 보충 읽기가 나가면 아래 단언이 잡는다.
    await act(async () => {});
    expect(listAll).toHaveBeenCalledTimes(3);
  });

  it("읽기에 실패하면 다시 불러오기를 보인다", async () => {
    listAll.mockRejectedValueOnce(new Error("boom"));
    const user = userEvent.setup();
    render(<SopTraceTab executionId={EXEC} result={sopResult(finishedOutput)} />);
    await screen.findByText("추적 기록을 불러오지 못했어요.");

    listAll.mockResolvedValueOnce(turn1);
    await user.click(screen.getByRole("button", { name: "다시 불러오기" }));
    await waitFor(() => expect(screen.getByTestId("sop-trace-turn-1")).toBeInTheDocument());
  });

  it("LLM 호출 기록을 펼치면 노드 출력의 턴 디버그에서 요청과 응답을 보인다", async () => {
    listAll.mockResolvedValue(turn1);
    const user = userEvent.setup();
    const output = {
      ...finishedOutput,
      meta: {
        turnDebug: [
          {
            turnIndex: 1,
            llmCalls: [
              { requestPayload: { prompt: "분류해 주세요" }, responsePayload: { concept: "주문 취소" }, durationMs: 40 },
            ],
          },
        ],
      },
    };
    render(<SopTraceTab executionId={EXEC} result={sopResult(output)} />);
    const turnEl = await screen.findByTestId("sop-trace-turn-1");
    // 턴 1 이 마지막 턴이라 이미 펼쳐져 있다.
    await user.click(within(turnEl).getByRole("button", { name: "호출 기록 보기" }));
    expect(turnEl).toHaveTextContent("분류해 주세요");
    expect(turnEl).toHaveTextContent("주문 취소");
  });
});
