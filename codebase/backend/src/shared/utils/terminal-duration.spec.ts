import {
  applyResolvedDuration,
  extractReturnedDurationMs,
  PG_INT4_MAX,
  resolveTerminalDurationMs,
  TERMINAL_DURATION_MS_SQL,
  TERMINAL_FINISHED_AT_PARAM,
  toFiniteNumber,
  toPersistedDate,
} from './terminal-duration';

describe('resolveTerminalDurationMs', () => {
  const started = new Date('2026-08-15T00:00:00.000Z');
  const finished = new Date('2026-08-15T00:00:04.242Z');

  it('이미 계산된 durationMs 를 그대로 쓴다 (재계산하지 않는다)', () => {
    // 재계산하면 DB 에 영속된 값과 wire 값이 갈릴 수 있다.
    expect(
      resolveTerminalDurationMs({
        durationMs: 999,
        startedAt: started,
        finishedAt: finished,
      }),
    ).toBe(999);
  });

  it('durationMs 가 없으면 startedAt/finishedAt 으로 계산한다', () => {
    expect(
      resolveTerminalDurationMs({ startedAt: started, finishedAt: finished }),
    ).toBe(4242);
  });

  // 이 PR 이 실제로 겪은 회귀 — 조건 블록 밖으로 옮긴 계산이 `startedAt.getTime()` 에서
  // throw 해 catch 가 삼켰고, **종결 emit 자체가 사라졌다**(성공이 실패로 뒤집혔다).
  it.each([
    ['startedAt 부재', { finishedAt: finished }],
    ['finishedAt 부재', { startedAt: started }],
    ['둘 다 부재', {}],
    ['startedAt 이 null', { startedAt: null, finishedAt: finished }],
  ])('%s 이면 throw 하지 않고 null 을 돌려준다', (_label, row) => {
    expect(() => resolveTerminalDurationMs(row)).not.toThrow();
    expect(resolveTerminalDurationMs(row)).toBeNull();
  });

  it('Date 가 아닌 값도 흡수한다 — 부분 select 행이 문자열을 줄 수 있다', () => {
    expect(
      resolveTerminalDurationMs({
        startedAt: '2026-08-15T00:00:00.000Z' as unknown as Date,
        finishedAt: finished,
      }),
    ).toBeNull();
  });

  it('Invalid Date 는 null (NaN 을 wire 로 내보내지 않는다)', () => {
    expect(
      resolveTerminalDurationMs({
        startedAt: new Date('nope'),
        finishedAt: finished,
      }),
    ).toBeNull();
  });

  it('시계 역행(음수)은 null — 수신자의 산술이 깨진다', () => {
    expect(
      resolveTerminalDurationMs({ startedAt: finished, finishedAt: started }),
    ).toBeNull();
  });

  // **CRITICAL 회귀 고정** (`11_09_44`) — SQL 경로만 클램프하고 JS 를 빼 뒀었다.
  // 둘 다 같은 `duration_ms INTEGER` 컬럼에 쓰므로 상한도 같아야 한다.
  it('int4 상한을 넘으면 saturate 한다 — UPDATE 실패로 실행이 고착되지 않게', () => {
    const started = new Date(0);
    const finished = new Date(PG_INT4_MAX + 5000); // ≈24.8일 초과
    expect(
      resolveTerminalDurationMs({ startedAt: started, finishedAt: finished }),
    ).toBe(PG_INT4_MAX);
  });

  it('SQL 쌍둥이와 같은 상한 상수를 쓴다', () => {
    // 두 경로가 다른 숫자를 쓰면 한쪽만 고쳐지는 결함이 재발한다.
    expect(TERMINAL_DURATION_MS_SQL).toContain(String(PG_INT4_MAX));
  });

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('durationMs 가 %s 면 계산으로 폴백한다', (_label, bad) => {
    expect(
      resolveTerminalDurationMs({
        durationMs: bad,
        startedAt: started,
        finishedAt: finished,
      }),
    ).toBe(4242);
  });

  it('durationMs 0 은 유효한 값이다 (falsy 라고 버리지 않는다)', () => {
    // `??` 대신 `||` 를 쓰면 0 이 사라진다 — 순간 완료된 실행이 그 자리다.
    expect(
      resolveTerminalDurationMs({
        durationMs: 0,
        startedAt: started,
        finishedAt: finished,
      }),
    ).toBe(0);
  });
});

describe('toFiniteNumber', () => {
  // pg 드라이버는 bigint/numeric 을 **문자열**로 준다. RETURNING 원본 행이 그 경로다.
  it.each([
    ['숫자', 4242, 4242],
    ['문자열', '4242', 4242],
    ['0 문자열', '0', 0],
  ])('%s 를 숫자로 좁힌다', (_label, input, expected) => {
    expect(toFiniteNumber(input)).toBe(expected);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['빈 문자열', ''],
    ['공백', '   '],
    ['숫자 아닌 문자열', 'abc'],
    ['NaN', Number.NaN],
    ['객체', {}],
  ])('%s 는 null', (_label, input) => {
    expect(toFiniteNumber(input)).toBeNull();
  });
});

describe('toPersistedDate', () => {
  // `toFiniteNumber` 의 자매. 드라이버가 timestamptz 를 Date 로도, 문자열로도 준다.
  it('Date 를 그대로 통과시킨다', () => {
    const d = new Date('2026-08-15T01:02:03.000Z');
    expect(toPersistedDate(d)).toBe(d);
  });

  it('ISO 문자열을 Date 로 좁힌다', () => {
    expect(toPersistedDate('2026-08-15T01:02:03.000Z')).toEqual(
      new Date('2026-08-15T01:02:03.000Z'),
    );
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['빈 문자열', ''],
    ['공백', '   '],
    ['날짜 아닌 문자열', 'nope'],
    ['Invalid Date', new Date('nope')],
    ['숫자', 1755219723000],
    ['객체', {}],
  ])('%s 는 null', (_label, input) => {
    expect(toPersistedDate(input)).toBeNull();
  });
});

describe('TERMINAL_DURATION_MS_SQL', () => {
  it('상수가 선언한 파라미터 이름을 실제로 쓴다', () => {
    // 둘이 어긋나면 런타임에 "파라미터 미바인딩" 으로만 드러난다 — 정적으로 묶는다.
    expect(TERMINAL_DURATION_MS_SQL).toContain(
      `:${TERMINAL_FINISHED_AT_PARAM}`,
    );
  });

  it('started_at 을 참조한다', () => {
    expect(TERMINAL_DURATION_MS_SQL).toContain('started_at');
  });

  // `duration_ms` 는 INTEGER(int4, ≈24.8일). 클램프가 없으면 `::int` 캐스팅이
  // `integer out of range` 로 **UPDATE 전체를 실패**시키고, 이 SQL 을 쓰는 5경로는 하필
  // 오래 대기한 실행을 취소하는 자리다 — 실패가 catch 에 삼켜져 영구 고착된다.
  it('int4 상한으로 클램프한다 (UPDATE 실패 대신 saturate)', () => {
    expect(TERMINAL_DURATION_MS_SQL).toContain(`LEAST(${PG_INT4_MAX}`);
  });

  // JS 경로와 같은 sentinel — 같은 이상 상황에 경로마다 다른 신호를 내면 안 된다.
  it('음수(시계 역행)는 NULL 로 낸다 — 0 이 아니다', () => {
    expect(TERMINAL_DURATION_MS_SQL).toContain('THEN NULL');
    expect(TERMINAL_DURATION_MS_SQL).not.toContain('GREATEST(0');
  });
});

describe('applyResolvedDuration', () => {
  const started = new Date('2026-08-15T00:00:00.000Z');
  const finished = new Date('2026-08-15T00:00:04.242Z');

  it('계산한 값을 행에 얹는다', () => {
    const row: {
      durationMs?: number | null;
      startedAt: Date;
      finishedAt: Date;
    } = { startedAt: started, finishedAt: finished };
    applyResolvedDuration(row);
    expect(row.durationMs).toBe(4242);
  });

  it('이미 있는 값은 그대로 둔다', () => {
    const row = { durationMs: 999, startedAt: started, finishedAt: finished };
    applyResolvedDuration(row);
    expect(row.durationMs).toBe(999);
  });

  it('계산할 수 없으면(null) 지금 값을 지우지 않는다', () => {
    // 시계 역행은 null 이다. null 로 덮으면 앞서 정한 값이 사라진다.
    const row = {
      durationMs: undefined,
      startedAt: finished,
      finishedAt: started,
    };
    applyResolvedDuration(row);
    expect(row.durationMs).toBeUndefined();
  });
});

describe('extractReturnedDurationMs', () => {
  it('RETURNING 첫 행의 duration_ms 를 숫자로 꺼낸다', () => {
    expect(
      extractReturnedDurationMs({ raw: [{ id: 'e', duration_ms: 1500 }] }),
    ).toBe(1500);
  });

  it('드라이버가 문자열로 준 값도 숫자로 좁힌다', () => {
    expect(extractReturnedDurationMs({ raw: [{ duration_ms: '42' }] })).toBe(
      42,
    );
  });

  it.each([
    ['raw 없음', {}],
    ['빈 배열(0행)', { raw: [] }],
    ['컬럼 null', { raw: [{ duration_ms: null }] }],
    ['camelCase 컬럼만 있음', { raw: [{ durationMs: 7 }] }],
  ])('%s 이면 null', (_label, result) => {
    expect(extractReturnedDurationMs(result)).toBeNull();
  });
});
