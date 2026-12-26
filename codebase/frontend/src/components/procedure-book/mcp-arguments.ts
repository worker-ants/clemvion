import type { McpListedTool } from "@/lib/api/integrations";
import { isRecord } from "./definition-model";
import { plainRecord, putKey, unknownRow, type Binding, type MappingRow, type OperationFieldType } from "./binding-model";

/**
 * MCP 바인딩 칸의 순수 로직(CLE-SOP-BOOK-UI 「바인딩 편집기」 9번). 인자 칸은 바인딩에 저장한 입력 규격 사본으로 만든다.
 * 인자가 규격과 맞는지는 서버 승인 검증이 판정한다. 여기서는 칸의 종류와 선택지만 읽고, 읽지 못한 것은 비워 둔다.
 */

/** JSON Schema 종류마다 쓰는 칸의 종류. 정수도 숫자 칸에 적는다. */
const FIELD_TYPES: ReadonlyMap<unknown, OperationFieldType> = new Map<unknown, OperationFieldType>([
  ["string", "string"],
  ["number", "number"],
  ["integer", "number"],
  ["boolean", "boolean"],
  ["array", "array"],
  ["object", "object"],
]);

/** 규격 하나가 받는 종류. 비울 수 있는 인자를 `anyOf: [{…}, { type: "null" }]` 로 적는 서버가 있어 갈래도 함께 읽는다. */
function declaredTypes(spec: Record<string, unknown>): unknown[] {
  if (spec.type !== undefined) return Array.isArray(spec.type) ? spec.type : [spec.type];
  const branches = [spec.anyOf, spec.oneOf].find(Array.isArray) ?? [];
  return branches.flatMap((branch: unknown) => (isRecord(branch) ? declaredTypes(branch) : [undefined]));
}

/** 인자 칸의 종류. 종류가 둘 이상이거나 모르는 종류면 `undefined` 이고 이때는 글자 칸으로 적는다. */
function fieldType(spec: Record<string, unknown>): OperationFieldType | undefined {
  const declared = declaredTypes(spec).filter((type) => type !== "null");
  const source = declared.length > 0 || !Array.isArray(spec.enum) ? declared : spec.enum.filter((item) => item !== null).map((item) => typeof item);
  const types = new Set(source.map((type) => FIELD_TYPES.get(type)));
  return types.size === 1 ? [...types][0] : undefined;
}

/** 선택지. 이 칸으로 저장할 수 있는 종류의 값만 글자로 낸다. 남는 것이 없으면 직접 적는 칸을 쓴다. */
function choicesOf(spec: Record<string, unknown>, type: OperationFieldType | undefined): string[] | undefined {
  if (!Array.isArray(spec.enum)) return undefined;
  const stored = type === "number" || type === "boolean" ? type : "string";
  const choices = spec.enum.filter((item) => typeof item === stored).map(String);
  return choices.length > 0 ? choices : undefined;
}

/**
 * 인자 표의 행. 규격의 `properties` 와 `required` 에 있는 이름마다 한 행이고 필수 인자를 앞에 둔다. 규격에 없는 인자도 지우지
 * 않고 끝에 남긴다. 규격이 다른 인자를 받지 않을 때(`additionalProperties: false`)만 모르는 인자로 표시한다.
 */
export function mcpArgumentRows(schema: unknown, params: unknown): MappingRow[] {
  const { properties, required, additionalProperties } = plainRecord(schema);
  const specs = plainRecord(properties);
  const requiredNames = Array.isArray(required) ? required.filter((name): name is string => typeof name === "string") : [];
  const values = plainRecord(params);
  const names = [...new Set([...requiredNames, ...Object.keys(specs)])];
  const rows = names.map<MappingRow>((name) => {
    const spec = Object.hasOwn(specs, name) ? plainRecord(specs[name]) : {};
    const type = fieldType(spec);
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    return {
      name,
      type,
      description: typeof spec.description === "string" ? spec.description : undefined,
      enum: choicesOf(spec, type),
      required: requiredNames.includes(name),
      pathInput: false,
      structured: type === "array" || type === "object" || (typeof value === "object" && value !== null),
      known: true,
      mapped: value !== undefined,
      value,
    };
  });
  const extra = Object.entries(values)
    .filter(([name]) => !names.includes(name))
    .map(([name, value]) => ({ ...unknownRow(name, value), known: additionalProperties !== false }));
  return [...rows, ...extra];
}

/** 이름 · 표시 이름 · 설명에 검색어가 든 도구만 남긴다. 검색어가 비면 그대로 돌려준다. */
export function filterMcpTools(tools: readonly McpListedTool[], query: string): readonly McpListedTool[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return tools;
  return tools.filter((tool) => [tool.name, tool.title, tool.description].some((text) => text?.toLowerCase().includes(needle)));
}

/** 가져온 도구를 고른다. 도구 이름과 규격 사본만 바꾸고 이미 적은 인자는 지우지 않는다. */
export function pickMcpTool(binding: Binding, tool: McpListedTool): Binding {
  return putKey(putKey(binding, "operation", tool.name), "inputSchema", tool.inputSchema);
}
