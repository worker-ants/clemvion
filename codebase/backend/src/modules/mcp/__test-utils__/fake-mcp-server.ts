import {
  createServer,
  type IncomingHttpHeaders,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * MCP 시험이 쓰는 가짜 Streamable HTTP 서버. loopback 에 뜨고 받은 JSON-RPC 메시지를 남긴다. 세션도 알림 스트림도 없는
 * 서버라 `GET` 에는 405 로 답한다.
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
}

/** 메시지 하나의 답. `silent` 는 답하지 않고 열어 두고 `drop` 은 연결을 끊는다. */
export type FakeMcpReply =
  | { result: Record<string, unknown> }
  | { error: { code: number; message: string } }
  | { status: number; body?: string; headers?: Record<string, string> }
  | 'silent'
  | 'drop';

export interface FakeMcpScript {
  /** 도구 목록. `pages` 가 있으면 쓰지 않는다. */
  tools?: FakeMcpTool[];
  /** 쪽마다의 도구 목록. 다음 쪽이 있으면 `nextCursor` 를 붙인다. */
  pages?: FakeMcpTool[][];
  /** `undefined` 를 돌려주면 기본 답을 쓴다. */
  respond?: (message: ReceivedMcpMessage) => FakeMcpReply | undefined;
}

export interface FakeMcpServer {
  url: string;
  messages: () => ReceivedMcpMessage[];
  /** 그 메서드로 받은 메시지의 `params`. */
  received: (method: string) => Array<Record<string, unknown>>;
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

function send(
  res: ServerResponse,
  id: JsonRpcMessage['id'],
  reply: FakeMcpReply,
): void {
  if (reply === 'silent') return;
  if (reply === 'drop') {
    res.destroy();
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
  const server = createServer((req, res) => {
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
      };
      messages.push(message);
      const scripted = script.respond?.(message);
      // 알림에는 결과가 없다. 받았다고만 답한다.
      if (parsed.id === undefined && scripted === undefined) {
        res.writeHead(202).end();
        return;
      }
      send(res, parsed.id, scripted ?? defaultReply(message, script));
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
