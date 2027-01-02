import {
  baselineThreadCpuMs,
  smallestThreadCpuMs,
} from '../testing/thread-cpu';
import {
  CONNECTION_STRING_PATTERN,
  deepRedactErrorSecrets,
  deepRedactSecrets,
  deepRedactSecretsPreserving,
  isMaskedMarker,
  LAST_ERROR_MESSAGE_MAX_LEN,
  MASKED_MARKERS,
  MAX_REDACT_DEPTH,
  redactErrorText,
  redactSecrets,
  redactSecretsInJsonString,
  replaceKnownSecret,
  HEADER_VALUE_ERROR_MAX_LEN,
  sanitizeLastErrorMessage,
  VALUE_MASK_MARKER,
} from './sanitize-error-message';

/**
 * `redactInvalidHeaderValues` 를 함수로 바꾸기 전에 쓰던 정규식. 여는 모양마다 2048자까지 읽고 되짚는다.
 * 1MB 성능 시험의 비교 기준으로만 쓴다.
 */
const LOOKAHEAD_HEADER_VALUE =
  /(?<=\bHeaders\.[A-Za-z]+: ")[\s\S]{0,2048}(?=" is an invalid header value)/g;
/** 1MB 를 가리는 CPU 시간은 {@link LOOKAHEAD_HEADER_VALUE} 의 이 비율보다 작아야 한다. */
const MAX_RATIO_TO_LOOKAHEAD = 0.25;
/** 옛 구현이 수 초에서 십수 초 걸리던 입력의 CPU 시간 한도. 지금 구현은 수 ms 라 비교 기준 없이 고정 한도를 쓴다. */
const SLOW_LIMIT_MS = 1_000;

/**
 * **`MASKED_MARKERS` 는 실제로 불변이어야 한다** (`02_04_38` maintainability W3).
 *
 * 이 상수는 `export` 로 승격돼 **두 판정기가 공유**한다 — egress 마스킹(`isMaskedMarker`)과
 * 재제출 거부(`findMaskedResubmissions`). 변형되면 둘이 동시에 오염된다.
 *
 * > **`Object.freeze(new Set(...))` 는 플라시보였다.** `Set` 의 데이터는 own property 가
 * > 아니라 **내부 슬롯**에 있어서 `freeze` 가 `.add()` 를 전혀 막지 못한다(실측: freeze 후
 * > `.add('c')` 성공, size 증가). 그런데 직전 라운드 RESOLUTION 은 *"런타임에서도 막았다"*
 * > 고 적었다 — **존재하지 않는 보장을 문서가 서술**한 것이다.
 * >
 * > `readonly string[]` + `Object.freeze` 로 바꿔 실제 불변성을 확보했고, 이 캐너리가 그
 * > 보장을 기계에 맡긴다. `Set` 으로 되돌리면 여기가 RED 다.
 */
describe('MASKED_MARKERS 불변성', () => {
  it('[캐너리] 런타임 변형이 실제로 차단된다', () => {
    expect(Object.isFrozen(MASKED_MARKERS)).toBe(true);
    expect(() => {
      (MASKED_MARKERS as string[]).push('injected');
    }).toThrow(TypeError);
    expect(isMaskedMarker('injected')).toBe(false);
  });

  it('마커 집합이 이 리터럴에서 이탈하지 않는다 (프런트 미러 대조용)', () => {
    expect([...MASKED_MARKERS]).toEqual([
      '***',
      '[REDACTED]',
      '[REDACTED_DEPTH]',
    ]);
    expect(isMaskedMarker(VALUE_MASK_MARKER)).toBe(true);
    expect(isMaskedMarker('a***b')).toBe(false);
  });
});

describe('redactSecrets (mask-only)', () => {
  it('masks Bearer tokens', () => {
    const out = redactSecrets('sent Bearer sk-live-abc123.DEF-456 to provider');
    expect(out).not.toContain('sk-live-abc123.DEF-456');
    expect(out).toContain('***');
  });

  it('masks Authorization header values', () => {
    expect(redactSecrets('Authorization: Bearer xyz')).not.toContain('xyz');
  });

  it('masks space-containing Authorization credentials (Basic/Digest) to end of line', () => {
    // Regression: a `\S+`-terminated pattern only masked the scheme, leaking the
    // base64 credential. Full-value masking must hide `dXNlcjpwYXNz`.
    const out = redactSecrets('Authorization: Basic dXNlcjpwYXNz');
    expect(out).not.toContain('dXNlcjpwYXNz');
    expect(out).toContain('***');
    // ...but not bleed past the line.
    const two = redactSecrets(
      'Authorization: Basic dXNlcjpwYXNz\nnext line ok',
    );
    expect(two).toContain('next line ok');
    expect(two).not.toContain('dXNlcjpwYXNz');
  });

  it.each([
    ['client_secret=super', 'super'],
    ['access_token: "abc123"', 'abc123'],
    ['api-key=AKIAEXAMPLE', 'AKIAEXAMPLE'],
    ['password: hunter2', 'hunter2'],
    ['secret=topsecret', 'topsecret'],
  ])('masks secret-keyword assignment %s', (input, leak) => {
    const out = redactSecrets(input);
    expect(out).not.toContain(leak);
    expect(out).toContain('***');
  });

  it('leaves non-secret text unchanged', () => {
    const clean = 'user clicked the submit button on the form';
    expect(redactSecrets(clean)).toBe(clean);
  });

  it('masks a bare JWT (no Bearer prefix)', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const out = redactSecrets(`invalid token: ${jwt}`);
    expect(out).not.toContain(jwt);
    expect(out).toContain('***');
  });

  it('masks URI userinfo scheme-preservingly (only user:pass → ***, scheme/host survive)', () => {
    const out = redactSecrets(
      'connect https://admin:supersecret@internal.example.com/path failed',
    );
    expect(out).not.toContain('supersecret');
    expect(out).not.toContain('admin:');
    // scheme-preserving: `scheme://***@host/path`.
    expect(out).toContain('https://***@internal.example.com/path');
  });

  it('masks non-DB URI userinfo too (redis/custom schemes)', () => {
    expect(redactSecrets('redis://u:p4ss@cache:6379')).toContain(
      'redis://***@cache:6379',
    );
    expect(redactSecrets('amqp://guest:s3cr3t@mq')).toContain('amqp://***@mq');
  });

  it('사용자 이름 없이 비밀번호만 있는 접속 문자열도 가린다', () => {
    expect(redactSecrets('connect redis://:p4ss@cache:6379 failed')).toBe(
      'connect redis://***@cache:6379 failed',
    );
  });

  it('masks a password containing an embedded colon (whole credential → ***)', () => {
    // Password segment allows ':' (bounded by the `@` lookahead), so the full
    // `user:pa:ss` credential is masked rather than leaving a tail exposed.
    const out = redactSecrets('https://admin:pa:ss@host/x');
    expect(out).not.toContain('pa:ss');
    expect(out).toContain('https://***@host/x');
  });

  it('masks an alg=none JWT (empty/absent signature segment)', () => {
    const jwt = 'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiJ1c2VyLTEyMyJ9.';
    const out = redactSecrets(`token=${jwt} rejected`);
    expect(out).not.toContain('eyJzdWIiOiJ1c2VyLTEyMyJ9');
    expect(out).toContain('***');
  });

  it('masks userinfo before an IPv6 host', () => {
    const out = redactSecrets('https://admin:s3cret@[::1]:8080/x');
    expect(out).not.toContain('s3cret');
    expect(out).not.toContain('admin:');
    expect(out).toContain('[::1]:8080/x'); // host survives
  });

  it.each([
    'the eyeball tracker eyJustKidding word', // `ey`-word, not a JWT triple
    'visit https://example.com/eyJ-looks-like for docs', // URL, no userinfo
    'ratio was 3:4 at scale', // colon in prose
    'see http://localhost:3000/health', // host:port, no userinfo `user:pass@`
    'ipv6 endpoint https://[::1]:8080/health up', // IPv6 host, no userinfo
    'clone git@github.com:org/repo.git done', // SSH shorthand (no `://`)
  ])('does not false-positive on %s', (clean) => {
    expect(redactSecrets(clean)).toBe(clean);
  });

  it('does NOT truncate long masked output (unlike sanitizeLastErrorMessage)', () => {
    const long = 'clean prose. '.repeat(50); // > 200 chars, no secrets
    expect(long.length).toBeGreaterThan(LAST_ERROR_MESSAGE_MAX_LEN);
    expect(redactSecrets(long)).toBe(long);
    expect(redactSecrets(long)).not.toContain('…');
  });

  it('returns non-string / empty input unchanged', () => {
    expect(redactSecrets('')).toBe('');
    expect(redactSecrets(undefined as never)).toBeUndefined();
  });

  it('is idempotent across repeated calls (shared g-flag regex lastIndex reset)', () => {
    const input = 'Authorization: Bearer tok123 and api_key=k456';
    const first = redactSecrets(input);
    expect(redactSecrets(input)).toBe(first);
    expect(redactSecrets(input)).toBe(first);
  });
});

/**
 * fetch(undici) 가 헤더 값 검증에서 던지는 오류는 **헤더 값 전체**를 따옴표 안에 싣는다.
 * 아래 원문은 Node 24 의 실제 `fetch` 로 재현한 문자열 그대로다(2026-10-05, NERV Task
 * `CLE-T-H0GF4K`). `Bearer` 패턴은 제어 문자에서 멈춰 뒷부분을 남긴다.
 */
describe('redactSecrets — fetch 헤더 값 검증 오류', () => {
  it.each([
    [
      'LF',
      'Headers.append: "Bearer xoxb-AAA\nBBBB" is an invalid header value.',
    ],
    [
      'CR',
      'Headers.append: "Bearer xoxb-AAA\rBBBB" is an invalid header value.',
    ],
    [
      'NUL',
      'Headers.append: "Bearer xoxb-AAA\u0000BBBB" is an invalid header value.',
    ],
    [
      'Discord Bot',
      'Headers.append: "Bot MTAx.Yy\nZZZZ" is an invalid header value.',
    ],
  ])('%s 가 낀 헤더 값을 따옴표 안 통째로 가린다', (_label, raw) => {
    const out = redactSecrets(`Slack auth.test failed: ${raw}`);
    expect(out).toBe(
      `Slack auth.test failed: Headers.append: "${VALUE_MASK_MARKER}" is an invalid header value.`,
    );
  });

  it('값 안에 종결 문구가 끼어도 마지막 종결 문구까지 가린다', () => {
    const raw =
      'Headers.append: "Bearer xoxb-A"A\nB" is an invalid header value. BB" is an invalid header value.';
    const out = redactSecrets(raw);
    expect(out).toBe(
      `Headers.append: "${VALUE_MASK_MARKER}" is an invalid header value.`,
    );
  });

  // 따옴표 안은 마커가 들어 있어도 통째로 값 마커가 된다(규칙 5 의 예외, EGRESS §3.10). 다른 마커가
  // 이 오류 원문 안에 들 일은 드물지만 동작을 고정해 둔다.
  it('따옴표 안에 다른 마커가 있어도 값 마커 하나로 정규화한다', () => {
    const raw =
      'Headers.append: "Bearer [REDACTED]\nX" is an invalid header value.';
    expect(redactSecrets(raw)).toBe(
      `Headers.append: "${VALUE_MASK_MARKER}" is an invalid header value.`,
    );
  });

  it('알려진 비밀 치환을 지난 값은 같은 마커로만 바뀐다', () => {
    const stored = `Headers.append: "Bearer ${VALUE_MASK_MARKER}" is an invalid header value.`;
    expect(redactSecrets(stored)).toBe(
      `Headers.append: "${VALUE_MASK_MARKER}" is an invalid header value.`,
    );
  });

  it.each([
    'the proxy rejected an invalid header value', // 따옴표 · 메서드 접두가 없다
    'Headers.append: invalid header name', // 값 오류가 아니다
  ])('일반 문장은 그대로 둔다: %s', (clean) => {
    expect(redactSecrets(clean)).toBe(clean);
  });

  /**
   * 종결 문구가 끝에 한 번 있고 여는 모양이 많은 입력. 종결 문구 위치를 먼저 모아 한 번에 처리해야 한다.
   *
   * 고정된 시간 한도(250ms)를 쓰다가 CI 에서 614ms 로 실패했다(NERV Task `CLE-T-BZVJRP`). 새 구현이 느린 장비에서
   * 가비지 수집과 겹친 시간과 옛 구현이 빠른 장비에서 쓰는 시간(1MB 0.4초쯤, M3 Pro)이 겹쳐서 고정 한도로는 둘을 가를
   * 수 없다. 그래서 같은 장비에서 바로 앞에 잰 옛 구현을 기준으로 삼는다. 새 구현은 옛 구현의 0.03배쯤이고 옛 구현으로
   * 되돌리면 1배가 된다. 입력을 두 배로 늘려 시간 비율을 보는 방법은 옛 구현도 입력 크기에 비례해서 쓸 수 없다.
   */
  it('[성능] 종결 문구가 끝에 있는 적대 입력 1MB 를 옛 정규식의 1/4 시간 안에 처리한다', async () => {
    const adversarial =
      'Headers.a: "'.repeat(85_000) + '" is an invalid header value.';
    let maskedByLookahead = '';
    const lookaheadCpuMs = await baselineThreadCpuMs(() => {
      maskedByLookahead = adversarial.replace(
        LOOKAHEAD_HEADER_VALUE,
        VALUE_MASK_MARKER,
      );
    });
    const limitMs = lookaheadCpuMs * MAX_RATIO_TO_LOOKAHEAD;

    let masked = '';
    const cpuMs = await smallestThreadCpuMs(() => {
      masked = redactSecrets(adversarial);
    }, limitMs);

    expect(cpuMs).toBeLessThan(limitMs);
    // 두 구현이 실제로 가리는 일을 했는지 본다. 1MB 문자열이라 실패해도 출력하지 않게 참 · 거짓으로 견준다.
    expect(maskedByLookahead.includes(VALUE_MASK_MARKER)).toBe(true);
    expect(masked.includes(VALUE_MASK_MARKER)).toBe(true);
    // 옛 정규식을 여러 번 돌려 jest 기본 5초에 가까워지므로 시간 제한만 늘린다. 판정은 CPU 시간으로만 한다.
  }, 60_000);

  // 상한은 HEADER_VALUE_ERROR_MAX_LEN(2048)이다. 값 길이가 그 이하면 가리고 넘으면 이 패턴은 걸리지
  // 않는다. 상한을 줄이면 긴 헤더 값이 조용히 새고 늘리면 시간이 늘어난다.
  it('따옴표 안 값이 상한 이하면 가리고 상한을 넘으면 이 패턴은 걸리지 않는다', () => {
    const at = `Headers.append: "${'a'.repeat(HEADER_VALUE_ERROR_MAX_LEN)}" is an invalid header value.`;
    const over = `Headers.append: "${'a'.repeat(HEADER_VALUE_ERROR_MAX_LEN + 1)}" is an invalid header value.`;
    expect(redactSecrets(at)).toBe(
      `Headers.append: "${VALUE_MASK_MARKER}" is an invalid header value.`,
    );
    expect(redactSecrets(over)).toBe(over);
  });

  /**
   * 여는 모양(`Headers.x: "`)이 많고 종결 문구가 없는 입력에서 선형 시간이어야 한다. 이 패턴은
   * 공유 `SECRET_LEAK_PATTERNS` 라 실행 응답 · 이벤트 · 대화 스레드의 사용자 텍스트도 지난다.
   * 크기는 옛 · 새 실측으로 정했다(Node 24, 192KB): 상한 없는 `[\s\S]*` 는 4.3초, 상한 2048 은
   * 77ms 다. 임계값 1초는 새 패턴에 여유가 크고 옛 패턴은 넘는다.
   */
  it('[성능] 종결 문구 없는 적대 입력 192KB 를 CPU 1초 안에 처리한다', async () => {
    const adversarial = 'Headers.a: "'.repeat(16_000);
    const cpuMs = await smallestThreadCpuMs(() => {
      expect(redactSecrets(adversarial)).toBe(adversarial);
    }, SLOW_LIMIT_MS);
    expect(cpuMs).toBeLessThan(SLOW_LIMIT_MS);
  });
});

describe('replaceKnownSecret (알려진 비밀 치환)', () => {
  it('호출에 쓴 비밀과 정확히 같은 부분을 모두 마커로 바꾼다', () => {
    const token = 'xoxb-AAA\nBBBB';
    const out = replaceKnownSecret(
      `Headers.append: "Bearer ${token}" is an invalid header value. (${token})`,
      token,
    );
    expect(out).toBe(
      `Headers.append: "Bearer ${VALUE_MASK_MARKER}" is an invalid header value. (${VALUE_MASK_MARKER})`,
    );
  });

  it('정규식 메타문자가 낀 비밀도 글자 그대로 비교한다', () => {
    const token = 'a.b*c+(d)?[e]$^|\\';
    expect(replaceKnownSecret(`x ${token} y`, token)).toBe(
      `x ${VALUE_MASK_MARKER} y`,
    );
    // 메타문자로 해석했다면 걸렸을 문자열은 그대로 남는다.
    expect(replaceKnownSecret('x aXbbbc y', token)).toBe('x aXbbbc y');
  });

  /**
   * fetch 는 헤더 값의 양끝 HTTP 공백(SP · TAB · CR · LF)을 떼고 검증해 뗀 값을 원문에 싣는다
   * (Node 24 실측: `Bearer xoxb-AAA\nBBBB\n` → 원문에는 `Bearer xoxb-AAA\nBBBB`). 여러 줄을
   * 붙여 넣은 토큰이 이 모양이다. 양끝 공백을 뗀 변형도 함께 가려야 평문이 남지 않는다.
   */
  it.each([
    ['끝 줄바꿈', 'xoxb-AAA\nBBBB\n', 'xoxb-AAA\nBBBB'],
    ['끝 CRLF', 'xoxb-AAA\nBBBB\r\n', 'xoxb-AAA\nBBBB'],
    ['끝 공백', 'xoxb-AAA\nBBBB ', 'xoxb-AAA\nBBBB'],
    ['앞 탭', '\txoxb-AAA\nBBBB', 'xoxb-AAA\nBBBB'],
  ])('양끝 HTTP 공백을 뗀 토큰도 가린다 (%s)', (_label, token, shown) => {
    const raw = `Headers.append: "Bearer ${shown}" is an invalid header value.`;
    expect(replaceKnownSecret(raw, token)).toBe(
      `Headers.append: "Bearer ${VALUE_MASK_MARKER}" is an invalid header value.`,
    );
  });

  it('긴 변형부터 바꿔 원문에 그대로 실린 토큰의 끝 공백까지 가린다', () => {
    const token = 'xoxb-AAA\nBBBB\n';
    expect(replaceKnownSecret(`[${token}]`, token)).toBe(
      `[${VALUE_MASK_MARKER}]`,
    );
  });

  /**
   * 재발급 `newBotToken` 은 길이 상한이 없다. 정규식(`[\t\n\r ]+$`)으로 양끝 공백을 떼면 긴 공백
   * 런에서 이차 시간이라 `'x' + ' '.repeat(99_990) + 'x'` 한 호출이 17초였다(2차 코드 리뷰 실측).
   * 양끝을 인덱스로 훑으면 선형이다.
   */
  it('[성능] 가운데 공백이 긴 비밀(100K)도 CPU 1초 안에 처리한다', async () => {
    const secret = `x${' '.repeat(100_000)}x`;
    const cpuMs = await smallestThreadCpuMs(() => {
      expect(replaceKnownSecret(`[${secret}]`, secret)).toBe(
        `[${VALUE_MASK_MARKER}]`,
      );
    }, SLOW_LIMIT_MS);
    expect(cpuMs).toBeLessThan(SLOW_LIMIT_MS);
  });

  it('공백뿐인 비밀은 원문을 그대로 돌려준다(쓸 수 있는 자격 증명이 아니다)', () => {
    expect(replaceKnownSecret('fetch failed now', ' \n')).toBe(
      'fetch failed now',
    );
  });

  it('비밀이 없거나 빈 문자열이면 원문을 그대로 돌려준다', () => {
    expect(replaceKnownSecret('fetch failed', '')).toBe('fetch failed');
    expect(replaceKnownSecret('fetch failed', undefined as never)).toBe(
      'fetch failed',
    );
  });

  it('원문이 문자열이 아니면 그대로 돌려준다', () => {
    expect(replaceKnownSecret(undefined as never, 'tok')).toBeUndefined();
  });

  it('값 패턴과 무관한 모양(접두 없는 토큰)도 가린다 — redactSecrets 로는 못 가린다', () => {
    const token = '1234567890:AAH-telegram-like';
    const raw = `request to bot${token} failed`;
    expect(redactSecrets(raw)).toContain(token);
    expect(replaceKnownSecret(raw, token)).toBe(
      `request to bot${VALUE_MASK_MARKER} failed`,
    );
  });
});

describe('sanitizeLastErrorMessage (mask + truncate)', () => {
  it('masks secrets like redactSecrets', () => {
    const out = sanitizeLastErrorMessage('failed: Bearer sk-leak-999');
    expect(out).not.toContain('sk-leak-999');
    expect(out).toContain('***');
  });

  it('truncates masked output beyond the cap with an ellipsis', () => {
    const long = 'x'.repeat(LAST_ERROR_MESSAGE_MAX_LEN + 50);
    const out = sanitizeLastErrorMessage(long);
    expect(out.length).toBe(LAST_ERROR_MESSAGE_MAX_LEN + 1); // +1 for the '…'
    expect(out.endsWith('…')).toBe(true);
  });
});

describe('deepRedactSecrets (recursive, copy-on-change)', () => {
  it('masks value-pattern secrets in nested string leaves', () => {
    const input = {
      a: 'clean',
      b: { note: 'Authorization: Bearer sk-DEEP-1' },
      c: ['plain', 'api_key=AKIADEEP2'],
    };
    const out = deepRedactSecrets(input) as typeof input;
    expect(out.b.note).not.toContain('sk-DEEP-1');
    expect(out.c[1]).not.toContain('AKIADEEP2');
    expect(out.a).toBe('clean');
  });

  it('masks bare values under credential-named keys (key-based)', () => {
    const input = { config: { api_key: 'AKIABARE1', name: 'ok' } };
    const out = deepRedactSecrets(input) as typeof input;
    expect(out.config.api_key).toBe('***');
    expect(out.config.name).toBe('ok'); // non-credential key untouched
  });

  it('returns the same reference when nothing is masked (copy-on-change)', () => {
    const input = { a: 'clean', b: { c: ['no', 'secrets', 'here'] } };
    expect(deepRedactSecrets(input)).toBe(input);
  });

  it('does not mutate the input', () => {
    const input = { note: 'Bearer sk-NOMUT-3' };
    deepRedactSecrets(input);
    expect(input.note).toBe('Bearer sk-NOMUT-3');
  });

  it('passes through non-string primitives', () => {
    expect(deepRedactSecrets(42)).toBe(42);
    expect(deepRedactSecrets(null)).toBe(null);
    expect(deepRedactSecrets(true)).toBe(true);
  });

  it('masks a credential-named key whose value is an object/array (wholesale, any type)', () => {
    const input = {
      token: { nested: 'AKIAOBJ1', deeper: { x: 1 } },
      list_secret: ['a', 'b'],
    };
    const out = deepRedactSecrets(input) as Record<string, unknown>;
    // Named credential keys are masked wholesale regardless of value shape,
    // mirroring sanitizePayloadForWs.
    expect(out.token).toBe('***');
  });

  it('handles a JSON-string leaf JSON-safely (no corruption)', () => {
    // A string leaf that is itself JSON (tool-call arguments) must not be
    // flat-masked into invalid JSON.
    const input = { args: '{"Authorization":"Bearer sk-LEAF-1"}' };
    const out = deepRedactSecrets(input) as { args: string };
    expect(() => JSON.parse(out.args)).not.toThrow();
    expect(out.args).not.toContain('sk-LEAF-1');
  });

  /**
   * ## 깊이 상한 경계 — 마스커 자신의 좌표계
   *
   * 종전 이 자리에는 `expect(...).not.toThrow()` 하나뿐이었다(25겹 중첩). 그건 *"언젠가
   * 멈춘다"* 만 보므로 **상한이 10 에서 1 로 바뀌어도 GREEN** 이고, 25 는 상한이 아예
   * 없어도 스택이 안 터지는 크기라 회귀 테스트로서도 vacuous 했다.
   *
   * 프런트 스캐너 쪽은 `lib/utils/__tests__/masked-markers.test.ts` 가
   * `nest(10)→true` / `nest(11)→false` 로 그 자리를 정확히 고정한다. **마커를 놓는 쪽**
   * (여기)이 고정돼 있지 않으면 두 상한이 어긋나도 아무도 모른다 — 스캐너 상한이 더
   * 작으면 그 차이만큼 가드가 조용히 뚫린다.
   *
   * ### 어느 상한인가 (좌표계 혼동 방지)
   *
   * 이 저장소에는 깊이 상한이 셋 있고 **셋 다 다른 불변식**이다:
   *
   * | 상한 | 비교 | 초과 시 |
   * | --- | --- | --- |
   * | `MAX_REDACT_DEPTH`(= `MAX_MASK_DEPTH` 지역 별칭) — **이 파일** | `depth >= N` | `VALUE_MASK_MARKER` (`'***'`) |
   * | `MAX_SANITIZE_DEPTH` (`websocket.service.ts`) | `depth > N` | `DEPTH_MASK_MARKER` |
   * | `stripExternalOnlyFields(_, maxDepth)` | `depth > maxDepth` | 서브트리 보존 |
   *
   * 아래 단언은 **첫 행 하나만** 겨냥한다. 나머지 둘의 `>` 경계는 의도적으로 분리된
   * 결정이므로 여기서 건드리지 않는다. 특히 **이 경로의 깊이 마커는
   * `DEPTH_MASK_MARKER` 가 아니라 `VALUE_MASK_MARKER`** 다 — 이름만 보면 반대로 읽히니
   * 아래 기대값이 그 사실의 캐너리다.
   *
   * ### 리터럴을 박지 않는다
   *
   * `MAX_REDACT_DEPTH` 를 import 해서 쓰므로 SoT(`@workflow/masked-markers` 의
   * `MAX_MASK_DEPTH`)가 움직이면 이 테스트가 따라온다. 상한 *값* 을 못박는 것은 이
   * 테스트의 일이 아니고(그건 프런트 리터럴 테스트가 맡는다), 선언된 상한이 **구현에
   * 실제로 반영돼 있는가** 가 이 테스트의 일이다.
   */
  describe('깊이 상한 경계 (MAX_REDACT_DEPTH)', () => {
    /** `k` 겹으로 감싼다 — `leaf` 는 depth `k` 에 놓인다. */
    const nestObj = (depth: number, leaf: unknown): unknown => {
      let v = leaf;
      for (let i = 0; i < depth; i++) v = { n: v };
      return v;
    };
    /** 같은 깊이를 **배열로** 쌓는다 — 두 분기의 보폭이 같은지 본다. */
    const nestArr = (depth: number, leaf: unknown): unknown => {
      let v = leaf;
      for (let i = 0; i < depth; i++) v = [v];
      return v;
    };
    /** 객체↔배열을 번갈아 쌓는다 — 섞여도 같은 보폭이어야 한다. */
    const nestMixed = (depth: number, leaf: unknown): unknown => {
      let v = leaf;
      for (let i = 0; i < depth; i++) v = i % 2 === 0 ? { n: v } : [v];
      return v;
    };

    /**
     * 비밀이 **아닌** 잎. 값 패턴에 걸리지 않으므로 이 서브트리가 마스킹되는 원인은
     * 오직 깊이 하나다 — 비밀을 넣으면 값 마스킹과 깊이 마스킹이 같은 `'***'` 를 내
     * 분기를 못 가른다.
     */
    const PLAIN_SUBTREE = { keep: 'plain' };

    it('[경계] 상한 깊이의 서브트리는 통째로 마커가 된다 — 마스커의 치환 지점', () => {
      expect(
        deepRedactSecrets(nestObj(MAX_REDACT_DEPTH, PLAIN_SUBTREE)),
      ).toEqual(nestObj(MAX_REDACT_DEPTH, VALUE_MASK_MARKER));
    });

    it('[경계] 상한 한 칸 위(-1)의 서브트리는 살아남는다 — 상한이 작아지면 RED', () => {
      expect(
        deepRedactSecrets(nestObj(MAX_REDACT_DEPTH - 1, PLAIN_SUBTREE)),
      ).toEqual(nestObj(MAX_REDACT_DEPTH - 1, PLAIN_SUBTREE));
    });

    /**
     * **값 검사가 깊이 검사보다 먼저다** — 순서를 뒤집으면 RED.
     *
     * `deepRedactCore` 는 ①문자열 ②원시값 ③깊이 순으로 본다. 그래서 상한 지점의
     * **문자열 잎**은 깊이와 무관하게 값 패턴으로만 판정되고, 비밀이 아니면 그대로
     * 남는다. 깊이 검사를 앞으로 옮기면 그 자리의 평범한 값까지 마커로 덮이는데,
     * 마커는 *"서버가 가렸다"* 는 신호이므로 재제출 판정기가 **있지도 않은 마스킹**을
     * 보고 정상 입력을 거부하게 된다.
     */
    it('[경계] 상한 깊이의 문자열 잎은 값 검사를 먼저 받는다 — 순서 뒤집으면 RED', () => {
      expect(
        deepRedactSecrets(nestObj(MAX_REDACT_DEPTH, 'plain-leaf')),
      ).toEqual(nestObj(MAX_REDACT_DEPTH, 'plain-leaf'));
    });

    it('[경계] 그 자리의 비밀 문자열은 여전히 가려진다 — fail-closed 방향', () => {
      expect(
        JSON.stringify(
          deepRedactSecrets(nestObj(MAX_REDACT_DEPTH, 'Bearer sk-DEEP-END')),
        ),
      ).not.toContain('sk-DEEP-END');
    });

    it('[경계] 배열로 쌓은 상한 깊이도 같은 보폭 — 과다/과소 계수면 RED', () => {
      expect(
        deepRedactSecrets(nestArr(MAX_REDACT_DEPTH, PLAIN_SUBTREE)),
      ).toEqual(nestArr(MAX_REDACT_DEPTH, VALUE_MASK_MARKER));
      expect(
        deepRedactSecrets(nestArr(MAX_REDACT_DEPTH - 1, PLAIN_SUBTREE)),
      ).toEqual(nestArr(MAX_REDACT_DEPTH - 1, PLAIN_SUBTREE));
    });

    it('[경계] object↔array 혼합 중첩에서도 같은 보폭으로 센다', () => {
      expect(
        deepRedactSecrets(nestMixed(MAX_REDACT_DEPTH, PLAIN_SUBTREE)),
      ).toEqual(nestMixed(MAX_REDACT_DEPTH, VALUE_MASK_MARKER));
    });

    /**
     * **세 번째 재귀 진입점** — JSON 문자열 잎.
     *
     * `redactSecretsInJsonString` 은 파싱한 값을 `depth + 1` 로 다시 태운다(파싱이 한
     * 칸을 쓴다). 그래서 JSON **안**의 내용은 상한보다 한 칸 일찍 잘린다. 객체·배열 두
     * 분기만 고정하면 이 경로의 보폭 변경이 조용히 지나간다 — `depth + 1` 을 `depth` 로
     * 되돌리면 아래가 RED 다.
     */
    it('[경계] JSON 문자열 잎의 내용도 같은 상한을 쓴다 — 파싱이 한 칸', () => {
      expect(
        deepRedactSecrets(nestObj(MAX_REDACT_DEPTH - 1, '{"deep":{"x":1}}')),
      ).toEqual(
        nestObj(MAX_REDACT_DEPTH - 1, JSON.stringify(VALUE_MASK_MARKER)),
      );
    });

    /**
     * **스택 오버플로 회귀** — 상한을 지우면 `RangeError` 로 RED.
     *
     * 크기는 **상한 없는 구현이 실제로 터지는 값**으로 골랐다(#1188 실측: `JSON.parse` 는
     * depth 100,000 을 통과시키는데 재귀는 5,000 에서 터진다). 종전 이 자리의 25 는
     * 상한이 없어도 통과하므로 vacuous 했다.
     *
     * 던지지 않는 것만 보면 옛 테스트와 같으므로 **산출물 형태까지** 단언한다 — 옛
     * 제목이 약속했던 *"deep nesting is masked wholesale"* 은 실제로 검사된 적이 없었다.
     */
    it('[회귀] 매우 깊은 입력에서도 던지지 않고, 상한 지점에서 잘린다', () => {
      const run = (): unknown =>
        deepRedactSecrets(nestObj(5000, 'Bearer sk-DEEP-END'));
      expect(run).not.toThrow();
      expect(run()).toEqual(nestObj(MAX_REDACT_DEPTH, VALUE_MASK_MARKER));
    });
  });

  it('caches by object identity (repeated calls return the same masked result)', () => {
    const input = { note: 'Bearer sk-CACHE-1', ok: 'plain' };
    const first = deepRedactSecrets(input) as { note: string };
    // Same input object → cached result reference (walked once).
    expect(deepRedactSecrets(input)).toBe(first);
    expect(first.note).not.toContain('sk-CACHE-1');
  });
});

describe('redactSecretsInJsonString (JSON-safe)', () => {
  it('masks a secret inside a JSON string while keeping it valid JSON', () => {
    const json = '{"headers":{"Authorization":"Bearer sk-JSON-9"},"n":1}';
    const out = redactSecretsInJsonString(json);
    expect(out).not.toContain('sk-JSON-9');
    const parsed = JSON.parse(out) as {
      headers: { Authorization: string };
      n: number;
    };
    expect(parsed.headers.Authorization).toContain('***');
    expect(parsed.n).toBe(1);
  });

  it('does NOT corrupt JSON structure (regression: `{"api_key":"x"}` must not become `{***}`)', () => {
    const json = '{"api_key":"AKIAJSON10"}';
    const out = redactSecretsInJsonString(json);
    expect(() => JSON.parse(out)).not.toThrow();
    expect(out).not.toContain('AKIAJSON10');
  });

  it('falls back to flat masking for non-JSON input', () => {
    const out = redactSecretsInJsonString('not json: Bearer sk-FLAT-11');
    expect(out).not.toContain('sk-FLAT-11');
    expect(out).toContain('***');
  });

  it('returns input unchanged when the JSON has no secrets', () => {
    const json = '{"a":1,"b":"hello"}';
    expect(redactSecretsInJsonString(json)).toBe(json);
  });

  it('does not JSON-parse bare numeric strings (avoids large-integer precision loss)', () => {
    // A big-int-as-text is not a JSON object/array, so it must be treated as flat
    // text (unchanged), NOT parsed and re-serialized (which would lose precision).
    const bigIntStr = '900719925474099123';
    expect(redactSecretsInJsonString(bigIntStr)).toBe(bigIntStr);
  });
});

/**
 * **앞선 마스킹 층의 마커를 덮지 않는다** — 계약 캐너리.
 *
 * 이 저장소에는 값-마스커가 여럿이고 마커가 다르다. 뒤에 도는 쪽이 앞 층의 마커를
 * 덮으면 *같은 값이 읽는 경로마다 다르게 보인다* — 마스킹 연쇄 작업이 없애 온 병이다.
 * 특히 `[REDACTED]` 는 [12-webhook §5.3] 이 규정하고 4개 문서가 전제를 공유하는
 * **문서화된 계약**이라, 여기가 RED 로 바뀌면 그 계약이 깨졌다는 뜻이다.
 */
describe('deepRedactSecrets — 기존 마스킹 마커 보존 (계약 캐너리)', () => {
  it('webhook ingestion 의 `[REDACTED]` 헤더 마커를 `***` 로 덮지 않는다', () => {
    const stored = {
      headers: {
        authorization: '[REDACTED]',
        cookie: '[REDACTED]',
        'content-type': 'application/json',
      },
    };
    expect(deepRedactSecrets(stored)).toEqual(stored);
  });

  it('WS 키-마스킹의 `[REDACTED]` · 깊이 상한의 `[REDACTED_DEPTH]` 도 보존', () => {
    const wire = {
      apiKey: '[REDACTED]',
      nested: { token: '[REDACTED_DEPTH]' },
    };
    expect(deepRedactSecrets(wire)).toEqual(wire);
  });

  it('이미 `***` 인 값도 그대로 (멱등)', () => {
    const once = deepRedactSecrets({ api_key: 'k-1' });
    expect(deepRedactSecrets(once)).toEqual({ api_key: '***' });
  });

  it('**마커가 아닌** 진짜 값은 여전히 마스킹한다 (보존이 구멍이 되지 않음)', () => {
    // 이 단언이 없으면 위 세 테스트는 "전부 보존" 구현으로도 초록이 된다.
    expect(deepRedactSecrets({ authorization: 'Bearer sk-live-real' })).toEqual(
      {
        authorization: '***',
      },
    );
    expect(
      deepRedactSecrets({ api_key: '[REDACTED_BUT_NOT_A_MARKER]' }),
    ).toEqual({ api_key: '***' });
  });
});

/**
 * `preserveKeys` — 내부 WS wire 가 에디터 전용 raw 디버그(`llmCalls`)를 지키는 장치.
 * 이 예외가 없으면 값-마스킹이 WS §Rationale 의 strip-only 결정이 기각한 상태
 * (*"값-레벨 마스킹은 에디터 디버깅 가치를 훼손"*)를 만든다.
 */
describe('deepRedactSecretsPreserving', () => {
  const PRESERVE: ReadonlySet<string> = new Set(['llmCalls']);

  it('preserveKeys 하위 트리는 원문 그대로 (참조까지 동일)', () => {
    const llmCalls = [
      { requestPayload: { system: 'Authorization: Bearer raw-abc' } },
    ];
    const out = deepRedactSecretsPreserving(
      { message: 'auth failed: Bearer sk-live-xyz', llmCalls },
      PRESERVE,
    ) as Record<string, unknown>;
    // 보존 — 에디터가 원문을 본다
    expect(out.llmCalls).toBe(llmCalls);
    // 그 밖은 정상 마스킹 — 보존이 전체를 무력화하지 않는다
    expect(out.message).toBe('auth failed: ***');
  });

  it('깊이 무관하게 보존한다 (중첩 turnDebug 경로)', () => {
    const nested = {
      nodeOutput: {
        meta: { turnDebug: [{ llmCalls: [{ raw: 'Bearer q' }] }] },
      },
    };
    const out = deepRedactSecretsPreserving(nested, PRESERVE) as {
      nodeOutput: {
        meta: { turnDebug: Array<{ llmCalls: Array<{ raw: string }> }> };
      };
    };
    expect(out.nodeOutput.meta.turnDebug[0].llmCalls[0].raw).toBe('Bearer q');
  });

  it('preserveKeys 가 비면 deepRedactSecrets 와 같은 결과', () => {
    const input = { message: 'Bearer sk-live-xyz', api_key: 'k' };
    expect(deepRedactSecretsPreserving(input, new Set())).toEqual(
      deepRedactSecrets(input),
    );
  });

  it('캐시를 공유하지 않는다 — 같은 객체를 두 모드로 불러도 서로 오염되지 않는다', () => {
    // deepRedactSecrets 는 depth-0 을 WeakMap 캐시한다. 그 캐시를 preserving 변형이
    // 함께 쓰면 먼저 부른 쪽 결과가 반대편으로 새어 나간다.
    const shared = { llmCalls: [{ raw: 'Bearer keep-me' }] };
    const masked = deepRedactSecrets(shared) as { llmCalls: [{ raw: string }] };
    const preserved = deepRedactSecretsPreserving(shared, PRESERVE) as {
      llmCalls: [{ raw: string }];
    };
    expect(masked.llmCalls[0].raw).toBe('***');
    expect(preserved.llmCalls[0].raw).toBe('Bearer keep-me');
  });
});

/**
 * `token` 계열 — **두 축**을 각각 겨눈다 (2026-08-17).
 *
 * 착수 전 무수정 프로브로 실측한 결함: 값-패턴 목록은 `access_token` 은 담으면서
 * bare `token` 이 없었고(단독 `secret` 패턴은 있는데 `token` 은 없는 비대칭), 키-이름
 * 목록은 반대로 bare `token` 만 있고 **접두형이 전부 빠져** `{csrf_token: …}` 이 평문으로
 * 나갔다. 한 축만 고치면 다른 축이 조용히 남으므로 **양쪽을 같은 표로 고정**한다.
 */
describe('token 계열 — 값 축과 키 축을 같은 표로 고정', () => {
  const FAMILY = [
    'token',
    'access_token',
    'refresh-token',
    'id_token',
    'csrf_token',
    'csrfToken',
    'session_token',
    'x-auth-token',
  ];

  it.each(FAMILY)('값 축: `%s=…` 를 마스킹한다', (key) => {
    expect(redactSecrets(`${key}=sk-live-abc123`)).toBe('***');
  });

  it.each(FAMILY)('키 축: `{%s: …}` 를 마스킹한다', (key) => {
    expect(deepRedactSecrets({ [key]: 'sk-live-abc123' })).toEqual({
      [key]: '***',
    });
  });

  it('값 축: 따옴표·쿼리스트링 형태도 잡는다', () => {
    expect(redactSecrets('{"csrf_token":"sk-live-abc123"}')).toContain('***');
    // 자매 테스트(`mcp-error-codes.spec.ts`)처럼 **비-시크릿 파라미터 보존**도 함께
    // 단언한다. 이것이 없으면 패턴이 줄 전체를 삼키도록 넓어져도 초록이다.
    const qs = redactSecrets('cb?token=sk-live-abc123&state=x');
    expect(qs).not.toContain('sk-live-abc123');
    expect(qs).toContain('state=x');
  });

  /**
   * **오탐 경계** — `token` 으로 *시작하지만* 자격증명이 아닌 식별자는 건드리지 않는다.
   * 패턴은 `token` 으로 **끝나는** 이름만 겨눈다. 이 캐너리가 없으면 누가 부분일치로
   * 넓혔을 때 정상 설정값이 조용히 `***` 가 된다.
   */
  it('[캐너리] `tokenizer=` 처럼 token 으로 시작만 하는 키는 보존한다', () => {
    expect(redactSecrets('tokenizer=lodash')).toBe('tokenizer=lodash');
    expect(redactSecrets('tokenized text here')).toBe('tokenized text here');
  });

  /**
   * **받아들이는 오탐** — 불투명 커서(`nextPageToken`)도 마스킹된다. 마스킹은 egress
   * 전용이고 DB 는 원문을 갖고 있어 다운스트림 노드는 실제 커서를 그대로 읽는다. 즉
   * 비용은 화면 가시성 하나뿐이다. 이 캐너리는 그 결정을 **기록**한다 — 좁히려는 사람이
   * 재발견 대신 결정을 먼저 보게 된다.
   */
  it('[캐너리] 불투명 커서도 마스킹된다 — 의도된 오탐', () => {
    expect(deepRedactSecrets({ nextPageToken: 'CURSOR-123' })).toEqual({
      nextPageToken: '***',
    });
  });
});

/**
 * 오류 표면 전용 값 패턴(NERV Task `CLE-T-MEA38B`, 2026-11-28 사용자 결정 Q9 B).
 *
 * 공용 `SECRET_LEAK_PATTERNS` 는 그대로 두고 자격 증명 **없는** DB 연결 문자열만 오류 표면
 * (종결 `error` · 저장 오류 응답 · EIA 상태 조회 `error` · 트리거 마지막 오류)에서 더 가린다.
 * 대체 문자열은 마커 `***` 다. 알림 경로의 `[REDACTED_URI]` 는 프런트 마커 가드가 알아보지
 * 못해 응답 표면에 쓰지 않는다.
 */
describe('오류 표면 값 패턴 (redactErrorText · deepRedactErrorSecrets)', () => {
  const PROBE = 'connect failed: postgres://db.internal:5432/prod';

  it('무수정 프로브 — 자격 증명 없는 연결 문자열을 `***` 로 가린다', () => {
    expect(redactErrorText(PROBE)).toBe(`connect failed: ${VALUE_MASK_MARKER}`);
  });

  it.each([
    ['postgres', 'postgres://db.internal:5432/prod'],
    ['postgresql', 'postgresql://db.internal/prod'],
    ['redis', 'redis://cache.internal:6379/0'],
    ['mongodb', 'mongodb://mongo.internal:27017/app'],
    ['mysql', 'MYSQL://mysql.internal/app'],
  ])('%s 스킴을 가린다(대소문자 무관)', (_label, uri) => {
    expect(redactErrorText(`dial ${uri} failed`)).toBe(
      `dial ${VALUE_MASK_MARKER} failed`,
    );
  });

  it('자격 증명을 담은 연결 문자열은 호스트까지 통째로 가린다', () => {
    expect(
      redactErrorText('connect failed: postgres://u:pw@db.internal/prod'),
    ).toBe(`connect failed: ${VALUE_MASK_MARKER}`);
  });

  it('공용 값 패턴(Bearer 등)도 함께 건다', () => {
    expect(redactErrorText('auth failed: Bearer sk-live-abc123def456')).toBe(
      `auth failed: ${VALUE_MASK_MARKER}`,
    );
  });

  // 과잉 마스킹 음의 테스트 — 오류 표면이라도 이 입력은 그대로다.
  it.each([
    ['일반 https URL', 'GET https://api.example.com/v1/orders returned 503'],
    ['http URL 의 포트 · 경로', 'fetch http://localhost:3000/health failed'],
    ['« at » 이 든 문장', 'Retry scheduled at noon (KST) for job 42'],
    ['스택 프레임 모양', 'boom\n    at foo (/app/src/x.ts:1:1)'],
    [
      '스킴 없는 호스트명',
      'ECONNREFUSED 10.0.3.17:6379 (redis-primary.internal)',
    ],
  ])('[음의 테스트] %s 는 바꾸지 않는다', (_label, text) => {
    expect(redactErrorText(text)).toBe(text);
  });

  it('마커에 멱등이다', () => {
    for (const marker of MASKED_MARKERS) {
      expect(redactErrorText(marker)).toBe(marker);
      expect(deepRedactErrorSecrets({ message: marker })).toEqual({
        message: marker,
      });
    }
    const once = redactErrorText(PROBE);
    expect(redactErrorText(once)).toBe(once);
  });

  it('문자열이 아니거나 빈 값이면 그대로 돌려준다', () => {
    expect(redactErrorText('')).toBe('');
    expect(redactErrorText(undefined as unknown as string)).toBeUndefined();
  });

  it('구조화 값의 중첩 문자열 leaf 와 JSON 문자열 leaf 까지 가린다', () => {
    expect(
      deepRedactErrorSecrets({
        message: PROBE,
        details: [{ cause: 'redis://cache.internal:6379' }],
        raw: '{"dsn":"mongodb://mongo.internal/app"}',
      }),
    ).toEqual({
      message: `connect failed: ${VALUE_MASK_MARKER}`,
      details: [{ cause: VALUE_MASK_MARKER }],
      raw: `{"dsn":"${VALUE_MASK_MARKER}"}`,
    });
  });

  it('바뀐 것이 없으면 같은 참조를 돌려준다(copy-on-change)', () => {
    const plain = { code: 'NODE_FAILED', message: 'Node "Send Email" failed' };
    expect(deepRedactErrorSecrets(plain)).toBe(plain);
  });

  it('자격 증명 키 이름 축은 공용과 같다', () => {
    expect(deepRedactErrorSecrets({ api_key: 'k-1', note: 'ok' })).toEqual({
      api_key: VALUE_MASK_MARKER,
      note: 'ok',
    });
  });

  /**
   * **공용 기준은 넓히지 않는다(결정 B).** 대화 스레드 · AI 메시지 · `nodeOutput` 등
   * `deepRedactSecrets` 소비자는 자격 증명 없는 연결 문자열을 그대로 둔다. 이 캐너리가 RED 가
   * 되면 공용 기준을 넓힌 것이니 그 소비자 전부의 영향과 스펙(응답 자격 증명 마스킹 §1.3)을
   * 함께 본다.
   */
  it('[캐너리] 공용 redactSecrets · deepRedactSecrets 는 연결 문자열을 가리지 않는다', () => {
    expect(redactSecrets(PROBE)).toBe(PROBE);
    expect(deepRedactSecrets({ text: PROBE })).toEqual({ text: PROBE });
    expect(
      deepRedactSecretsPreserving({ text: PROBE }, new Set(['llmCalls'])),
    ).toEqual({ text: PROBE });
    expect(redactSecretsInJsonString(`{"text":"${PROBE}"}`)).toBe(
      `{"text":"${PROBE}"}`,
    );
  });

  it('CONNECTION_STRING_PATTERN 은 알림 경로와 같은 정의다(g 플래그 · 다섯 스킴)', () => {
    expect(CONNECTION_STRING_PATTERN.flags).toContain('g');
    expect(CONNECTION_STRING_PATTERN.flags).toContain('i');
    expect(CONNECTION_STRING_PATTERN.source).toBe(
      '(postgres|postgresql|redis|mongodb|mysql):\\/\\/[^\\s]+',
    );
  });
});

describe('redactSecrets 의 처리 시간', () => {
  // 길이를 네 배로 늘렸을 때 선형이면 약 4배, 이차면 약 16배다. 한도를 그 사이인 8배로 둔다.
  // 두 배로 늘려 3배와 비교하던 때에는 CI 기계가 느려진 순간에 3.7배가 나와 실패했다.
  it.each(['a-', '-token', 'eyJ-'])(
    '%j 반복은 길이에 비례한다',
    async (unit) => {
      const input = (length: number): string =>
        unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
      const short = input(32_000);
      const long = input(128_000);
      const limit =
        Math.max(await baselineThreadCpuMs(() => redactSecrets(short)), 5) * 8;
      expect(
        await smallestThreadCpuMs(() => redactSecrets(long), limit),
      ).toBeLessThan(limit);
    },
    60_000,
  );

  it.each([
    ['긴 접두의 토큰 키', `${'a'.repeat(600)}_token=fake-1`],
    ['긴 헤더의 JWT', `eyJ${'a'.repeat(6000)}.${'b'.repeat(20)}.fake-1`],
    ['`-` 뒤의 JWT', `sess-eyJ${'a'.repeat(40)}.${'b'.repeat(20)}.fake-1`],
  ])('%s 도 가린다', (_name, raw) => {
    expect(redactSecrets(raw)).not.toContain('fake-1');
  });
});
