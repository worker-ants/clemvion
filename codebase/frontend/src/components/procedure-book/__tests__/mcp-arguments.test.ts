import { describe, expect, it } from "vitest";
import { filterMcpTools, mcpArgumentRows, pickMcpTool } from "../mcp-arguments";

const SCHEMA = {
  type: "object",
  properties: {
    memo: { type: "string", description: "남길 말" },
    count: { type: "integer" },
    channel: { type: "string", enum: ["kakao", "sms"] },
    priority: { type: ["number", "null"], enum: [1, 2, null] },
    urgent: { type: "boolean" },
    items: { type: "array" },
    address: { type: "object" },
  },
  required: ["count"],
};

function row(schema: unknown, name: string, params: unknown = {}) {
  const found = mcpArgumentRows(schema, params).find((item) => item.name === name);
  if (!found) throw new Error(`no row ${name}`);
  return found;
}

describe("MCP 인자 행", () => {
  it("규격의 properties 마다 한 행을 두고 필수 인자를 앞에 둔다", () => {
    const rows = mcpArgumentRows(SCHEMA, { memo: "$input.메모" });
    expect(rows.map((item) => item.name)).toEqual(["count", "memo", "channel", "priority", "urgent", "items", "address"]);
    expect(rows[0]).toMatchObject({ required: true, known: true, mapped: false });
    expect(rows[1]).toMatchObject({ required: false, description: "남길 말", mapped: true, value: "$input.메모" });
  });

  it("JSON Schema 의 종류를 칸의 종류로 옮긴다", () => {
    expect(row(SCHEMA, "memo")).toMatchObject({ type: "string", structured: false });
    expect(row(SCHEMA, "count")).toMatchObject({ type: "number", structured: false });
    expect(row(SCHEMA, "urgent")).toMatchObject({ type: "boolean", structured: false });
    expect(row(SCHEMA, "items")).toMatchObject({ type: "array", structured: true });
    expect(row(SCHEMA, "address")).toMatchObject({ type: "object", structured: true });
  });

  it("선택지는 칸의 종류로 저장할 수 있는 값만 남긴다", () => {
    expect(row(SCHEMA, "channel").enum).toEqual(["kakao", "sms"]);
    expect(row(SCHEMA, "priority")).toMatchObject({ type: "number", enum: ["1", "2"] });
    expect(row({ properties: { level: { enum: [1, 2] } } }, "level")).toMatchObject({ type: "number", enum: ["1", "2"] });
    expect(row({ properties: { memo: { type: "string" } } }, "memo").enum).toBeUndefined();
  });

  it("비울 수 있는 인자를 anyOf 로 적은 규격도 종류를 읽는다", () => {
    const schema = {
      properties: {
        tags: { anyOf: [{ type: "array" }, { type: "null" }] },
        memo: { oneOf: [{ type: "string" }, { type: "null" }] },
        mixed: { anyOf: [{ type: "string" }, { type: "number" }] },
        linked: { $ref: "#/$defs/Order" },
      },
    };
    expect(row(schema, "tags")).toMatchObject({ type: "array", structured: true });
    expect(row(schema, "memo")).toMatchObject({ type: "string", structured: false });
    expect(row(schema, "mixed").type).toBeUndefined();
    expect(row(schema, "linked").type).toBeUndefined();
    // 종류를 모르는 인자도 이미 적힌 값이 배열이나 객체면 JSON 칸으로 보인다.
    expect(row(schema, "linked", { linked: { id: "$input.번호" } }).structured).toBe(true);
  });

  it("규격에 없는 인자는 남기고 규격이 받지 않을 때만 모르는 인자로 표시한다", () => {
    expect(row(SCHEMA, "extra", { extra: "$input.메모" })).toMatchObject({ known: true, required: false, value: "$input.메모" });
    expect(row({ ...SCHEMA, additionalProperties: false }, "extra", { extra: "a" }).known).toBe(false);
  });

  it("필수로 적혔는데 properties 에 없는 인자도 행을 둔다", () => {
    expect(row({ type: "object", required: ["id"] }, "id")).toMatchObject({ required: true, known: true, mapped: false });
  });

  it("규격이 없거나 모양이 틀리면 적힌 인자만 보인다", () => {
    for (const schema of [undefined, "x", [], { properties: [], required: "id" }, { properties: { a: true }, required: [1] }]) {
      const names = mcpArgumentRows(schema, { memo: "a" }).map((item) => item.name);
      expect(names).toEqual(isWithProperty(schema) ? ["a", "memo"] : ["memo"]);
    }
  });
});

function isWithProperty(schema: unknown): boolean {
  return typeof schema === "object" && schema !== null && "required" in schema && Array.isArray(schema.required);
}

describe("MCP 도구 고르기", () => {
  const tools = [
    { name: "create_ticket", title: "티켓 만들기", description: "Open a support ticket", inputSchema: { type: "object" } },
    { name: "get_order", inputSchema: { type: "object" } },
  ];

  it("이름 · 표시 이름 · 설명으로 거른다", () => {
    expect(filterMcpTools(tools, "  ")).toHaveLength(2);
    expect(filterMcpTools(tools, "ORDER").map((tool) => tool.name)).toEqual(["get_order"]);
    expect(filterMcpTools(tools, "티켓").map((tool) => tool.name)).toEqual(["create_ticket"]);
    expect(filterMcpTools(tools, "support").map((tool) => tool.name)).toEqual(["create_ticket"]);
  });

  it("고르면 도구 이름과 규격 사본만 채우고 적은 인자와 응답 예시는 남긴다", () => {
    const before = { service: "mcp", operation: "old", params: { memo: "$input.메모" }, responseExample: { id: "1" }, output: { 번호: "id" } };
    expect(pickMcpTool(before, tools[0])).toEqual({ ...before, operation: "create_ticket", inputSchema: { type: "object" } });
  });
});
