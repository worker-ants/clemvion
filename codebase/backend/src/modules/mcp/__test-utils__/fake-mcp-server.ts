import {
  createServer,
  type IncomingHttpHeaders,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * MCP 시험이 쓰는 가짜 Streamable HTTP 서버. loopback 에 뜨고 받은 JSON-RPC 메시지를 남긴다. 세션도 알림 스트림도 없는
 * 서버라 `GET` 에는 405 로 답한다. 알림 스트림이 필요하면 `respondToGet` 을 준다.
 */

export interface FakeMcpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  execution?: Record<string, unknown>;
}

export interface ReceivedMcpMessage {
  method: string;
  params: Record<string, unknown>;
  headers: IncomingHttpHeaders;
  /** 요청이면 그 번호. 알림에는 없다. */
  id?: number | string;
}

/**
 * 메시지 하나의 답. `silent` 는 답하지 않고 열어 두고 `drop` 은 연결을 끊는다. `chunks` 는 받는 쪽이 읽는 만큼만 조각을
 * 내보낸다.
 */
export type FakeMcpReply =
  | { result: Record<string, unknown> }
  | { error: { code: number; message: string } }
  | { status: number; body?: string; headers?: Record<string, string> }
  | {
      chunks: Iterable<string | Buffer> | AsyncIterable<string | Buffer>;
      status?: number;
      headers: Record<string, string>;
    }
  | 'silent'
  | 'drop';

export interface FakeMcpScript {
  /** 도구 목록. `pages` 가 있으면 쓰지 않는다. */
  tools?: FakeMcpTool[];
  /** 쪽마다의 도구 목록. 다음 쪽이 있으면 `nextCursor` 를 붙인다. */
  pages?: FakeMcpTool[][];
  /** `undefined` 를 돌려주면 기본 답을 쓴다. */
  respond?: (message: ReceivedMcpMessage) => FakeMcpReply | undefined;
  /** 알림 스트림이나 끊긴 스트림을 이으려는 `GET` 의 답. 없으면 405 다. */
  respondToGet?: (headers: IncomingHttpHeaders) => FakeMcpReply | undefined;
}

/** `chunks` 로 보낸 답 하나의 기록. */
export interface FakeMcpTransfer {
  method: string;
  /** 소켓에 넘긴 본문 바이트. 받는 쪽이 읽기를 멈추면 늘지 않는다. */
  sentBytes: number;
  /** `open` 은 보내는 중, `finished` 는 끝까지 보냄, `cut` 은 받는 쪽이 연결을 끊음. */
  state: 'open' | 'finished' | 'cut';
}

export interface FakeMcpServer {
  url: string;
  messages: () => ReceivedMcpMessage[];
  /** 그 메서드로 받은 메시지의 `params`. */
  received: (method: string) => Array<Record<string, unknown>>;
  /** 받은 `GET` 의 헤더. */
  gets: () => IncomingHttpHeaders[];
  /** `chunks` 로 보낸 답. */
  transfers: () => FakeMcpTransfer[];
  /** 지금 열린 TCP 연결 수. */
  openConnections: () => Promise<number>;
  close: () => Promise<void>;
}

interface JsonRpcMessage {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
}

function defaultReply(
  message: ReceivedMcpMessage,
  script: FakeMcpScript,
): FakeMcpReply {
  switch (message.method) {
    case 'initialize':
      return {
        result: {
          protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'fake-mcp', version: '1.0.0' },
        },
      };
    case 'tools/list': {
      const pages = script.pages ?? [script.tools ?? []];
      const page = Number(message.params.cursor ?? 0);
      return {
        result: {
          tools: (pages[page] ?? []).map((tool) => ({
            inputSchema: { type: 'object' },
            ...tool,
          })),
          ...(page + 1 < pages.length ? { nextCursor: String(page + 1) } : {}),
        },
      };
    }
    case 'tools/call':
      return { result: { content: [{ type: 'text', text: 'ok' }] } };
    default:
      return { error: { code: -32601, message: 'Method not found' } };
  }
}

async function sendChunks(
  res: ServerResponse,
  chunks: Iterable<string | Buffer> | AsyncIterable<string | Buffer>,
  transfer: FakeMcpTransfer,
): Promise<void> {
  const closed = new Promise<void>((resolve) =>
    res.once('close', () => {
      if (transfer.state === 'open') transfer.state = 'cut';
      resolve();
    }),
  );
  for await (const chunk of chunks) {
    if (transfer.state !== 'open') return;
    transfer.sentBytes += Buffer.byteLength(chunk);
    if (res.write(chunk)) continue;
    await Promise.race([
      closed,
      new Promise<void>((resolve) => res.once('drain', resolve)),
    ]);
  }
  if (transfer.state !== 'open') return;
  transfer.state = 'finished';
  res.end();
}

function send(
  res: ServerResponse,
  { id, method }: { id?: JsonRpcMessage['id']; method: string },
  reply: FakeMcpReply,
  transfers: FakeMcpTransfer[],
): void {
  if (reply === 'silent') return;
  if (reply === 'drop') {
    res.destroy();
    return;
  }
  if ('chunks' in reply) {
    const transfer: FakeMcpTransfer = { method, sentBytes: 0, state: 'open' };
    transfers.push(transfer);
    res.writeHead(reply.status ?? 200, reply.headers);
    void sendChunks(res, reply.chunks, transfer);
    return;
  }
  if ('status' in reply) {
    res.writeHead(reply.status, reply.headers);
    res.end(reply.body);
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id, ...reply }));
}

export async function startFakeMcpServer(
  script: FakeMcpScript = {},
): Promise<FakeMcpServer> {
  const messages: ReceivedMcpMessage[] = [];
  const gets: IncomingHttpHeaders[] = [];
  const transfers: FakeMcpTransfer[] = [];
  const server = createServer((req, res) => {
    if (req.method === 'GET') {
      gets.push(req.headers);
      send(
        res,
        { method: 'GET' },
        script.respondToGet?.(req.headers) ?? { status: 405 },
        transfers,
      );
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const parsed = JSON.parse(
        Buffer.concat(chunks).toString('utf8'),
      ) as JsonRpcMessage;
      const message: ReceivedMcpMessage = {
        method: parsed.method ?? '',
        params: parsed.params ?? {},
        headers: req.headers,
        ...(parsed.id !== undefined ? { id: parsed.id } : {}),
      };
      messages.push(message);
      const scripted = script.respond?.(message);
      // 알림에는 결과가 없다. 받았다고만 답한다.
      if (parsed.id === undefined && scripted === undefined) {
        res.writeHead(202).end();
        return;
      }
      send(res, message, scripted ?? defaultReply(message, script), transfers);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    messages: () => [...messages],
    received: (method) =>
      messages
        .filter((message) => message.method === method)
        .map(({ params }) => params),
    gets: () => [...gets],
    transfers: () => transfers.map((transfer) => ({ ...transfer })),
    openConnections: () =>
      new Promise((resolve, reject) =>
        server.getConnections((err, count) =>
          err ? reject(err) : resolve(count),
        ),
      ),
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** `method` 의 메시지가 올 때까지 기다리고 받은 수를 돌려준다. */
export async function waitForMessages(
  server: FakeMcpServer,
  method: string,
): Promise<number> {
  const until = Date.now() + 1_000;
  while (server.received(method).length === 0 && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return server.received(method).length;
}

/** 연결이 모두 닫힐 때까지 기다리고 남은 수를 돌려준다. */
export async function waitForNoConnections(
  server: FakeMcpServer,
): Promise<number> {
  const until = Date.now() + 1_000;
  let open = await server.openConnections();
  while (open > 0 && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    open = await server.openConnections();
  }
  return open;
}

/** {@link floodReply} 의 `result` 에서 채울 자리. */
export const FLOOD = '@flood@';

const FLOOD_CHUNK = 'x'.repeat(64 * 1024);

function* fill(bytes: number): Generator<string> {
  for (let left = bytes; left > 0; left -= FLOOD_CHUNK.length) {
    yield left >= FLOOD_CHUNK.length ? FLOOD_CHUNK : FLOOD_CHUNK.slice(0, left);
  }
}

/** `result` 안의 {@link FLOOD} 를 `bytes` 만큼의 글로 채운 정상 응답. 미리 만들어 두지 않고 조각을 내보낸다. */
export function floodReply(
  { id }: Pick<ReceivedMcpMessage, 'id'>,
  result: Record<string, unknown>,
  bytes: number,
  {
    format = 'json',
    before = '',
  }: {
    format?: 'json' | 'sse';
    /** SSE 스트림에서 이 메시지보다 먼저 보낼 글. */
    before?: string;
  } = {},
): FakeMcpReply {
  const [head, tail] = JSON.stringify({ jsonrpc: '2.0', id, result }).split(
    FLOOD,
  );
  const [open, close] =
    format === 'sse'
      ? [`${before}event: message\ndata: ${head}`, `${tail}\n\n`]
      : [head, tail];
  return {
    headers: {
      'content-type':
        format === 'sse' ? 'text/event-stream' : 'application/json',
    },
    chunks: (function* () {
      yield open;
      yield* fill(bytes);
      yield close;
    })(),
  };
}

/** 본문이 `bytes` 만큼인 HTTP 실패 응답. */
export function floodErrorReply(status: number, bytes: number): FakeMcpReply {
  return {
    status,
    headers: { 'content-type': 'text/plain' },
    chunks: fill(bytes),
  };
}

/** `chunks` 로 보낸 답이 모두 끝나거나 끊길 때까지 기다리고 기록을 돌려준다. */
export async function waitForTransfers(
  server: FakeMcpServer,
): Promise<FakeMcpTransfer[]> {
  const until = Date.now() + 2_000;
  while (
    server.transfers().some(({ state }) => state === 'open') &&
    Date.now() < until
  ) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return server.transfers();
}
