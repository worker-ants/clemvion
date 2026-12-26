/**
 * `OTEL_ENABLED=true` 일 때 HTTP 스팬에 토큰 · 인가 코드 · 클라이언트 IP 가 남지 않는지 확인한다
 * (CLE-OBS-LOGGING-METRICS 「HTTP 스팬에 남기는 값」).
 *
 * 실제 계측(받는 요청 · 보내는 요청 · `fetch` · Nest 컨트롤러)을 실제 Nest 서버와 로컬 HTTP 서버에
 * 붙이고, 트레이스 저장소로 나갈 스팬을 메모리에 모은다.
 */
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import * as routerExecutionContext from '@nestjs/core/router/router-execution-context';
import { Test } from '@nestjs/testing';
import express from 'express';
import {
  dumpSpans,
  loadConfiguredOtel,
  moduleDefinitionsOf,
  startOtel,
  type FinishedSpan,
} from './__test-utils__/otel-spans';
import {
  redactUrlAttributes,
  withRedactedUrls,
} from './instrumentation.http-spans';

/** 스팬 어디에도 나오면 안 되는 표시. URL 의 경로와 쿼리에 섞어 보낸다. */
const SECRET = 'SECRET-VALUE';
const PACKAGE = '@opentelemetry/instrumentation-';

@Controller('auth')
class CallbackController {
  @Get('oauth/:provider/callback')
  callback() {
    return { ok: true };
  }
}

describe('HTTP 스팬에 남는 값 (OTEL_ENABLED=true)', () => {
  const received: string[] = [];
  const unpatches: (() => void)[] = [];
  let exported: FinishedSpan[] = [];
  let sdk: { shutdown(): Promise<void> } | undefined;
  let app: INestApplication | undefined;
  let peer: Server | undefined;
  let appPort: number;
  let peerPort: number;

  beforeAll(async () => {
    const otel = loadConfiguredOtel('http,undici,express,nestjs-core');
    exported = otel.exported;
    sdk = startOtel(otel);

    const patch = (name: string, moduleName: string, exports: unknown) => {
      const definition = moduleDefinitionsOf(
        otel.instrumentations,
        `${PACKAGE}${name}`,
      ).find((item) => item.name === moduleName)!;
      definition.patch(exports);
      unpatches.push(() => definition.unpatch(exports));
    };
    patch('http', 'http', http);
    patch('express', 'express', express);
    const [nest] = moduleDefinitionsOf(
      otel.instrumentations,
      `${PACKAGE}nestjs-core`,
    );
    const contextFile = nest.files.find((file) =>
      file.name.endsWith('router-execution-context.js'),
    )!;
    contextFile.patch(routerExecutionContext);
    unpatches.push(() => contextFile.unpatch(routerExecutionContext));

    const moduleRef = await Test.createTestingModule({
      controllers: [CallbackController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    appPort = (app.getHttpServer().address() as AddressInfo).port;

    peer = http.createServer((req, res) => {
      received.push(req.url ?? '');
      res.end('ok');
    });
    await new Promise<void>((resolve) =>
      peer!.listen(0, '127.0.0.1', () => resolve()),
    );
    peerPort = (peer.address() as AddressInfo).port;
  });

  // beforeAll 이 중간에 실패하면 뒤쪽 값은 비어 있다. 정리 중에 난 에러가 그 원인을 가리지 않게 한다.
  afterAll(async () => {
    await app?.close();
    if (peer) await new Promise((resolve) => peer!.close(resolve));
    unpatches.reverse().forEach((unpatch) => unpatch());
    await sdk?.shutdown();
  });

  beforeEach(() => {
    exported.length = 0;
    received.length = 0;
  });

  /** 계측이 걸린 `http.get`. 응답 본문까지 받아야 스팬이 끝난다. */
  const get = (url: string) =>
    new Promise<number>((resolve, reject) => {
      http
        .get(url, { agent: false }, (res) => {
          res.resume();
          res.on('close', () => resolve(res.statusCode ?? 0));
        })
        .on('error', reject);
    });

  const ofKind = (kind: SpanKind) =>
    exported.filter((span) => span.kind === kind);

  /** 스팬은 응답을 받은 뒤에 끝난다. `kinds` 가 모두 나올 때까지 기다리고 안 나오면 뒤의 단언이 실패한다. */
  const exportedKinds = async (...kinds: SpanKind[]) => {
    const deadline = Date.now() + 2000;
    while (
      Date.now() < deadline &&
      kinds.some((kind) => ofKind(kind).length === 0)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  it('인가 코드와 토큰을 실은 받는 요청에는 라우트만 남긴다', async () => {
    const status = await get(
      `http://127.0.0.1:${appPort}/api/auth/oauth/${SECRET}/callback?code=${SECRET}&state=${SECRET}&token=${SECRET}`,
    );
    await exportedKinds(SpanKind.CLIENT, SpanKind.SERVER);

    expect(status).toBe(200);
    const [server] = ofKind(SpanKind.SERVER);
    expect(server.attributes).toMatchObject({
      'http.route': '/api/auth/oauth/:provider/callback',
      'http.request.method': 'GET',
      'http.response.status_code': 200,
    });
    const controller = exported.find(
      (span) => span.name === 'CallbackController.callback',
    );
    expect(controller?.attributes['http.route']).toBe(
      '/api/auth/oauth/:provider/callback',
    );
    expect(dumpSpans(exported)).not.toContain(SECRET);
  });

  it('받는 요청에 클라이언트 IP 를 남기지 않는다', async () => {
    await get(`http://127.0.0.1:${appPort}/api/auth/oauth/x/callback`);
    await exportedKinds(SpanKind.CLIENT, SpanKind.SERVER);

    const [server] = ofKind(SpanKind.SERVER);
    expect(server).toBeDefined();
    expect(
      Object.keys(server.attributes).filter((name) =>
        /^(client|network\.peer)\./.test(name),
      ),
    ).toEqual([]);
  });

  it('맞는 라우트가 없는 요청에도 경로와 쿼리를 남기지 않는다', async () => {
    const status = await get(
      `http://127.0.0.1:${appPort}/api/${SECRET}?token=${SECRET}`,
    );
    await exportedKinds(SpanKind.CLIENT, SpanKind.SERVER);

    expect(status).toBe(404);
    expect(ofKind(SpanKind.SERVER)).toHaveLength(1);
    expect(ofKind(SpanKind.SERVER)[0].attributes).toMatchObject({
      'http.request.method': 'GET',
      'http.response.status_code': 404,
    });
    expect(dumpSpans(exported)).not.toContain(SECRET);
  });

  it.each<[string, (url: string) => Promise<unknown>]>([
    ['http.request', get],
    ['fetch', (url) => fetch(url).then((res) => res.text())],
  ])('%s 로 보내는 요청에는 상대 호스트만 남긴다', async (_name, send) => {
    await send(
      `http://127.0.0.1:${peerPort}/bot${SECRET}/sendMessage?api_key=${SECRET}`,
    );
    await exportedKinds(SpanKind.CLIENT, SpanKind.SERVER);

    expect(received).toEqual([`/bot${SECRET}/sendMessage?api_key=${SECRET}`]);
    const [client] = ofKind(SpanKind.CLIENT);
    expect(client.attributes).toMatchObject({
      'url.full': `http://127.0.0.1:${peerPort}`,
      'server.address': '127.0.0.1',
      'http.response.status_code': 200,
    });
    expect(dumpSpans(exported)).not.toContain(SECRET);
  });

  it.each<[string, (url: string) => Promise<unknown>]>([
    ['http.request', get],
    ['fetch', (url) => fetch(url)],
  ])(
    '%s 연결 실패 스팬의 에러에도 URL 을 남기지 않는다',
    async (_name, send) => {
      const closed = http.createServer();
      await new Promise<void>((resolve) =>
        closed.listen(0, '127.0.0.1', () => resolve()),
      );
      const { port } = closed.address() as AddressInfo;
      await new Promise((resolve) => closed.close(resolve));

      await expect(
        send(`http://127.0.0.1:${port}/bot${SECRET}/sendMessage?key=${SECRET}`),
      ).rejects.toThrow();
      await exportedKinds(SpanKind.CLIENT);

      const [client] = ofKind(SpanKind.CLIENT);
      expect(client.status.code).toBe(SpanStatusCode.ERROR);
      expect(client.status.message).toContain('ECONNREFUSED');
      expect(dumpSpans(exported)).not.toContain(SECRET);
    },
  );

  it('내보내는 스팬만 바꾸고 원래 스팬의 나머지 값은 그대로 둔다', async () => {
    await get(`http://127.0.0.1:${peerPort}/${SECRET}`);
    await exportedKinds(SpanKind.CLIENT, SpanKind.SERVER);

    const [client] = ofKind(SpanKind.CLIENT);
    expect(client.spanContext().traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(client.ended).toBe(true);
    expect(client.duration).toHaveLength(2);
    expect(client.instrumentationScope.name).toBe(`${PACKAGE}http`);
  });

  it('OTLP exporter 가 실제로 보내는 본문에도 URL 을 남기지 않는다', async () => {
    await get(`http://127.0.0.1:${peerPort}/${SECRET}?token=${SECRET}`);
    await exportedKinds(SpanKind.CLIENT, SpanKind.SERVER);
    const [client] = ofKind(SpanKind.CLIENT);

    let body = '';
    const collector = http.createServer((req, res) => {
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => res.end('{}'));
    });
    await new Promise<void>((resolve) =>
      collector.listen(0, '127.0.0.1', () => resolve()),
    );
    const { port } = collector.address() as AddressInfo;
    const otlp = new OTLPTraceExporter({
      url: `http://127.0.0.1:${port}/v1/traces`,
    });
    const result = await new Promise<{ code: number }>((resolve) =>
      otlp.export([client], resolve),
    );
    await otlp.shutdown();
    await new Promise((resolve) => collector.close(resolve));

    expect(result.code).toBe(0);
    expect(body).toContain(client.spanContext().traceId);
    expect(body).toContain(`http://127.0.0.1:${peerPort}"`);
    expect(body).not.toContain(SECRET);
  });
});

describe('withRedactedUrls', () => {
  type SpanExporter = Parameters<typeof withRedactedUrls>[0];

  const fakeExporter = () => ({
    export: jest.fn<void, Parameters<SpanExporter['export']>>((_spans, done) =>
      done({ code: 1, error: new Error('collector down') }),
    ),
    shutdown: jest.fn(() => Promise.resolve()),
    forceFlush: jest.fn(() => Promise.resolve()),
  });

  it('원래 스팬은 고치지 않고 지운 사본을 넘긴다', () => {
    const inner = fakeExporter();
    const attributes = { 'url.path': '/a', 'http.route': '/:id' };
    const span = {
      name: 'GET',
      kind: SpanKind.SERVER,
      attributes,
    } as unknown as FinishedSpan;

    withRedactedUrls(inner).export([span], () => undefined);

    const [[sent]] = inner.export.mock.calls[0];
    expect(sent.name).toBe('GET');
    expect(sent.attributes).toEqual({ 'http.route': '/:id' });
    expect(span.attributes).toBe(attributes);
    expect(attributes).toEqual({ 'url.path': '/a', 'http.route': '/:id' });
  });

  it('내보낸 결과를 그대로 돌려준다', () => {
    const done = jest.fn();
    withRedactedUrls(fakeExporter()).export([], done);
    expect(done).toHaveBeenCalledWith({
      code: 1,
      error: new Error('collector down'),
    });
  });

  it('shutdown 과 forceFlush 를 안쪽 exporter 에 넘긴다', async () => {
    const inner = fakeExporter();
    const failed = new Error('flush failed');
    inner.forceFlush.mockRejectedValueOnce(failed);
    const wrapped = withRedactedUrls(inner);

    await expect(wrapped.forceFlush?.()).rejects.toBe(failed);
    expect(inner.shutdown).not.toHaveBeenCalled();
    await wrapped.shutdown();
    expect(inner.shutdown).toHaveBeenCalledTimes(1);
  });

  it('forceFlush 가 없는 exporter 도 받는다', async () => {
    const { export: send, shutdown } = fakeExporter();
    await expect(
      withRedactedUrls({ export: send, shutdown }).forceFlush?.(),
    ).resolves.toBeUndefined();
  });
});

describe('redactUrlAttributes', () => {
  it.each<[string, SpanKind, Record<string, unknown>, Record<string, unknown>]>(
    [
      [
        '사용자 정보 · 경로 · 쿼리 · 조각',
        SpanKind.CLIENT,
        { 'url.full': 'https://user:pw@example.com:8443/a/b?c=d#e' },
        { 'url.full': 'https://example.com:8443' },
      ],
      [
        '호스트가 없는 주소',
        SpanKind.INTERNAL,
        { 'url.full': '/api/x?token=a', 'http.route': '/api/x' },
        { 'http.route': '/api/x' },
      ],
      ['문자열이 아닌 주소', SpanKind.CLIENT, { 'url.full': ['a'] }, {}],
      [
        '스킴은 남기고 그 밖의 url 속성은 지움',
        SpanKind.SERVER,
        {
          'url.scheme': 'https',
          'url.path': '/a',
          'url.query': 'b=c',
          'url.fragment': 'd',
        },
        { 'url.scheme': 'https' },
      ],
      [
        '받는 요청의 상대 주소',
        SpanKind.SERVER,
        {
          'client.address': '203.0.113.7',
          'network.peer.address': '203.0.113.7',
          'network.peer.port': 1234,
          'network.protocol.version': '1.1',
        },
        { 'network.protocol.version': '1.1' },
      ],
      [
        '보내는 쪽이 붙은 서버 주소',
        SpanKind.CLIENT,
        { 'network.peer.address': '10.0.0.5', 'db.system.name': 'redis' },
        { 'network.peer.address': '10.0.0.5', 'db.system.name': 'redis' },
      ],
    ],
  )('%s', (_name, kind, attributes, expected) => {
    expect(
      redactUrlAttributes(
        attributes as Parameters<typeof redactUrlAttributes>[0],
        kind,
      ),
    ).toEqual(expected);
  });
});
