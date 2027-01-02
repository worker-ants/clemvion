import { Logger } from '@nestjs/common';
import {
  classifyExecutionFailure,
  type ExecutionFailureClass,
} from './execution-failure-classifier';
import type { EiaFailedEvent } from '../types';

function makeEvent(code: string, details?: unknown): EiaFailedEvent {
  return {
    type: 'execution.failed',
    status: 'failed',
    executionId: 'exec-1',
    triggerId: 'trig-1',
    workflowId: 'wf-1',
    seq: 1,
    timestamp: '2026-05-25T00:00:00.000Z',
    error: {
      code,
      message: 'should-not-leak',
      nodeId: 'node-1',
      details,
    },
  };
}

describe('classifyExecutionFailure (Convention §3.1)', () => {
  describe('HTTP carrier categories', () => {
    it('HTTP_4XX with valid 4xx statusCode → executionFailedThirdParty4xx + statusCode', () => {
      const result = classifyExecutionFailure(
        makeEvent('HTTP_4XX', { statusCode: 404, url: 'https://internal' }),
      );
      expect(result.key).toBe('executionFailedThirdParty4xx');
      expect(result.placeholders).toEqual({ statusCode: 404 });
    });

    // CLE-T-43KCNP: HTTP Request 노드는 따라가지 않은 3xx 도 HTTP_4XX 로 낸다. 서버가 요청을 거부한 것이
    // 아니므로 «거부» 안내(4xx 키) 대신 일반 외부 서비스 실패로 안내하고 상태 번호는 싣지 않는다.
    it.each([300, 302, 304, 399])(
      'HTTP_4XX with 3xx statusCode %i → executionFailedThirdParty (no placeholders)',
      (statusCode) => {
        const result = classifyExecutionFailure(
          makeEvent('HTTP_4XX', { statusCode, url: 'https://internal' }),
        );
        expect(result.key).toBe('executionFailedThirdParty');
        expect(result.placeholders).toEqual({});
      },
    );

    it.each([299, 400])(
      'HTTP_4XX with statusCode %i (3xx 경계 밖) → executionFailedThirdParty4xx',
      (statusCode) => {
        const result = classifyExecutionFailure(
          makeEvent('HTTP_4XX', { statusCode }),
        );
        expect(result.key).toBe('executionFailedThirdParty4xx');
        expect(result.placeholders).toEqual({ statusCode });
      },
    );

    it('HTTP_5XX with valid 5xx statusCode → executionFailedThirdParty5xx + statusCode', () => {
      const result = classifyExecutionFailure(
        makeEvent('HTTP_5XX', { statusCode: 502 }),
      );
      expect(result.key).toBe('executionFailedThirdParty5xx');
      expect(result.placeholders).toEqual({ statusCode: 502 });
    });

    it('HTTP_4XX without statusCode → key only, placeholders omit', () => {
      const result = classifyExecutionFailure(makeEvent('HTTP_4XX'));
      expect(result.key).toBe('executionFailedThirdParty4xx');
      expect(result.placeholders.statusCode).toBeUndefined();
    });

    it('HTTP_4XX with non-number statusCode → omit (type-guard)', () => {
      const result = classifyExecutionFailure(
        makeEvent('HTTP_4XX', { statusCode: '404' }),
      );
      expect(result.placeholders.statusCode).toBeUndefined();
    });

    it('HTTP_TRANSPORT_FAILED → executionFailedThirdParty', () => {
      const result = classifyExecutionFailure(
        makeEvent('HTTP_TRANSPORT_FAILED'),
      );
      expect(result.key).toBe('executionFailedThirdParty');
    });
  });

  describe('LLM categories', () => {
    it('LLM_RATE_LIMIT → executionFailedRateLimit', () => {
      const result = classifyExecutionFailure(makeEvent('LLM_RATE_LIMIT'));
      expect(result.key).toBe('executionFailedRateLimit');
    });

    it.each([
      'LLM_CALL_FAILED',
      'LLM_RESPONSE_INVALID',
      'MAX_COLLECTION_RETRIES_EXCEEDED',
    ])('%s → executionFailedThirdParty', (code) => {
      const result = classifyExecutionFailure(makeEvent(code));
      expect(result.key).toBe('executionFailedThirdParty');
    });
  });

  describe('Generic third-party / internal categories', () => {
    it('EMAIL_SEND_FAILED → executionFailedThirdParty', () => {
      const result = classifyExecutionFailure(makeEvent('EMAIL_SEND_FAILED'));
      expect(result.key).toBe('executionFailedThirdParty');
    });

    it.each(['EXECUTION_TIME_LIMIT_EXCEEDED', 'CODE_TIMEOUT'])(
      '%s → executionFailedTimeout',
      (code) => {
        const result = classifyExecutionFailure(makeEvent(code));
        expect(result.key).toBe('executionFailedTimeout');
      },
    );

    it.each([
      'CODE_EXECUTION_FAILED',
      'CODE_MEMORY_LIMIT',
      'HTTP_BLOCKED',
      'SUB_WORKFLOW_FAILED',
      'WORKFLOW_FORBIDDEN_WORKSPACE',
      'DB_QUERY_FAILED',
      'DB_CONNECTION_ERROR',
      'DB_CONSTRAINT_VIOLATION',
      'DB_PERMISSION_DENIED',
      'DB_HOST_BLOCKED',
      'ERROR_PORT_FALLBACK',
    ])('%s → executionFailedInternal', (code) => {
      const result = classifyExecutionFailure(makeEvent(code));
      expect(result.key).toBe('executionFailedInternal');
    });

    // W1 — CODE_MEMORY_LIMIT / HTTP_BLOCKED / DB_HOST_BLOCKED are now registered
    // in INTERNAL_CODES, so they classify as internal *without* tripping the
    // unknown-fallback warn log (CCH-ERR-04 noise removal). UX is unchanged
    // (all already fell through to executionFailedInternal); the only
    // difference is the absence of the diagnostic warn. (DB_HOST_BLOCKED 는
    // spec §3.1 `DB_*` 매핑과 일치 — 그룹2b.)
    // WORKFLOW_FORBIDDEN_WORKSPACE (W-6 워크스페이스 격리 차단) 도 동일 — 신규
    // surface 코드를 INTERNAL_CODES 에 명시 등재해 unknown-fallback warn 제거.
    it.each([
      'CODE_MEMORY_LIMIT',
      'HTTP_BLOCKED',
      'DB_HOST_BLOCKED',
      'WORKFLOW_FORBIDDEN_WORKSPACE',
    ])('%s → executionFailedInternal with no CCH-ERR-04 warn log', (code) => {
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const result = classifyExecutionFailure(makeEvent(code));
      expect(result.key).toBe('executionFailedInternal');
      expect(warnSpy).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });
  });

  describe('Unknown fallback (CCH-ERR-04)', () => {
    it('unknown code → executionFailedInternal + warn log (NestJS Logger)', () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const result = classifyExecutionFailure(makeEvent('SOMETHING_NEW'));
      expect(result.key).toBe('executionFailedInternal');
      // structured warn log (CCH-ERR-04) — NestJS Logger.warn
      expect(warnSpy).toHaveBeenCalled();
      const call = warnSpy.mock.calls[0]?.[0];
      // 구조: { kind, code, triggerId, hasDetails } 등 — 직렬화 형태는 자유.
      const repr = typeof call === 'string' ? call : JSON.stringify(call);
      expect(repr).toContain('chat_channel_unknown_failure_code');
      expect(repr).toContain('SOMETHING_NEW');
      // triggerId 포함 확인 (W#6 / CCH-ERR-04)
      expect(repr).toContain('trig-1');
      warnSpy.mockRestore();
    });

    // 어디서도 발행하지 않는 이름은 분류 표에서 뺐다(NERV Task `CLE-T-P0W82J`). 그런 이름이 들어오면
    // 새 코드와 같이 internal 로 안내하고 warn 로그를 남긴다.
    // 이름을 따옴표 하나씩으로 적지 않는다. 유저 가이드 식별자 가드(frontend
    // `guide-identifier-existence.test.ts` 발행 축)는 backend 소스의 «토큰만 담은 따옴표 리터럴»
    // (백틱 포함)을 «접두 전용» 을 부정하는 데 쓴다. 여기서 Loop 반복 한도 이름을 그렇게 적으면
    // 메시지 접두로만 나가는 그 이름의 검사가 꺼진다.
    it.each(
      (
        'HTTP_TIMEOUT LLM_TIMEOUT RECURSION_DEPTH_EXCEEDED MAX_ITERATIONS_EXCEEDED ' +
        'CYCLE_DETECTED INVALID_EXPRESSION VARIABLE_NOT_FOUND TYPE_MISMATCH ' +
        'EXECUTION_TIMEOUT'
      ).split(' '),
    )('표에서 뺀 이름 %s → executionFailedInternal + warn log', (code) => {
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const result = classifyExecutionFailure(makeEvent(code));
      expect(result.key).toBe('executionFailedInternal');
      expect(warnSpy).toHaveBeenCalledTimes(1);
      warnSpy.mockRestore();
    });

    it('empty code → executionFailedInternal', () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const result = classifyExecutionFailure(makeEvent(''));
      expect(result.key).toBe('executionFailedInternal');
      warnSpy.mockRestore();
    });
  });

  describe('Input whitelist (CCH-ERR-02)', () => {
    it('does not leak error.message into placeholders', () => {
      const result = classifyExecutionFailure(makeEvent('HTTP_5XX'));
      const repr = JSON.stringify(result);
      expect(repr).not.toContain('should-not-leak');
    });

    it('does not leak nodeId / executionId into placeholders', () => {
      const result = classifyExecutionFailure(makeEvent('HTTP_5XX'));
      const repr = JSON.stringify(result);
      expect(repr).not.toContain('node-1');
      expect(repr).not.toContain('exec-1');
      expect(repr).not.toContain('wf-1');
    });

    it('only statusCode placeholder is allowed (other details fields ignored)', () => {
      const result = classifyExecutionFailure(
        makeEvent('HTTP_4XX', {
          statusCode: 401,
          url: 'https://api.internal.example.com/secret',
          query: 'apiKey=AKIA12345',
          stack: 'Error at line 42',
        }),
      );
      expect(result.placeholders).toEqual({ statusCode: 401 });
      const repr = JSON.stringify(result);
      expect(repr).not.toContain('api.internal');
      expect(repr).not.toContain('AKIA');
      expect(repr).not.toContain('line 42');
    });
  });

  describe('Return type narrowness', () => {
    it('key is one of the 6 i18n keys', () => {
      const keys: Array<ExecutionFailureClass['key']> = [
        'executionFailedThirdParty4xx',
        'executionFailedThirdParty5xx',
        'executionFailedThirdParty',
        'executionFailedTimeout',
        'executionFailedRateLimit',
        'executionFailedInternal',
      ];
      const result = classifyExecutionFailure(makeEvent('LLM_RATE_LIMIT'));
      expect(keys).toContain(result.key);
    });
  });

  // W#4 — extractStatusCode 경계값 케이스 (statusCode: 0, 1.5, -200)
  describe('extractStatusCode boundary values (W#4)', () => {
    it('statusCode: 0 → Number.isInteger(0) === true → 0 이 노출됨 (설계 의도 확인)', () => {
      // statusCode 0 은 정수이므로 통과 — 사용자에게 "0" 이 노출될 수 있음을 명시.
      // 이는 HTTP status code 로서 의미 없는 값이지만 현재 type-guard 로는 통과.
      const result = classifyExecutionFailure(
        makeEvent('HTTP_4XX', { statusCode: 0 }),
      );
      expect(result.key).toBe('executionFailedThirdParty4xx');
      // 0 은 정수이므로 statusCode 에 포함됨 (현재 구현 동작 문서화)
      expect(result.placeholders.statusCode).toBe(0);
    });

    it('statusCode: 1.5 (float) → Number.isInteger 실패 → omit', () => {
      const result = classifyExecutionFailure(
        makeEvent('HTTP_4XX', { statusCode: 1.5 }),
      );
      expect(result.key).toBe('executionFailedThirdParty4xx');
      expect(result.placeholders.statusCode).toBeUndefined();
    });

    it('statusCode: -200 (음수 정수) → Number.isInteger 통과 → -200 포함', () => {
      // 음수 HTTP status code 는 의미 없지만 type-guard 는 정수만 검사.
      // 현재 구현 동작을 문서화 (음수 필터링은 DTO 레이어 책임).
      const result = classifyExecutionFailure(
        makeEvent('HTTP_5XX', { statusCode: -200 }),
      );
      expect(result.key).toBe('executionFailedThirdParty5xx');
      expect(result.placeholders.statusCode).toBe(-200);
    });
  });

  // W#5 — event.error undefined 방어 경로
  describe('event.error undefined guard (W#5)', () => {
    it('event.error 가 undefined 인 강제 캐스팅 시 → executionFailedInternal fallback', () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      // EiaFailedEvent 타입상 error 는 필수지만 runtime 에서 undefined 가 올 수 있는
      // 방어 경로를 검증 (강제 캐스팅 사용).
      const event = {
        type: 'execution.failed' as const,
        executionId: 'exec-1',
        triggerId: 'trig-1',
        workflowId: 'wf-1',
        seq: 1,
        timestamp: '2026-05-25T00:00:00.000Z',
        error: undefined,
      } as unknown as import('../types').EiaFailedEvent;
      const result = classifyExecutionFailure(event);
      expect(result.key).toBe('executionFailedInternal');
      warnSpy.mockRestore();
    });
  });
});
