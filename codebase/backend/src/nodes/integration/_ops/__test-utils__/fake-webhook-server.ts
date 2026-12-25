import {
  createServer,
  type IncomingHttpHeaders,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

/** 웹훅 전송 시험이 쓰는 가짜 HTTP 서버. loopback 에 뜨고 받은 요청을 남긴다. */

export interface ReceivedWebhook {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  /** 받은 본문 문자열 그대로. 서명 검증에 쓴다. */
  rawBody: string;
}

export interface FakeWebhookServer {
  origin: string;
  requests: () => ReceivedWebhook[];
  close: () => Promise<void>;
}

/** `respond` 가 없으면 200 과 `{"received":true}` 를 돌려준다. */
export async function startFakeWebhookServer(
  respond: (res: ServerResponse, request: ReceivedWebhook) => void = (res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"received":true}');
  },
): Promise<FakeWebhookServer> {
  const requests: ReceivedWebhook[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const request: ReceivedWebhook = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        rawBody: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(request);
      respond(res, request);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    requests: () => [...requests],
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
