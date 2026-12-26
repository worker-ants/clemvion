import { AsyncLocalStorage } from 'node:async_hooks';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';

import { MCP_ERROR_CODES } from './mcp-error-codes';
import { MCP_MAX_READ_BYTES } from './mcp-limits';

/**
 * 서버의 응답을 읽는 단계의 한도([CLE-INT-MCP-CONN] 「응답 읽기 한도」, NERV Task `CLE-T-D5AEF6`). SDK 는 응답을 끝까지 읽고
 * 해석하므로 응답이 크면 프로세스의 메모리가 그만큼 찬다. fetch 가 돌려준 본문에서 바이트를 세다가 한도를 넘으면 거기서 끊는다.
 */

/** 2xx 응답이 읽기 한도를 넘어 읽는 중에 끊었다. 요청은 이미 서버에 갔다. */
export class McpReadLimitExceededError extends Error {
  readonly code = MCP_ERROR_CODES.READ_LIMIT_EXCEEDED;
  constructor() {
    super(
      `The MCP server response exceeded the read limit of ${MCP_MAX_READ_BYTES} bytes`,
    );
    this.name = 'McpReadLimitExceededError';
  }
}

/**
 * 지금 문맥의 요청이 받은 응답이 한도를 넘었는지. SDK 는 SSE 스트림이 끊겨도 그 요청을 실패로 끝내지 않고 요청과 응답을
 * 이어 주는 자리도 열어 두지 않는다. 그래서 요청을 부른 문맥에 신호를 두고 fetch 가 거기서 찾는다.
 */
const currentRequest = new AsyncLocalStorage<AbortController>();

/**
 * MCP 요청 하나를 보낸다. 응답이 읽기 한도를 넘으면 {@link McpReadLimitExceededError} 를, `caller` 가 먼저 끊기면 그 이유를
 * 던진다. `run` 은 받은 신호가 끊길 때 기다리기를 그만둬야 한다.
 */
export async function withReadLimit<T>(
  caller: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const overflow = new AbortController();
  const signal = caller
    ? AbortSignal.any([caller, overflow.signal])
    : overflow.signal;
  try {
    return await currentRequest.run(overflow, () => run(signal));
  } catch (err) {
    // SDK 는 신호로 끊긴 요청을 자기 오류로 감싼다. 신호의 이유가 원래 오류다.
    throw signal.aborted ? signal.reason : err;
  }
}

/** 응답 본문을 읽기 한도까지만 내주는 fetch. */
export function limitReads(send: FetchLike): FetchLike {
  return async (input, init) => {
    const overflow = currentRequest.getStore();
    // SDK 는 끊긴 SSE 스트림을 `GET` 으로 이어 받으려 한다. 크기 때문에 끊은 스트림이면 같은 메시지를 다시 받게 된다.
    // 서버에 취소를 알리는 `POST` 는 막지 않는다.
    if (init?.method === 'GET') overflow?.signal.throwIfAborted();
    return limitBody(await send(input, init), (err) => overflow?.abort(err));
  };
}

function limitBody(
  response: Response,
  onExceeded: (err: McpReadLimitExceededError) => void,
): Response {
  if (!response.body) return response;
  // SDK 는 2xx 가 아니면 형식을 보지 않고 본문을 한꺼번에 읽는다. 메시지마다 세면 총량에 한도가 없다.
  const sizeAfter =
    response.ok && isEventStream(response) ? sseMessageSize() : totalSize();
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (sizeAfter(chunk) <= MCP_MAX_READ_BYTES) {
          controller.enqueue(chunk);
          return;
        }
        const err = new McpReadLimitExceededError();
        controller.error(err);
        // 2xx 밖 응답은 상태 코드로 판정한다. SDK 는 그 본문을 읽지 못해도 상태 코드를 던진다.
        if (response.ok) onExceeded(err);
      },
    }),
  );
  const limited = new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  // `Response` 생성자로는 넣을 수 없다. SDK 가 리다이렉트를 설명할 때 읽는다.
  return Object.defineProperty(limited, 'url', { value: response.url });
}

function isEventStream(response: Response): boolean {
  const type = response.headers.get('content-type') ?? '';
  return type.split(';', 1)[0].trim().toLowerCase() === 'text/event-stream';
}

/** 조각을 받을 때마다 한도와 견줄 크기를 돌려준다. */
type SizeMeter = (chunk: Uint8Array) => number;

function totalSize(): SizeMeter {
  let size = 0;
  return (chunk) => (size += chunk.byteLength);
}

const LF = 0x0a;
const CR = 0x0d;

/**
 * SSE 메시지 하나의 크기. 빈 줄이 메시지의 끝이고 줄 끝은 LF · CR · CRLF 셋이다. 이 조각에서 가장 컸던 메시지의 크기를
 * 돌려준다. 조각의 경계는 줄이나 메시지와 맞지 않으므로 상태를 이어 간다.
 */
function sseMessageSize(): SizeMeter {
  let size = 0;
  let lineIsEmpty = true;
  let afterCr = false;
  return (chunk) => {
    let largest = 0;
    for (const byte of chunk) {
      if (byte === LF && afterCr) {
        // CRLF 의 LF. 줄은 앞의 CR 에서 끝났다.
        afterCr = false;
        continue;
      }
      afterCr = byte === CR;
      size += 1;
      if (byte !== LF && byte !== CR) {
        lineIsEmpty = false;
        continue;
      }
      largest = Math.max(largest, size);
      if (lineIsEmpty) size = 0;
      lineIsEmpty = true;
    }
    return Math.max(largest, size);
  };
}
