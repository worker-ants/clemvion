import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  useExecutionStore,
  findReconcilableOptimisticIdx,
  isWaitingRowSelected,
  selectAwaitingLastTurnRetry,
  selectShouldPoll,
  selectSortedNodeResults,
  selectStoreExecutionFinished,
  shouldUpdateStatus,
} from "../execution-store";
import type {
  ConversationItem,
  NodeResult,
  NodeStatusInfo,
} from "../execution-store";

function makeResult(overrides: Partial<NodeResult> = {}): NodeResult {
  return {
    nodeId: "n1",
    nodeLabel: "Node 1",
    nodeType: "action",
    nodeCategory: "logic",
    status: "completed",
    outputData: null,
    ...overrides,
  };
}

const initialState = {
  executionId: null,
  status: "idle" as const,
  nodeStatuses: new Map(),
  nodeResults: [],
  nodeResultIndexByExecId: new Map(),
  lastIndexByNodeId: new Map(),
  firstNoExecIdIndexByNodeId: new Map(),
  startedAt: null,
  waitingNodeId: null,
  waitingFormConfig: null,
  selectedResultNodeId: null,
  conversationMessages: [],
  conversationCoverage: null,
  selectedConversationItemIndex: null,
  isWaitingAiResponse: false,
};

describe("useExecutionStore", () => {
  beforeEach(() => {
    useExecutionStore.setState(initialState);
  });

  it("has correct initial state", () => {
    const state = useExecutionStore.getState();
    expect(state.executionId).toBeNull();
    expect(state.status).toBe("idle");
    expect(state.nodeStatuses.size).toBe(0);
    expect(state.nodeResults).toEqual([]);
    expect(state.startedAt).toBeNull();
    expect(state.waitingNodeId).toBeNull();
    expect(state.waitingFormConfig).toBeNull();
    expect(state.selectedResultNodeId).toBeNull();
  });

  describe("startExecution", () => {
    it("sets executionId, status, and startedAt", () => {
      useExecutionStore.getState().startExecution("exec-1");

      const state = useExecutionStore.getState();
      expect(state.executionId).toBe("exec-1");
      expect(state.status).toBe("running");
      expect(state.startedAt).toBeTruthy();
      expect(state.nodeStatuses.size).toBe(0);
      expect(state.nodeResults).toEqual([]);
      expect(state.waitingNodeId).toBeNull();
      expect(state.waitingFormConfig).toBeNull();
      expect(state.selectedResultNodeId).toBeNull();
    });

    it("resets previous results when starting new execution", () => {
      useExecutionStore.getState().addNodeResult(makeResult({ outputData: { foo: "bar" } }));
      expect(useExecutionStore.getState().nodeResults).toHaveLength(1);

      useExecutionStore.getState().startExecution("exec-2");
      expect(useExecutionStore.getState().nodeResults).toEqual([]);
    });

    // spec/conventions/conversation-thread.md §9.7.1 — startExecution 은 conversation
    // snapshot 묶음까지 클리어한다 (completeExecution / failExecution 과 다른 정책)
    it("clears conversationMessages on new execution (only lifecycle that resets it)", () => {
      useExecutionStore.getState().setConversationMessages([
        { type: "user", content: "previous run", turnIndex: 1 },
      ], null);
      expect(useExecutionStore.getState().conversationMessages).toHaveLength(1);

      useExecutionStore.getState().startExecution("exec-2");
      expect(useExecutionStore.getState().conversationMessages).toEqual([]);
    });
  });

  // §7 인-에디터 실행 히스토리 — 과거 실행 적재용 reset
  describe("startHistoryView", () => {
    it("sets executionId + 과거 startedAt 보존 + per-execution 상태 리셋", () => {
      useExecutionStore.getState().addNodeResult(makeResult());
      useExecutionStore.getState().setConversationMessages([
        { type: "user", content: "stale", turnIndex: 1 },
      ], null);

      useExecutionStore
        .getState()
        .startHistoryView("hist-1", "2026-06-15T10:00:00.000Z");

      const state = useExecutionStore.getState();
      expect(state.executionId).toBe("hist-1");
      // status 는 applyExecutionSnapshot 이 terminal/waiting 으로 덮어쓰기 전의
      // transient 'running' (드로어가 idle 이 아니어서 표시되도록).
      expect(state.status).toBe("running");
      // startExecution 과 달리 startedAt 은 now 가 아니라 과거 실행 시작 시각.
      expect(state.startedAt).toBe("2026-06-15T10:00:00.000Z");
      expect(state.nodeResults).toEqual([]);
      expect(state.nodeStatuses.size).toBe(0);
      expect(state.conversationMessages).toEqual([]);
      expect(state.selectedResultNodeId).toBeNull();
    });
  });

  describe("updateNodeStatus", () => {
    it("sets status for a node", () => {
      const info: NodeStatusInfo = { status: "running" };
      useExecutionStore.getState().updateNodeStatus("node-1", info);

      const statuses = useExecutionStore.getState().nodeStatuses;
      expect(statuses.get("node-1")).toEqual(info);
    });

    it("updates existing node status", () => {
      useExecutionStore.getState().updateNodeStatus("node-1", { status: "running" });
      useExecutionStore.getState().updateNodeStatus("node-1", { status: "completed", duration: 150 });

      const statuses = useExecutionStore.getState().nodeStatuses;
      expect(statuses.get("node-1")?.status).toBe("completed");
      expect(statuses.get("node-1")?.duration).toBe(150);
    });

    it("tracks multiple nodes independently", () => {
      useExecutionStore.getState().updateNodeStatus("node-1", { status: "completed" });
      useExecutionStore.getState().updateNodeStatus("node-2", { status: "running" });

      const statuses = useExecutionStore.getState().nodeStatuses;
      expect(statuses.get("node-1")?.status).toBe("completed");
      expect(statuses.get("node-2")?.status).toBe("running");
    });
  });

  describe("addNodeResult", () => {
    it("adds a result to the list", () => {
      const result = makeResult({ outputData: { data: "test" } });
      useExecutionStore.getState().addNodeResult(result);

      expect(useExecutionStore.getState().nodeResults).toHaveLength(1);
      expect(useExecutionStore.getState().nodeResults[0]).toEqual(result);
    });

    it("appends multiple results", () => {
      useExecutionStore.getState().addNodeResult(makeResult({ nodeId: "n1", nodeLabel: "A" }));
      useExecutionStore.getState().addNodeResult(makeResult({ nodeId: "n2", nodeLabel: "B" }));

      expect(useExecutionStore.getState().nodeResults).toHaveLength(2);
    });

    it("updates existing result for same nodeId instead of duplicating", () => {
      useExecutionStore.getState().addNodeResult(makeResult({ nodeId: "n1", nodeType: "table", outputData: { v: 1 } }));
      useExecutionStore.getState().addNodeResult(makeResult({ nodeId: "n1", nodeType: "table", outputData: { v: 2 } }));

      const results = useExecutionStore.getState().nodeResults;
      expect(results).toHaveLength(1);
      expect(results[0].outputData).toEqual({ v: 2 });
    });

    it("preserves inputData when merging with a result that lacks it", () => {
      // First result from polling includes inputData
      useExecutionStore.getState().addNodeResult(makeResult({
        nodeId: "n1",
        outputData: { v: 1 },
        inputData: { key: "value" },
      }));

      // Second result from WS event lacks inputData
      useExecutionStore.getState().addNodeResult(makeResult({
        nodeId: "n1",
        outputData: { v: 2 },
      }));

      const results = useExecutionStore.getState().nodeResults;
      expect(results).toHaveLength(1);
      expect(results[0].outputData).toEqual({ v: 2 });
      expect(results[0].inputData).toEqual({ key: "value" });
    });

    it("updates inputData when new result provides it", () => {
      useExecutionStore.getState().addNodeResult(makeResult({
        nodeId: "n1",
        inputData: { old: true },
      }));

      useExecutionStore.getState().addNodeResult(makeResult({
        nodeId: "n1",
        inputData: { new: true },
      }));

      const results = useExecutionStore.getState().nodeResults;
      expect(results[0].inputData).toEqual({ new: true });
    });

    it("preserves parentNodeExecutionId when a later update omits it", () => {
      // NODE_STARTED carries the parent link; later NODE_COMPLETED / waiting
      // events may omit it. Collapsing the link back to undefined would pop
      // the node out of its Sub-Workflow card.
      useExecutionStore.getState().addNodeResult(
        makeResult({
          nodeExecutionId: "child-1",
          nodeId: "n1",
          parentNodeExecutionId: "workflow-node-1",
        }),
      );
      useExecutionStore.getState().addNodeResult(
        makeResult({
          nodeExecutionId: "child-1",
          nodeId: "n1",
          status: "completed",
        }),
      );
      const results = useExecutionStore.getState().nodeResults;
      expect(results[0].parentNodeExecutionId).toBe("workflow-node-1");
    });

    it("overwrites parentNodeExecutionId when a newer event provides one", () => {
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeExecutionId: "child-1", nodeId: "n1" }),
      );
      useExecutionStore.getState().addNodeResult(
        makeResult({
          nodeExecutionId: "child-1",
          nodeId: "n1",
          parentNodeExecutionId: "workflow-node-1",
        }),
      );
      const results = useExecutionStore.getState().nodeResults;
      expect(results[0].parentNodeExecutionId).toBe("workflow-node-1");
    });

    // Timeline-ordering 회귀 (워크플로 첫 노드의 NODE_STARTED 가 ws subscribe
    // 완료 전 emit 되어 손실되고, 사용자 입력 대기 중 EXECUTION_WAITING_FOR_INPUT
    // 이 첫 도달 이벤트가 되는 race window 시나리오. 이전에는 startedAt 이
    // undefined 인 row 가 timeline 마지막으로 정렬됐다).
    it("ranks waiting-only result with startedAt before later-arriving rows", () => {
      // 카테고리 선택 (첫 노드) — NODE_STARTED 놓침, waiting payload 가 첫 이벤트.
      useExecutionStore.getState().addNodeResult(
        makeResult({
          nodeExecutionId: "n1-ne",
          nodeId: "n1",
          status: "waiting_for_input",
          startedAt: "2026-05-08T15:28:53.487Z",
        }),
      );
      // 사용자 클릭 후 도달한 후속 노드들.
      useExecutionStore.getState().addNodeResult(
        makeResult({
          nodeExecutionId: "n2-ne",
          nodeId: "n2",
          startedAt: "2026-05-08T15:28:54.834Z",
        }),
      );
      useExecutionStore.getState().addNodeResult(
        makeResult({
          nodeExecutionId: "n3-ne",
          nodeId: "n3",
          startedAt: "2026-05-08T15:28:55.615Z",
        }),
      );
      // 정렬은 store 가 아니라 selectSortedNodeResults accessor 가 담당한다
      // (store 의 nodeResults 는 도착순 유지). 단언 의미는 보존: 시간순.
      const ids = selectSortedNodeResults(
        useExecutionStore.getState().nodeResults,
      ).map((r) => r.nodeId);
      expect(ids).toEqual(["n1", "n2", "n3"]);
    });

    it("waiting-only result without startedAt sinks to the timeline end (defensive sort)", () => {
      // backend startedAt 동봉 누락 시나리오 (구버전 호환). undefined startedAt
      // 은 selectSortedNodeResults 정의상 마지막으로. 본 PR fix 가 적용된 backend 는
      // 항상 startedAt 을 동봉하므로 production 에서는 발생하지 않으나
      // accessor 정렬의 defensive 동작을 보장.
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeId: "n1", status: "waiting_for_input" }),
      );
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeId: "n2", startedAt: "2026-05-08T15:28:54.000Z" }),
      );
      const ids = selectSortedNodeResults(
        useExecutionStore.getState().nodeResults,
      ).map((r) => r.nodeId);
      expect(ids).toEqual(["n2", "n1"]);
    });

    // #8 ghost-row fallback — a no-exec-id event (legacy / mid-flight waiting)
    // updates the existing row for that nodeId in place rather than spawning a
    // phantom duplicate (Carousel-after-button-click ghost row regression).
    it("ghost-row fallback: no-exec-id event updates the most recent row for that nodeId", () => {
      useExecutionStore.getState().addNodeResult(
        makeResult({
          nodeExecutionId: "ne-1",
          nodeId: "carousel-1",
          status: "completed",
          outputData: { v: 1 },
        }),
      );
      // Subsequent waiting event for the same nodeId carries NO nodeExecutionId.
      useExecutionStore.getState().addNodeResult(
        makeResult({
          nodeId: "carousel-1",
          status: "waiting_for_input",
        }),
      );
      const results = useExecutionStore.getState().nodeResults;
      expect(results).toHaveLength(1);
      expect(results[0].status).toBe("waiting_for_input");
      // The original per-execution id is preserved through the merge.
      expect(results[0].nodeExecutionId).toBe("ne-1");
    });

    // #8 index Map coherence — a repeated event for the same nodeExecutionId
    // must update the same row (exec-id index stays valid after an update).
    it("re-event with the same nodeExecutionId updates the same row (index Map coherent)", () => {
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeExecutionId: "ne-1", nodeId: "n1", outputData: { v: 1 } }),
      );
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeExecutionId: "ne-2", nodeId: "n2", outputData: { v: 2 } }),
      );
      // Re-event for ne-1 (e.g. running → completed) — must not duplicate.
      useExecutionStore.getState().addNodeResult(
        makeResult({
          nodeExecutionId: "ne-1",
          nodeId: "n1",
          status: "completed",
          outputData: { v: 3 },
        }),
      );
      const results = useExecutionStore.getState().nodeResults;
      expect(results).toHaveLength(2);
      const row = results.find((r) => r.nodeExecutionId === "ne-1");
      expect(row?.outputData).toEqual({ v: 3 });
      expect(row?.status).toBe("completed");
    });

    // #3/#8 findNodeResult predicate parity — mirrors the 4 use-execution-events
    // `.find()` sites exactly: exec-id present → match by exec id; absent →
    // FIRST row appended without an exec id for that nodeId. A new exec-id
    // event for an already-present nodeId appends a distinct iteration row
    // (it does NOT merge with the no-exec-id row — preserving old semantics).
    it("findNodeResult resolves exec-id rows and the first no-exec-id row independently", () => {
      // First: a no-exec-id row (NODE_STARTED race miss for n1).
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeId: "n1", status: "running" }),
      );
      // Then: an exec-id event for the same nodeId — appends a distinct row
      // (exec-id lookup misses the no-exec-id row, matching old findIndex).
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeExecutionId: "ne-1", nodeId: "n1", status: "completed" }),
      );
      const results = useExecutionStore.getState().nodeResults;
      expect(results).toHaveLength(2);

      // No-exec-id lookup still resolves the FIRST (no-exec-id) row.
      const noExec = useExecutionStore
        .getState()
        .findNodeResult(undefined, "n1");
      expect(noExec?.nodeExecutionId).toBeUndefined();
      expect(noExec?.status).toBe("running");
      // Exec-id lookup resolves the exec-id row.
      expect(
        useExecutionStore.getState().findNodeResult("ne-1", "n1")?.nodeExecutionId,
      ).toBe("ne-1");
    });

    // #3 accessor memo — same state array reference → same sorted array
    // reference (WeakMap), so multiple consumers share one sort.
    it("selectSortedNodeResults returns the same reference for the same array (memo)", () => {
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeId: "n1", startedAt: "2026-05-08T15:28:53.000Z" }),
      );
      const arr = useExecutionStore.getState().nodeResults;
      const a = selectSortedNodeResults(arr);
      const b = selectSortedNodeResults(arr);
      expect(a).toBe(b);
    });

    // #3 — equal startedAt keeps arrival order (Array.prototype.sort stable +
    // arrival-index tiebreak in the comparator).
    it("ties on startedAt preserve arrival order", () => {
      const ts = "2026-05-08T15:28:53.000Z";
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeExecutionId: "a", nodeId: "n1", startedAt: ts }),
      );
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeExecutionId: "b", nodeId: "n2", startedAt: ts }),
      );
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeExecutionId: "c", nodeId: "n3", startedAt: ts }),
      );
      const ids = selectSortedNodeResults(
        useExecutionStore.getState().nodeResults,
      ).map((r) => r.nodeExecutionId);
      expect(ids).toEqual(["a", "b", "c"]);
    });
  });

  // §5 엣지 데이터 미리보기가 소비하는 O(1) selector. `lastIndexByNodeId` 를 신뢰하되
  // stale 인덱스는 nodeId 재확인으로 걸러낸다.
  describe("findLatestResultByNodeId", () => {
    it("nodeId 의 실행 결과를 O(1) 로 반환한다", () => {
      useExecutionStore
        .getState()
        .addNodeResult(makeResult({ nodeExecutionId: "e1", nodeId: "n1" }));
      expect(
        useExecutionStore.getState().findLatestResultByNodeId("n1")
          ?.nodeExecutionId,
      ).toBe("e1");
    });

    it("결과가 없는 nodeId 는 undefined", () => {
      expect(
        useExecutionStore.getState().findLatestResultByNodeId("missing"),
      ).toBeUndefined();
    });

    it("Loop/ForEach 로 같은 노드가 여러 번 실행되면 마지막(최신) 결과를 반환한다", () => {
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeExecutionId: "iter-1", nodeId: "n1", status: "completed" }),
      );
      useExecutionStore.getState().addNodeResult(
        makeResult({ nodeExecutionId: "iter-2", nodeId: "n1", status: "running" }),
      );
      const latest = useExecutionStore.getState().findLatestResultByNodeId("n1");
      expect(latest?.nodeExecutionId).toBe("iter-2");
      expect(latest?.status).toBe("running");
    });

    it("인덱스가 stale(다른 nodeId 가 그 슬롯에) 이면 undefined 를 반환한다", () => {
      // raw setState 로 인덱스만 어긋나게 시딩 — 슬롯 0 은 n1 인데 map 은 ghost→0.
      useExecutionStore.setState({
        nodeResults: [makeResult({ nodeId: "n1" })],
        lastIndexByNodeId: new Map([["ghost", 0]]),
      });
      expect(
        useExecutionStore.getState().findLatestResultByNodeId("ghost"),
      ).toBeUndefined();
    });
  });

  describe("completeExecution", () => {
    it("sets status to completed and clears waiting state", () => {
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().pauseForForm("node-form", { fields: [] });
      useExecutionStore.getState().completeExecution();

      const state = useExecutionStore.getState();
      expect(state.status).toBe("completed");
      expect(state.waitingNodeId).toBeNull();
      expect(state.waitingFormConfig).toBeNull();
    });

    // spec/conventions/conversation-thread.md §9.7.1 store reset 정책 + Inv-6
    it("preserves conversationMessages when execution completes", () => {
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().pauseForConversation("ai-node", {});
      useExecutionStore.getState().setConversationMessages([
        { type: "user", content: "hi", turnIndex: 1 },
        { type: "assistant", content: "hello", turnIndex: 1 },
      ], null);
      useExecutionStore.getState().completeExecution();

      const state = useExecutionStore.getState();
      expect(state.status).toBe("completed");
      expect(state.waitingNodeId).toBeNull();
      // conversation snapshot 은 보존된다 (§9.7.1 store reset 정책)
      expect(state.conversationMessages).toHaveLength(2);
      expect(state.conversationMessages[0].content).toBe("hi");
    });
  });

  describe("failExecution", () => {
    it("sets status to failed", () => {
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().failExecution();
      expect(useExecutionStore.getState().status).toBe("failed");
    });

    it("stores error on __execution__ key when error provided with executionId", () => {
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().failExecution("Something went wrong");

      const state = useExecutionStore.getState();
      expect(state.status).toBe("failed");
      expect(state.nodeStatuses.get("__execution__")).toEqual({
        status: "failed",
        error: "Something went wrong",
      });
    });

    it("코드를 받으면 __execution__ 에 함께 남긴다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore
        .getState()
        .failExecution("time limit", "EXECUTION_TIME_LIMIT_EXCEEDED");

      expect(
        useExecutionStore.getState().nodeStatuses.get("__execution__"),
      ).toEqual({
        status: "failed",
        error: "time limit",
        errorCode: "EXECUTION_TIME_LIMIT_EXCEEDED",
      });
    });

    describe("서버 쪽 중단 코드를 노드에 채운다", () => {
      const MESSAGE = "Execution active-running time limit exceeded.";
      const CODE = "EXECUTION_TIME_LIMIT_EXCEEDED";

      function seedFailedNode(over: Partial<NodeResult> = {}) {
        const store = useExecutionStore.getState();
        const row = makeResult({
          nodeId: "n1",
          nodeExecutionId: "ne-1",
          status: "failed",
          error: MESSAGE,
          ...over,
        });
        store.updateNodeStatus(row.nodeId, {
          status: row.status,
          error: row.error,
          ...(row.errorCode ? { errorCode: row.errorCode } : {}),
        });
        store.addNodeResult(row);
      }

      beforeEach(() => {
        useExecutionStore.getState().reset();
        useExecutionStore.getState().startExecution("exec-1");
      });

      it("문구가 같고 코드가 없는 실패 노드에 채운다", () => {
        seedFailedNode();
        useExecutionStore.getState().failExecution(MESSAGE, CODE);

        const state = useExecutionStore.getState();
        expect(state.nodeResults[0].errorCode).toBe(CODE);
        expect(state.nodeResults[0].error).toBe(MESSAGE);
        expect(state.nodeStatuses.get("n1")?.errorCode).toBe(CODE);
      });

      it.each([
        ["문구가 다른 노드", { error: "Other failure" }, undefined],
        ["이미 코드가 있는 노드", { errorCode: "HTTP_TIMEOUT" }, "HTTP_TIMEOUT"],
        ["실패가 아닌 노드", { status: "cancelled" as const }, undefined],
      ])("%s 는 그대로 둔다", (_name, over, expected) => {
        seedFailedNode(over);
        const before = useExecutionStore.getState().nodeResults;
        useExecutionStore.getState().failExecution(MESSAGE, CODE);

        const state = useExecutionStore.getState();
        expect(state.nodeResults[0].errorCode).toBe(expected);
        expect(state.nodeStatuses.get("n1")?.errorCode).toBe(expected);
        expect(state.nodeResults).toBe(before);
      });

      it("에러 포트 폴백 코드는 노드에 채우지 않는다(실행 정책의 코드다)", () => {
        seedFailedNode();
        useExecutionStore.getState().failExecution(MESSAGE, "ERROR_PORT_FALLBACK");

        const state = useExecutionStore.getState();
        expect(state.nodeResults[0].errorCode).toBeUndefined();
        expect(state.nodeStatuses.get("n1")?.errorCode).toBeUndefined();
        expect(state.nodeStatuses.get("__execution__")?.errorCode).toBe(
          "ERROR_PORT_FALLBACK",
        );
      });

      it("같은 메시지로 실패한 노드가 여럿이면 모두 채운다", () => {
        seedFailedNode();
        seedFailedNode({ nodeId: "n2", nodeExecutionId: "ne-2" });
        useExecutionStore.getState().failExecution(MESSAGE, CODE);

        const state = useExecutionStore.getState();
        expect(state.nodeResults).toHaveLength(2);
        expect(state.nodeResults.map((row) => row.errorCode)).toEqual([
          CODE,
          CODE,
        ]);
        expect(state.nodeStatuses.get("n1")?.errorCode).toBe(CODE);
        expect(state.nodeStatuses.get("n2")?.errorCode).toBe(CODE);
      });

      it("옛 배열 · 옛 행 · 옛 상태 Map 을 제자리에서 고치지 않는다", () => {
        seedFailedNode();
        const before = useExecutionStore.getState().nodeResults;
        const beforeRow = before[0];
        const beforeStatuses = useExecutionStore.getState().nodeStatuses;
        useExecutionStore.getState().failExecution(MESSAGE, CODE);

        expect(useExecutionStore.getState().nodeResults).not.toBe(before);
        expect(before[0]).toBe(beforeRow);
        expect(beforeRow.errorCode).toBeUndefined();
        expect(beforeStatuses.get("n1")?.errorCode).toBeUndefined();
        expect(beforeStatuses.has("__execution__")).toBe(false);
        // 인덱스로 찾는 조회도 새 행을 돌려준다.
        expect(
          useExecutionStore.getState().findNodeResult("ne-1", "n1")?.errorCode,
        ).toBe(CODE);
      });
    });

    it("clears waiting state on failure", () => {
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().pauseForForm("node-form", { fields: [] });
      useExecutionStore.getState().failExecution("Error");

      const state = useExecutionStore.getState();
      expect(state.waitingNodeId).toBeNull();
      expect(state.waitingFormConfig).toBeNull();
    });

    // spec/conventions/conversation-thread.md §9.7.1 + §9.9 Inv-6
    // 사용자 보고 (2026-05-23) — Gemini 429 quota 시 multi-turn 대화 전체 소실 회귀 방어
    it("preserves conversationMessages when execution fails (Inv-6)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().pauseForConversation("ai-node", {});
      useExecutionStore.getState().setConversationMessages([
        { type: "user", content: "환불 문의입니다", turnIndex: 1 },
        { type: "assistant", content: "주문번호를 알려주세요", turnIndex: 1 },
        { type: "user", content: "ORD-12345", turnIndex: 2 },
      ], null);
      useExecutionStore.getState().failExecution("Gemini 429 quota");

      const state = useExecutionStore.getState();
      expect(state.status).toBe("failed");
      expect(state.waitingNodeId).toBeNull();
      // conversation snapshot 은 보존된다 (Inv-6: 노드/실행 실패 시 store 비워지지 않음)
      expect(state.conversationMessages).toHaveLength(3);
      expect(state.conversationMessages[2].content).toBe("ORD-12345");
    });
  });

  describe("pauseForForm / resumeFromForm", () => {
    it("transitions to waiting_for_input with form config", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const formConfig = {
        fields: [{ name: "approved", type: "checkbox", label: "Approved" }],
        title: "Approval",
      };
      useExecutionStore.getState().pauseForForm("node-form", formConfig);

      const state = useExecutionStore.getState();
      expect(state.status).toBe("waiting_for_input");
      expect(state.waitingNodeId).toBe("node-form");
      expect(state.waitingFormConfig).toEqual(formConfig);
    });

    it("resumes to running state and clears waiting info", () => {
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().pauseForForm("node-form", { fields: [] });
      useExecutionStore.getState().resumeFromForm();

      const state = useExecutionStore.getState();
      expect(state.status).toBe("running");
      expect(state.waitingNodeId).toBeNull();
      expect(state.waitingFormConfig).toBeNull();
    });
  });

  // spec/conventions/conversation-thread.md §9.7.1 + §9.9 Inv-7 — AI Agent
  // render_form 활성 form 제출 후 multi-turn 컨텍스트 보존 invariant.
  describe("resumeFromAiRenderForm — multi-turn 컨텍스트 보존 (Inv-7)", () => {
    it("pendingFormToolCall 만 null patch 하고 waitingNodeId / waitingInteractionType / isWaitingAiResponse 는 보존한다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      // simulate ai_form_render waiting state — 모든 pre-condition 을 setState 로
      // 직접 주입해 pauseForConversation 구현 변경에 대한 간접 의존을 제거한다
      // (W-11: waitingNodeId 도 명시적으로 set).
      useExecutionStore.setState({
        waitingNodeId: "node-ai",
        waitingInteractionType: "ai_form_render",
        waitingConversationConfig: {
          message: "...",
          pendingFormToolCall: {
            toolCallId: "call_form_1",
            formConfig: { fields: [] },
          },
        },
        isWaitingAiResponse: true,
        status: "waiting_for_input",
      });

      useExecutionStore.getState().resumeFromAiRenderForm();

      const state = useExecutionStore.getState();
      // multi-turn 컨텍스트 보존
      expect(state.waitingNodeId).toBe("node-ai");
      expect(state.waitingInteractionType).toBe("ai_form_render");
      expect(state.isWaitingAiResponse).toBe(true);
      // pendingFormToolCall 만 null
      const conv = state.waitingConversationConfig as {
        message?: string;
        pendingFormToolCall: unknown;
      };
      expect(conv.pendingFormToolCall).toBeNull();
      // 다른 conversationConfig 필드 보존
      expect(conv.message).toBe("...");
      // spec/conventions/conversation-thread.md §9.7.1 — status 는
      // 'waiting_for_input' 유지 (multi-turn 대화 한복판, AI 응답 대기 중).
      // 옛 'running' 변경은 REST 폴링의 transient phase 가 store wipe 를
      // 트리거하던 회귀의 root cause (2026-05-23 사용자 보고).
      expect(state.status).toBe("waiting_for_input");
    });

    it("waitingConversationConfig 가 null 인 경우 안전하게 no-op (status 변경 없음)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      // pre-condition: waitingConversationConfig 가 null 인 (비정상이지만
      // 방어적) 상태 — set 으로 직접 진입. status 는 startExecution 의
      // 'running' 으로 들어옴.
      useExecutionStore.setState({
        waitingConversationConfig: null,
      });

      useExecutionStore.getState().resumeFromAiRenderForm();

      const state = useExecutionStore.getState();
      expect(state.waitingConversationConfig).toBeNull();
      // status 는 startExecution 이 set 한 'running' 그대로 — action 이
      // status 를 건드리지 않는다 (spec §9.7.1).
      expect(state.status).toBe("running");
    });
  });

  // CLE-IX-TYPES 처리 분기 매트릭스 `sop_confirmation` (f) — 카드 응답 뒤 `pendingConfirmations`
  // 만 비우고 나머지 조작 요소(선택지 · 대기 노드 · 대기 유형 · 응답 대기 표시)는 보존한다.
  describe("resumeFromSopConfirmation — 카드만 비우고 멀티턴 맥락 보존", () => {
    it("pendingConfirmations 만 null 로 바꾸고 선택지 · 대기 노드 · 상태는 그대로 둔다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const choices = [
        { caseId: "case-2", options: [{ procedureId: "p", label: "환불" }] },
      ];
      useExecutionStore.setState({
        waitingNodeId: "node-sop",
        waitingInteractionType: "sop_confirmation",
        waitingConversationConfig: {
          message: "확인해 주세요",
          pendingConfirmations: [{ caseId: "case-1", actionId: "a", version: 1, values: [] }],
          pendingChoices: choices,
        },
        isWaitingAiResponse: true,
        status: "waiting_for_input",
      });

      useExecutionStore.getState().resumeFromSopConfirmation();

      const state = useExecutionStore.getState();
      expect(state.waitingNodeId).toBe("node-sop");
      expect(state.waitingInteractionType).toBe("sop_confirmation");
      expect(state.isWaitingAiResponse).toBe(true);
      expect(state.status).toBe("waiting_for_input");
      const conv = state.waitingConversationConfig as Record<string, unknown>;
      expect(conv.pendingConfirmations).toBeNull();
      expect(conv.pendingChoices).toBe(choices);
      expect(conv.message).toBe("확인해 주세요");
    });

    it("waitingConversationConfig 가 null 이면 아무것도 바꾸지 않는다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.setState({ waitingConversationConfig: null });

      useExecutionStore.getState().resumeFromSopConfirmation();

      const state = useExecutionStore.getState();
      expect(state.waitingConversationConfig).toBeNull();
      expect(state.status).toBe("running");
    });
  });

  // CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과 폼이 실패했을 때」 — 새 입력 대기의 카드와 폼은 처음 모습으로 그린다.
  // 화면은 `promptRender.epoch` 를 React key 에 넣어 새로 그릴 때를 안다.
  describe("promptRender — 새 입력 대기마다 카드와 폼을 새로 그린다", () => {
    const epoch = () => useExecutionStore.getState().promptRender.epoch;

    it.each([
      ["pauseForConversation", () => useExecutionStore.getState().pauseForConversation("n", {})],
      ["pauseForForm", () => useExecutionStore.getState().pauseForForm("n", {})],
      ["pauseForButtons", () => useExecutionStore.getState().pauseForButtons("n", {})],
    ])("%s 는 epoch 를 올리고 채울 값을 비운다", (_name, pause) => {
      useExecutionStore.setState({
        promptRender: { epoch: 3, restoredInputs: { formValues: { a: 1 } } },
      });

      pause();

      expect(useExecutionStore.getState().promptRender).toEqual({
        epoch: 4,
        restoredInputs: null,
      });
    });

    it("입력 대기가 그대로면(대화 갱신 · 응답 대기 표시) epoch 를 바꾸지 않는다", () => {
      useExecutionStore.getState().pauseForConversation("n", { message: "a" });
      const before = epoch();

      useExecutionStore.getState().updateConversationConfig({ turnCount: 2 });
      useExecutionStore.getState().setConversationMessages([], null);
      useExecutionStore.getState().setWaitingAiResponse(true);

      expect(epoch()).toBe(before);
    });

    it.each([
      ["reset", () => useExecutionStore.getState().reset()],
      ["startExecution", () => useExecutionStore.getState().startExecution("exec-2")],
      ["startHistoryView", () => useExecutionStore.getState().startHistoryView("exec-1", null)],
    ])("%s 도 epoch 를 올리고 채울 값을 비운다(앞 실행의 늦은 실패와 겹치지 않는다)", (_name, change) => {
      useExecutionStore.setState({
        promptRender: { epoch: 3, restoredInputs: { formValues: { a: 1 } } },
      });

      change();

      expect(useExecutionStore.getState().promptRender).toEqual({
        epoch: 4,
        restoredInputs: null,
      });
    });
  });

  // 스냅샷의 대기가 화면의 대기보다 새것인지 가를 때 쓰는 표시다(`apply-execution-snapshot.ts`).
  describe("conversationWait — 대화 대기가 끝나면 비운다", () => {
    const wait = () => useExecutionStore.getState().conversationWait;

    beforeEach(() => {
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore
        .getState()
        .pauseForConversation("ai-node", { turnCount: 2 });
      expect(wait()).toMatchObject({ turnCount: 2 });
    });

    it.each([
      ["pauseForForm", () => useExecutionStore.getState().pauseForForm("node-form", { fields: [] })],
      ["pauseForButtons", () => useExecutionStore.getState().pauseForButtons("node-btn", { buttons: [] })],
      ["resumeFromConversation", () => useExecutionStore.getState().resumeFromConversation()],
      ["completeExecution", () => useExecutionStore.getState().completeExecution()],
    ])("%s 뒤에는 null 이다", (_name, change) => {
      change();

      expect(wait()).toBeNull();
    });

    it.each([
      ["resumeFromSopConfirmation", () => useExecutionStore.getState().resumeFromSopConfirmation()],
      ["resumeFromAiRenderForm", () => useExecutionStore.getState().resumeFromAiRenderForm()],
    ])("%s 는 같은 대화의 다음 대기를 가르려고 남긴다", (_name, reply) => {
      const before = wait();

      reply();

      expect(wait()).toBe(before);
    });
  });

  describe("settleFailedPromptReply — 보낸 항목을 뺄 때 고른 대화 항목", () => {
    const item = (content: string): ConversationItem => ({
      type: "user",
      content,
      turnIndex: 1,
    });

    function failWithSelection(selected: number) {
      const store = useExecutionStore.getState();
      store.startExecution("exec-1");
      store.pauseForConversation("node-sop", { pendingConfirmations: null });
      const sentItem = item("확정");
      store.setConversationMessages([item("a"), item("b"), sentItem], null);
      store.selectConversationItem(selected);
      store.settleFailedPromptReply(
        {
          waitingNodeId: "node-sop",
          epoch: useExecutionStore.getState().promptRender.epoch,
          prompts: { pendingConfirmations: [{}] },
          optimisticItem: sentItem,
          inputs: {},
        },
        true,
      );
      return useExecutionStore.getState();
    }

    it("남은 항목을 골라 두었으면 선택을 그대로 둔다", () => {
      const state = failWithSelection(1);
      expect(state.conversationMessages.map((m) => m.content)).toEqual(["a", "b"]);
      expect(state.selectedConversationItemIndex).toBe(1);
    });

    it("뺀 항목을 골라 두었으면 선택을 푼다", () => {
      expect(failWithSelection(2).selectedConversationItemIndex).toBeNull();
    });

    // 턴 번호를 다시 매기면 항목이 새 객체가 되므로 보낸 시각으로 찾는다.
    it("보낸 항목이 새 객체가 됐으면 보낸 시각이 같은 카드 응답만 뺀다", () => {
      const card = (content: string, timestamp: string): ConversationItem => ({
        ...item(content),
        viaCard: true,
        timestamp,
      });
      const sentItem = card("둘째 카드", "2026-04-01T00:00:06Z");
      const store = useExecutionStore.getState();
      store.startExecution("exec-1");
      store.pauseForConversation("node-sop", { pendingConfirmations: null });
      store.setConversationMessages(
        [card("첫 카드", "2026-04-01T00:00:05Z"), { ...sentItem, turnIndex: 2 }],
        null,
      );

      store.settleFailedPromptReply(
        {
          waitingNodeId: "node-sop",
          epoch: useExecutionStore.getState().promptRender.epoch,
          prompts: { pendingConfirmations: [{}] },
          optimisticItem: sentItem,
          inputs: {},
        },
        true,
      );

      expect(
        useExecutionStore.getState().conversationMessages.map((m) => m.content),
      ).toEqual(["첫 카드"]);
    });
  });

  // CLE-EXEC-HYDRATION 「저장된 대화의 새 턴」 — 저장된 대화를 어디까지 반영했는지.
  describe("conversationCoverage — 저장된 대화의 반영 위치", () => {
    const user = (content: string): ConversationItem => ({
      type: "user",
      content,
      turnIndex: 1,
    });
    const row = {
      nodeExecutionId: "ne-1",
      startedAt: "2026-04-01T00:00:00Z",
      turnCount: 1,
      messages: [{ role: "user", content: "a" }],
    };
    const coverage = () => useExecutionStore.getState().conversationCoverage;

    beforeEach(() => {
      useExecutionStore.getState().reset();
    });

    it("대화를 바꿀 때 받은 행과 화면 항목 수를 적는다", () => {
      const store = useExecutionStore.getState();
      store.setConversationMessages([user("a"), user("b")], row);
      expect(coverage()).toEqual({ ...row, itemCount: 2 });

      store.setConversationMessages([user("a"), user("b")], {
        ...row,
        itemCount: 1,
      });
      expect(coverage()?.itemCount).toBe(1);
    });

    it("행을 모르고 대화를 바꾸면 적어 둔 행은 두고 항목 수만 맞춘다", () => {
      const store = useExecutionStore.getState();
      store.setConversationMessages([user("a")], null);
      expect(coverage()).toEqual({ messages: [], itemCount: 1 });

      store.setConversationMessages([user("a")], row);
      store.setConversationMessages([user("a"), user("b"), user("c")], null);
      expect(coverage()).toEqual({ ...row, itemCount: 3 });
    });

    it("화면에만 더한 항목은 반영 위치를 바꾸지 않는다", () => {
      const store = useExecutionStore.getState();
      store.setConversationMessages([user("a")], row);
      const before = coverage();

      store.addConversationMessage(user("b"));
      store.appendOptimisticUserMessage({ content: "c", receivedAt: "" });

      expect(useExecutionStore.getState().conversationMessages).toHaveLength(3);
      expect(coverage()).toBe(before);
    });

    // 다른 실행의 반영 위치가 남으면 그 실행의 대화를 이미 반영했다고 잘못 본다.
    it.each([
      ["startExecution", () => useExecutionStore.getState().startExecution("exec-2")],
      [
        "startHistoryView",
        () => useExecutionStore.getState().startHistoryView("exec-2", null),
      ],
      ["reset", () => useExecutionStore.getState().reset()],
    ])("%s 은 대화와 함께 비운다", (_label, clear) => {
      useExecutionStore.getState().setConversationMessages([user("a")], row);

      clear();

      expect(useExecutionStore.getState().conversationMessages).toEqual([]);
      expect(coverage()).toBeNull();
    });

    it.each([
      ["반영한 자리의", 2, 1],
      ["화면에만 더한", 1, 1],
    ])("실패한 카드 응답이 %s 항목이면 항목 수를 맞춘다", (_label, itemCount, expected) => {
      const store = useExecutionStore.getState();
      store.pauseForConversation("node-sop", { pendingConfirmations: null });
      const sentItem = user("확정");
      store.setConversationMessages([user("a"), sentItem], { ...row, itemCount });

      store.settleFailedPromptReply(
        {
          waitingNodeId: "node-sop",
          epoch: useExecutionStore.getState().promptRender.epoch,
          prompts: { pendingConfirmations: [{}] },
          optimisticItem: sentItem,
          inputs: {},
        },
        true,
      );

      expect(useExecutionStore.getState().conversationMessages).toHaveLength(1);
      expect(coverage()?.itemCount).toBe(expected);
    });
  });

  describe("selectResultNode", () => {
    it("selects and deselects a result node", () => {
      useExecutionStore.getState().selectResultNode("n1");
      expect(useExecutionStore.getState().selectedResultNodeId).toBe("n1");

      useExecutionStore.getState().selectResultNode(null);
      expect(useExecutionStore.getState().selectedResultNodeId).toBeNull();
    });
  });

  describe("reset", () => {
    it("resets all state to initial values including waiting state", () => {
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().updateNodeStatus("n1", { status: "running" });
      useExecutionStore.getState().addNodeResult(makeResult());
      useExecutionStore.getState().pauseForForm("node-form", { fields: [] });
      useExecutionStore.getState().selectResultNode("n1");

      useExecutionStore.getState().reset();

      const state = useExecutionStore.getState();
      expect(state.executionId).toBeNull();
      expect(state.status).toBe("idle");
      expect(state.nodeStatuses.size).toBe(0);
      expect(state.nodeResults).toEqual([]);
      expect(state.startedAt).toBeNull();
      expect(state.waitingNodeId).toBeNull();
      expect(state.waitingFormConfig).toBeNull();
      expect(state.selectedResultNodeId).toBeNull();
    });
  });

  describe("conversation message tool actions", () => {
    it("setConversationMessages replaces the array", () => {
      useExecutionStore.getState().addConversationMessage({
        type: "user",
        content: "old",
        turnIndex: 1,
      });
      useExecutionStore.getState().setConversationMessages([
        { type: "user", content: "new1", turnIndex: 1 },
        { type: "assistant", content: "new2", turnIndex: 1 },
      ], null);
      expect(useExecutionStore.getState().conversationMessages).toHaveLength(2);
      expect(
        useExecutionStore.getState().conversationMessages[0].content,
      ).toBe("new1");
    });

    it("upsertToolItem appends a new tool item when toolCallId is unseen", () => {
      useExecutionStore.getState().upsertToolItem({
        type: "tool",
        content: "kb_search",
        turnIndex: 1,
        toolCallId: "call_1",
        toolStatus: "pending",
      });
      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(1);
      expect(items[0].toolCallId).toBe("call_1");
    });

    it("upsertToolItem is idempotent for the same toolCallId", () => {
      const item = {
        type: "tool" as const,
        content: "kb_search",
        turnIndex: 1,
        toolCallId: "call_1",
        toolStatus: "pending" as const,
      };
      useExecutionStore.getState().upsertToolItem(item);
      useExecutionStore.getState().upsertToolItem(item);
      expect(useExecutionStore.getState().conversationMessages).toHaveLength(1);
    });

    it("updateToolItem patches the matching tool item by toolCallId", () => {
      useExecutionStore.getState().upsertToolItem({
        type: "tool",
        content: "kb_search",
        turnIndex: 1,
        toolCallId: "call_1",
        toolStatus: "pending",
      });
      useExecutionStore.getState().updateToolItem("call_1", {
        toolStatus: "success",
        durationMs: 42,
        toolResult: { ok: 1 },
      });
      const item = useExecutionStore
        .getState()
        .conversationMessages.find((i) => i.toolCallId === "call_1");
      expect(item).toMatchObject({
        toolStatus: "success",
        durationMs: 42,
      });
      expect(item?.toolResult).toEqual({ ok: 1 });
    });

    it("updateToolItem is a no-op when no item matches the toolCallId", () => {
      useExecutionStore
        .getState()
        .addConversationMessage({ type: "user", content: "x", turnIndex: 1 });
      useExecutionStore
        .getState()
        .updateToolItem("missing", { toolStatus: "success" });
      // unchanged
      expect(useExecutionStore.getState().conversationMessages).toHaveLength(1);
      expect(
        useExecutionStore.getState().conversationMessages[0].type,
      ).toBe("user");
    });
  });

  // spec/conventions/conversation-thread.md §9.7 — execution.user_message →
  // optimistic ai_user append, dedup by receivedAt.
  describe("appendOptimisticUserMessage", () => {
    it("appends an optimistic user item and flags isWaitingAiResponse", () => {
      useExecutionStore.getState().appendOptimisticUserMessage({
        content: "주문 확인해줘",
        receivedAt: "2026-06-01T00:00:00.000Z",
      });
      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        type: "user",
        content: "주문 확인해줘",
        timestamp: "2026-06-01T00:00:00.000Z",
      });
      expect(useExecutionStore.getState().isWaitingAiResponse).toBe(true);
    });

    it("앞 메시지가 지워진 대화에서는 남은 턴 번호에 이어서 매긴다", () => {
      const store = useExecutionStore.getState();
      store.setConversationMessages([
        { type: "user", content: "넷째 질문", turnIndex: 4 },
        { type: "assistant", content: "넷째 답", turnIndex: 4 },
      ], null);
      store.appendOptimisticUserMessage({
        content: "다섯째 질문",
        receivedAt: "2026-06-01T00:00:00.000Z",
      });
      expect(
        useExecutionStore.getState().conversationMessages.at(-1)?.turnIndex,
      ).toBe(5);
    });

    it("지워진 메시지가 없으면 턴 번호는 새 메시지까지 센 고객 메시지 수다", () => {
      const store = useExecutionStore.getState();
      store.setConversationMessages([
        { type: "user", content: "주입", turnIndex: 1, isInjected: true },
        { type: "user", content: "안녕하세요", turnIndex: 1 },
        { type: "assistant", content: "무엇을 도와드릴까요?", turnIndex: 1 },
      ], null);
      store.appendOptimisticUserMessage({
        content: "주문 확인해줘",
        receivedAt: "2026-06-01T00:00:00.000Z",
      });
      expect(
        useExecutionStore.getState().conversationMessages.at(-1)?.turnIndex,
      ).toBe(2);
    });

    it("dedups by receivedAt (re-emit / re-subscribe does not double-append)", () => {
      const args = {
        content: "주문 확인해줘",
        receivedAt: "2026-06-01T00:00:00.000Z",
      };
      useExecutionStore.getState().appendOptimisticUserMessage(args);
      useExecutionStore.getState().appendOptimisticUserMessage(args);
      expect(useExecutionStore.getState().conversationMessages).toHaveLength(1);
    });

    // ai-review W1/W7 — 빈 receivedAt(옛 backend fallback)는 dedup 키가 없으므로
    // 서로 다른 발화가 무음 drop 되지 않고 모두 append 돼야 한다 (손실 < 중복).
    it("does NOT drop distinct messages when receivedAt is empty (no dedup on empty key)", () => {
      useExecutionStore
        .getState()
        .appendOptimisticUserMessage({ content: "첫 발화", receivedAt: "" });
      useExecutionStore
        .getState()
        .appendOptimisticUserMessage({ content: "둘째 발화", receivedAt: "" });
      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(2);
      expect(items.map((i) => i.content)).toEqual(["첫 발화", "둘째 발화"]);
    });

    // 버그: AI Agent chat 에서 user 발화가 응답 생성 중 두 버블로 표시됐다.
    // sendMessage 의 로컬 optimistic 버블(클라이언트 timestamp, optimisticPending)
    // 과 execution.user_message echo(서버 receivedAt)가 dedup 키 불일치로 둘 다
    // append 됐기 때문. echo 는 같은 content 의 optimisticPending 버블을 발견하면
    // append 대신 reconcile (receivedAt 스탬프 + flag clear) 해야 한다.
    it("reconciles a client-side optimisticPending bubble instead of double-appending", () => {
      // sendMessage 가 만든 로컬 optimistic 버블 (서버 echo 이전 상태).
      useExecutionStore.getState().addConversationMessage({
        type: "user",
        content: "주문 확인해줘",
        turnIndex: 1,
        timestamp: "2026-06-01T00:00:00.000Z", // 클라이언트 timestamp
        optimisticPending: true,
      });
      // 서버 echo (execution.user_message) — 다른(서버) receivedAt 로 도착.
      useExecutionStore.getState().appendOptimisticUserMessage({
        content: "주문 확인해줘",
        receivedAt: "2026-06-01T00:00:09.999Z",
      });
      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(1); // 두 번째 버블이 생기지 않는다
      expect(items[0]).toMatchObject({
        type: "user",
        content: "주문 확인해줘",
        timestamp: "2026-06-01T00:00:09.999Z", // 권위 receivedAt 로 스탬프
      });
      expect(items[0].optimisticPending).toBeUndefined(); // flag 해제
      expect(items[0].turnIndex).toBe(1); // I-12: reconcile 후 turnIndex 보존
      expect(useExecutionStore.getState().isWaitingAiResponse).toBe(true);
    });

    // reconcile 후 re-emit 은 스탬프된 receivedAt 로 dedup 되어 중복되지 않는다.
    it("does not duplicate when the echo re-emits after reconciling the optimistic bubble", () => {
      useExecutionStore.getState().addConversationMessage({
        type: "user",
        content: "주문 확인해줘",
        turnIndex: 1,
        timestamp: "2026-06-01T00:00:00.000Z",
        optimisticPending: true,
      });
      const echo = {
        content: "주문 확인해줘",
        receivedAt: "2026-06-01T00:00:09.999Z",
      };
      useExecutionStore.getState().appendOptimisticUserMessage(echo);
      useExecutionStore.getState().appendOptimisticUserMessage(echo); // re-emit
      expect(useExecutionStore.getState().conversationMessages).toHaveLength(1);
    });

    // 관찰자/채널 인입: 로컬 optimistic 버블이 없으므로 echo 가 정상 append.
    it("appends when there is no local optimisticPending bubble (observer / channel inbound)", () => {
      useExecutionStore.getState().appendOptimisticUserMessage({
        content: "채널에서 온 발화",
        receivedAt: "2026-06-01T00:00:00.000Z",
      });
      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ type: "user", content: "채널에서 온 발화" });
    });

    // 옛 backend 호환: echo 의 receivedAt 가 빈 문자열이어도 optimisticPending
    // 로컬 버블과 reconcile 돼야 한다(append 금지). 빈 receivedAt 는 dedup 키가
    // 없으므로 stamp 는 기존 client timestamp 를 보존한다 (`receivedAt || i.timestamp`).
    it("reconciles an optimisticPending bubble even when echo receivedAt is empty (legacy backend)", () => {
      useExecutionStore.getState().addConversationMessage({
        type: "user",
        content: "주문 확인해줘",
        turnIndex: 1,
        timestamp: "2026-06-01T00:00:00.000Z",
        optimisticPending: true,
      });
      useExecutionStore.getState().appendOptimisticUserMessage({
        content: "주문 확인해줘",
        receivedAt: "", // 옛 backend
      });
      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(1); // append 되지 않고 reconcile
      expect(items[0].optimisticPending).toBeUndefined(); // flag 해제
      expect(items[0].timestamp).toBe("2026-06-01T00:00:00.000Z"); // client ts 보존
    });

    // 문서화된 trade-off: 동일 content 를 연속 전송해 optimisticPending 버블이
    // 둘 생기면, echo 는 첫 번째(가장 오래된) pending 버블을 흡수한다. 두 번째
    // 버블은 그대로 남고 후속 ai_message REPLACE 가 최종 보정한다.
    it("absorbs the first pending bubble on duplicate identical sends (documented trade-off)", () => {
      useExecutionStore.getState().addConversationMessage({
        type: "user",
        content: "같은 말",
        turnIndex: 1,
        timestamp: "2026-06-01T00:00:00.000Z",
        optimisticPending: true,
      });
      useExecutionStore.getState().addConversationMessage({
        type: "user",
        content: "같은 말",
        turnIndex: 2,
        timestamp: "2026-06-01T00:00:01.000Z",
        optimisticPending: true,
      });
      useExecutionStore.getState().appendOptimisticUserMessage({
        content: "같은 말",
        receivedAt: "2026-06-01T00:00:09.999Z",
      });
      const items = useExecutionStore.getState().conversationMessages;
      // 첫 버블이 reconcile(stamp + flag clear), 둘째는 그대로 pending 잔류.
      expect(items).toHaveLength(2);
      expect(items[0].timestamp).toBe("2026-06-01T00:00:09.999Z");
      expect(items[0].optimisticPending).toBeUndefined();
      expect(items[1].optimisticPending).toBe(true);
    });

    it("subsequent setConversationMessages (ai_message REPLACE) reconciles the optimistic bubble", () => {
      useExecutionStore.getState().appendOptimisticUserMessage({
        content: "주문 확인해줘",
        receivedAt: "2026-06-01T00:00:00.000Z",
      });
      // Authoritative ai_message snapshot arrives → REPLACE.
      useExecutionStore.getState().setConversationMessages([
        { type: "user", content: "주문 확인해줘", turnIndex: 0 },
        { type: "assistant", content: "네, 확인하겠습니다", turnIndex: 0 },
      ], null);
      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(2);
      expect(items[1].type).toBe("assistant");
    });
  });
});

// spec/conventions/conversation-thread.md §9.7 — pure helper backing the
// echo→optimistic-bubble reconcile branch of appendOptimisticUserMessage.
describe("findReconcilableOptimisticIdx", () => {
  const makeUserItem = (over: Partial<ConversationItem>): ConversationItem => ({
    type: "user",
    content: "",
    turnIndex: 1,
    ...over,
  });

  it("finds a pending user bubble matching content", () => {
    const msgs = [makeUserItem({ content: "안녕", optimisticPending: true })];
    expect(findReconcilableOptimisticIdx(msgs, "안녕")).toBe(0);
  });

  it("returns -1 when content differs", () => {
    const msgs = [makeUserItem({ content: "안녕", optimisticPending: true })];
    expect(findReconcilableOptimisticIdx(msgs, "다른 말")).toBe(-1);
  });

  it("returns -1 when the matching bubble is not optimisticPending (already reconciled / authoritative)", () => {
    const msgs = [makeUserItem({ content: "안녕" })];
    expect(findReconcilableOptimisticIdx(msgs, "안녕")).toBe(-1);
  });

  it("ignores non-user items with matching content", () => {
    const msgs = [
      makeUserItem({ type: "assistant", content: "안녕", optimisticPending: true }),
    ];
    expect(findReconcilableOptimisticIdx(msgs, "안녕")).toBe(-1);
  });

  it("returns the first pending bubble on duplicate identical content (documented trade-off)", () => {
    const msgs = [
      makeUserItem({ content: "같은 말", optimisticPending: true, turnIndex: 1 }),
      makeUserItem({ content: "같은 말", optimisticPending: true, turnIndex: 2 }),
    ];
    expect(findReconcilableOptimisticIdx(msgs, "같은 말")).toBe(0);
  });
});

describe("drawerExpanded (§10.12 Run Results 드로어 토글)", () => {
  beforeEach(() => {
    useExecutionStore.setState({ drawerExpanded: true });
  });

  it("defaults to expanded (actual store initial value, not the beforeEach seed)", () => {
    // getInitialState() reflects the value baked into create(), so this catches a
    // regression in the initializer even though beforeEach also seeds it to true.
    expect(useExecutionStore.getInitialState().drawerExpanded).toBe(true);
  });

  it("toggleDrawerExpanded flips the flag", () => {
    useExecutionStore.getState().toggleDrawerExpanded();
    expect(useExecutionStore.getState().drawerExpanded).toBe(false);
    useExecutionStore.getState().toggleDrawerExpanded();
    expect(useExecutionStore.getState().drawerExpanded).toBe(true);
  });

  it("setDrawerExpanded sets the flag explicitly (idempotent when unchanged)", () => {
    useExecutionStore.getState().setDrawerExpanded(false);
    expect(useExecutionStore.getState().drawerExpanded).toBe(false);
    useExecutionStore.getState().setDrawerExpanded(true);
    expect(useExecutionStore.getState().drawerExpanded).toBe(true);
    // Re-setting the same value keeps it stable.
    useExecutionStore.getState().setDrawerExpanded(true);
    expect(useExecutionStore.getState().drawerExpanded).toBe(true);
  });

  it("is preserved across startExecution and reset (UI preference, not lifecycle state)", () => {
    useExecutionStore.getState().setDrawerExpanded(false);
    useExecutionStore.getState().startExecution("exec-1");
    expect(useExecutionStore.getState().drawerExpanded).toBe(false);
    useExecutionStore.getState().reset();
    expect(useExecutionStore.getState().drawerExpanded).toBe(false);
  });
});

// CLE-T-TP2T6Q — store 가 끝난 실행을 담고 있는지 가르는 selector. store 는 서버의
// `cancelled` 를 `failed` 로 담으므로 completed · failed 두 값만 끝난 것으로 본다.
describe("selectStoreExecutionFinished", () => {
  it.each([
    ["completed", true],
    ["failed", true],
    ["idle", false],
    ["running", false],
    ["waiting_for_input", false],
  ] as const)("status %s → %s", (status, expected) => {
    expect(selectStoreExecutionFinished({ status })).toBe(expected);
  });
});

// CLE-T-TP2T6Q — REST 폴링 대체 경로(`use-execution-polling-fallback.ts`, 판정 함수는
// `execution-polling-policy.ts` 의 `decidePollResponse`)는 요청을 보낸 뒤
// store 가 바뀌었는지를 `nodeStatuses` · `nodeResults` 의 참조로 가른다. 그래서 두 필드를
// 쓰는 액션은 값을 제자리에서 고치지 않고 매번 새 참조를 만들어야 한다. 이 계약을 고정한다.
describe("nodeStatuses · nodeResults 가 바뀌면 새 참조 (폴링 응답 폐기 판정의 계약)", () => {
  beforeEach(() => {
    useExecutionStore.getState().reset();
    useExecutionStore.getState().startExecution("exec-1");
  });

  type Writer = [string, () => void];
  const nodeStatusWriters: Writer[] = [
    [
      "updateNodeStatus",
      () =>
        useExecutionStore
          .getState()
          .updateNodeStatus("n1", { status: "running" }),
    ],
    [
      "applyNodeRows",
      () =>
        useExecutionStore
          .getState()
          .applyNodeRows([makeResult({ nodeId: "n1", status: "running" })]),
    ],
    [
      "failExecution(error)",
      () => useExecutionStore.getState().failExecution("boom"),
    ],
    ["startExecution", () => useExecutionStore.getState().startExecution("exec-2")],
    [
      "startHistoryView",
      () => useExecutionStore.getState().startHistoryView("exec-2", null),
    ],
    ["reset", () => useExecutionStore.getState().reset()],
  ];
  it.each(nodeStatusWriters)("%s 는 nodeStatuses 를 새 Map 으로 바꾼다", (_name, write) => {
    useExecutionStore.getState().updateNodeStatus("n0", { status: "completed" });
    const before = useExecutionStore.getState().nodeStatuses;
    write();
    expect(useExecutionStore.getState().nodeStatuses).not.toBe(before);
  });

  const nodeResultWriters: Writer[] = [
    [
      "addNodeResult(새 행)",
      () =>
        useExecutionStore
          .getState()
          .addNodeResult(makeResult({ nodeId: "n2", nodeExecutionId: "ne-2" })),
    ],
    [
      "addNodeResult(같은 행 갱신)",
      () =>
        useExecutionStore.getState().addNodeResult(
          makeResult({
            nodeId: "n1",
            nodeExecutionId: "ne-1",
            status: "completed",
            outputData: { ok: true },
          }),
        ),
    ],
    [
      "applyNodeRows(같은 행 갱신)",
      () =>
        useExecutionStore.getState().applyNodeRows([
          makeResult({
            nodeId: "n1",
            nodeExecutionId: "ne-1",
            status: "completed",
          }),
        ]),
    ],
    ["startExecution", () => useExecutionStore.getState().startExecution("exec-2")],
    [
      "startHistoryView",
      () => useExecutionStore.getState().startHistoryView("exec-2", null),
    ],
    ["reset", () => useExecutionStore.getState().reset()],
  ];
  it.each(nodeResultWriters)("%s 는 nodeResults 를 새 배열로 바꾼다", (_name, write) => {
    useExecutionStore
      .getState()
      .addNodeResult(
        makeResult({ nodeId: "n1", nodeExecutionId: "ne-1", status: "running" }),
      );
    const before = useExecutionStore.getState().nodeResults;
    const beforeRow = before[0];
    write();
    expect(useExecutionStore.getState().nodeResults).not.toBe(before);
    // 옛 배열과 옛 행은 그대로다(제자리 수정이 없다).
    expect(before).toHaveLength(1);
    expect(before[0]).toBe(beforeRow);
    expect(beforeRow.status).toBe("running");
  });
});

// CLE-T-JDS66D — REST 폴링은 2초마다 실행의 노드 행 전체를 새 객체로 가져온다.
describe("applyNodeRows (노드 실행 행 일괄 반영)", () => {
  const store = () => useExecutionStore.getState();
  const rowsView = () => {
    const s = store();
    return {
      nodeStatuses: s.nodeStatuses,
      nodeResults: s.nodeResults,
      nodeResultIndexByExecId: s.nodeResultIndexByExecId,
      lastIndexByNodeId: s.lastIndexByNodeId,
      firstNoExecIdIndexByNodeId: s.firstNoExecIdIndexByNodeId,
      pendingLastTurnRetry: s.pendingLastTurnRetry,
      isWaitingAiResponse: s.isWaitingAiResponse,
    };
  };
  /** 반복 노드 `loop-body` 의 `count` 회차. 부를 때마다 새 객체다(REST 응답처럼). */
  const loopRows = (count: number, lastStatus: "running" | "completed") =>
    Array.from({ length: count }, (_, i) =>
      makeResult({
        nodeId: "loop-body",
        nodeExecutionId: `ne-${i}`,
        status: i === count - 1 ? lastStatus : "completed",
        duration: i,
        outputData: { output: { items: [{ index: i }] } },
        inputData: { index: i },
        startedAt: new Date(Date.UTC(2026, 3, 1, 0, 0, i)).toISOString(),
      }),
    );

  beforeEach(() => {
    store().reset();
    store().startExecution("exec-1");
  });

  const scenarios: [string, () => void, NodeResult[]][] = [
    ["빈 store 에 반복 회차", () => {}, loopRows(3, "running")],
    [
      "끝난 노드를 되돌리는 낡은 행",
      () => {
        store().updateNodeStatus("n1", { status: "completed", duration: 5 });
        store().addNodeResult(
          makeResult({ nodeId: "n1", nodeExecutionId: "ne-1" }),
        );
      },
      [makeResult({ nodeId: "n1", nodeExecutionId: "ne-1", status: "running" })],
    ],
    [
      "실행 행 ID 없이 들어온 행에 ID 가 생긴다",
      () =>
        store().addNodeResult(
          makeResult({ nodeId: "n1", nodeLabel: "이름", status: "running" }),
        ),
      [
        makeResult({ nodeId: "n1", nodeLabel: "n1", status: "running" }),
        makeResult({ nodeId: "n1", nodeExecutionId: "ne-1" }),
        makeResult({ nodeId: "n1" }),
      ],
    ],
    [
      "마지막 턴 재시도의 새 행이 실패했다",
      () => {
        store().addNodeResult(
          makeResult({ nodeId: "ai", nodeExecutionId: "ne-1", status: "failed" }),
        );
        store().failExecution("boom");
        store().markLastTurnRetryPending("ne-1");
      },
      [
        makeResult({ nodeId: "ai", nodeExecutionId: "ne-1", status: "failed" }),
        makeResult({ nodeId: "ai", nodeExecutionId: "ne-2", status: "failed" }),
      ],
    ],
    [
      "재시도한 행과 실패한 새 행이 같은 응답에 처음 온다",
      () => {
        store().failExecution("boom");
        store().markLastTurnRetryPending("ne-1");
      },
      [
        makeResult({ nodeId: "ai", nodeExecutionId: "ne-1", status: "failed" }),
        makeResult({ nodeId: "ai", nodeExecutionId: "ne-2", status: "failed" }),
      ],
    ],
  ];
  it.each(scenarios)(
    "행마다 노드 상태와 결과를 쓴 것과 같다 — %s",
    (_name, seed, rows) => {
      seed();
      for (const row of rows) {
        const current = store().nodeStatuses.get(row.nodeId)?.status;
        if (shouldUpdateStatus(current, row.status)) {
          const { status, duration, error, errorCode } = row;
          store().updateNodeStatus(row.nodeId, {
            status,
            duration,
            error,
            errorCode,
          });
        }
        store().addNodeResult(row);
      }
      const expected = rowsView();

      store().reset();
      store().startExecution("exec-1");
      seed();
      store().applyNodeRows(rows);

      expect(rowsView()).toEqual(expected);
    },
  );

  it("같은 응답을 다시 받으면 store 를 바꾸지 않는다", () => {
    store().applyNodeRows(loopRows(3, "running"));
    const before = store();

    store().applyNodeRows(loopRows(3, "running"));

    expect(store()).toBe(before);
  });

  it("행이 그대로여도 재시도의 새 행이 실패해 있으면 재시도 대기를 끝낸다", () => {
    const rows = ["ne-1", "ne-2"].map((nodeExecutionId) =>
      makeResult({ nodeId: "ai", nodeExecutionId, status: "failed" }),
    );
    store().applyNodeRows(rows);
    store().failExecution("boom");
    store().markLastTurnRetryPending("ne-1");

    store().applyNodeRows(rows);

    expect(store().pendingLastTurnRetry).toBeNull();
  });

  it.each([
    ["에러 문구", { error: "LLM 500" }],
    ["에러 코드", { errorCode: "LLM_CALL_FAILED" }],
  ])("상태가 같아도 %s가 채워지면 노드 상태를 바꾼다", (_name, filled) => {
    const failed = makeResult({
      nodeId: "ai",
      nodeExecutionId: "ne-1",
      status: "failed",
    });
    store().applyNodeRows([failed]);

    store().applyNodeRows([{ ...failed, ...filled }]);

    expect(store().nodeStatuses.get("ai")).toMatchObject({
      status: "failed",
      ...filled,
    });
  });

  it("바뀐 행만 새로 만든다", () => {
    store().applyNodeRows(loopRows(3, "running"));
    const before = store().nodeResults;

    store().applyNodeRows(loopRows(3, "completed"));

    const after = store().nodeResults;
    expect(after.slice(0, 2).every((row, i) => row === before[i])).toBe(true);
    expect(after[2]).not.toBe(before[2]);
    expect(after[2].status).toBe("completed");
  });

  it("행 수와 무관하게 배열은 한 번만 복사하고 store 는 한 번만 알린다", () => {
    store().applyNodeRows(loopRows(500, "running"));
    const onChange = vi.fn();
    const unsubscribe = useExecutionStore.subscribe(onChange);
    const rows = loopRows(1000, "completed");
    const slice = vi.spyOn(Array.prototype, "slice");

    store().applyNodeRows(rows);

    const copies = slice.mock.contexts.filter(
      (array) => (array as unknown[]).length >= 500,
    ).length;
    slice.mockRestore();
    unsubscribe();
    expect(copies).toBe(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(store().nodeResults).toHaveLength(1000);
  });
});

// CLE-T-GKVH1B — 마지막 턴 재시도 ack 가 성공한 뒤 실행이 아직 `failed` 인 동안 REST 폴링
// 대체 경로가 재시도 턴을 따라가도록 store 에 남기는 표시. 실패한 실행에서만 남고 실행이
// 다른 상태로 넘어가거나 새로 시작하면 지운다.
describe("마지막 턴 재시도 대기 표시", () => {
  beforeEach(() => {
    useExecutionStore.getState().reset();
    useExecutionStore.getState().startExecution("exec-1");
  });

  it("실패한 실행에서 표시하면 재시도 대기로 본다", () => {
    useExecutionStore.getState().failExecution("LLM 429");
    useExecutionStore.getState().markLastTurnRetryPending("ne-r");
    const state = useExecutionStore.getState();
    expect(state.pendingLastTurnRetry).toEqual({ nodeExecutionId: "ne-r" });
    expect(selectAwaitingLastTurnRetry(state)).toBe(true);
  });

  it.each(["running", "waiting_for_input", "completed", "idle"] as const)(
    "실행이 %s 면 표시하지 않는다(재시도 턴이 이미 상태를 바꾼 뒤 늦게 온 ack)",
    (status) => {
      useExecutionStore.setState({ status });
      useExecutionStore.getState().markLastTurnRetryPending("ne-r");
      const state = useExecutionStore.getState();
      expect(state.pendingLastTurnRetry).toBeNull();
      expect(selectAwaitingLastTurnRetry(state)).toBe(false);
    },
  );

  it.each([
    ["failExecution", () => useExecutionStore.getState().failExecution("again")],
    ["completeExecution", () => useExecutionStore.getState().completeExecution()],
    ["resumeFromConversation", () => useExecutionStore.getState().resumeFromConversation()],
    ["startExecution", () => useExecutionStore.getState().startExecution("exec-2")],
    ["startHistoryView", () => useExecutionStore.getState().startHistoryView("exec-2", null)],
    ["reset", () => useExecutionStore.getState().reset()],
  ] as const)("%s 가 표시를 지운다", (_name, act) => {
    useExecutionStore.getState().failExecution("LLM 429");
    useExecutionStore.getState().markLastTurnRetryPending("ne-r");
    act();
    expect(useExecutionStore.getState().pendingLastTurnRetry).toBeNull();
  });

  it.each([
    ["pauseForForm", () => useExecutionStore.getState().pauseForForm("node-form", { fields: [] })],
    ["pauseForButtons", () => useExecutionStore.getState().pauseForButtons("node-btn", { buttons: [] })],
    ["pauseForConversation", () => useExecutionStore.getState().pauseForConversation("ai-node", {})],
  ] as const)("입력 대기로 넘어가는 %s 도 표시를 지운다", (_name, act) => {
    useExecutionStore.getState().failExecution("LLM 429");
    useExecutionStore.getState().markLastTurnRetryPending("ne-r");
    act();
    const state = useExecutionStore.getState();
    expect(state.status).toBe("waiting_for_input");
    expect(state.pendingLastTurnRetry).toBeNull();
  });

  // CLE-T-2AZ9KB — 재시도를 보내지 않은 화면은 서버 응답으로 재시도 중임을 안다. 재시도한 행은 모른다.
  it("서버에서 재시도 중임을 알면 재시도한 행 없이 재시도 대기로 본다", () => {
    useExecutionStore.getState().enterLastTurnRetry();
    const state = useExecutionStore.getState();
    expect(state.status).toBe("failed");
    expect(state.pendingLastTurnRetry).toEqual({ nodeExecutionId: null });
    expect(selectAwaitingLastTurnRetry(state)).toBe(true);
  });

  it("이 화면에서 보낸 재시도의 행 ID 와 응답 대기 표시는 덮지 않는다", () => {
    useExecutionStore.getState().failExecution("LLM 429");
    useExecutionStore.getState().setWaitingAiResponse(true);
    useExecutionStore.getState().markLastTurnRetryPending("ne-r");
    useExecutionStore.getState().enterLastTurnRetry();
    const state = useExecutionStore.getState();
    expect(state.pendingLastTurnRetry).toEqual({ nodeExecutionId: "ne-r" });
    expect(state.isWaitingAiResponse).toBe(true);
  });

  it("서버에서 먼저 알았어도 이 화면의 재시도 ack 가 오면 행 ID 를 채운다", () => {
    useExecutionStore.getState().failExecution("LLM 429");
    useExecutionStore.getState().enterLastTurnRetry();
    useExecutionStore.getState().markLastTurnRetryPending("ne-r");
    expect(useExecutionStore.getState().pendingLastTurnRetry).toEqual({
      nodeExecutionId: "ne-r",
    });
  });

  it("실행이 failed 가 아니면 표시가 남아 있어도 재시도 대기로 보지 않는다", () => {
    expect(
      selectAwaitingLastTurnRetry({
        status: "waiting_for_input",
        pendingLastTurnRetry: { nodeExecutionId: "ne-r" },
      }),
    ).toBe(false);
  });

  it("clearLastTurnRetryPending 은 표시만 지우고 실행 상태는 그대로 둔다", () => {
    useExecutionStore.getState().failExecution("LLM 429");
    useExecutionStore.getState().markLastTurnRetryPending("ne-r");
    useExecutionStore.getState().clearLastTurnRetryPending();
    const state = useExecutionStore.getState();
    expect(state.pendingLastTurnRetry).toBeNull();
    expect(state.status).toBe("failed");
  });

  it("resumeFromLastTurnRetry 는 running 으로 돌리고 표시와 응답 대기를 함께 끈다", () => {
    useExecutionStore.getState().failExecution("LLM 429");
    useExecutionStore.getState().setWaitingAiResponse(true);
    useExecutionStore.getState().markLastTurnRetryPending("ne-r");
    useExecutionStore.getState().resumeFromLastTurnRetry();
    const state = useExecutionStore.getState();
    expect(state.status).toBe("running");
    expect(state.pendingLastTurnRetry).toBeNull();
    expect(state.isWaitingAiResponse).toBe(false);
  });

  it("resumeFromLastTurnRetry 는 다른 재개 액션처럼 입력 대기 표시 전체를 지우고 대화는 남긴다", () => {
    useExecutionStore.getState().addConversationMessage({
      type: "user",
      content: "안녕",
      turnIndex: 1,
    } as ConversationItem);
    useExecutionStore.getState().failExecution("LLM 429");
    useExecutionStore.getState().markLastTurnRetryPending("ne-r");
    useExecutionStore.setState({ selectedConversationItemIndex: 0 });
    useExecutionStore.getState().resumeFromLastTurnRetry();
    const state = useExecutionStore.getState();
    expect(state).toMatchObject({
      waitingNodeId: null,
      waitingFormConfig: null,
      waitingInteractionType: null,
      waitingButtonConfig: null,
      waitingConversationConfig: null,
      isWaitingAiResponse: false,
      selectedConversationItemIndex: null,
      pendingLastTurnRetry: null,
    });
    expect(state.conversationMessages).toHaveLength(1);
  });
});

// CLE-T-T9HZX7 — 워커가 재진입을 거절하면 실행 이벤트 없이 새 행의 `node.failed` 만 온다.
// 실행은 처음부터 `failed` 라 `failExecution` 이 다시 불리지 않는다. 새 행의 실패 결과가 들어올
// 때 재시도 대기와 응답 대기 표시를 끝내야 스피너가 남지 않는다.
describe("마지막 턴 재시도의 새 행이 실패로 끝나면", () => {
  beforeEach(() => {
    useExecutionStore.getState().reset();
    useExecutionStore.getState().startExecution("exec-1");
    useExecutionStore
      .getState()
      .addNodeResult(
        makeResult({ nodeId: "ai", nodeExecutionId: "ne-r", status: "failed" }),
      );
    useExecutionStore.getState().failExecution("LLM 429");
    useExecutionStore.getState().setWaitingAiResponse(true);
    useExecutionStore.getState().markLastTurnRetryPending("ne-r");
  });

  it.each(["failed", "cancelled"] as const)(
    "같은 노드의 다른 행이 %s 로 들어오면 재시도 대기와 응답 대기를 끝내고 대화는 남긴다",
    (status) => {
      useExecutionStore.getState().addConversationMessage({
        type: "user",
        content: "안녕",
        turnIndex: 1,
      } as ConversationItem);
      useExecutionStore
        .getState()
        .addNodeResult(
          makeResult({ nodeId: "ai", nodeExecutionId: "ne-new", status }),
        );
      const state = useExecutionStore.getState();
      expect(state.pendingLastTurnRetry).toBeNull();
      expect(state.isWaitingAiResponse).toBe(false);
      expect(state.status).toBe("failed");
      expect(state.conversationMessages).toHaveLength(1);
      expect(state.nodeResults.map((r) => r.nodeExecutionId)).toEqual([
        "ne-r",
        "ne-new",
      ]);
    },
  );

  it.each([
    ["새 행이 아직 running", { nodeId: "ai", nodeExecutionId: "ne-new", status: "running" }],
    ["다른 노드의 실패", { nodeId: "other", nodeExecutionId: "ne-x", status: "failed" }],
    ["재시도한 행 자신의 갱신", { nodeId: "ai", nodeExecutionId: "ne-r", status: "failed" }],
    ["행 id 없는 갱신", { nodeId: "ai", nodeExecutionId: undefined, status: "failed" }],
  ] as const)("%s 이면 대기를 그대로 둔다", (_name, row) => {
    useExecutionStore.getState().addNodeResult(makeResult({ ...row }));
    const state = useExecutionStore.getState();
    expect(state.pendingLastTurnRetry).toEqual({ nodeExecutionId: "ne-r" });
    expect(state.isWaitingAiResponse).toBe(true);
  });
});

// 재시도한 행을 모르는 화면은 어느 실패가 재시도 턴의 실패인지 가릴 수 없다. 재시도 턴이 끝나면 서버가
// 실행 이벤트를 보내거나 종료 시각을 채우므로 그때 끝낸다.
it("재시도한 행을 모르면 노드 행의 실패로 재시도 대기를 끝내지 않는다", () => {
  useExecutionStore.getState().reset();
  useExecutionStore.getState().startExecution("exec-1");
  useExecutionStore.getState().failExecution("LLM 429");
  useExecutionStore.getState().enterLastTurnRetry();
  useExecutionStore
    .getState()
    .addNodeResult(
      makeResult({ nodeId: "ai", nodeExecutionId: "ne-new", status: "failed" }),
    );
  expect(useExecutionStore.getState().pendingLastTurnRetry).toEqual({
    nodeExecutionId: null,
  });
});

describe("selectShouldPoll", () => {
  it.each([
    ["idle", null, true],
    ["running", null, true],
    ["waiting_for_input", null, true],
    ["completed", null, false],
    ["failed", null, false],
    ["failed", { nodeExecutionId: "ne-r" }, true],
  ] as const)("%s · 재시도 표시 %j 이면 %s", (status, pending, expected) => {
    expect(
      selectShouldPoll({ status, pendingLastTurnRetry: pending }),
    ).toBe(expected);
  });
});

describe("같은 노드의 끝난 앞 행이 있을 때의 대기", () => {
  it("대기가 시작되면 새 행을 고르고 그 행을 대기하는 행으로 본다", () => {
    const store = useExecutionStore.getState();
    store.reset();
    store.addNodeResult(
      makeResult({
        nodeId: "n1",
        nodeExecutionId: "row-1",
        status: "completed",
        startedAt: "2026-12-31T00:00:00.000Z",
      }),
    );
    store.addNodeResult(
      makeResult({
        nodeId: "n1",
        nodeExecutionId: "row-2",
        status: "running",
        startedAt: "2026-12-31T00:00:05.000Z",
      }),
    );
    store.pauseForConversation("n1", {});

    const { selectedResultNodeId, nodeResults, waitingNodeId } =
      useExecutionStore.getState();
    expect(selectedResultNodeId).toBe("row-2");
    const selected = nodeResults.find((r) => r.nodeExecutionId === "row-2")!;
    expect(isWaitingRowSelected(selectedResultNodeId, selected, waitingNodeId)).toBe(true);
  });
});

describe("isWaitingRowSelected", () => {
  const row = (status: string, nodeId = "n1") => ({ nodeId, status });

  it.each([
    ["대기하는 행을 골랐다", "row-2", row("waiting_for_input"), "n1", true],
    ["대기 상태가 아직 반영되지 않은 행을 골랐다", "row-2", row("running"), "n1", true],
    ["같은 노드의 성공한 앞 행을 골랐다", "row-1", row("completed"), "n1", false],
    ["같은 노드의 실패한 앞 행을 골랐다", "row-1", row("failed"), "n1", false],
    ["다른 노드의 행을 골랐다", "row-0", row("running", "n0"), "n1", false],
    // 대기 이벤트가 새 행보다 먼저 오면 노드 ID 로 고른 상태에서 앞 행만 보인다.
    ["노드로 골랐는데 행이 아직 없다", "n1", null, "n1", true],
    ["노드로 골랐는데 끝난 앞 행만 있다", "n1", row("failed"), "n1", true],
    ["대기하는 노드가 없다", "row-2", row("running"), null, false],
  ])("%s", (_label, selectedId, selectedRow, waitingNodeId, expected) => {
    expect(isWaitingRowSelected(selectedId, selectedRow, waitingNodeId)).toBe(
      expected,
    );
  });
});
