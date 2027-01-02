import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { AxiosError, AxiosHeaders, type AxiosResponse } from "axios";

/**
 * 그래프 Form 노드의 폼 제출이 실패했을 때(CLE-EXEC-PREVIEW-STORE 「그래프 Form 노드의 폼」, CLE-T-RVMRYB).
 * 명령 훅과 실제 store 를 함께 쓴다. 폼을 내리는 일은 화면처럼 보낸 직후 `resumeFromForm` 으로 한다.
 */

const {
  emitMock,
  onceMock,
  isConnectedMock,
  toastErrorMock,
  continueExecutionMock,
} = vi.hoisted(() => ({
  emitMock: vi.fn(),
  onceMock: vi.fn(),
  isConnectedMock: vi.fn(() => true),
  toastErrorMock: vi.fn(),
  continueExecutionMock: vi.fn(),
}));

vi.mock("../ws-client", () => ({
  getWsClient: () => ({
    emit: emitMock,
    once: onceMock,
    isConnected: isConnectedMock,
  }),
}));

vi.mock("sonner", () => ({ toast: { error: toastErrorMock } }));

vi.mock("@/lib/i18n", () => ({ useT: () => (key: string) => key }));

vi.mock("../../api/executions", () => ({
  executionsApi: { continueExecution: continueExecutionMock },
}));

import { applyExecutionSnapshot } from "../apply-execution-snapshot";
import { useExecutionInteractionCommands } from "../use-execution-interaction-commands";
import {
  useExecutionStore,
  type ConversationItem,
  type NodeResult,
} from "../../stores/execution-store";
import type { ExecutionData } from "../../api/executions";

const EXECUTION_ID = "exec-1";
const NODE_ID = "node-form";
const ROW_ID = "ne-form-1";
const FORM_CONFIG = {
  title: "신청서",
  fields: [
    { name: "email", label: "이메일", type: "text" },
    { name: "memo", label: "메모", type: "textarea" },
  ],
};
const VALUES = { email: "x", memo: "문 앞에 두세요" };
const HISTORY: ConversationItem[] = [
  { type: "user", content: "주문 취소", turnIndex: 1 },
];

const GENERAL = "executions.interactionError.internalError";
const NOT_WAITING = "executions.interactionError.invalidState";

const onCommandFailed = vi.fn();
const state = () => useExecutionStore.getState();

function formRow(patch: Partial<NodeResult> = {}): NodeResult {
  return {
    nodeExecutionId: ROW_ID,
    nodeId: NODE_ID,
    nodeLabel: "신청서",
    nodeType: "form",
    nodeCategory: "presentation",
    status: "waiting_for_input",
    outputData: null,
    startedAt: "2026-12-24T01:00:00.000Z",
    ...patch,
  };
}

function waitForForm(row: Partial<NodeResult> = {}): void {
  act(() => {
    const result = formRow(row);
    state().addNodeResult(result);
    state().pauseForForm(result.nodeId, FORM_CONFIG);
  });
}

/** 화면의 제출 핸들러처럼 보낸 뒤 폼을 내린다. */
function submitForm(values: Record<string, unknown> = VALUES): void {
  const { result } = renderHook(() =>
    useExecutionInteractionCommands(EXECUTION_ID, onCommandFailed),
  );
  act(() => {
    result.current.submitForm(values);
    state().resumeFromForm();
  });
}

/** n 번째로 보낸 제출의 ack 를 돌려준다. */
function ack(payload: unknown, index = 0): void {
  const calls = onceMock.mock.calls.filter(
    ([event]) => event === "execution.form_submitted",
  );
  const handler = calls[index][1] as (resp: unknown) => void;
  act(() => handler(payload));
}

function restError(
  status: number,
  error?: Record<string, unknown>,
): AxiosError {
  const headers = { headers: new AxiosHeaders() };
  return new AxiosError("Request failed", "ERR_BAD_REQUEST", headers, {}, {
    status,
    statusText: "",
    headers: {},
    config: headers,
    data: error ? { error } : "",
  } as AxiosResponse);
}

function validationError(details: unknown): AxiosError {
  return restError(400, {
    code: "VALIDATION_ERROR",
    message: "서버 문구",
    details,
  });
}

async function flushRest(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** REST 로 제출하고 실패 응답을 받는다. `beforeFailure` 는 응답이 오기 전에 일어난 일이다. */
async function submitOverRest(
  error: unknown,
  beforeFailure?: () => void,
): Promise<void> {
  isConnectedMock.mockReturnValue(false);
  let reject: (err: unknown) => void = () => {};
  continueExecutionMock.mockReturnValue(
    new Promise((_, rejectRest) => {
      reject = rejectRest;
    }),
  );
  submitForm();
  if (beforeFailure) act(beforeFailure);
  reject(error);
  await flushRest();
}

/** 폼 노드가 아직 입력을 기다린다는 조회 응답. 받을 때마다 새 객체다. */
function waitingSnapshot(rowId = ROW_ID): ExecutionData {
  return {
    id: EXECUTION_ID,
    status: "waiting_for_input",
    startedAt: "2026-12-24T00:59:00.000Z",
    nodeExecutions: [
      {
        id: rowId,
        nodeId: NODE_ID,
        status: "waiting_for_input",
        startedAt: "2026-12-24T01:00:00.000Z",
        node: { id: NODE_ID, type: "form", label: "신청서" },
        outputData: {
          config: FORM_CONFIG,
          output: {},
          meta: { interactionType: "form" },
        },
      },
    ],
  } as unknown as ExecutionData;
}

function expectFormRestored(epoch: number): void {
  expect(state().status).toBe("waiting_for_input");
  expect(state().waitingNodeId).toBe(NODE_ID);
  expect(state().waitingFormConfig).toEqual(FORM_CONFIG);
  expect(state().waitingInteractionType).toBe("form");
  expect(state().isWaitingAiResponse).toBe(false);
  expect(state().conversationMessages).toEqual(HISTORY);
  expect(state().promptRender.restoredInputs?.formValues).toEqual(VALUES);
  // 폼을 채운 값으로 새로 그리게 한다.
  expect(state().promptRender.epoch).toBeGreaterThan(epoch);
}

beforeEach(() => {
  for (const mock of [
    emitMock,
    onceMock,
    toastErrorMock,
    continueExecutionMock,
    onCommandFailed,
  ]) {
    mock.mockReset();
  }
  isConnectedMock.mockReset();
  isConnectedMock.mockReturnValue(true);
  state().reset();
  state().startExecution(EXECUTION_ID);
  state().setConversationMessages(HISTORY, null);
});

describe("실패하면 폼과 제출한 값을 바로 되살린다", () => {
  it("제출한 직후에는 폼이 내려가고 제출 항목이 하나 는다", () => {
    waitForForm();
    submitForm();

    expect(state().status).toBe("running");
    expect(state().waitingFormConfig).toBeNull();
    expect(state().conversationMessages).toHaveLength(HISTORY.length + 1);
  });

  it("WebSocket 실패 ack", () => {
    waitForForm();
    submitForm();
    const { epoch } = state().promptRender;

    ack({
      success: false,
      error: "거절",
      errorCode: "EXECUTION_INTERNAL_ERROR",
    });

    expectFormRestored(epoch);
    expect(toastErrorMock).toHaveBeenCalledExactlyOnceWith(GENERAL);
    // 폼을 이미 되살렸으므로 다음 조회 응답을 다시 넣게 하지 않는다.
    expect(onCommandFailed).not.toHaveBeenCalled();
  });

  it.each([
    ["네트워크 에러", new AxiosError("Network Error", "ERR_NETWORK"), GENERAL],
    ["503", restError(503, { code: "EXECUTION_ENQUEUE_FAILED" }), GENERAL],
    [
      "403 EDITOR_REQUIRED",
      restError(403, { code: "EDITOR_REQUIRED" }),
      "errors.codes.editorRequired",
    ],
    [
      "403 NOT_A_MEMBER",
      restError(403, { code: "NOT_A_MEMBER" }),
      "errors.codes.notAMember",
    ],
    ["필드 내용이 없는 400", validationError(undefined), GENERAL],
  ])("REST %s", async (_name, error, toastKey) => {
    waitForForm();
    const { epoch } = state().promptRender;

    await submitOverRest(error);

    expectFormRestored(epoch);
    expect(state().promptRender.restoredInputs?.fieldErrors).toBeUndefined();
    expect(toastErrorMock).toHaveBeenCalledExactlyOnceWith(toastKey);
    expect(onCommandFailed).not.toHaveBeenCalled();
  });

  it("다른 노드를 보고 있었으면 폼 노드로 선택을 옮긴다", () => {
    waitForForm();
    submitForm();
    act(() => useExecutionStore.setState({ selectedResultNodeId: "ne-other" }));

    ack({ success: false });

    expect(state().selectedResultNodeId).toBe(ROW_ID);
  });

  it("다시 제출해 또 실패해도 되살린다", () => {
    waitForForm();
    submitForm({ email: "처음", memo: "" });
    ack({ success: false }, 0);
    submitForm();
    const { epoch } = state().promptRender;

    ack({ success: false }, 1);

    expectFormRestored(epoch);
  });
});

describe("400 VALIDATION_ERROR 의 필드별 문구", () => {
  it("폼에 있는 필드면 그 필드에 보이고 토스트는 띄우지 않는다", async () => {
    waitForForm();

    await submitOverRest(
      validationError([
        {
          field: "email",
          message: "이메일 형식이 아니에요.",
          code: "INVALID_FIELD",
        },
      ]),
    );

    expectFormRestored(0);
    expect(state().promptRender.restoredInputs?.fieldErrors).toEqual({
      email: "이메일 형식이 아니에요.",
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it.each([
    ["폼에 없는 필드", [{ field: "phone", message: "필수예요." }]],
    ["빈 문구", [{ field: "email", message: "  " }]],
    ["문자열이 아닌 문구", [{ field: "email", message: 42 }]],
    ["배열이 아닌 details", { email: "필수예요." }],
    ["빈 항목", [null, "email"]],
  ])("%s 는 일반 실패 문구를 띄운다", async (_name, details) => {
    waitForForm();

    await submitOverRest(validationError(details));

    expectFormRestored(0);
    expect(state().promptRender.restoredInputs?.fieldErrors).toBeUndefined();
    expect(toastErrorMock).toHaveBeenCalledExactlyOnceWith(GENERAL);
  });

  it("폼을 되살리지 못하면 필드 문구 대신 일반 실패 문구를 띄운다", async () => {
    waitForForm();

    await submitOverRest(
      validationError([{ field: "email", message: "이메일 형식이 아니에요." }]),
      () => state().pauseForButtons("node-next", { buttons: [] }),
    );

    expect(state().waitingNodeId).toBe("node-next");
    expect(toastErrorMock).toHaveBeenCalledExactlyOnceWith(GENERAL);
  });
});

describe("입력 대기가 아니라는 거절이면 되살리지 않는다", () => {
  function expectNotRestored(): void {
    expect(state().status).toBe("running");
    expect(state().waitingFormConfig).toBeNull();
    expect(state().isWaitingAiResponse).toBe(false);
    expect(state().conversationMessages).toHaveLength(HISTORY.length + 1);
    expect(toastErrorMock).toHaveBeenCalledExactlyOnceWith(NOT_WAITING);
    expect(onCommandFailed).toHaveBeenCalledTimes(1);
  }

  it("WebSocket INVALID_EXECUTION_STATE", () => {
    waitForForm();
    submitForm();
    act(() => state().setWaitingAiResponse(true));

    ack({ success: false, errorCode: "INVALID_EXECUTION_STATE" });

    expectNotRestored();
  });

  it("REST 422 INVALID_STATE", async () => {
    waitForForm();

    await submitOverRest(restError(422, { code: "INVALID_STATE" }), () =>
      state().setWaitingAiResponse(true),
    );

    expectNotRestored();
  });
});

describe("실패를 알기 전에 화면이 바뀌었다", () => {
  /** 실패 ack 앞뒤로 store 가 그대로인지 본다. */
  function expectUntouchedByFailure(
    change: () => void,
    index = 0,
    [errorCode, message] = ["EXECUTION_INTERNAL_ERROR", GENERAL],
  ): void {
    act(change);
    const before = state();

    ack({ success: false, errorCode }, index);

    expect(state()).toEqual(before);
    expect(toastErrorMock).toHaveBeenCalledExactlyOnceWith(message);
    expect(onCommandFailed).toHaveBeenCalledTimes(1);
  }

  beforeEach(() => {
    waitForForm();
    submitForm();
  });

  it("다음 노드가 입력을 기다린다", () => {
    expectUntouchedByFailure(() => {
      state().pauseForButtons("node-next", { buttons: [] });
      state().setWaitingAiResponse(true);
    });
  });

  it("다음 노드가 입력을 기다리는데 입력 대기가 아니라는 거절이 왔다", () => {
    expectUntouchedByFailure(
      () => {
        state().pauseForButtons("node-next", { buttons: [] });
        state().setWaitingAiResponse(true);
      },
      0,
      ["INVALID_EXECUTION_STATE", NOT_WAITING],
    );
  });

  it("같은 노드가 다음 반복에서 폼을 새로 띄웠다", () => {
    expectUntouchedByFailure(() => {
      state().addNodeResult(formRow({ status: "completed" }));
      state().addNodeResult(
        formRow({
          nodeExecutionId: "ne-form-2",
          startedAt: "2026-12-24T01:05:00.000Z",
        }),
      );
      state().pauseForForm(NODE_ID, FORM_CONFIG);
    });
  });

  it.each(["completed", "failed", "cancelled", "skipped"] as const)(
    "폼 노드의 실행 행이 끝났다(%s)",
    (status) => {
      expectUntouchedByFailure(() =>
        state().addNodeResult(formRow({ status })),
      );
    },
  );

  it("실행이 끝났다", () => {
    expectUntouchedByFailure(() => state().completeExecution());
  });

  it("다른 실행으로 옮겼다", () => {
    expectUntouchedByFailure(() => state().startExecution("exec-2"));
  });

  it("먼저 되살아난 폼을 다시 제출했다", () => {
    act(() => applyExecutionSnapshot(waitingSnapshot()));
    submitForm({ email: "두 번째", memo: "" });

    expectUntouchedByFailure(() => {}, 0);
  });
});

describe("실패를 알기 전에 화면이 바뀌었다(REST)", () => {
  it("다음 노드가 입력을 기다리는데 INVALID_STATE 거절이 왔다", async () => {
    waitForForm();
    let before = state();

    await submitOverRest(restError(422, { code: "INVALID_STATE" }), () => {
      state().pauseForButtons("node-next", { buttons: [] });
      state().setWaitingAiResponse(true);
      before = state();
    });

    expect(state()).toEqual(before);
    expect(toastErrorMock).toHaveBeenCalledExactlyOnceWith(NOT_WAITING);
    expect(onCommandFailed).toHaveBeenCalledTimes(1);
  });
});

describe("조회 응답과 함께 쓸 때", () => {
  it("폴링이 같은 폼을 먼저 다시 띄웠으면 그 폼에 제출한 값을 채운다", () => {
    waitForForm();
    submitForm();
    act(() => applyExecutionSnapshot(waitingSnapshot()));
    expect(state().waitingInteractionType).toBe("form");
    expect(state().promptRender.restoredInputs).toBeNull();
    const { epoch } = state().promptRender;

    ack({ success: false });

    expectFormRestored(epoch);
    expect(onCommandFailed).not.toHaveBeenCalled();
  });

  it("되살린 폼은 같은 대기의 응답을 또 받아도 새로 그리지 않는다", () => {
    waitForForm();
    submitForm();
    ack({ success: false });
    const { promptRender } = state();

    act(() => applyExecutionSnapshot(waitingSnapshot()));
    // 실시간 이벤트가 같은 대기를 뒤늦게 알려도 같다.
    act(() => state().pauseForForm(NODE_ID, { ...FORM_CONFIG }));

    expect(state().promptRender).toBe(promptRender);
  });

  it("응답을 받지 못했지만 서버가 처리했으면 다음 응답이 폼을 내린다", async () => {
    waitForForm();
    await submitOverRest(new AxiosError("Network Error", "ERR_NETWORK"));
    expect(state().waitingInteractionType).toBe("form");

    const resumed = waitingSnapshot();
    act(() =>
      applyExecutionSnapshot({
        ...resumed,
        status: "running",
        nodeExecutions: resumed.nodeExecutions?.map((ne) => ({
          ...ne,
          status: "completed",
          outputData: { config: FORM_CONFIG, output: VALUES },
        })),
      } as ExecutionData),
    );

    expect(state().status).toBe("running");
    expect(state().waitingFormConfig).toBeNull();
  });
});

describe("성공한 제출", () => {
  it("WebSocket 성공 ack 뒤에 폼을 다시 띄우지 않는다", () => {
    waitForForm();
    submitForm();
    const before = state();

    ack({ success: true });

    expect(state()).toEqual(before);
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(onCommandFailed).not.toHaveBeenCalled();
  });

  it("REST 성공 응답 뒤에 폼을 다시 띄우지 않는다", async () => {
    isConnectedMock.mockReturnValue(false);
    continueExecutionMock.mockResolvedValue({ data: {} });
    waitForForm();
    submitForm();
    const before = state();

    await flushRest();

    expect(continueExecutionMock).toHaveBeenCalledWith(EXECUTION_ID, VALUES);
    expect(state()).toEqual(before);
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(onCommandFailed).not.toHaveBeenCalled();
  });

  it("실패 뒤 다시 제출해 성공하면 다음 응답 전까지 폼을 다시 띄우지 않는다", () => {
    waitForForm();
    submitForm();
    ack({ success: false }, 0);
    submitForm();

    ack({ success: true }, 1);

    expect(state().status).toBe("running");
    expect(state().waitingFormConfig).toBeNull();
    expect(onCommandFailed).not.toHaveBeenCalled();
  });

  it("제출이 실패하기 전에 실행이 취소됐으면 폼을 다시 띄우지 않는다", async () => {
    waitForForm();
    await submitOverRest(restError(500), () => state().cancelExecution());

    expect(state().status).toBe("failed");
    expect(state().waitingNodeId).toBeNull();
    expect(state().waitingFormConfig).toBeNull();
  });
});
