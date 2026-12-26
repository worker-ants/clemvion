import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { useLocaleStore } from "@/lib/stores/locale-store";

const listIntegrationsMock = vi.fn();
const mcpToolsMock = vi.fn();
vi.mock("@/lib/api/integrations", () => ({
  integrationsApi: {
    list: (...args: unknown[]) => listIntegrationsMock(...args),
    mcpTools: (...args: unknown[]) => mcpToolsMock(...args),
  },
}));

import { BindingEditor } from "../binding-editor";

const TICKET_SCHEMA = {
  type: "object",
  properties: { title: { type: "string" }, count: { type: "integer" }, tags: { type: "array" } },
  required: ["title"],
};
const TICKET_TOOL = { name: "create_ticket", title: "티켓 만들기", description: "Open a support ticket", inputSchema: TICKET_SCHEMA };

const WRITE_TOOL = {
  id: "ticket.create",
  type: "create",
  input: { 제목: { kind: "string" } },
  output: { 번호: { kind: "string" } },
};
const MCP_BINDING = { service: "mcp", operation: "create_ticket", inputSchema: TICKET_SCHEMA };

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

function renderEditor(initial: Record<string, unknown>, issues?: ProcedureBookCheckIssue[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} issues={issues} />
    </QueryClientProvider>,
  );
}

function integration(id: string, status = "connected") {
  return { id, name: `서버 ${id}`, serviceType: "mcp", authType: "bearer_token", status, scope: "organization" };
}

function fieldRow(path: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-field-path="${path}"]`);
  if (!element) throw new Error(`no field ${path}`);
  return element;
}

function textOf(path: string): HTMLElement {
  return within(fieldRow(path)).getByRole("textbox");
}

/** 통합을 고르고 「가져오기」를 누른다. */
async function fetchTools(id: string) {
  const select = screen.getByLabelText("MCP 통합");
  await waitFor(() => expect(within(select).queryByRole("option", { name: new RegExp(id) })).not.toBeNull());
  fireEvent.change(select, { target: { value: id } });
  fireEvent.click(screen.getByRole("button", { name: "가져오기" }));
}

describe("MCP 바인딩 칸", () => {
  const originalLocale = useLocaleStore.getState().locale;

  beforeEach(() => {
    vi.clearAllMocks();
    lastBinding = undefined;
    useLocaleStore.setState({ locale: "ko" });
    listIntegrationsMock.mockResolvedValue({ data: [integration("m-1"), integration("m-2", "error")] });
    mcpToolsMock.mockResolvedValue({ items: [TICKET_TOOL, { name: "get_order", inputSchema: { type: "object" } }], truncated: false });
  });
  afterEach(() => {
    useLocaleStore.setState({ locale: originalLocale });
  });

  it("도구를 가져와 고르면 도구 이름과 규격 사본을 채우고 고른 통합은 남기지 않는다", async () => {
    renderEditor(WRITE_TOOL);
    fireEvent.change(screen.getByLabelText("서비스 유형"), { target: { value: "mcp" } });
    expect(lastBinding).toEqual({ service: "mcp" });
    await fetchTools("m-1");

    fireEvent.click(await screen.findByRole("button", { name: /create_ticket/ }));
    expect(mcpToolsMock).toHaveBeenCalledWith("m-1");
    expect(listIntegrationsMock).toHaveBeenCalledWith(expect.objectContaining({ serviceType: ["mcp"] }));
    expect(lastBinding).toEqual({ service: "mcp", operation: "create_ticket", inputSchema: TICKET_SCHEMA });
    expect(screen.getByLabelText<HTMLInputElement>("도구 이름").value).toBe("create_ticket");
    expect(within(fieldRow("binding.params.title")).getByText("필수")).toBeTruthy();
  });

  it("다른 도구를 골라도 이미 적은 인자는 지우지 않는다", async () => {
    renderEditor({ ...WRITE_TOOL, binding: { ...MCP_BINDING, params: { title: "$input.제목" } } });
    await fetchTools("m-1");
    fireEvent.click(await screen.findByRole("button", { name: /get_order/ }));
    expect(lastBinding).toEqual({
      service: "mcp",
      operation: "get_order",
      inputSchema: { type: "object" },
      params: { title: "$input.제목" },
    });
  });

  it("서버가 알린 설명은 고르는 목록에만 보이고 검색어로 목록을 줄인다", async () => {
    renderEditor({ ...WRITE_TOOL, binding: { service: "mcp" } });
    await fetchTools("m-1");
    expect(await screen.findByText("Open a support ticket")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("도구 찾기"), { target: { value: "order" } });
    expect(screen.queryByRole("button", { name: /create_ticket/ })).toBeNull();
    expect(screen.getByRole("button", { name: /get_order/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("도구 찾기"), { target: { value: "없는 도구" } });
    expect(screen.getByText("찾는 도구가 없어요")).toBeTruthy();
    expect(JSON.stringify(lastBinding ?? {})).not.toContain("support");
  });

  it("연결됨이 아닌 통합은 고르지 못하고 통합이 없으면 알린다", async () => {
    const { unmount } = renderEditor({ ...WRITE_TOOL, binding: { service: "mcp" } });
    const option = await screen.findByRole<HTMLOptionElement>("option", { name: /m-2/ });
    expect(option.disabled).toBe(true);
    unmount();

    listIntegrationsMock.mockResolvedValue({ data: [] });
    renderEditor({ ...WRITE_TOOL, binding: { service: "mcp" } });
    expect(await screen.findByText(/쓸 수 있는 MCP 통합이 없어요/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "가져오기" }).disabled).toBe(true);
  });

  it("목록이 잘렸거나 비었으면 알린다", async () => {
    mcpToolsMock.mockResolvedValueOnce({ items: [TICKET_TOOL], truncated: true });
    renderEditor({ ...WRITE_TOOL, binding: { service: "mcp" } });
    await fetchTools("m-1");
    expect(await screen.findByText(/도구 목록이 길어서 일부만 가져왔어요/)).toBeTruthy();

    mcpToolsMock.mockResolvedValueOnce({ items: [], truncated: false });
    fireEvent.click(screen.getByRole("button", { name: "가져오기" }));
    expect(await screen.findByText("이 서버가 알린 도구가 없어요")).toBeTruthy();
  });

  it.each([
    ["MCP_TIMEOUT", "MCP 서버가 제때 응답하지 않았어요. 잠시 뒤 다시 시도하세요"],
    ["MCP_READ_LIMIT_EXCEEDED", "MCP 서버가 보낸 도구 목록이 너무 커서 끝까지 읽지 못했어요. 운영자에게 읽기 한도를 확인해 달라고 하세요"],
  ])("가져오지 못하면 에러 코드 %s 로 고른 문구를 보이고 적은 값은 그대로 둔다", async (code, text) => {
    mcpToolsMock.mockRejectedValueOnce({ response: { status: 502, data: { error: { code, message: "Internal server error" } } } });
    renderEditor({ ...WRITE_TOOL, binding: MCP_BINDING });
    await fetchTools("m-1");
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByText("Internal server error")).toBeNull();
    expect(lastBinding).toBeUndefined();
    expect(screen.getByLabelText<HTMLInputElement>("도구 이름").value).toBe("create_ticket");
  });

  it("통합을 바꾸면 앞 통합에서 가져온 목록을 지운다", async () => {
    listIntegrationsMock.mockResolvedValue({ data: [integration("m-1"), integration("m-3")] });
    renderEditor({ ...WRITE_TOOL, binding: { service: "mcp" } });
    await fetchTools("m-1");
    expect(await screen.findByRole("button", { name: /create_ticket/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("MCP 통합"), { target: { value: "m-3" } });
    expect(screen.queryByRole("button", { name: /create_ticket/ })).toBeNull();
  });

  it("늦게 온 앞 통합의 목록은 버린다", async () => {
    listIntegrationsMock.mockResolvedValue({ data: [integration("m-1"), integration("m-3")] });
    let answer: (value: unknown) => void = () => {};
    mcpToolsMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    renderEditor({ ...WRITE_TOOL, binding: { service: "mcp" } });
    await fetchTools("m-1");
    fireEvent.change(screen.getByLabelText("MCP 통합"), { target: { value: "m-3" } });
    answer({ items: [TICKET_TOOL], truncated: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole("button", { name: /create_ticket/ })).toBeNull();
  });

  it("도구 이름과 규격을 손으로 적고 규격의 종류로 인자를 적는다", () => {
    renderEditor({ ...WRITE_TOOL, binding: { service: "mcp" } });
    fireEvent.change(screen.getByLabelText("도구 이름"), { target: { value: "create_ticket" } });
    fireEvent.change(textOf("binding.inputSchema"), { target: { value: JSON.stringify(TICKET_SCHEMA) } });
    fireEvent.change(screen.getByLabelText("title 에 넣을 값"), { target: { value: "input:제목" } });
    fireEvent.change(screen.getByLabelText("count 에 넣을 값"), { target: { value: "literal" } });
    fireEvent.change(screen.getByLabelText("count 리터럴 값"), { target: { value: "3" } });
    fireEvent.change(textOf("binding.params.tags"), { target: { value: '["cs"]' } });
    expect(lastBinding).toEqual({ ...MCP_BINDING, params: { title: "$input.제목", count: 3, tags: ["cs"] } });
    expect(within(screen.getByLabelText("title 에 넣을 값")).getByText("고객 ID ($principal.userId)")).toBeTruthy();
  });

  it("규격에 없는 인자는 이름을 적어 더하고 규격이 받지 않으면 표시한다", () => {
    renderEditor({ ...WRITE_TOOL, binding: MCP_BINDING });
    fireEvent.change(screen.getByLabelText("새 인자 이름"), { target: { value: "memo" } });
    fireEvent.click(screen.getByRole("button", { name: "인자 추가" }));
    expect(lastBinding).toEqual({ ...MCP_BINDING, params: { memo: "" } });
    expect(within(fieldRow("binding.params.memo")).queryByText("규격에 없는 인자")).toBeNull();

    fireEvent.change(textOf("binding.inputSchema"), { target: { value: JSON.stringify({ ...TICKET_SCHEMA, additionalProperties: false }) } });
    expect(within(fieldRow("binding.params.memo")).getByText("규격에 없는 인자")).toBeTruthy();
  });

  it("출력 경로는 응답 예시에서 고른다", () => {
    renderEditor({ ...WRITE_TOOL, binding: MCP_BINDING });
    fireEvent.change(textOf("binding.responseExample"), { target: { value: '{"ticket":{"id":"T-1"}}' } });
    const output = within(fieldRow("binding.output.번호"));
    fireEvent.change(output.getByRole("combobox"), { target: { value: "ticket.id" } });
    expect(output.queryByText("확인 안 된 경로")).toBeNull();
    fireEvent.change(output.getByRole("combobox"), { target: { value: "ticket.no" } });
    expect(output.getByText("확인 안 된 경로")).toBeTruthy();
  });

  it("글만 돌려주는 도구의 결과 전체를 출력에 매핑하고 되돌린다", () => {
    renderEditor({ ...WRITE_TOOL, binding: { ...MCP_BINDING, output: { 번호: "id" } } });
    const row = within(fieldRow("binding.output.번호"));
    fireEvent.click(row.getByLabelText("결과 전체"));
    expect(lastBinding).toMatchObject({ output: { 번호: "" } });
    expect(row.getByLabelText<HTMLInputElement>("결과 전체").checked).toBe(true);
    expect(row.getByRole<HTMLInputElement>("textbox").disabled).toBe(true);

    fireEvent.click(row.getByLabelText("결과 전체"));
    expect(lastBinding).not.toHaveProperty("output");
    expect(row.getByRole<HTMLInputElement>("textbox").disabled).toBe(false);
  });

  it("다른 서비스는 이미 결과 전체로 적힌 출력에만 그 표시를 보인다", () => {
    const http = { service: "http", method: "GET", path: "/orders" };
    const { unmount } = renderEditor({ ...WRITE_TOOL, type: "read", binding: { ...http, output: { 번호: "" } } });
    expect(within(fieldRow("binding.output.번호")).getByLabelText<HTMLInputElement>("결과 전체").checked).toBe(true);
    unmount();
    renderEditor({ ...WRITE_TOOL, type: "read", binding: http });
    expect(screen.queryByLabelText("결과 전체")).toBeNull();
  });

  it("조회 계약에만 도구가 상태를 바꾸지 않는지 확인하라고 안내한다", () => {
    const notice = /상태를 바꾸지 않는지 확인하세요/;
    const { unmount } = renderEditor({ ...WRITE_TOOL, type: "read", binding: MCP_BINDING });
    expect(screen.getByText(notice)).toBeTruthy();
    unmount();
    renderEditor({ ...WRITE_TOOL, binding: MCP_BINDING });
    expect(screen.queryByText(notice)).toBeNull();
  });

  it("칸마다 그 칸을 가리키는 승인 검증 항목을 보인다", () => {
    const issue = (path: string, message: string): ProcedureBookCheckIssue => ({
      severity: "error",
      code: "binding-test",
      kind: "tool",
      target: "ticket.create",
      message,
      path,
    });
    renderEditor({ ...WRITE_TOOL, binding: { ...MCP_BINDING, params: { title: "" } } }, [
      issue("binding.operation", "도구 오류"),
      issue("binding.inputSchema", "규격 오류"),
      issue("binding.params", "인자 묶음 오류"),
      issue("binding.params.title", "인자 오류"),
      issue("binding.responseExample", "예시 오류"),
    ]);
    expect(within(fieldRow("binding.operation")).getByText("도구 오류")).toBeTruthy();
    expect(within(fieldRow("binding.inputSchema")).getByText("규격 오류")).toBeTruthy();
    expect(within(fieldRow("binding.params")).getByText("인자 묶음 오류")).toBeTruthy();
    expect(within(fieldRow("binding.params.title")).getByText("인자 오류")).toBeTruthy();
    expect(within(fieldRow("binding.responseExample")).getByText("예시 오류")).toBeTruthy();
  });
});
