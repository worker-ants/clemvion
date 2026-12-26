import { MCP_MAX_RESPONSE_BYTES } from '../../mcp/mcp-limits';
import { bindingOperationName, type ProcedureBookBinding } from '../book';
import { readsBindingResponse } from '../book/procedure-book-response-path';
import type { BindingAdapter, BindingBodyRead } from './binding-adapter';
import { resolveBindingJson, SopBindingInvalidError } from './value-expression';

/**
 * MCP 바인딩의 인자 조립과 결과 읽기. 정본은 NERV `CLE-SOP-TOOL-SERVICE-MCP` 다. 연결 · 인자 대조 · 도구 호출은 실행 층이
 * 맡는다. 실행 키를 실을 자리가 없어 넘기지 않는다.
 */

export type McpBinding = Extract<ProcedureBookBinding, { service: 'mcp' }>;

/** 읽지 않는 content 종류. 서버가 지어낸 종류 이름은 기록에 남기지 않는다. */
const UNREAD_CONTENT_TYPES: ReadonlySet<unknown> = new Set([
  'image',
  'audio',
  'resource',
  'resource_link',
]);

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function countUnread(
  content: readonly Record<string, unknown>[],
): Pick<BindingBodyRead, 'droppedContent'> {
  const counts: Record<string, number> = {};
  for (const { type } of content) {
    if (!UNREAD_CONTENT_TYPES.has(type)) continue;
    counts[type as string] = (counts[type as string] ?? 0) + 1;
  }
  return Object.keys(counts).length > 0 ? { droppedContent: counts } : {};
}

/** 글이 JSON 객체나 배열이면 그 값, 아니면 글 그대로다. */
function readText(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null ? parsed : text;
  } catch {
    return text;
  }
}

function fits(text: string): boolean {
  return Buffer.byteLength(text, 'utf8') <= MCP_MAX_RESPONSE_BYTES;
}

/** 도구 결과에서 응답 경로의 뿌리를 읽는다. 한도를 넘으면 자르지 않고 읽지 못한 것으로 둔다. */
function readToolResult(raw: unknown): BindingBodyRead {
  const { content, structuredContent } = isJsonObject(raw) ? raw : {};
  const items = Array.isArray(content) ? content.filter(isJsonObject) : [];
  const unread = countUnread(items);
  if (structuredContent !== undefined) {
    return fits(JSON.stringify(structuredContent))
      ? { ok: true, body: structuredContent, ...unread }
      : { ok: false, reason: 'too_large', ...unread };
  }
  const texts = items.flatMap(({ type, text }) =>
    type === 'text' && typeof text === 'string' ? [text] : [],
  );
  if (texts.length === 0) return { ok: true, body: {}, ...unread };
  const joined = texts.join('\n');
  return fits(joined)
    ? { ok: true, body: readText(joined), ...unread }
    : { ok: false, reason: 'too_large', ...unread };
}

/** MCP 바인딩 어댑터. 응답에서 읽는 것이 없으면 도구 결과를 보지 않는다. */
export const mcpBindingAdapter: BindingAdapter<McpBinding> = (binding) => ({
  operation: bindingOperationName(binding),
  operationWrite: false,
  // 서버가 읽기라고 알린 도구도 dry-run 에서 부르지 않는다.
  mocksReadInDryRun: true,
  scopeOperation: null,
  mainWriteContext: {},
  buildTarget: (ctx) => {
    if (binding.inputSchema === undefined) {
      throw new SopBindingInvalidError('MCP binding has no input schema');
    }
    const args = resolveBindingJson(binding.params ?? {}, ctx);
    if (args.kind !== 'value' || !isJsonObject(args.value)) {
      throw new SopBindingInvalidError('MCP arguments are not a JSON object');
    }
    return {
      service: 'mcp',
      tool: binding.operation,
      args: args.value,
      inputSchema: binding.inputSchema,
    };
  },
  readBody: (raw) =>
    readsBindingResponse(binding) || binding.owner?.path !== undefined
      ? readToolResult(raw)
      : { ok: true, body: {} },
});
