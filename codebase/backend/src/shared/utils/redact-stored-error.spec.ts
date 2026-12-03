import {
  redactStoredDataForResponse,
  redactStoredErrorForResponse,
  redactStoredFieldsForResponse,
} from './redact-stored-error';

/**
 * DB `Execution.error` 컬럼 값의 **응답 egress 마스킹**을 고정한다.
 *
 * 이 함수가 존재하는 이유는 #1177 이 **종결 emit 경로만** 마스킹했기 때문이다 — 같은
 * 컬럼을 읽기 경로(내부 REST 4표면 · WS `execution.snapshot`)는 원문으로 내보내고 있었다.
 */
describe('redactStoredErrorForResponse', () => {
  it('message 안에 박힌 자격증명 URI 를 마스킹한다', () => {
    // 오류 표면이라 DB 스킴 연결 문자열은 호스트까지 통째로 가린다(CLE-T-MEA38B).
    expect(
      redactStoredErrorForResponse({
        message: 'connect failed: postgres://u:pw@db.internal/prod',
      }),
    ).toEqual({ message: 'connect failed: ***' });
    // DB 스킴이 아니면 공용 userinfo 패턴만 걸린다.
    expect(
      redactStoredErrorForResponse({
        message: 'GET https://u:pw@api.example.com failed',
      }),
    ).toEqual({ message: 'GET https://***@api.example.com failed' });
  });

  it('message 안의 Bearer 토큰을 마스킹한다', () => {
    expect(
      redactStoredErrorForResponse({
        code: 'HTTP_ERROR',
        message: 'auth failed: Bearer sk-live-abc123def456',
      }),
    ).toEqual({ code: 'HTTP_ERROR', message: 'auth failed: ***' });
  });

  it('details 안 중첩 credential 키까지 내려간다', () => {
    expect(
      redactStoredErrorForResponse({
        message: 'x',
        details: { headers: { authorization: 'Bearer zzz' }, api_key: 'k-1' },
      }),
    ).toEqual({
      message: 'x',
      details: { headers: { authorization: '***' }, api_key: '***' },
    });
  });

  it('null·undefined 는 null 로 정규화한다', () => {
    expect(redactStoredErrorForResponse(null)).toBeNull();
    expect(redactStoredErrorForResponse(undefined)).toBeNull();
  });

  it('입력 객체를 변이하지 않는다 (복사본을 돌려준다)', () => {
    const input = { message: 'Bearer sk-live-xyz' };
    const out = redactStoredErrorForResponse(input);
    expect(input.message).toBe('Bearer sk-live-xyz');
    expect(out).not.toBe(input);
  });

  /**
   * **JSDoc 이 약속한 레거시 형태를 고정한다** (`17_12_34` testing W1).
   *
   * 함수 JSDoc 은 *"jsonb 라 레거시 문자열·숫자가 들어와도 `deepRedactSecrets` 가 타입을
   * 보존하며 통과시킨다"* 고 명시한다. 그런데 TS 시그니처는 객체만 받는 것처럼 선언돼
   * 있고 반환은 무조건 캐스트라, **그 약속을 검증하는 것이 아무것도 없었다** — 이
   * 저장소의 *"문서한 보장이 구현보다 넓다"* 형태다. 런타임 형태를 캐스트로 주입해 고정한다.
   */
  it('[레거시] 문자열 error 도 마스킹하며 문자열로 통과시킨다', () => {
    const out = redactStoredErrorForResponse(
      'auth failed: Bearer sk-live-abc123def456' as unknown as Record<
        string,
        unknown
      >,
    );
    expect(out).toBe('auth failed: ***');
  });

  it('[레거시] 숫자 error 는 타입을 보존해 그대로 통과시킨다', () => {
    const out = redactStoredErrorForResponse(
      42 as unknown as Record<string, unknown>,
    );
    expect(out).toBe(42);
  });

  /**
   * **보장의 경계를 테스트로 고정한다.** 오류 컬럼은 오류 표면이라 공용 값 패턴 위에 자격 증명
   * 없는 DB 연결 문자열을 더 가린다(NERV Task `CLE-T-MEA38B`, 2026-11-28 사용자 결정 Q9 B).
   * 종전에는 이 입력이 통과하는 잔여 갭 캐너리였다. 같은 입력이 `inputData` · `outputData` 에서는
   * 통과한다(아래 `redactStoredDataForResponse` 캐너리). 공용 기준을 넓히지 않았다는 뜻이다.
   */
  it('자격증명 없는 연결 문자열을 가린다 — 오류 표면', () => {
    expect(
      redactStoredErrorForResponse({
        message: 'postgres://db.internal:5432/prod',
      }),
    ).toEqual({ message: '***' });
  });

  it('[음의 테스트] 일반 URL · « at » 문장 · 스킴 없는 호스트명은 그대로다', () => {
    const plain = {
      message: 'GET https://api.example.com/v1 returned 503 at 12:00',
      host: 'ECONNREFUSED redis-primary.internal:6379',
    };
    expect(redactStoredErrorForResponse(plain)).toEqual(plain);
  });

  it('[캐너리] 평범한 에러 메시지는 손상하지 않는다 — 진단 정밀도의 비용 상한', () => {
    expect(
      redactStoredErrorForResponse({
        code: 'NODE_FAILED',
        message: 'Node "Send Email" failed',
      }),
    ).toEqual({ code: 'NODE_FAILED', message: 'Node "Send Email" failed' });
  });
});

/**
 * 자매 함수 — `inputData`/`outputData` 컬럼용. 위 `error` 스위트와 **같은 항목을 각각**
 * 겨눈다(`23_08_19` testing W4).
 *
 * 두 함수 본문이 현재 동일하다고 한쪽만 검증하면, 한쪽의 가드 조건이 바뀔 때 다른 쪽이
 * 조용히 갈린다 — 이 파일이 막으려는 결함 클래스 그 자체다.
 */
describe('redactStoredDataForResponse', () => {
  it('자유 텍스트 안의 자격증명을 마스킹한다', () => {
    expect(
      redactStoredDataForResponse({
        note: 'connect failed: postgres://u:pw@db.internal/prod',
      }),
    ).toEqual({ note: 'connect failed: postgres://***@db.internal/prod' });
  });

  it('중첩 credential 키까지 내려간다', () => {
    expect(
      redactStoredDataForResponse({
        body: { headers: { authorization: 'Bearer zzz' }, api_key: 'k-1' },
      }),
    ).toEqual({ body: { headers: { authorization: '***' }, api_key: '***' } });
  });

  it('null·undefined 는 null 로 정규화한다', () => {
    expect(redactStoredDataForResponse(null)).toBeNull();
    expect(redactStoredDataForResponse(undefined)).toBeNull();
  });

  it('입력 객체를 변이하지 않는다 (마스킹이 실제로 일어나는 입력)', () => {
    const input = { note: 'Bearer sk-live-xyz' };
    const out = redactStoredDataForResponse(input);
    expect(input.note).toBe('Bearer sk-live-xyz');
    expect(out).not.toBe(input);
  });

  it('바뀐 것이 없으면 같은 참조를 돌려준다 (copy-on-change)', () => {
    const input = { orderId: 'A-1', qty: 3 };
    expect(redactStoredDataForResponse(input)).toBe(input);
  });

  /**
   * **12-webhook §5.3 계약** — ingestion 이 남긴 마커를 이 층이 덮으면 같은 헤더가
   * `$trigger.headers` 와 실행 상세 API 에서 다르게 보인다.
   */
  it('[캐너리] webhook ingestion 의 `[REDACTED]` 마커를 보존한다', () => {
    const stored = {
      headers: {
        authorization: '[REDACTED]',
        'content-type': 'application/json',
      },
    };
    expect(redactStoredDataForResponse(stored)).toEqual(stored);
  });

  it('[캐너리] 자격증명 없는 연결 문자열은 통과한다 — `error` 와 달리 공용 기준이다', () => {
    expect(
      redactStoredDataForResponse({ dsn: 'postgres://db.internal:5432/prod' }),
    ).toEqual({ dsn: 'postgres://db.internal:5432/prod' });
  });

  it('[캐너리] 평범한 데이터는 손상하지 않는다', () => {
    expect(
      redactStoredDataForResponse({ orderId: 'A-1', items: ['x', 'y'] }),
    ).toEqual({ orderId: 'A-1', items: ['x', 'y'] });
  });
});

/**
 * 통합 헬퍼 — 세 컬럼을 한 번에 거는 자리. **여기 없으면 회귀가 서비스 레이어의 흩어진
 * 테스트를 거쳐야만 드러난다** (`14_23_44` testing/maintainability W1). 이 통합이 없애려던
 * fragmentation 을 테스트 층에 남겨 두지 않는다.
 *
 * 케이스는 plan 의 뮤테이션 실측을 그대로 옮긴 것이다 — M1(컬럼 하나의 마스킹 누락) ·
 * M2(identity 보존 파기)가 여기서 각각 RED 가 된다.
 */
describe('redactStoredFieldsForResponse', () => {
  const CRED = 'connect failed: postgres://u:pw@db.internal/prod';
  const MASKED = 'connect failed: postgres://***@db.internal/prod';

  // 세 컬럼을 **각각** 단언한다 — 한 컬럼만 보면 나머지 둘의 마스킹이 빠져도 통과한다.
  // `error` 는 오류 표면이라 DB 스킴 연결 문자열을 통째로 가린다(CLE-T-MEA38B).
  const ERROR_MASKED = 'connect failed: ***';

  it.each([
    ['inputData' as const, MASKED],
    ['outputData' as const, MASKED],
    ['error' as const, ERROR_MASKED],
  ])('%s 컬럼의 자격증명을 마스킹한다', (column, want) => {
    const out = redactStoredFieldsForResponse({ [column]: { note: CRED } });
    expect(out[column]).toEqual({ note: want });
  });

  it('자격증명 없는 연결 문자열은 `error` 컬럼에서만 가린다', () => {
    const DSN = 'postgres://db.internal:5432/prod';
    expect(
      redactStoredFieldsForResponse({
        inputData: { dsn: DSN },
        outputData: { dsn: DSN },
        error: { message: DSN },
      }),
    ).toEqual({
      inputData: { dsn: DSN },
      outputData: { dsn: DSN },
      error: { message: '***' },
    });
  });

  it('세 컬럼을 **동시에** 건다 — 한 컬럼이 있다고 다른 컬럼을 건너뛰지 않는다', () => {
    expect(
      redactStoredFieldsForResponse({
        inputData: { a: CRED },
        outputData: { b: CRED },
        error: { message: CRED },
      }),
    ).toEqual({
      inputData: { a: MASKED },
      outputData: { b: MASKED },
      error: { message: ERROR_MASKED },
    });
  });

  it('부재 컬럼을 `null` 로 **정규화**한다 (DTO 조립부의 계약)', () => {
    expect(redactStoredFieldsForResponse({})).toEqual({
      inputData: null,
      outputData: null,
      error: null,
    });
    // `undefined` 를 명시로 넘겨도 같다 — TypeORM 이 두 형태를 다 준다.
    expect(
      redactStoredFieldsForResponse({
        inputData: undefined,
        outputData: null,
        error: undefined,
      }),
    ).toEqual({ inputData: null, outputData: null, error: null });
  });

  it('마스킹할 것이 없으면 값을 손상시키지 않는다', () => {
    const plain = { step: 3, label: '정상 종료' };
    expect(
      redactStoredFieldsForResponse({ outputData: plain }).outputData,
    ).toEqual(plain);
  });
});

// CLE-T-JDYHCF 결정 1 — `Execution.outputData` 는 마지막 노드의 핸들러 output 그대로라
// 배열 · 원시값일 수 있다. 마스킹이 비객체를 예외 없이 통과시켜야 한다.
describe('redactStoredDataForResponse — 비객체 결과 값', () => {
  const CRED = 'connect failed: postgres://u:pw@db.internal/prod';
  const MASKED = 'connect failed: postgres://***@db.internal/prod';

  it('배열은 요소 안 자격증명을 마스킹하고 배열로 남는다', () => {
    expect(redactStoredDataForResponse<unknown>([CRED, 1])).toEqual([
      MASKED,
      1,
    ]);
  });

  it('문자열 · 숫자 · 불리언은 예외 없이 통과한다', () => {
    expect(redactStoredDataForResponse<unknown>(CRED)).toBe(MASKED);
    expect(redactStoredDataForResponse<unknown>(0)).toBe(0);
    expect(redactStoredDataForResponse<unknown>(false)).toBe(false);
  });

  it('redactStoredFieldsForResponse 도 outputData 의 배열을 그대로 싣는다', () => {
    const out = redactStoredFieldsForResponse<unknown>({ outputData: [CRED] });
    expect(out.outputData).toEqual([MASKED]);
  });
});
