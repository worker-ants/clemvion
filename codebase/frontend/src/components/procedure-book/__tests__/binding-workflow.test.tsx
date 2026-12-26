import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { BindingEditor } from "../binding-editor";

const WRITE_TOOL = {
  id: "exchange.create",
  type: "create",
  input: { 주문번호: { kind: "string" }, 수량: { kind: "number" } },
  output: { 접수번호: { kind: "string" } },
};
const WORKFLOW_BINDING = { service: "workflow", operation: "교환 접수" };

let lastBinding: Record<string, unknown> | undefined;

function Harness({ initial, issues }: { initial: Record<string, unknown>; issues?: ProcedureBookCheckIssue[] }) {
  const [tool, setTool] = useState(initial);
  return (
    <BindingEditor
      tools={[tool]}
      tool={tool}
      issues={issues}
      onChange={(binding) => {
        lastBinding = binding;
        setTool((current) => ({ ...current, binding }));
      }}
    />
  );
}

function fieldRow(path: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-field-path="${path}"]`);
  if (!element) throw new Error(`no field ${path}`);
  return element;
}

function textOf(path: string): HTMLElement {
  return within(fieldRow(path)).getByRole("textbox");
}

function addParameter(name: string) {
  fireEvent.change(screen.getByLabelText("새 파라미터 이름"), { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: "파라미터 추가" }));
}

describe("워크플로우 바인딩 칸", () => {
  const originalLocale = useLocaleStore.getState().locale;

  beforeEach(() => {
    lastBinding = undefined;
    useLocaleStore.setState({ locale: "ko" });
  });
  afterEach(() => {
    useLocaleStore.setState({ locale: originalLocale });
  });

  it("서비스 유형에서 골라 이름표를 적고 실제 워크플로우는 노드에서 고른다고 알린다", () => {
    render(<Harness initial={WRITE_TOOL} />);
    fireEvent.change(screen.getByLabelText("서비스 유형"), { target: { value: "workflow" } });
    expect(lastBinding).toEqual({ service: "workflow" });
    expect(within(fieldRow("binding.operation")).getByText(/실제로 부를 워크플로우는 SOP 에이전트 노드에서 골라요/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("워크플로우 이름표"), { target: { value: "교환 접수" } });
    expect(lastBinding).toEqual(WORKFLOW_BINDING);
    fireEvent.change(screen.getByLabelText("워크플로우 이름표"), { target: { value: "" } });
    expect(lastBinding).toEqual({ service: "workflow" });
  });

  it("파라미터는 이름을 적어 더하고 값 칸은 계약 입력 · 고객 ID · 리터럴에서 고른다", () => {
    render(<Harness initial={{ ...WRITE_TOOL, binding: WORKFLOW_BINDING }} />);
    expect(screen.getByText("더한 파라미터가 없어요")).toBeTruthy();
    addParameter("orderId");
    expect(lastBinding).toEqual({ ...WORKFLOW_BINDING, params: { orderId: "" } });
    expect(screen.queryByText("더한 파라미터가 없어요")).toBeNull();

    const value = screen.getByLabelText("orderId 에 넣을 값");
    expect(within(value).getByText("고객 ID ($principal.userId)")).toBeTruthy();
    fireEvent.change(value, { target: { value: "input:주문번호" } });
    addParameter("channel");
    fireEvent.change(screen.getByLabelText("channel 에 넣을 값"), { target: { value: "literal" } });
    fireEvent.change(screen.getByLabelText("channel 리터럴 값"), { target: { value: "$chat" } });
    expect(lastBinding).toEqual({ ...WORKFLOW_BINDING, params: { orderId: "$input.주문번호", channel: "$$chat" } });
    expect(within(fieldRow("binding.params")).queryByText("operation 에 없는 입력")).toBeNull();
  });

  it("값으로 객체가 적힌 파라미터는 JSON 칸으로 보이고 「매핑 안 함」을 고르면 파라미터를 뺀다", () => {
    render(<Harness initial={{ ...WRITE_TOOL, binding: { ...WORKFLOW_BINDING, params: { items: [{ id: "$input.주문번호" }], memo: "x" } } }} />);
    fireEvent.change(textOf("binding.params.items"), { target: { value: '["$input.주문번호"]' } });
    expect(lastBinding).toEqual({ ...WORKFLOW_BINDING, params: { items: ["$input.주문번호"], memo: "x" } });
    fireEvent.change(screen.getByLabelText("memo 에 넣을 값"), { target: { value: "none" } });
    expect(lastBinding).toEqual({ ...WORKFLOW_BINDING, params: { items: ["$input.주문번호"] } });
  });

  it("새 파라미터도 「JSON 값」을 골라 배열 · 객체를 적고 칸을 비우면 뺀다", () => {
    render(<Harness initial={{ ...WRITE_TOOL, binding: WORKFLOW_BINDING }} />);
    addParameter("items");
    const value = screen.getByLabelText("items 에 넣을 값");
    expect(within(value).getByText("JSON 값 (배열 · 객체)")).toBeTruthy();
    fireEvent.change(value, { target: { value: "json" } });
    expect(lastBinding).toEqual({ ...WORKFLOW_BINDING, params: { items: [] } });

    fireEvent.change(textOf("binding.params.items"), { target: { value: '[{"id":"$input.주문번호"}]' } });
    expect(lastBinding).toEqual({ ...WORKFLOW_BINDING, params: { items: [{ id: "$input.주문번호" }] } });
    fireEvent.change(textOf("binding.params.items"), { target: { value: "" } });
    expect(lastBinding).toEqual(WORKFLOW_BINDING);
  });

  it("이름은 부를 워크플로우의 수동 트리거 파라미터와 같게 적으라고 알린다", () => {
    render(<Harness initial={{ ...WRITE_TOOL, binding: WORKFLOW_BINDING }} />);
    expect(within(fieldRow("binding.params")).getByText(/수동 트리거 파라미터와 같게/)).toBeTruthy();
  });

  it("출력 경로는 응답 예시에서 고르고 결과 전체도 고를 수 있다", () => {
    render(<Harness initial={{ ...WRITE_TOOL, binding: WORKFLOW_BINDING }} />);
    fireEvent.change(textOf("binding.responseExample"), { target: { value: '{"ticket":"T-1"}' } });
    const output = within(fieldRow("binding.output.접수번호"));
    fireEvent.change(output.getByRole("combobox"), { target: { value: "ticket" } });
    expect(output.queryByText("확인 안 된 경로")).toBeNull();
    expect(lastBinding).toEqual({ ...WORKFLOW_BINDING, responseExample: { ticket: "T-1" }, output: { 접수번호: "ticket" } });

    fireEvent.click(output.getByLabelText("결과 전체"));
    expect(lastBinding).toMatchObject({ output: { 접수번호: "" } });
  });

  it("조회 계약에만 워크플로우가 상태를 바꾸지 않는지 확인하라고 안내한다", () => {
    const notice = /상태를 바꾸지 않는지 확인하세요/;
    const { unmount } = render(<Harness initial={{ ...WRITE_TOOL, type: "read", binding: WORKFLOW_BINDING }} />);
    expect(screen.getByText(notice)).toBeTruthy();
    unmount();
    render(<Harness initial={{ ...WRITE_TOOL, binding: WORKFLOW_BINDING }} />);
    expect(screen.queryByText(notice)).toBeNull();
  });

  it("소유자 확인은 조회 계약이면 경로와 사전 조회, 쓰기 계약이면 사전 조회만 고른다", () => {
    const methods = () => within(screen.getByLabelText("확인 방법")).getAllByRole("option").map((option) => (option as HTMLOptionElement).value);
    const { unmount } = render(<Harness initial={{ ...WRITE_TOOL, type: "read", access: "owner", binding: WORKFLOW_BINDING }} />);
    expect(methods()).toEqual(["", "path", "check"]);
    unmount();
    render(<Harness initial={{ ...WRITE_TOOL, access: "owner", binding: WORKFLOW_BINDING }} />);
    expect(methods()).toEqual(["", "check"]);
  });

  it("칸마다 그 칸을 가리키는 승인 검증 항목을 보인다", () => {
    const issue = (path: string, message: string): ProcedureBookCheckIssue => ({
      severity: "error",
      code: "binding-test",
      kind: "tool",
      target: "exchange.create",
      message,
      path,
    });
    render(
      <Harness
        initial={{ ...WRITE_TOOL, binding: { ...WORKFLOW_BINDING, params: { orderId: "" } } }}
        issues={[
          issue("binding.operation", "이름표 오류"),
          issue("binding.params", "파라미터 묶음 오류"),
          issue("binding.params.orderId", "파라미터 오류"),
          issue("binding.responseExample", "예시 오류"),
        ]}
      />,
    );
    expect(within(fieldRow("binding.operation")).getByText("이름표 오류")).toBeTruthy();
    expect(within(fieldRow("binding.params")).getByText("파라미터 묶음 오류")).toBeTruthy();
    expect(within(fieldRow("binding.params.orderId")).getByText("파라미터 오류")).toBeTruthy();
    expect(within(fieldRow("binding.responseExample")).getByText("예시 오류")).toBeTruthy();
  });
});
