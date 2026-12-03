import { toTerminalErrorPayload } from './terminal-error-payload';

/**
 * 종결 이벤트 `error` 의 wire 형태를 고정한다.
 *
 * 이 헬퍼가 존재하는 이유는 **부재 표현이 두 곳에서 다르기 때문**이다 —
 * DB(`Execution.error`)는 값이 없으면 **키를 생략**하는데, EIA §6.4 는 명시적 `null` 을
 * 요구한다. 그 변환을 emit 지점마다 손으로 하면 한 곳씩 빠진다(이 저장소의 반복 형태다).
 */
describe('toTerminalErrorPayload', () => {
  it('키를 생략한 DB 객체를 명시적 null 로 채운다 (§6.4 계약)', () => {
    expect(toTerminalErrorPayload({ message: 'boom' })).toEqual({
      code: null,
      message: 'boom',
      nodeId: null,
    });
  });

  it('있는 code 는 보존한다', () => {
    expect(
      toTerminalErrorPayload({
        code: 'WORKER_HEARTBEAT_TIMEOUT',
        message: 'crash',
      }),
    ).toEqual({
      code: 'WORKER_HEARTBEAT_TIMEOUT',
      message: 'crash',
      nodeId: null,
    });
  });

  it('details 는 있을 때만 싣는다 (§6.4 가 optional 로 선언)', () => {
    expect(toTerminalErrorPayload({ message: 'x', details: { a: 1 } })).toEqual(
      { code: null, message: 'x', nodeId: null, details: { a: 1 } },
    );
    expect(toTerminalErrorPayload({ message: 'x' })).not.toHaveProperty(
      'details',
    );
  });

  it('nodeId 가 있으면 보존한다', () => {
    expect(
      toTerminalErrorPayload({ message: 'x', nodeId: 'n1' }),
    ).toMatchObject({ nodeId: 'n1' });
  });

  // 레거시 방어 — 이 PR 이전에는 emit 이 문자열이었다. DB 에 문자열이 남아 있는 row 나
  // 아직 못 찾은 경로가 있어도 형태가 깨지지 않게 흡수한다.
  it('문자열을 받으면 message 로 승격한다', () => {
    expect(toTerminalErrorPayload('legacy string')).toEqual({
      code: null,
      message: 'legacy string',
      nodeId: null,
    });
  });

  // jsonb 컬럼이라 스칼라가 들어올 수 있다. 두 분기는 lint(`no-base-to-string`) 대응으로
  // 나뉘었는데, 나눈 뒤 테스트를 안 붙이면 어느 쪽이 실제로 도는지 알 수 없다.
  it.each([
    [42, '42'],
    [true, 'true'],
    // bigint 분기는 뮤테이션에서 조건을 지워도 GREEN 이었다 (`22_55_51` testing W9) —
    // 세 typeof 를 한 줄에 묶어 놓고 하나만 재고 있었다.
    [BigInt(9), '9'],
  ])('스칼라 %p 는 message 로 문자열화한다', (input, expected) => {
    expect(toTerminalErrorPayload(input)).toEqual({
      code: null,
      message: expected,
      nodeId: null,
    });
  });

  it('symbol 은 문자열화하지 않고 빈 message 로 둔다', () => {
    // JSON 컬럼에 존재할 수 없는 값이다. `String()` 을 걸면 lint 가 막는 형태가 되고
    // 수신자에게도 의미 없는 문자열이 간다.
    expect(toTerminalErrorPayload(Symbol('x'))).toEqual({
      code: null,
      message: '',
      nodeId: null,
    });
  });

  it('null/undefined 는 null 을 돌려준다 — 빈 객체가 아니다', () => {
    // `{}` 를 돌려주면 수신자가 "에러가 있는데 내용이 없다" 로 읽는다.
    expect(toTerminalErrorPayload(null)).toBeNull();
    expect(toTerminalErrorPayload(undefined)).toBeNull();
  });

  // `Execution.error` 는 `Record<string, unknown>` 이라 필드 타입이 보장되지 않는다.
  // 세 필드의 타입가드가 각각 실제로 도는지 고정한다 — 뮤테이션으로 확인해 보니
  // 아래 fixture 가 없을 때 `code` 가드를 지운 뮤턴트가 **생존했다**.
  it.each([
    ['code', { code: 123, message: 'x' }, 'code'],
    ['nodeId', { message: 'x', nodeId: 99 }, 'nodeId'],
  ])(
    '%s 가 문자열이 아니면 null 로 떨어뜨린다 (그 값을 그대로 싣지 않는다)',
    (_label, input, field) => {
      const out = toTerminalErrorPayload(input as never);
      expect(out?.[field as 'code' | 'nodeId']).toBeNull();
    },
  );

  it('message 가 문자열이 아니면 빈 문자열로 떨어뜨린다', () => {
    // wire 계약상 `message` 는 non-null string 이다. 숫자를 그대로 실으면 수신자의
    // 문자열 연산이 깨진다.
    expect(toTerminalErrorPayload({ message: 404 } as never)).toEqual({
      code: null,
      message: '',
      nodeId: null,
    });
  });

  it('입력을 변형하지 않는다', () => {
    const input = { message: 'x' };
    const out = toTerminalErrorPayload(input);
    expect(input).toEqual({ message: 'x' });
    expect(out).not.toBe(input);
  });

  it('message 가 없는 객체도 형태를 유지한다', () => {
    // DB 는 `Record<string, unknown>` 이라 message 부재가 타입으로 막히지 않는다.
    expect(toTerminalErrorPayload({ code: 'X' } as never)).toEqual({
      code: 'X',
      message: '',
      nodeId: null,
    });
  });
});

/**
 * **secret 마스킹** — 이 payload 는 WS 뿐 아니라 SSE 스트림과 EIA outbound webhook 으로
 * **외부 제3자**에게 나간다. `message` 는 임의 내부 예외 원문이고, WS 경로의
 * `sanitizePayloadForWs` 는 키 이름 기반이라 자유 텍스트 *안*의 토큰을 못 잡는다.
 *
 * 리뷰가 5라운드 연속 INFO 로 미룬 항목인데, 미룬 근거를 실측하니 갭이 실재했다.
 */
describe('toTerminalErrorPayload — secret 마스킹 (egress 초크포인트)', () => {
  it('message 안의 Bearer 토큰을 마스킹한다', () => {
    const out = toTerminalErrorPayload({
      message: 'upstream rejected: Bearer sk-live-abcdef123456',
    });
    expect(out?.message).not.toContain('sk-live-abcdef123456');
    expect(out?.message).toContain('upstream rejected');
  });

  it('레거시 문자열 입력에도 마스킹이 걸린다 (분기가 갈려도 빠지지 않는다)', () => {
    const out = toTerminalErrorPayload('auth failed: api-key=xyz789secret');
    expect(out?.message).not.toContain('xyz789secret');
  });

  it('details 의 중첩 값도 마스킹한다', () => {
    const out = toTerminalErrorPayload({
      message: 'boom',
      details: { upstream: { authorization: 'Bearer leak-me-999' } },
    });
    expect(JSON.stringify(out?.details)).not.toContain('leak-me-999');
  });

  /**
   * **판별력 있는 입력을 쓴다.** 처음엔 `code: 'EXECUTION_TIME_LIMIT_EXCEEDED'` ·
   * `nodeId: <uuid>` 로 단언했는데, 그 값들은 `SECRET_LEAK_PATTERNS` 에 애초에 안 걸려서
   * **마스킹이 실수로 걸려도 no-op** 이라 GREEN 이었다 — "안 건드린다" 를 증명하지 못하는
   * 공허한 테스트다(`09_51_00` testing W7). 마스킹이 걸리면 반드시 값이 바뀌는 입력을 준다.
   */
  it('code·nodeId 는 마스킹 대상 문자열이어도 건드리지 않는다', () => {
    const code = 'Bearer sk-live-should-not-be-masked';
    const nodeId = 'api-key=must-stay-verbatim';
    const out = toTerminalErrorPayload({ code, message: 'boom', nodeId });
    expect(out).toEqual({ code, message: 'boom', nodeId });
  });

  it('JSON 형태 message 는 secret 만 지우고 JSON 을 깨뜨리지 않는다', () => {
    const out = toTerminalErrorPayload({
      message: '{"detail":"denied","authorization":"Bearer leak-json-777"}',
    });
    expect(out?.message).not.toContain('leak-json-777');
    // 재직렬화되므로 원문과 바이트가 같지는 않지만, **JSON 으로는 여전히 파싱된다**.
    expect(() => JSON.parse(out?.message ?? '')).not.toThrow();
    expect(JSON.parse(out?.message ?? '')).toMatchObject({ detail: 'denied' });
  });

  it('평범한 메시지는 훼손하지 않는다 (오탐 대조)', () => {
    const message = 'Node "HTTP 요청" failed: connection reset by peer';
    expect(toTerminalErrorPayload({ message })?.message).toBe(message);
  });

  it('마스킹할 게 없으면 details 참조를 보존한다 (copy-on-change)', () => {
    const details = { safe: 'value' };
    const out = toTerminalErrorPayload({ message: 'boom', details });
    expect(out?.details).toBe(details);
  });

  // 상단 스위트에도 같은 단언이 있다. 중복이 아니라 **마스킹 도입 후에도** 이 경로가
  // 그대로인지를 묻는 것이다 — 한쪽만 갱신되면 그때 갈린다 (`10_19_30` maintainability W6).
  it('입력이 없으면 여전히 null 이다 (빈 객체를 만들지 않는다)', () => {
    expect(toTerminalErrorPayload(null)).toBeNull();
    expect(toTerminalErrorPayload(undefined)).toBeNull();
  });

  it('details 가 명시적 null 이면 키를 보존한다 (undefined 와 다르다)', () => {
    const out = toTerminalErrorPayload({ message: 'boom', details: null });
    expect(out && 'details' in out).toBe(true);
    expect(out?.details).toBeNull();
  });

  /**
   * 오류 표면은 자격 증명 **없는** DB 연결 문자열도 `***` 로 가린다(NERV Task `CLE-T-MEA38B`,
   * 2026-11-28 사용자 결정 Q9 B). 종전에는 이 입력이 그대로 나가는 잔여 갭 캐너리였다.
   * 스킴 없는 호스트명 · 사설 IP 는 범위 밖이라 그대로다(«내부 호스트명» 은 정의가 없어 DB
   * 스킴 연결 문자열로 좁혔다).
   */
  it('자격증명 없는 연결 문자열을 message · details 에서 가린다', () => {
    const out = toTerminalErrorPayload({
      message: 'connect failed: postgres://db.internal:5432/prod',
      details: { cause: 'redis://cache.internal:6379/0' },
    });
    expect(out?.message).toBe('connect failed: ***');
    expect(out?.details).toEqual({ cause: '***' });
    // 레거시 문자열 분기도 같은 문을 지난다.
    expect(
      toTerminalErrorPayload('mysql://mysql.internal/app refused')?.message,
    ).toBe('*** refused');
  });

  it('[음의 테스트] 스킴 없는 호스트명 · 일반 URL · « at » 문장은 그대로다', () => {
    const host = 'ECONNREFUSED 10.0.3.17:6379 (redis-primary.internal)';
    expect(toTerminalErrorPayload({ message: host })?.message).toBe(host);
    const url = 'GET https://api.example.com/v1/orders returned 503';
    expect(toTerminalErrorPayload({ message: url })?.message).toBe(url);
    const at = 'Retry scheduled at noon (KST)';
    expect(toTerminalErrorPayload({ message: at })?.message).toBe(at);
  });

  // 위 null 단언과 같은 취지 — 상단 스위트에도 있지만, **마스킹 도입 후에도**
  // 이 경로가 그대로인지를 묻는다 (`10_41_55` maintainability W2: 한쪽만 주석이 달려
  // 비대칭이라는 지적).
  it('details 가 없으면 키를 만들지 않는다 (§6.4 optional)', () => {
    const out = toTerminalErrorPayload({ message: 'boom' });
    expect(out && 'details' in out).toBe(false);
  });
});
