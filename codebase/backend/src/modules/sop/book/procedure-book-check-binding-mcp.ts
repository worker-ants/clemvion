import {
  checkMcpArgument,
  MCP_INPUT_SCHEMA_MAX_BYTES,
  type McpArgumentSpec,
  type McpInputShape,
  readMcpInputShape,
} from '../../mcp/mcp-input-schema';
import {
  checkOutputMapping,
  checkValueExpressions,
  inputSpecOf,
} from './procedure-book-check-binding-common';
import type {
  McpBinding,
  ToolCheck,
} from './procedure-book-check-binding-context';
import { checkResponseExample } from './procedure-book-check-binding-example';
import { checkOwner } from './procedure-book-check-binding-owner';
import { PRINCIPAL_USER_ID_PARAM } from './procedure-book-check-context';
import type { BindingParamValue } from './procedure-book-definition.schema';
import { readsBindingResponse } from './procedure-book-response-path';

/**
 * MCP 바인딩 검사. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」 · 「MCP」.
 *
 * 서버를 부르지 않고 바인딩에 적은 규격 사본(`inputSchema`)으로 본다. 규격을 읽고 견주는 함수는 실행 층과 함께 쓴다
 * (`mcp-input-schema.ts`). 도구가 조회만 하는지는 알 수 없어서 읽기 계약에는 경고를 낸다.
 */

/** MCP 바인딩 하나를 본다. 규격 사본이 틀리면 견줄 것이 없어서 인자는 값 식만 본다. */
export function checkMcpBinding(t: ToolCheck, binding: McpBinding): void {
  const params = binding.params ?? {};
  const shape = readSchemaCopy(t, binding.inputSchema);
  for (const [name, value] of Object.entries(params)) {
    const at = `binding.params.${name}`;
    if (shape) checkArgument(t, shape, name, value, at);
    checkValueExpressions(t, value, at);
  }
  if (shape) checkRequiredArguments(t, shape.required, params);
  if (t.tool.type === 'read') {
    t.issues.warning(
      'binding-mcp-read-unverified',
      t.at,
      { operation: binding.operation },
      'binding.operation',
    );
  }
  if (readsBindingResponse(binding) || binding.owner?.path !== undefined) {
    checkResponseExample(t, binding);
  }
  checkOutputMapping(t, binding);
  checkOwner(t, binding);
}

/** 규격 사본에서 읽은 것. 사본이 없거나 틀리면 `binding-mcp-schema` 를 내고 `null` 을 돌려준다. */
function readSchemaCopy(
  t: ToolCheck,
  schema: McpBinding['inputSchema'],
): McpInputShape | null {
  const at = 'binding.inputSchema';
  if (schema === undefined) {
    t.issues.error('binding-mcp-schema:missing', t.at, {}, at);
    return null;
  }
  if (schema.type !== 'object') {
    t.issues.error('binding-mcp-schema:not-object', t.at, {}, at);
    return null;
  }
  const bytes = Buffer.byteLength(JSON.stringify(schema), 'utf8');
  if (bytes > MCP_INPUT_SCHEMA_MAX_BYTES) {
    t.issues.error(
      'binding-mcp-schema:too-large',
      t.at,
      { limit: String(MCP_INPUT_SCHEMA_MAX_BYTES) },
      at,
    );
    return null;
  }
  return readMcpInputShape(schema);
}

function checkArgument(
  t: ToolCheck,
  shape: McpInputShape,
  name: string,
  value: BindingParamValue,
  at: string,
): void {
  const spec = shape.properties.get(name);
  if (!spec) {
    if (shape.closed) {
      t.issues.error('binding-unknown-field', t.at, { field: name }, at);
    }
    return;
  }
  const mapped = readMappedValue(t, value);
  if (!mapped) return;
  if (!acceptsKind(spec, mapped.samples)) {
    t.issues.error(
      'binding-field-kind-mismatch:mcp-type',
      t.at,
      {
        field: name,
        types: (spec.types ?? []).join(' | '),
        kind: mapped.kind,
      },
      at,
    );
    return;
  }
  const rejected = (mapped.values ?? []).filter(
    (item) => checkMcpArgument(spec, item) === 'enum',
  );
  if (rejected.length > 0) {
    t.issues.error(
      'binding-field-kind-mismatch:mcp-choice',
      t.at,
      { field: name, value: rejected.map(String).join(', ') },
      at,
    );
  }
}

/** 매핑한 값에서 실행 전에 알 수 있는 것 */
interface MappedValue {
  /** 설명 문장에 적을 JSON 종류 */
  kind: string;
  /** 이 값이 될 수 있는 보기. 하나라도 인자의 종류에 맞으면 종류는 맞는 것으로 본다. */
  samples: readonly unknown[];
  /** 적힌 값이나 `enum` 입력의 값 목록. 실행 때 정해지는 값이면 `null` 이다. */
  values: readonly unknown[] | null;
}

const TEXT: MappedValue = { kind: 'string', samples: [''], values: null };

/** 틀린 값 식과 없는 입력은 `null` 이다. `checkValueExpressions` 가 알린다. */
function readMappedValue(
  t: ToolCheck,
  value: BindingParamValue,
): MappedValue | null {
  if (typeof value !== 'string' || !value.startsWith('$')) {
    return literal(value);
  }
  if (value.startsWith('$$')) return literal(value.slice(1));
  if (value === PRINCIPAL_USER_ID_PARAM) return TEXT;
  const input = inputSpecOf(t, value);
  switch (input?.kind) {
    case undefined:
      return null;
    case 'number':
      // 정수 인자에 맞는지는 실행 때 값을 보고 정한다.
      return { kind: 'number', samples: [0], values: null };
    case 'boolean':
      return { kind: 'boolean', samples: [true], values: null };
    case 'enum':
      return { ...TEXT, values: input?.values ?? null };
    default:
      return TEXT;
  }
}

function literal(value: BindingParamValue): MappedValue {
  const kind = Array.isArray(value) ? 'array' : typeof value;
  return { kind, samples: [value], values: [value] };
}

function acceptsKind(
  spec: McpArgumentSpec,
  samples: readonly unknown[],
): boolean {
  return samples.some((sample) => checkMcpArgument(spec, sample) !== 'type');
}

/** 필수 인자를 매핑했는지, 값이 없을 수 있는 선택 계약 입력으로 매핑했는지 본다. */
function checkRequiredArguments(
  t: ToolCheck,
  required: readonly string[],
  params: Readonly<Record<string, BindingParamValue>>,
): void {
  for (const name of new Set(required)) {
    if (!Object.hasOwn(params, name)) {
      t.issues.error(
        'binding-missing-required:unmapped',
        t.at,
        { field: name },
        'binding.params',
      );
    } else if (inputSpecOf(t, params[name])?.optional) {
      t.issues.error(
        'binding-missing-required:optional-argument',
        t.at,
        { field: name },
        `binding.params.${name}`,
      );
    }
  }
}
