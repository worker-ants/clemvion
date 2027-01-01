import { beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError, type AxiosResponse } from "axios";

const { toastErrorMock, toastDismissMock } = vi.hoisted(() => ({
  toastErrorMock: vi.fn(),
  toastDismissMock: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { error: toastErrorMock, dismiss: toastDismissMock },
}));

import { LOCALES, translate } from "@/lib/i18n";
import { ERROR_KO } from "@/lib/i18n/backend-labels";
import { useLocaleStore } from "../locale-store";
import {
  SAVE_FAILURE_ERROR_KEYS,
  SAVE_FAILURE_TOAST_ID,
  describeSaveFailure,
  dismissSaveFailure,
  notifySaveFailure,
  type SentCanvas,
} from "../save-failure";

/** 서버가 에러 봉투(`{ error: … }`)로 답한 저장 실패. */
function rejected(
  status: number,
  error: { code?: string; message?: string; details?: unknown },
): AxiosError {
  return new AxiosError(
    `Request failed with status code ${status}`,
    "ERR_BAD_REQUEST",
    undefined,
    undefined,
    { status, data: { error } } as AxiosResponse,
  );
}

const invalid = (details: Array<{ field: string; message: string }>) =>
  rejected(400, {
    code: "VALIDATION_ERROR",
    message: "Input validation failed",
    details: details.map((d) => ({ ...d, code: "INVALID_FIELD" })),
  });

const sent: SentCanvas = {
  nodes: [
    { id: "n-trigger", type: "manual_trigger", label: "수동 트리거" },
    { id: "n-http", type: "http_request", label: "재고 조회" },
    { id: "n-sop", type: "sop_agent", label: "상담 응대" },
    { id: "n-var", type: "variable_declaration", label: "변수 선언" },
  ],
  edges: [
    { sourceNodeId: "n-trigger", targetNodeId: "n-http" },
    { sourceNodeId: "n-http", targetNodeId: "n-gone" },
  ],
};

const texts = (error: unknown, canvas = sent, locale: "ko" | "en" = "ko") =>
  describeSaveFailure(error, canvas, locale).map((reason) => reason.text);

describe("describeSaveFailure — 400 VALIDATION_ERROR 의 details", () => {
  it("노드 필드는 노드 이름과 한국어 문구로 보이고 그 노드를 가리킨다", () => {
    expect(
      describeSaveFailure(
        invalid([
          {
            field: "nodes[1].containerId",
            message: "Container node not found in this canvas",
          },
        ]),
        sent,
        "ko",
      ),
    ).toEqual([
      {
        text: "재고 조회: 이 노드가 들어 있던 컨테이너 노드가 캔버스에 없어요.",
        nodeId: "n-http",
      },
    ]);
  });

  it("설정 값은 줄 끝 괄호에 config. 뒤의 경로를 붙인다", () => {
    expect(
      texts(
        invalid([
          {
            field: "nodes[2].config.connections.http",
            message: "Select an HTTP integration for this connection.",
          },
          {
            field: "nodes[3].config.inputMapping[0].paramName",
            message:
              'Parameter name "identity" is reserved. Use a different name.',
          },
        ]),
      ),
    ).toEqual([
      "상담 응대: HTTP 통합을 골라 주세요. (connections.http)",
      '변수 선언: "identity" 는 쓸 수 없는 파라미터 이름이에요. 다른 이름을 써 주세요. (inputMapping[0].paramName)',
    ]);
  });

  it("연결선은 시작 노드와 끝 노드로 보이고 보낸 캔버스에 없는 쪽은 「없는 노드」로 적는다", () => {
    const reasons = describeSaveFailure(
      invalid([
        {
          field: "edges[1].targetNodeId",
          message: "Target node not found in this canvas",
        },
      ]),
      sent,
      "ko",
    );
    expect(reasons).toEqual([
      { text: "재고 조회 → 없는 노드: 연결선이 끝나는 노드가 캔버스에 없어요." },
    ]);
  });

  it("그 밖의 경로와 보낸 목록을 벗어난 번호는 경로를 그대로 보인다", () => {
    const reasons = describeSaveFailure(
      invalid([
        { field: "name", message: "name must be a string" },
        { field: "nodes[9].type", message: "type must be a string" },
        { field: "edges[9].sourcePort", message: "sourcePort must be a string" },
      ]),
      sent,
      "ko",
    );
    expect(reasons).toEqual([
      { text: "name: name must be a string" },
      { text: "nodes[9].type: type must be a string" },
      { text: "edges[9].sourcePort: sourcePort must be a string" },
    ]);
  });

  it("라이브러리가 만든 문구는 영문 그대로 보인다", () => {
    expect(
      texts(
        invalid([
          {
            field: "nodes[2].config.maxTurns",
            message: "Too big: expected number to be <=100",
          },
        ]),
      ),
    ).toEqual(["상담 응대: Too big: expected number to be <=100 (maxTurns)"]);
  });

  it("영문 화면은 서버 문구를 그대로 보인다", () => {
    expect(
      texts(
        invalid([
          {
            field: "edges[1].targetNodeId",
            message: "Target node not found in this canvas",
          },
        ]),
        sent,
        "en",
      ),
    ).toEqual([
      "재고 조회 → Missing node: Target node not found in this canvas",
    ]);
  });

  it("이름이 빈 노드는 노드 유형으로 보인다", () => {
    expect(
      texts(
        invalid([
          { field: "nodes[0].containerId", message: "Integration not found" },
        ]),
        { nodes: [{ id: "x", type: "http_request", label: "" }], edges: [] },
      ),
    ).toEqual(["http_request: 쓸 수 없는 통합이에요. 통합을 다시 골라 주세요."]);
  });

  it("모양이 다른 원소는 건너뛰고 읽을 원소가 없으면 message 를 보인다", () => {
    expect(
      texts(
        rejected(400, {
          code: "VALIDATION_ERROR",
          message: "Input validation failed",
          details: [null, "x", { field: "name" }, { message: 3 }],
        }),
      ),
    ).toEqual(["Input validation failed"]);
  });
});

describe("describeSaveFailure — details 가 없는 거부와 코드별 이유", () => {
  it.each([
    [
      "Workflow must contain a Manual Trigger node",
      "수동 트리거 노드가 있어야 해요.",
    ],
    [
      "Workflow cannot contain more than one Manual Trigger node",
      "수동 트리거 노드는 하나만 둘 수 있어요.",
    ],
  ])("수동 트리거 노드 개수 오류 「%s」 는 한국어 한 줄이다", (message, ko) => {
    expect(
      describeSaveFailure(
        rejected(400, { code: "VALIDATION_ERROR", message }),
        sent,
        "ko",
      ),
    ).toEqual([{ text: ko }]);
  });

  it("INVALID_TRIGGER_PARAMETERS 는 수동 트리거 노드 이름과 파라미터 이름을 보인다", () => {
    expect(
      describeSaveFailure(
        rejected(400, {
          code: "INVALID_TRIGGER_PARAMETERS",
          message: "Trigger parameter schema is invalid",
          details: [
            { field: "age", code: "INVALID_SCHEMA", message: "x" },
            { field: "[1]", code: "INVALID_SCHEMA", message: "x" },
          ],
        }),
        sent,
        "ko",
      ),
    ).toEqual([
      {
        text: "수동 트리거: 올바르지 않은 파라미터가 있어요 (age)",
        nodeId: "n-trigger",
      },
      {
        text: "수동 트리거: 올바르지 않은 파라미터가 있어요 ([1])",
        nodeId: "n-trigger",
      },
    ]);
  });

  it("RESERVED_VARIABLE_NAME 은 노드 이름과 변수 이름을 보인다", () => {
    expect(
      describeSaveFailure(
        rejected(400, {
          code: "RESERVED_VARIABLE_NAME",
          message: 'Variable names must not start with the reserved prefix "__"',
          details: {
            offenders: [
              { node: "n-var", field: "variables[0].name", name: "__loop" },
            ],
          },
        }),
        sent,
        "ko",
      ),
    ).toEqual([
      {
        text: "변수 선언: 쓸 수 없는 변수 이름이 있어요 (__loop)",
        nodeId: "n-var",
      },
    ]);
  });

  it("DUPLICATE_NODE_LABEL 은 글자가 모두 같은 노드만 겹친 것으로 본다", () => {
    const canvas: SentCanvas = {
      nodes: [
        { id: "a", type: "code", label: "정리" },
        { id: "b", type: "code", label: "정리 " },
        { id: "c", type: "code", label: "조회" },
        { id: "d", type: "code", label: "조회" },
      ],
      edges: [],
    };
    expect(
      describeSaveFailure(
        rejected(409, {
          code: "DUPLICATE_NODE_LABEL",
          message: 'Duplicate node label: "조회"',
        }),
        canvas,
        "ko",
      ),
    ).toEqual([
      { text: "조회: 이름이 같은 노드가 있어요", nodeId: "c" },
      { text: "조회: 이름이 같은 노드가 있어요", nodeId: "d" },
    ]);
  });

  it("GRAPH_VALIDATION_FAILED 는 오류 배지를 보라는 안내 한 줄이다", () => {
    const error = rejected(400, {
      code: "GRAPH_VALIDATION_FAILED",
      message: "Workflow graph validation failed",
      details: { errors: [{ ruleId: "x", message: "y" }] },
    });
    expect(describeSaveFailure(error, sent, "ko")).toEqual([
      { text: ERROR_KO.GRAPH_VALIDATION_FAILED },
    ]);
    expect(texts(error, sent, "en")).toEqual([
      "Workflow graph validation failed",
    ]);
  });

  it.each([
    [409, "WORKFLOW_VERSION_CONFLICT", "다른 저장과 겹쳤어요. 잠시 뒤 다시 저장해 주세요."],
    [
      413,
      "PAYLOAD_TOO_LARGE",
      "워크플로우가 너무 커서 저장할 수 없어요. 노드 설정의 긴 내용을 줄여 주세요.",
    ],
    [403, "EDITOR_REQUIRED", translate("ko", "errors.codes.editorRequired")],
    [500, "INTERNAL_ERROR", translate("ko", "errors.codes.internalError")],
  ])("%i %s 는 코드로 고른 문구 한 줄이다", (status, code, ko) => {
    expect(
      describeSaveFailure(rejected(status, { code, message: "en" }), sent, "ko"),
    ).toEqual([{ text: ko }]);
  });

  it("문구가 없는 코드는 서버 message 를 보인다", () => {
    expect(
      texts(
        rejected(404, {
          code: "RESOURCE_NOT_FOUND",
          message: "Workflow not found",
        }),
      ),
    ).toEqual(["Workflow not found"]);
  });

  it.each([
    ["INVALID_TRIGGER_PARAMETERS", "올바르지 않은 파라미터가 있어요"],
    ["RESERVED_VARIABLE_NAME", "쓸 수 없는 변수 이름이 있어요"],
    ["DUPLICATE_NODE_LABEL", "이름이 같은 노드가 있어요"],
  ])("%s 에 읽을 details 나 겹친 노드가 없으면 문구만 보인다", (code, ko) => {
    expect(
      describeSaveFailure(rejected(400, { code, message: "en" }), sent, "ko"),
    ).toEqual([{ text: ko }]);
  });
});

describe("describeSaveFailure — 응답이 없거나 읽을 수 없을 때", () => {
  it("응답이 없으면 연결을 확인하라고 안내한다", () => {
    expect(texts(new AxiosError("Network Error", "ERR_NETWORK"))).toEqual([
      "서버에 연결하지 못했어요. 인터넷 연결을 확인하고 다시 저장해 주세요.",
    ]);
  });

  it.each([
    ["본문이 에러 봉투가 아닌 응답", rejected(502, {})],
    ["axios 오류가 아닌 오류", new TypeError("x is not a function")],
  ])("%s 는 이유를 모른다고 안내한다", (_, error) => {
    expect(texts(error)).toEqual([
      "이유를 확인하지 못했어요. 잠시 뒤 다시 저장해 주세요.",
    ]);
  });
});

describe("SAVE_FAILURE_ERROR_KEYS", () => {
  it("저장 화면에서 문구를 따로 정한 코드 다섯에 ko · en 문구가 있다", () => {
    expect(Object.keys(SAVE_FAILURE_ERROR_KEYS).sort()).toEqual([
      "DUPLICATE_NODE_LABEL",
      "INVALID_TRIGGER_PARAMETERS",
      "PAYLOAD_TOO_LARGE",
      "RESERVED_VARIABLE_NAME",
      "WORKFLOW_VERSION_CONFLICT",
    ]);
    for (const key of Object.values(SAVE_FAILURE_ERROR_KEYS)) {
      const values = LOCALES.map((locale) => translate(locale, key));
      expect(values).not.toContain(key);
      expect(new Set(values).size).toBe(LOCALES.length);
    }
  });
});

describe("notifySaveFailure", () => {
  beforeEach(() => {
    toastErrorMock.mockReset();
    toastDismissMock.mockReset();
    useLocaleStore.setState({ locale: "ko" });
  });

  /** 저장한 워크플로우가 지금 편집기에 열려 있을 때. */
  const opened = (viewNode: (nodeId: string) => void = vi.fn()) => ({
    workflowId: "wf-1",
    workflowName: "주문 처리",
    viewNode,
  });

  const lastToast = () => {
    const [title, options] = toastErrorMock.mock.calls.at(-1) as [
      string,
      {
        id: string;
        duration: number;
        description: string;
        action?: {
          label: string;
          onClick: (event: { preventDefault: () => void }) => void;
        };
      },
    ];
    return { title, ...options, lines: options.description.split("\n") };
  };

  it("저절로 닫히지 않는 토스트 하나에 제목과 이유를 보인다", () => {
    notifySaveFailure(
      invalid([
        { field: "nodes[1].config.integrationId", message: "Integration not found" },
      ]),
      sent,
      opened(),
    );
    const shown = lastToast();
    expect(shown.title).toBe("저장하지 못했어요");
    expect(shown.id).toBe(SAVE_FAILURE_TOAST_ID);
    expect(shown.duration).toBe(Infinity);
    expect(shown.lines).toEqual([
      "재고 조회: 쓸 수 없는 통합이에요. 통합을 다시 골라 주세요. (integrationId)",
    ]);
  });

  it("5줄까지 보이고 나머지는 「그 밖에 N건」으로 줄인다. 같은 줄은 한 번만 센다", () => {
    const fields = ["a", "b", "c", "d", "e", "f", "g"];
    notifySaveFailure(
      invalid(
        [...fields, "a", "g"].map((field) => ({ field, message: "bad" })),
      ),
      sent,
      opened(),
    );
    expect(lastToast().lines).toEqual([
      "a: bad",
      "b: bad",
      "c: bad",
      "d: bad",
      "e: bad",
      "그 밖에 2건",
    ]);
  });

  it("이유가 꼭 5줄이면 줄이지 않는다", () => {
    notifySaveFailure(
      invalid(["a", "b", "c", "d", "e"].map((field) => ({ field, message: "bad" }))),
      sent,
      opened(),
    );
    expect(lastToast().lines).toHaveLength(5);
  });

  it("「노드 보기」는 이유에 나온 첫 노드로 옮기고 토스트를 닫지 않는다", () => {
    const viewNode = vi.fn();
    notifySaveFailure(
      invalid([
        { field: "name", message: "bad" },
        { field: "nodes[2].type", message: "bad" },
        { field: "nodes[1].type", message: "bad" },
      ]),
      sent,
      opened(viewNode),
    );
    const { action } = lastToast();
    expect(action?.label).toBe("노드 보기");
    const preventDefault = vi.fn();
    action?.onClick({ preventDefault });
    expect(viewNode).toHaveBeenCalledExactlyOnceWith("n-sop");
    // sonner 는 버튼을 누르면 토스트를 닫는다. preventDefault 가 그 동작을 막는다.
    expect(preventDefault).toHaveBeenCalledOnce();
  });

  it("노드를 가리키는 이유가 없으면 버튼이 없다는 것을 값으로 넘긴다", () => {
    notifySaveFailure(
      new AxiosError("Network Error", "ERR_NETWORK"),
      sent,
      opened(),
    );
    const options = toastErrorMock.mock.calls[0][1] as object;
    // 같은 id 로 다시 띄우면 앞 토스트의 값이 남는다. 키가 있어야 앞 버튼을 지운다.
    expect(options).toHaveProperty("action", undefined);
    expect(Object.hasOwn(options, "action")).toBe(true);
  });

  it("화면 언어로 보인다", () => {
    useLocaleStore.setState({ locale: "en" });
    notifySaveFailure(
      new AxiosError("Network Error", "ERR_NETWORK"),
      sent,
      opened(),
    );
    expect(lastToast().title).toBe("Failed to save");
    expect(lastToast().lines).toEqual([
      "Couldn't reach the server. Check your connection and save again.",
    ]);
  });

  describe("저장한 워크플로우가 열려 있지 않으면(viewNode 없음)", () => {
    const closed = (workflowName = "주문 처리") => ({
      workflowId: "wf-1",
      workflowName,
    });
    const nodeRejection = invalid([{ field: "nodes[1].type", message: "bad" }]);

    it("제목에 이름을 적고 노드를 가리키는 이유가 있어도 버튼을 두지 않는다", () => {
      notifySaveFailure(nodeRejection, sent, closed());
      expect(lastToast().title).toBe(
        "「주문 처리」 워크플로우를 저장하지 못했어요",
      );
      expect(lastToast().lines).toEqual(["재고 조회: bad"]);
      expect(lastToast().duration).toBe(Infinity);
      const options = toastErrorMock.mock.calls[0][1] as object;
      expect(options).toHaveProperty("action", undefined);
      expect(Object.hasOwn(options, "action")).toBe(true);
    });

    it("이름이 비어 있으면 제목 없음으로 적는다", () => {
      notifySaveFailure(nodeRejection, sent, closed("  "));
      expect(lastToast().title).toBe(
        "「제목 없음」 워크플로우를 저장하지 못했어요",
      );
    });

    it("영어 화면에서도 이름을 적는다", () => {
      useLocaleStore.setState({ locale: "en" });
      notifySaveFailure(nodeRejection, sent, closed("Orders"));
      expect(lastToast().title).toBe('Failed to save "Orders"');
    });
  });

  describe("dismissSaveFailure", () => {
    it("워크플로우를 주지 않으면 누구의 실패든 닫는다", () => {
      notifySaveFailure(new Error("x"), sent, opened());
      dismissSaveFailure();
      expect(toastDismissMock).toHaveBeenCalledExactlyOnceWith(
        SAVE_FAILURE_TOAST_ID,
      );
    });

    it("워크플로우를 주면 그 워크플로우의 실패를 알리는 토스트일 때만 닫는다", () => {
      notifySaveFailure(new Error("x"), sent, opened());
      dismissSaveFailure("wf-2");
      expect(toastDismissMock).not.toHaveBeenCalled();
      dismissSaveFailure("wf-1");
      expect(toastDismissMock).toHaveBeenCalledExactlyOnceWith(
        SAVE_FAILURE_TOAST_ID,
      );
    });
  });
});
