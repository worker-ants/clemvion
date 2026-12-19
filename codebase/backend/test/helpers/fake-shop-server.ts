import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'http';
import type { AddressInfo } from 'net';

import { snapshotEnv } from '../../src/shared/testing/env';

/** 가짜 쇼핑몰이 받은 요청 하나. 라우트가 답을 고르기 전에 적으므로 404 로 끝난 요청도 남는다. */
export interface ShopHit {
  method: string;
  url: string;
  authorization: string | undefined;
  idempotencyKey: string | undefined;
  body: string;
}

export interface ShopReply {
  status: number;
  payload: unknown;
}

export interface ShopRequest {
  method: string;
  url: URL;
  /** 부를 때마다 새 접수번호(`R-1`, `R-2` …)를 준다. 같은 번호가 다시 나오지 않아 다시 보낸 요청과 기록 재생이 갈린다. */
  nextReceiptNo: () => string;
}

/** 요청 하나의 답을 정한다. `undefined` 를 돌려주면 서버가 404(`no route`)로 답한다. */
export type ShopRoute = (
  request: ShopRequest,
) => ShopReply | undefined | Promise<ShopReply | undefined>;

export interface FakeShop {
  /** 통합의 `base_url` 로 쓰는 주소. */
  origin: string;
  hits: ShopHit[];
  /** 요청 기록만 비운다. 접수번호 순번은 서버가 닫힐 때까지 이어진다. */
  reset: () => void;
  close: () => Promise<void>;
}

const PRIVATE_HOST_FLAG = 'ALLOW_PRIVATE_HOST_TARGETS';

/** `GET /orders/{id}` 면 디코딩한 주문번호를, 아니면 `undefined` 를 준다. */
export function orderLookupId(request: ShopRequest): string | undefined {
  return request.method === 'GET'
    ? pathId(request, /^\/orders\/([^/]+)$/)
    : undefined;
}

/** `POST /orders/{id}/returns` 면 디코딩한 주문번호를, 아니면 `undefined` 를 준다. */
export function returnRequestId(request: ShopRequest): string | undefined {
  return request.method === 'POST'
    ? pathId(request, /^\/orders\/([^/]+)\/returns$/)
    : undefined;
}

function pathId(request: ShopRequest, pattern: RegExp): string | undefined {
  const match = pattern.exec(request.url.pathname);
  return match ? decodeURIComponent(match[1]) : undefined;
}

/**
 * 가짜 HTTP 쇼핑몰을 이 러너 프로세스의 loopback 에 띄운다. 받은 요청을 모두 `hits` 에 적고 답은 `route` 가 정한다.
 *
 * loopback 은 사설 주소라 실행 층의 SSRF 가드에 걸린다. 그래서 서버가 떠 있는 동안 이 프로세스에서만
 * `ALLOW_PRIVATE_HOST_TARGETS` 를 켜고 `close()` 가 원래 값으로 되돌린다.
 */
export async function startFakeShop(route: ShopRoute): Promise<FakeShop> {
  const hits: ShopHit[] = [];
  let receiptSeq = 0;
  const nextReceiptNo = () => `R-${++receiptSeq}`;

  const server = createServer((req, res) => {
    void answer(req, res, hits, (url) =>
      route({ method: req.method ?? '', url, nextReceiptNo }),
    );
  });
  await listen(server);

  const restoreEnv = snapshotEnv([PRIVATE_HOST_FLAG]);
  process.env[PRIVATE_HOST_FLAG] = 'true';
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    hits,
    reset: () => {
      hits.length = 0;
    },
    close: async () => {
      restoreEnv();
      // keep-alive 로 열려 있는 연결이 있으면 `close` 가 끝나지 않는다.
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}

async function answer(
  req: IncomingMessage,
  res: ServerResponse,
  hits: ShopHit[],
  route: (url: URL) => ReturnType<ShopRoute>,
): Promise<void> {
  hits.push({
    method: req.method ?? '',
    url: req.url ?? '',
    authorization: req.headers.authorization,
    idempotencyKey: req.headers['idempotency-key'] as string | undefined,
    body: await readBody(req),
  });
  const reply = await replyOf(route, new URL(req.url ?? '/', 'http://shop'));
  res.writeHead(reply.status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(reply.payload));
}

/** 라우트가 던지면 500 으로 답한다. 답을 안 보내면 실행 층이 시간 초과까지 기다려 원인이 가려진다. */
async function replyOf(
  route: (url: URL) => ReturnType<ShopRoute>,
  url: URL,
): Promise<ShopReply> {
  try {
    return (
      (await route(url)) ?? { status: 404, payload: { error: 'no route' } }
    );
  } catch (err) {
    return { status: 500, payload: { error: String(err) } };
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString()));
    req.on('error', reject);
  });
}
