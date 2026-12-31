import { IntegrationError } from '../_base/integration-error';
import {
  type FakeWebhookServer,
  startFakeWebhookServer,
} from './__test-utils__/fake-webhook-server';
import {
  type WebhookCredentials,
  type WebhookSettings,
  readWebhookSettings,
} from './webhook-settings';

/**
 * 웹훅 통합의 헤더 검사([CLE-NODE-INT-COMMON-OPS-MSG] 「요청 만들기」, NERV Task `CLE-T-6ZE6TF`). 거르는 기준은 설치된 Node 의
 * `fetch` 가 보내기 전에 거절하는 것이다. 같은 값을 `fetch` 에 그대로 넘겨 기준이 맞는지도 본다.
 */

const URL_VALUE = 'https://hooks.example.com/receive';
const SECRET = 's3cr3t';

const read = (raw: WebhookCredentials) =>
  readWebhookSettings({ url: URL_VALUE, ...raw });

function rejection(raw: WebhookCredentials): IntegrationError {
  const result = read(raw);
  if (!(result instanceof IntegrationError)) {
    throw new Error('expected the settings to be rejected');
  }
  return result;
}

function accepted(raw: WebhookCredentials): WebhookSettings {
  const result = read(raw);
  if (result instanceof IntegrationError) throw result;
  return result;
}

/** `Headers` 는 받지만 `fetch` 가 보내기 전에 거절하는 헤더 */
const REFUSED: Array<[string, string]> = [
  ['X-Shop', `${SECRET}\u0001b`],
  ['X-Shop', `\u001f${SECRET}`],
  ['X-Shop', `${SECRET}\u007f`],
  ['Transfer-Encoding', 'chunked'],
  ['transfer-encoding', ''],
  ['Keep-Alive', 'timeout=5'],
  ['Upgrade', 'websocket'],
  ['EXPECT', '100-continue'],
  ['Connection', `${SECRET} b`],
  ['Connection', ''],
  // 쉼표로 끝나면 마지막 토큰이 비어 있다.
  ['Connection', `${SECRET},`],
  ['Content-Length', SECRET],
  ['Content-Length', '-1'],
  ['Content-Length', ''],
];

/** 지금 그대로 나가는 헤더. 막으면 안 된다. */
const SENT: Array<[string, string]> = [
  ['X-Shop', 'caf\u00e9 \u00ff'],
  ['X-Shop', 'a\tb'],
  ['X-Shop', ''],
  ['Authorization', 'Bearer abc'],
  ['Cookie', 'a=b'],
  ['TE', 'trailers'],
  ['Trailer', 'X-Sum'],
  ['Proxy-Authorization', 'Basic x'],
  ['Connection', 'close'],
  ['Connection', 'keep-alive, X-Shop'],
  // 본문이 두 글자라 길이가 맞는다.
  ['Content-Length', '2'],
  ['Host', 'other.example.com'],
];

describe('readWebhookSettings — 기본 헤더', () => {
  it.each(REFUSED)(
    '%s: %j 는 거르고 값을 문구에 싣지 않는다',
    (name, value) => {
      const error = rejection({
        default_headers: { 'X-Ok': 'a', [name]: value },
      });
      expect(error.code).toBe('INTEGRATION_INCOMPLETE');
      expect(error.message).not.toContain(SECRET);
    },
  );

  it.each(SENT)('%s: %j 는 그대로 둔다', (name, value) => {
    const { defaultHeaders } = accepted({ default_headers: { [name]: value } });
    expect(defaultHeaders.get(name)).toBe(value);
  });

  it('값 끝의 줄바꿈과 공백은 거르지 않고 잘라 낸다', () => {
    const { defaultHeaders } = accepted({
      default_headers: { 'X-Shop': ' abc \r\n' },
    });
    expect(defaultHeaders.get('X-Shop')).toBe('abc');
  });
});

describe('readWebhookSettings — 서명 헤더 이름', () => {
  it.each([
    'Transfer-Encoding',
    'keep-alive',
    'Upgrade',
    'Expect',
    // 값이 서명 형식(`t=…,v1=…`)이라 이 둘도 거절된다.
    'Connection',
    'Content-Length',
    'X Signature',
  ])('%s 는 거른다', (signature_header) => {
    const error = rejection({ signing_secret: SECRET, signature_header });
    expect(error.code).toBe('INTEGRATION_INCOMPLETE');
    expect(error.message).not.toContain(SECRET);
  });

  it.each(['X-Hub-Signature-256', 'Authorization', 'Digest'])(
    '%s 는 그대로 쓴다',
    (signature_header) => {
      expect(
        accepted({ signing_secret: SECRET, signature_header }).signing,
      ).toEqual({ secret: SECRET, headerName: signature_header });
    },
  );
});

describe('거르는 기준은 설치된 Node 의 fetch 와 같다', () => {
  let server: FakeWebhookServer;
  beforeEach(async () => {
    server = await startFakeWebhookServer();
  });
  afterEach(() => server.close());

  const post = (name: string, value: string) =>
    fetch(server.origin, {
      method: 'POST',
      headers: { [name]: value },
      body: '{}',
    });

  it.each(REFUSED)('%s: %j 는 보내기 전에 거절된다', async (name, value) => {
    await expect(post(name, value)).rejects.toMatchObject({
      message: 'fetch failed',
    });
    expect(server.requests()).toEqual([]);
  });

  it.each(SENT)('%s: %j 는 나간다', async (name, value) => {
    const response = await post(name, value);
    await response.body?.cancel();
    expect(server.requests()).toHaveLength(1);
  });
});
