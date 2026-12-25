import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import type {
  SopScenario,
  SopScenarioDefinition,
  SopScenarioListItem,
  SopScenarioResult,
  SopScenarioResultSummary,
  SopScenarioRun,
} from "@/lib/api/sop-scenarios";

/** 시나리오 화면 테스트가 함께 쓰는 픽스처. 테스트 파일이 아니라 vitest 가 따로 돌리지 않는다. */

/** 값을 묻고 도구를 부르는 절차가 든 정의. 화면이 읽는 칸만 채운다. */
export const SCENARIO_BOOK = {
  formatVersion: 1,
  ontology: {
    classes: [{ id: "order", label: "주문" }],
    instances: [{ id: "order-cancel", class: "order", label: { primary: "주문 취소" } }],
    relations: [],
    edges: [],
  },
  procedures: [
    {
      id: "cancel",
      label: "취소 접수",
      entry: true,
      needs: { orderNo: { type: { kind: "string" } }, agreed: { type: { kind: "boolean" } } },
      action: { toolId: "cancel-order", type: "create" },
    },
  ],
  tools: [
    { id: "find-orders", type: "read", output: {}, rows: { orderNo: { kind: "string" } } },
    { id: "cancel-order", type: "create", output: { receipt: { kind: "string" }, refunded: { kind: "boolean" } } },
  ],
  guides: [],
} as unknown as ProcedureBookDefinition;

export function makeDefinition(over: Partial<SopScenarioDefinition> = {}): SopScenarioDefinition {
  return {
    now: "2026-12-25T10:00:00+09:00",
    customer: { verified: false },
    tools: {},
    turns: [{ input: { kind: "message", text: "cancel my order" } }],
    ...over,
  };
}

export function makeSummary(over: Partial<SopScenarioResultSummary> = {}): SopScenarioResultSummary {
  return {
    id: "result-1",
    runId: "run-1",
    status: "passed",
    stopReason: null,
    target: { kind: "draft", draftRevision: 7 },
    scenarioRevision: 1,
    model: "stub-model",
    requestedAt: "2026-12-25T01:00:00.000Z",
    ...over,
  };
}

export function makeListItem(over: Partial<SopScenarioListItem> = {}): SopScenarioListItem {
  return {
    id: "scenario-1",
    name: "Cancel",
    revision: 1,
    turnCount: 2,
    updatedBy: { id: "u-1", name: "Kim" },
    updatedAt: "2026-12-25T01:00:00.000Z",
    activeRunId: null,
    lastDraftResult: null,
    lastVersionResult: null,
    ...over,
  };
}

export function makeScenario(over: Partial<SopScenario> = {}): SopScenario {
  return {
    id: "scenario-1",
    name: "Cancel",
    revision: 1,
    definition: makeDefinition(),
    createdBy: { id: "u-1", name: "Kim" },
    updatedBy: { id: "u-1", name: "Kim" },
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T01:00:00.000Z",
    results: [],
    ...over,
  };
}

export function makeRun(over: Partial<SopScenarioRun> = {}): SopScenarioRun {
  return {
    id: "run-1",
    status: "running",
    failureReason: null,
    target: { kind: "draft", draftRevision: 7 },
    modelConfigId: "model-1",
    model: "stub-model",
    inputTokens: 0,
    outputTokens: 0,
    cancelRequested: false,
    createdAt: "2026-12-25T01:00:00.000Z",
    startedAt: "2026-12-25T01:00:01.000Z",
    finishedAt: null,
    results: [
      {
        resultId: "result-1",
        scenarioId: "scenario-1",
        scenarioName: "Cancel",
        status: "running",
        stopReason: null,
        turnCount: 2,
        finishedTurns: 1,
      },
    ],
    ...over,
  };
}

/** 확인 카드를 보이지 못하고 주문번호를 물은 턴 하나 */
export function makeResult(over: Partial<SopScenarioResult> = {}): SopScenarioResult {
  return {
    ...makeSummary({ status: "failed" }),
    scenarioId: "scenario-1",
    scenarioName: "Cancel",
    definition: makeDefinition(),
    turns: [
      {
        input: { kind: "message", text: "cancel my order" },
        reply: { text: "Which order?", cards: [], choices: [] },
        actual: {
          turnEnd: "asking",
          conceptNone: false,
          stateChanges: [],
          cases: [
            {
              concept: "order-cancel",
              procedure: "cancel",
              status: "asking",
              asks: ["orderNo"],
              options: [],
              collected: {},
              handoff: null,
              pendingAction: null,
            },
          ],
        },
        judged: true,
        failures: [{ path: "turnEnd", expected: "awaiting_confirm", actual: "asking" }],
        toolCalls: [],
        usage: { input: 120, output: 30 },
        stop: null,
        truncated: [],
      },
    ],
    ...over,
  };
}
