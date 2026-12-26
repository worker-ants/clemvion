/**
 * MCP 도구 입력 규격과 인자의 대조([CLE-NODE-INT-COMMON-OPS-MCP] 「인자 대조」). 승인 검증은 바인딩을 저장해 둔 규격 사본과
 * 대조하고, 실행 층은 보낼 인자를 사본과 서버의 지금 규격에 대조한다.
 *
 * 최상위의 `required` · `properties` · `additionalProperties: false` 와 인자마다의 `type` · `enum` 만 본다. `$ref` 를
 * 따라가지 않고 `pattern` 을 실행하지 않는다. 규격은 외부 서버가 준 값이라 모양이 틀릴 수 있다. 읽지 못한 항목은 보지 않는다.
 */

const JSON_TYPES = [
  'string',
  'number',
  'integer',
  'boolean',
  'array',
  'object',
  'null',
] as const;

export type McpJsonType = (typeof JSON_TYPES)[number];

/** 저장해 두는 규격 사본의 크기 한도(UTF-8 바이트). */
export const MCP_INPUT_SCHEMA_MAX_BYTES = 32_768;

/** 인자 하나의 규격. `null` 은 보지 않는 항목이다. */
export interface McpArgumentSpec {
  readonly types: readonly McpJsonType[] | null;
  readonly choices: readonly unknown[] | null;
}

/** 규격 최상위에서 읽은 것. */
export interface McpInputShape {
  readonly required: readonly string[];
  /** `properties` 에 없는 인자를 받지 않는다. */
  readonly closed: boolean;
  readonly properties: ReadonlyMap<string, McpArgumentSpec>;
}

export type McpArgumentIssue =
  | { reason: 'missing'; name: string }
  | { reason: 'unknown'; name: string }
  | { reason: 'type'; name: string }
  | { reason: 'enum'; name: string };

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const UNCHECKED: McpArgumentSpec = { types: null, choices: null };
const COMBINERS = ['$ref', 'anyOf', 'oneOf', 'allOf'];

export function readMcpInputShape(
  schema: Record<string, unknown>,
): McpInputShape {
  const properties = isJsonObject(schema.properties) ? schema.properties : {};
  return {
    required: Array.isArray(schema.required)
      ? schema.required.filter((name) => typeof name === 'string')
      : [],
    closed: schema.additionalProperties === false,
    properties: new Map(
      Object.entries(properties).map(([name, value]) => [
        name,
        readArgumentSpec(value),
      ]),
    ),
  };
}

function readArgumentSpec(raw: unknown): McpArgumentSpec {
  if (!isJsonObject(raw)) return UNCHECKED;
  if (COMBINERS.some((key) => Object.hasOwn(raw, key))) return UNCHECKED;
  return {
    types: readTypes(raw.type),
    choices: Array.isArray(raw.enum) ? raw.enum : null,
  };
}

/** 모르는 종류가 섞였으면 보지 않는다. */
function readTypes(raw: unknown): McpJsonType[] | null {
  const names: unknown[] = Array.isArray(raw) ? raw : [raw];
  const known = JSON_TYPES.filter((type) => names.includes(type));
  return names.length > 0 && known.length === names.length ? known : null;
}

function isOfType(value: unknown, type: McpJsonType): boolean {
  switch (type) {
    case 'integer':
      return Number.isInteger(value);
    case 'array':
      return Array.isArray(value);
    case 'null':
      return value === null;
    case 'object':
      return isJsonObject(value);
    default:
      return typeof value === type;
  }
}

function isSingleValue(value: unknown): boolean {
  return typeof value !== 'object' || value === null;
}

/** 값 하나가 인자 규격에 맞는지. 맞으면 `null` 이다. */
export function checkMcpArgument(
  spec: McpArgumentSpec,
  value: unknown,
): 'type' | 'enum' | null {
  if (spec.types && !spec.types.some((type) => isOfType(value, type))) {
    return 'type';
  }
  if (spec.choices && isSingleValue(value) && !spec.choices.includes(value)) {
    return 'enum';
  }
  return null;
}

/** 인자가 규격과 맞지 않는 곳. 맞으면 빈 배열이다. 값이 `undefined` 인 인자는 없는 것으로 본다. */
export function checkMcpArguments(
  schema: Record<string, unknown>,
  args: Record<string, unknown>,
): McpArgumentIssue[] {
  const { required, closed, properties } = readMcpInputShape(schema);
  const given = new Map(
    Object.entries(args).filter(([, value]) => value !== undefined),
  );
  const issues: McpArgumentIssue[] = required
    .filter((name) => !given.has(name))
    .map((name) => ({ reason: 'missing', name }));
  for (const [name, value] of given) {
    const spec = properties.get(name);
    if (!spec) {
      if (closed) issues.push({ reason: 'unknown', name });
      continue;
    }
    const reason = checkMcpArgument(spec, value);
    if (reason) issues.push({ reason, name });
  }
  return issues;
}
