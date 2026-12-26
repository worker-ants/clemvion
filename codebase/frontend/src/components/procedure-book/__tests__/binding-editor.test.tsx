import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import type { Cafe24NodeExtras, MakeshopNodeExtras, NodeDefinition } from "@/lib/node-definitions/types";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useNodeDefinitionsStore } from "@/lib/stores/node-definitions-store";
import { BindingEditor } from "../binding-editor";

// labelKey 는 카탈로그 사전에 없는 키라 라벨이 키 그대로 보인다.
const CAFE24 = {
  operationsByResource: {
    order: [
      {
        status: "supported",
        id: "returnrequests_create",
        labelKey: "cafe24.tst.returnrequests_create",
        description: "반품 요청",
        scope: "write",
        effect: "write",
        paginated: false,
        requiredFields: ["order_id", "items"],
        fields: [
          { name: "shop_no", type: "number", location: "body", required: false },
          { name: "order_id", type: "string", location: "body", required: true },
          { name: "reason_type", type: "enum", location: "body", required: false, enum: ["A", "E"] },
          { name: "items", type: "array", location: "body", required: true },
        ],
      },
      {
        status: "supported",
        id: "order_get",
        labelKey: "cafe24.tst.order_get",
        description: "주문 조회",
        scope: "read",
        effect: "read",
        paginated: false,
        requiredFields: [],
        fields: [{ name: "order_id", type: "string", location: "path", required: false }],
        responseFields: ["order", "order.order_id", "order.member_id"],
      },
    ],
    mileage: [
      {
        status: "supported",
        id: "points_get",
        labelKey: "cafe24.tst.points_get",
        description: "적립금 조회",
        scope: "read",
        effect: "read",
        paginated: false,
        requiredFields: [],
        fields: [],
        restrictedApproval: { level: "scope", approvalGroup: "mileage", inquiryUrl: "https://x" },
      },
    ],
  },
  plannedByResource: {},
} as unknown as Cafe24NodeExtras;

const MAKESHOP = {
  operationsByResource: {
    product: [
      {
        status: "supported",
        id: "product_list",
        labelKey: "makeshop.tst.product_list",
        description: "상품 목록",
        effect: "read",
        paginated: true,
        requiredFields: [],
        fields: [{ name: "keyword", type: "string", location: "query", required: false }],
      },
    ],
  },
} as unknown as MakeshopNodeExtras;

function nodeDefinition(type: string, extras: unknown): NodeDefinition {
  return {
    type,
    category: "integration",
    label: type,
    description: "",
    icon: "ShoppingBag",
    color: "#000",
    inputs: [],
    outputs: [],
    defaultConfig: {},
    configSchema: {},
    extras: extras as Record<string, unknown>,
  } as NodeDefinition;
}

const READ_ORDER = {
  id: "orders.get",
  type: "read",
  access: "owner",
  input: { 주문번호: { kind: "string" } },
  output: { 상태: { kind: "string" } },
  binding: { service: "cafe24", operation: "order_get", params: { order_id: "$input.주문번호" }, owner: { path: "order.member_id" } },
};

function Harness({
  initial,
  issues,
  onBinding,
}: {
  initial: Record<string, unknown>;
  issues?: ProcedureBookCheckIssue[];
  onBinding?: (binding: unknown) => void;
}) {
  const [tool, setTool] = useState(initial);
  return (
    <BindingEditor
      tools={[tool, READ_ORDER]}
      tool={tool}
      issues={issues}
      onChange={(binding) => {
        onBinding?.(binding);
        setTool((current) => {
          const next = { ...current };
          if (binding === undefined) delete next.binding;
          else next.binding = binding;
          return next;
        });
      }}
    />
  );
}

function issue(path: string, message: string, severity: "error" | "warning" = "error"): ProcedureBookCheckIssue {
  return { severity, code: "binding-test", kind: "tool", target: "returns.request", message, path };
}

function fieldRow(path: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-field-path="${path}"]`);
  if (!element) throw new Error(`no field ${path}`);
  return element;
}

let lastBinding: unknown;
const capture = (binding: unknown) => {
  lastBinding = binding;
};

const RETURN_TOOL = {
  id: "returns.request",
  type: "create",
  access: "owner",
  input: { 주문번호: { kind: "string" }, 품목코드: { kind: "string" }, 사유: { kind: "string", optional: true } },
  output: { 반품번호: { kind: "string" } },
};

describe("BindingEditor", () => {
  const originalLocale = useLocaleStore.getState().locale;
  const originalDefinitions = useNodeDefinitionsStore.getState();

  beforeEach(() => {
    lastBinding = undefined;
    useLocaleStore.setState({ locale: "ko" });
    useNodeDefinitionsStore.setState({
      definitions: { cafe24: nodeDefinition("cafe24", CAFE24), makeshop: nodeDefinition("makeshop", MAKESHOP) },
      order: ["cafe24", "makeshop"],
      status: "ready",
    });
  });
  afterEach(() => {
    useLocaleStore.setState({ locale: originalLocale });
    useNodeDefinitionsStore.setState(originalDefinitions);
  });

  it("서비스와 operation 을 고르면 입력 필드로 매핑 표를 만들고 필수 입력을 앞에 표시한다", () => {
    render(<Harness initial={RETURN_TOOL} onBinding={capture} />);
    fireEvent.change(screen.getByLabelText("서비스 유형"), { target: { value: "cafe24" } });
    expect(lastBinding).toEqual({ service: "cafe24" });

    const picker = screen.getByLabelText("operation");
    const groups = within(picker).getAllByRole("group").map((group) => group.getAttribute("label"));
    expect(groups).toHaveLength(2);
    fireEvent.change(picker, { target: { value: "returnrequests_create" } });
    expect(lastBinding).toEqual({ service: "cafe24", operation: "returnrequests_create" });
    expect(within(fieldRow("binding.operation")).getByText("부수효과 있음")).toBeTruthy();

    const rows = [...document.querySelectorAll("[data-field-path^='binding.params.']")].map((row) => row.getAttribute("data-field-path"));
    expect(rows).toEqual(["binding.params.order_id", "binding.params.items", "binding.params.shop_no", "binding.params.reason_type"]);
    expect(within(fieldRow("binding.params.order_id")).getByText("필수")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("order_id 에 넣을 값"), { target: { value: "input:주문번호" } });
    expect(lastBinding).toMatchObject({ params: { order_id: "$input.주문번호" } });
  });

  it("operation 검색어로 목록을 줄이고 별도 승인 operation 을 표시한다", () => {
    render(<Harness initial={{ ...RETURN_TOOL, binding: { service: "cafe24" } }} />);
    fireEvent.change(screen.getByLabelText("operation 찾기"), { target: { value: "적립금" } });
    const picker = screen.getByLabelText("operation");
    const options = within(picker).getAllByRole("option").map((option) => option.getAttribute("value"));
    expect(options).toEqual(["", "points_get"]);
    fireEvent.change(picker, { target: { value: "points_get" } });
    expect(within(fieldRow("binding.operation")).getByText("별도 승인")).toBeTruthy();
  });

  it("배열 입력은 JSON 값으로 저장하고 잎 경로의 승인 검증 항목을 그 칸 아래에 보인다", () => {
    render(
      <Harness
        initial={{ ...RETURN_TOOL, binding: { service: "cafe24", operation: "returnrequests_create" } }}
        issues={[issue("binding.params.items[0].order_item_code", "계약 입력에 없는 필드입니다: 품목")]}
        onBinding={capture}
      />,
    );
    const items = within(fieldRow("binding.params.items")).getByRole("textbox");
    fireEvent.change(items, { target: { value: '[{ "order_item_code": "$input.품목코드", "quantity": 1 }]' } });
    expect(lastBinding).toMatchObject({ params: { items: [{ order_item_code: "$input.품목코드", quantity: 1 }] } });
    expect(within(fieldRow("binding.params.items")).getByText("계약 입력에 없는 필드입니다: 품목")).toBeTruthy();
  });

  it("리터럴은 숫자 필드면 숫자로, $ 로 시작하면 $ 를 하나 더 붙여 저장하고 선택형은 선택지로 고른다", () => {
    render(<Harness initial={{ ...RETURN_TOOL, binding: { service: "cafe24", operation: "returnrequests_create" } }} onBinding={capture} />);
    fireEvent.change(screen.getByLabelText("shop_no 에 넣을 값"), { target: { value: "literal" } });
    fireEvent.change(screen.getByLabelText("shop_no 리터럴 값"), { target: { value: "2" } });
    expect(lastBinding).toMatchObject({ params: { shop_no: 2 } });

    fireEvent.change(screen.getByLabelText("order_id 에 넣을 값"), { target: { value: "literal" } });
    fireEvent.change(screen.getByLabelText("order_id 리터럴 값"), { target: { value: "$100" } });
    expect(lastBinding).toMatchObject({ params: { order_id: "$$100" } });
    expect((screen.getByLabelText("order_id 리터럴 값") as HTMLInputElement).value).toBe("$100");

    fireEvent.change(screen.getByLabelText("reason_type 에 넣을 값"), { target: { value: "literal" } });
    expect(lastBinding).toMatchObject({ params: { reason_type: "A" } });
    const reason = screen.getByLabelText("reason_type 리터럴 값");
    expect(within(reason).getAllByRole("option").map((option) => option.textContent)).toEqual(["A", "E"]);

    fireEvent.change(screen.getByLabelText("shop_no 에 넣을 값"), { target: { value: "" } });
    expect((lastBinding as { params: Record<string, unknown> }).params).not.toHaveProperty("shop_no");
  });

  it("operation 을 바꾸면 새 operation 에도 있는 입력 매핑만 남긴다", () => {
    render(
      <Harness
        initial={{
          ...RETURN_TOOL,
          binding: { service: "cafe24", operation: "returnrequests_create", params: { order_id: "$input.주문번호", items: [] } },
        }}
        onBinding={capture}
      />,
    );
    fireEvent.change(screen.getByLabelText("operation"), { target: { value: "order_get" } });
    expect(lastBinding).toEqual({ service: "cafe24", operation: "order_get", params: { order_id: "$input.주문번호" } });
  });

  it("MakeShop 은 고객 ID 후보와 소유자 확인을 빼고 1단계 제한을 알린다", () => {
    render(<Harness initial={{ ...READ_ORDER, access: "public", binding: { service: "makeshop", operation: "product_list" } }} />);
    expect(screen.getByText(/1단계 MakeShop 바인딩은/)).toBeTruthy();
    const keyword = screen.getByLabelText("keyword 에 넣을 값");
    expect(within(keyword).queryByText(/\$principal\.userId/)).toBeNull();
    expect(document.querySelector("[data-field-path='binding.owner']")).toBeNull();
  });

  it("MakeShop 을 쓰기 계약에 고르면 승인 검증의 1단계 제한 오류를 서비스 유형 칸에 보인다", () => {
    render(
      <Harness
        initial={{ ...RETURN_TOOL, binding: { service: "makeshop" } }}
        issues={[
          { ...issue("type", "MakeShop 바인딩은 1단계에서 상태를 바꾸는 계약에 쓰지 못합니다"), code: "binding-write-service" },
          { ...issue("access", "다른 항목"), code: "unknown-class" },
        ]}
      />,
    );
    const service = fieldRow("binding.service");
    expect(within(service).getByText("MakeShop 바인딩은 1단계에서 상태를 바꾸는 계약에 쓰지 못합니다")).toBeTruthy();
    expect(within(service).queryByText("다른 항목")).toBeNull();
  });

  it("사전 조회 입력은 이 계약의 입력 필드에서만 고른다", () => {
    render(<Harness initial={{ ...RETURN_TOOL, binding: { service: "cafe24", owner: { check: "orders.get", params: {} } } }} />);
    const select = screen.getByLabelText("주문번호 에 넣을 값");
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "(매핑 안 함)",
      "계약 입력 · 주문번호",
      "계약 입력 · 품목코드",
      "계약 입력 · 사유",
    ]);
  });

  it("쓰기 계약의 소유자 확인은 사전 조회만 고르고 같은 이름의 계약 입력으로 조회 입력을 채운다", () => {
    render(
      <Harness
        initial={{ ...RETURN_TOOL, binding: { service: "cafe24", operation: "returnrequests_create" } }}
        issues={[issue("binding.owner", "상태를 바꾸는 소유자 확인 계약은 owner.check 로 사전 조회해야 합니다")]}
        onBinding={capture}
      />,
    );
    const owner = fieldRow("binding.owner");
    expect(within(owner).getByText(/상태를 바꾸는 소유자 확인 계약은/)).toBeTruthy();
    const method = within(owner).getByLabelText("확인 방법");
    expect(within(method).getAllByRole("option").map((option) => option.getAttribute("value"))).toEqual(["", "check"]);
    fireEvent.change(method, { target: { value: "check" } });
    fireEvent.change(screen.getByLabelText("사전 조회 계약"), { target: { value: "orders.get" } });
    expect(lastBinding).toMatchObject({ owner: { check: "orders.get", params: { 주문번호: "$input.주문번호" } } });
  });

  it("응답 필드 목록에 없는 출력 경로를 「확인 안 된 경로」로 표시하고 비우면 매핑을 뺀다", () => {
    render(<Harness initial={{ ...READ_ORDER, binding: { service: "cafe24", operation: "order_get" } }} onBinding={capture} />);
    const status = within(fieldRow("binding.output.상태")).getByRole("combobox");
    fireEvent.change(status, { target: { value: "order.order_status" } });
    expect(lastBinding).toMatchObject({ output: { 상태: "order.order_status" } });
    expect(within(fieldRow("binding.output.상태")).getByText("확인 안 된 경로")).toBeTruthy();

    fireEvent.change(status, { target: { value: "order.order_id" } });
    expect(within(fieldRow("binding.output.상태")).queryByText("확인 안 된 경로")).toBeNull();

    fireEvent.change(status, { target: { value: "" } });
    expect(lastBinding).not.toHaveProperty("output");
  });

  it("HTTP 는 경로 템플릿의 자리표시자마다 경로 값 행을 두고 응답 예시로 경로를 확인한다", () => {
    render(
      <Harness
        initial={{
          ...READ_ORDER,
          binding: { service: "http", method: "GET", path: "/orders/{id}", responseExample: { data: { status: "paid" } } },
        }}
        onBinding={capture}
      />,
    );
    expect(document.querySelector("[data-field-path='binding.params.body']")).toBeNull();
    fireEvent.change(screen.getByLabelText("id 에 넣을 값"), { target: { value: "input:주문번호" } });
    expect(lastBinding).toMatchObject({ params: { path: { id: "$input.주문번호" } } });

    fireEvent.change(screen.getByLabelText("새 쿼리 이름"), { target: { value: "lang" } });
    fireEvent.click(screen.getByRole("button", { name: "쿼리 추가" }));
    fireEvent.change(screen.getByLabelText("lang 에 넣을 값"), { target: { value: "literal" } });
    fireEvent.change(screen.getByLabelText("lang 리터럴 값"), { target: { value: "ko" } });
    expect(lastBinding).toMatchObject({ params: { path: { id: "$input.주문번호" }, query: { lang: "ko" } } });

    const status = within(fieldRow("binding.output.상태")).getByRole("combobox");
    fireEvent.change(status, { target: { value: "data.status" } });
    expect(within(fieldRow("binding.output.상태")).queryByText("확인 안 된 경로")).toBeNull();
  });

  const NOTICE_TOOL = {
    id: "notify.customer",
    type: "create",
    input: { 이메일: { kind: "string" }, 내용: { kind: "string" } },
    output: { 메일번호: { kind: "string" } },
  };
  const serviceNames = () => within(screen.getByLabelText("서비스 유형")).getAllByRole("option").map((option) => (option as HTMLOptionElement).value);

  it("이메일 · 웹훅은 상태를 바꾸는 계약에서만 고른다", () => {
    const { unmount } = render(<Harness initial={{ ...NOTICE_TOOL, type: "read" }} />);
    expect(serviceNames()).toEqual(["", "cafe24", "makeshop", "http", "mcp", "workflow"]);
    unmount();
    render(<Harness initial={NOTICE_TOOL} />);
    expect(serviceNames()).toEqual(["", "cafe24", "makeshop", "http", "email", "webhook", "mcp", "workflow"]);
  });

  it("이메일은 받는 주소를 더하고 빼며 제목과 여러 줄 본문을 적는다", () => {
    render(<Harness initial={NOTICE_TOOL} onBinding={capture} />);
    fireEvent.change(screen.getByLabelText("서비스 유형"), { target: { value: "email" } });
    expect(lastBinding).toEqual({ service: "email" });

    const first = screen.getByLabelText("받는 주소 1 에 넣을 값");
    expect(within(first).queryByText("고객 ID ($principal.userId)")).toBeNull();
    fireEvent.change(first, { target: { value: "input:이메일" } });
    expect(lastBinding).toEqual({ service: "email", params: { to: ["$input.이메일"] } });

    fireEvent.click(screen.getByRole("button", { name: "받는 주소 추가" }));
    fireEvent.change(screen.getByLabelText("받는 주소 2 리터럴 값"), { target: { value: "cs@shop.example" } });
    expect(lastBinding).toEqual({ service: "email", params: { to: ["$input.이메일", "cs@shop.example"] } });
    fireEvent.click(screen.getByRole("button", { name: "받는 주소 1 빼기" }));
    expect(lastBinding).toEqual({ service: "email", params: { to: ["cs@shop.example"] } });

    fireEvent.change(screen.getByLabelText("제목 에 넣을 값"), { target: { value: "literal" } });
    fireEvent.change(screen.getByLabelText("제목 리터럴 값"), { target: { value: "접수 안내" } });
    fireEvent.change(screen.getByLabelText("본문 에 넣을 값"), { target: { value: "literal" } });
    const text = screen.getByLabelText("본문 리터럴 값");
    expect(text.tagName).toBe("TEXTAREA");
    fireEvent.change(text, { target: { value: "첫 줄\n둘째 줄" } });
    expect(lastBinding).toEqual({
      service: "email",
      params: { to: ["cs@shop.example"], subject: "접수 안내", text: "첫 줄\n둘째 줄" },
    });

    const messageId = within(fieldRow("binding.output.메일번호")).getByRole("combobox");
    fireEvent.change(messageId, { target: { value: "messageId" } });
    expect(within(fieldRow("binding.output.메일번호")).queryByText("확인 안 된 경로")).toBeNull();
  });

  it("이메일 칸마다 그 칸을 가리키는 승인 검증 항목을 보인다", () => {
    render(
      <Harness
        initial={{ ...NOTICE_TOOL, binding: { service: "email", params: { to: ["$input.이메일", "x"], subject: "$input.내용", text: "$input.내용" } } }}
        issues={[issue("binding.params.to[1]", "주소 오류"), issue("binding.params.subject", "제목 오류"), issue("binding.params.to", "목록 오류")]}
      />,
    );
    expect(within(fieldRow("binding.params.to[1]")).getByText("주소 오류")).toBeTruthy();
    expect(within(fieldRow("binding.params.to[0]")).queryByText("주소 오류")).toBeNull();
    expect(within(fieldRow("binding.params.subject")).getByText("제목 오류")).toBeTruthy();
    expect(screen.getAllByText("목록 오류")).toHaveLength(1);
  });

  it("받는 주소는 열 곳까지만 더한다", () => {
    render(<Harness initial={{ ...NOTICE_TOOL, binding: { service: "email", params: { to: Array.from({ length: 10 }, (_, i) => `a${i}@b.co`) } } }} />);
    expect((screen.getByRole("button", { name: "받는 주소 추가" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("웹훅은 본문만 적고 출력 경로는 응답 예시에서 고른다", () => {
    render(<Harness initial={NOTICE_TOOL} onBinding={capture} />);
    fireEvent.change(screen.getByLabelText("서비스 유형"), { target: { value: "webhook" } });
    expect(document.querySelector("[data-field-path='binding.method']")).toBeNull();
    expect(document.querySelector("[data-field-path='binding.path']")).toBeNull();
    fireEvent.change(within(fieldRow("binding.params.body")).getByRole("textbox"), { target: { value: '{"text":"$input.내용"}' } });
    expect(lastBinding).toEqual({ service: "webhook", params: { body: { text: "$input.내용" } } });
    const example = within(fieldRow("binding.responseExample")).getByRole("textbox");
    fireEvent.change(example, { target: { value: '{"id":"T-1"}' } });
    fireEvent.change(within(fieldRow("binding.output.메일번호")).getByRole("combobox"), { target: { value: "id" } });
    expect(within(fieldRow("binding.output.메일번호")).queryByText("확인 안 된 경로")).toBeNull();
    // 출력을 만들지 않는 계약은 응답 예시를 비워도 된다.
    fireEvent.change(example, { target: { value: "" } });
    expect(lastBinding).toEqual({ service: "webhook", params: { body: { text: "$input.내용" } }, output: { 메일번호: "id" } });
  });

  it("서비스를 (바인딩 없음)으로 바꾸면 바인딩을 지운다", () => {
    render(<Harness initial={READ_ORDER} onBinding={capture} />);
    fireEvent.change(screen.getByLabelText("서비스 유형"), { target: { value: "" } });
    expect(lastBinding).toBeUndefined();
    expect(screen.queryByLabelText("operation")).toBeNull();
  });

  it("operation 목록을 못 불러오면 안내를 보이고 거절을 처리하지 않은 채 두지 않는다", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      useNodeDefinitionsStore.setState({
        definitions: {},
        order: [],
        status: "idle",
        load: () => {
          useNodeDefinitionsStore.setState({ status: "error", error: "network" });
          return Promise.reject(new Error("network"));
        },
      });
      render(<Harness initial={{ ...RETURN_TOOL, binding: { service: "cafe24" } }} />);
      expect(await screen.findByText("operation 목록을 불러오지 못했어요. 지금 값은 그대로 둬요")).toBeTruthy();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
