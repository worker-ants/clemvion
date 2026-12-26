import {
  classifyChildExecution,
  classifyOpFailure,
  ledgerStateForFailure,
  type ClassifiableFailure,
} from './classify';
import { sopToolFailure } from './sop-tool-codes';

function failure(overrides: Partial<ClassifiableFailure>): ClassifiableFailure {
  return {
    kind: 'failed',
    code: 'HTTP_4XX',
    message: 'm',
    requestSent: true,
    ...overrides,
  };
}

const read = { write: false, acquireFailed: false };
const ownerRead = { ...read, ownerPath: true };
const write = { write: true, acquireFailed: false };

describe('classifyOpFailure', () => {
  it.each([
    [404, read, 'SOP_TOOL_NOT_FOUND'],
    [404, write, 'SOP_TOOL_NOT_FOUND'],
    [401, read, 'SOP_TOOL_AUTH_FAILED'],
    [403, write, 'SOP_TOOL_AUTH_FAILED'],
    [400, read, 'SOP_TOOL_REJECTED'],
    [409, write, 'SOP_TOOL_REJECTED'],
    [302, read, 'SOP_TOOL_REJECTED'],
    [302, write, 'SOP_TOOL_UNKNOWN_OUTCOME'],
    [500, read, 'SOP_TOOL_UNAVAILABLE'],
    [503, write, 'SOP_TOOL_UNKNOWN_OUTCOME'],
    [429, write, 'SOP_TOOL_UNAVAILABLE'],
  ] as const)('maps status %d (%o) to %s', (status, ctx, code) => {
    expect(
      classifyOpFailure(
        failure({ status, code: status >= 500 ? 'HTTP_5XX' : 'HTTP_4XX' }),
        ctx,
      ).code,
    ).toBe(code);
  });

  it.each([
    ['auth', 'SOP_TOOL_AUTH_FAILED'],
    ['temporary', 'SOP_TOOL_UNAVAILABLE'],
    ['permanent', 'SOP_TOOL_REJECTED'],
  ] as const)(
    'maps an SMTP refusal (%s) to %s and keeps the call retryable',
    (refused, code) => {
      // 거절을 받은 쪽은 메시지를 받지 않았다. 보냈더라도 결과를 모르는 것으로 두지 않는다.
      const result = classifyOpFailure(
        failure({ code: 'EMAIL_SEND_FAILED', refused }),
        write,
      );
      expect(result).toEqual(
        sopToolFailure(code, { sourceCode: 'EMAIL_SEND_FAILED' }),
      );
      expect(ledgerStateForFailure(result, false)).toBe('not_executed');
    },
  );

  it('maps a blocked SMTP host to auth', () => {
    expect(
      classifyOpFailure(
        failure({ code: 'EMAIL_HOST_BLOCKED', requestSent: false }),
        write,
      ).code,
    ).toBe('SOP_TOOL_AUTH_FAILED');
  });

  it('keeps an email that broke off after sending as unknown', () => {
    const sent = failure({ code: 'EMAIL_SEND_FAILED' });
    expect(classifyOpFailure(sent, write).code).toBe(
      'SOP_TOOL_UNKNOWN_OUTCOME',
    );
    expect(classifyOpFailure({ ...sent, requestSent: false }, write).code).toBe(
      'SOP_TOOL_UNAVAILABLE',
    );
  });

  it('gives not_found no sourceCode', () => {
    expect(classifyOpFailure(failure({ status: 404 }), read)).toEqual(
      sopToolFailure('SOP_TOOL_NOT_FOUND'),
    );
  });

  it('carries Retry-After of a 429 as retryAfterMs', () => {
    expect(
      classifyOpFailure(
        failure({ status: 429, headers: { 'retry-after': '2' } }),
        read,
      ),
    ).toEqual(
      sopToolFailure('SOP_TOOL_UNAVAILABLE', {
        sourceCode: 'HTTP_4XX',
        retryAfterMs: 2000,
      }),
    );
  });

  // REQ-SOPTOOL-046 — 재전송을 끈 Cafe24 쓰기의 429. 실행 층이 `Retry-After` 를 밀리초로 바꿔 싣는다.
  it('carries the exec-layer retryAfterMs of a Cafe24 429 and keeps it unavailable', () => {
    const rateLimited = failure({
      code: 'CAFE24_RATE_LIMITED',
      status: 429,
      retryAfterMs: 3000,
    });
    const classified = classifyOpFailure(rateLimited, write);
    expect(classified).toEqual(
      sopToolFailure('SOP_TOOL_UNAVAILABLE', {
        sourceCode: 'CAFE24_RATE_LIMITED',
        retryAfterMs: 3000,
      }),
    );
    expect(ledgerStateForFailure(classified, false)).toBe('not_executed');
  });

  it('prefers the exec-layer retryAfterMs over the response header', () => {
    expect(
      classifyOpFailure(
        failure({
          code: 'CAFE24_RATE_LIMITED',
          status: 429,
          retryAfterMs: 5000,
          headers: { 'retry-after': '3' },
        }),
        write,
      ),
    ).toHaveProperty('retryAfterMs', 5000);
  });

  it('keeps an exec-layer retryAfterMs of 0 instead of falling back to the header', () => {
    expect(
      classifyOpFailure(
        failure({
          code: 'CAFE24_RATE_LIMITED',
          status: 429,
          retryAfterMs: 0,
          headers: { 'retry-after': '9' },
        }),
        write,
      ),
    ).toHaveProperty('retryAfterMs', 0);
  });

  it('omits retryAfterMs when a Cafe24 429 carries none', () => {
    expect(
      classifyOpFailure(
        failure({ code: 'CAFE24_RATE_LIMITED', status: 429 }),
        write,
      ),
    ).not.toHaveProperty('retryAfterMs');
  });

  it('splits deadlines by whether a write was sent', () => {
    const timedOut = failure({ code: 'HTTP_TRANSPORT_FAILED', timedOut: true });
    expect(classifyOpFailure(timedOut, read).code).toBe('SOP_TOOL_TIMEOUT');
    expect(classifyOpFailure(timedOut, write).code).toBe(
      'SOP_TOOL_UNKNOWN_OUTCOME',
    );
    expect(
      classifyOpFailure({ ...timedOut, requestSent: false }, write).code,
    ).toBe('SOP_TOOL_TIMEOUT');
  });

  it('turns any acquire failure into auth with its source code', () => {
    expect(
      classifyOpFailure(
        failure({ code: 'RESOURCE_NOT_FOUND', requestSent: false }),
        { write: true, acquireFailed: true },
      ),
    ).toEqual(
      sopToolFailure('SOP_TOOL_AUTH_FAILED', {
        sourceCode: 'RESOURCE_NOT_FOUND',
      }),
    );
  });

  it('keeps the scope shortage the executor found in acquire, without sourceCode', () => {
    for (const ctx of [
      { write: false, acquireFailed: true },
      { write: true, acquireFailed: true },
    ]) {
      expect(
        classifyOpFailure(
          failure({ code: 'SOP_TOOL_SCOPE_MISSING', requestSent: false }),
          ctx,
        ),
      ).toEqual(sopToolFailure('SOP_TOOL_SCOPE_MISSING'));
    }
  });

  it('answers TIMEOUT before SCOPE_MISSING when both are set', () => {
    expect(
      classifyOpFailure(
        failure({ code: 'SOP_TOOL_SCOPE_MISSING', timedOut: true }),
        { write: false, acquireFailed: true },
      ).code,
    ).toBe('SOP_TOOL_TIMEOUT');
  });

  it('does not read the scope code as SCOPE_MISSING when acquire did not fail', () => {
    expect(
      classifyOpFailure(
        failure({ code: 'SOP_TOOL_SCOPE_MISSING', requestSent: false }),
        read,
      ).code,
    ).toBe('SOP_TOOL_UNAVAILABLE');
  });

  it('treats a sent write that ended without status as unknown outcome', () => {
    expect(
      classifyOpFailure(failure({ code: 'HTTP_TRANSPORT_FAILED' }), write).code,
    ).toBe('SOP_TOOL_UNKNOWN_OUTCOME');
    expect(
      classifyOpFailure(failure({ code: 'HTTP_BLOCKED' }), write).code,
    ).toBe('SOP_TOOL_UNKNOWN_OUTCOME');
  });

  it.each([
    ['HTTP_TRANSPORT_FAILED', 'SOP_TOOL_UNAVAILABLE'],
    ['INTEGRATION_CALL_FAILED', 'SOP_TOOL_UNAVAILABLE'],
    ['HTTP_BLOCKED', 'SOP_TOOL_AUTH_FAILED'],
    ['HTTP_ORIGIN_MISMATCH', 'SOP_TOOL_AUTH_FAILED'],
    ['INTEGRATION_NOT_CONNECTED', 'SOP_TOOL_AUTH_FAILED'],
    ['CAFE24_INVALID_MALL_ID', 'SOP_TOOL_AUTH_FAILED'],
    ['CAFE24_MISSING_FIELDS', 'SOP_TOOL_INVALID_INPUT'],
    ['MAKESHOP_INVALID_PAGINATION', 'SOP_TOOL_INVALID_INPUT'],
    ['CAFE24_UNKNOWN_OPERATION', 'SOP_TOOL_BINDING_INVALID'],
  ])('maps %s without status on a read to %s', (code, expected) => {
    expect(classifyOpFailure(failure({ code }), read)).toEqual(
      sopToolFailure(expected as Parameters<typeof sopToolFailure>[0], {
        sourceCode: code,
      }),
    );
  });

  it('treats an unsent write like a read', () => {
    expect(
      classifyOpFailure(
        failure({ code: 'HTTP_BLOCKED', requestSent: false }),
        write,
      ).code,
    ).toBe('SOP_TOOL_AUTH_FAILED');
  });
});

describe('classifyOpFailure — MCP', () => {
  const unsent = (code: string) => failure({ code, requestSent: false });

  it.each([
    ['INVALID_TOOL_ARGUMENTS', 'SOP_TOOL_INVALID_INPUT'],
    ['MCP_UNKNOWN_TOOL', 'SOP_TOOL_BINDING_INVALID'],
    ['MCP_TOOL_CHANGED', 'SOP_TOOL_BINDING_INVALID'],
    ['MCP_HTTPS_REQUIRED', 'SOP_TOOL_AUTH_FAILED'],
    ['MCP_HOST_BLOCKED', 'SOP_TOOL_AUTH_FAILED'],
    ['MCP_AUTH_FAILED', 'SOP_TOOL_AUTH_FAILED'],
    ['MCP_CONNECT_FAILED', 'SOP_TOOL_UNAVAILABLE'],
    ['MCP_LIST_FAILED', 'SOP_TOOL_UNAVAILABLE'],
    ['MCP_READ_LIMIT_EXCEEDED', 'SOP_TOOL_UNAVAILABLE'],
    ['MCP_TIMEOUT', 'SOP_TOOL_UNAVAILABLE'],
  ] as const)(
    'maps %s before the tool call to %s for reads and writes alike',
    (sourceCode, code) => {
      const expected = sopToolFailure(code, { sourceCode });
      for (const ctx of [read, ownerRead, write]) {
        const result = classifyOpFailure(unsent(sourceCode), ctx);
        expect(result).toEqual(expected);
        expect(ledgerStateForFailure(result, false)).toBe('not_executed');
      }
    },
  );

  it.each([
    ['temporary', 'SOP_TOOL_UNAVAILABLE'],
    ['permanent', 'SOP_TOOL_REJECTED'],
  ] as const)(
    'maps a tool call the server did not run (%s) to %s',
    (refused, code) => {
      for (const ctx of [read, ownerRead, write]) {
        expect(
          classifyOpFailure(failure({ code: 'MCP_CALL_FAILED', refused }), ctx),
        ).toEqual(sopToolFailure(code, { sourceCode: 'MCP_CALL_FAILED' }));
      }
    },
  );

  it.each(['MCP_CALL_FAILED', 'MCP_TIMEOUT'])(
    'maps %s after the tool call by whether it was a write',
    (code) => {
      expect(classifyOpFailure(failure({ code }), read).code).toBe(
        'SOP_TOOL_UNAVAILABLE',
      );
      expect(classifyOpFailure(failure({ code }), write).code).toBe(
        'SOP_TOOL_UNKNOWN_OUTCOME',
      );
    },
  );

  it('reads a tool result cut off at the read limit like an oversized one', () => {
    const cut = failure({ code: 'MCP_READ_LIMIT_EXCEEDED' });
    // 다 읽은 뒤에 큰 것을 안 응답과 같은 결과다. 근거 코드도 싣지 않는다.
    expect(classifyOpFailure(cut, read)).toEqual(
      sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH'),
    );
    expect(classifyOpFailure(cut, ownerRead)).toEqual(
      sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH'),
    );
    const written = classifyOpFailure(cut, write);
    expect(written.code).toBe('SOP_TOOL_UNKNOWN_OUTCOME');
    expect(ledgerStateForFailure(written, false)).toBe('unknown');
  });

  it('lets the status of an oversized error response decide', () => {
    const cut = (status: number) =>
      classifyOpFailure(
        failure({ code: 'MCP_READ_LIMIT_EXCEEDED', status }),
        read,
      ).code;
    expect(cut(401)).toBe('SOP_TOOL_AUTH_FAILED');
    expect(cut(500)).toBe('SOP_TOOL_UNAVAILABLE');
  });

  it('reads isError as a refusal, a missing target or an unknown outcome', () => {
    const reported = failure({ code: 'MCP_TOOL_ERROR' });
    const sourceCode = 'MCP_TOOL_ERROR';
    expect(classifyOpFailure(reported, read)).toEqual(
      sopToolFailure('SOP_TOOL_REJECTED', { sourceCode }),
    );
    // 없는 대상과 남의 대상을 고객이 가려내지 못하게 근거 코드도 싣지 않는다.
    expect(classifyOpFailure(reported, ownerRead)).toEqual(
      sopToolFailure('SOP_TOOL_NOT_FOUND'),
    );
    expect(classifyOpFailure(reported, write)).toEqual(
      sopToolFailure('SOP_TOOL_UNKNOWN_OUTCOME', { sourceCode }),
    );
  });

  it('keeps the other failures of an owner lookup as they are', () => {
    expect(
      classifyOpFailure(
        failure({ code: 'MCP_CALL_FAILED', status: 400 }),
        ownerRead,
      ).code,
    ).toBe('SOP_TOOL_REJECTED');
    expect(
      classifyOpFailure(failure({ code: 'MCP_CALL_FAILED' }), ownerRead).code,
    ).toBe('SOP_TOOL_UNAVAILABLE');
  });
});

describe('ledgerStateForFailure', () => {
  it('keeps unknown for unknown outcome and output mismatch', () => {
    expect(
      ledgerStateForFailure(sopToolFailure('SOP_TOOL_UNKNOWN_OUTCOME'), false),
    ).toBe('unknown');
    expect(
      ledgerStateForFailure(sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH'), false),
    ).toBe('unknown');
    expect(
      ledgerStateForFailure(sopToolFailure('SOP_TOOL_REJECTED'), false),
    ).toBe('not_executed');
    expect(
      ledgerStateForFailure(sopToolFailure('SOP_TOOL_TIMEOUT'), false),
    ).toBe('not_executed');
  });

  it('ends a scope shortage as not executed', () => {
    expect(
      ledgerStateForFailure(sopToolFailure('SOP_TOOL_SCOPE_MISSING'), false),
    ).toBe('not_executed');
  });

  it('keeps unknown for any failure after the main call got a success response', () => {
    expect(
      ledgerStateForFailure(sopToolFailure('SOP_TOOL_BINDING_INVALID'), true),
    ).toBe('unknown');
    expect(
      ledgerStateForFailure(sopToolFailure('SOP_TOOL_BINDING_INVALID'), false),
    ).toBe('not_executed');
  });
});

describe('classifyChildExecution', () => {
  const plainRead = { write: false, ownerPath: false };
  const checkedRead = { write: false, ownerPath: true };
  const writing = { write: true, ownerPath: false };

  it.each([
    // [자식의 끝, 읽기, owner.path 가 있는 읽기]
    [
      { errorCode: 'HTTP_5XX', callerStopped: false },
      'SOP_TOOL_UNAVAILABLE',
      'SOP_TOOL_NOT_FOUND',
    ],
    [{ callerStopped: false }, 'SOP_TOOL_UNAVAILABLE', 'SOP_TOOL_NOT_FOUND'],
    [
      { errorCode: 'CALLER_WAIT_TIMEOUT', callerStopped: true },
      'SOP_TOOL_TIMEOUT',
      'SOP_TOOL_TIMEOUT',
    ],
    [
      { errorCode: 'CALLED_EXECUTION_INPUT_WAIT', callerStopped: false },
      'SOP_TOOL_WORKFLOW_NOT_CALLABLE',
      'SOP_TOOL_WORKFLOW_NOT_CALLABLE',
    ],
    [
      { errorCode: 'CALLER_ENDED', callerStopped: true },
      'SOP_TOOL_UNAVAILABLE',
      'SOP_TOOL_UNAVAILABLE',
    ],
    // 부른 실행을 사용자가 취소하면 자식에 에러가 없다. 그래도 대상이 없는 것으로 바꾸지 않는다.
    [{ callerStopped: true }, 'SOP_TOOL_UNAVAILABLE', 'SOP_TOOL_UNAVAILABLE'],
  ] as const)('%o', (end, plain, checked) => {
    const sourceCode =
      'errorCode' in end ? end.errorCode : 'SUB_WORKFLOW_FAILED';
    expect(classifyChildExecution(end, plainRead)).toEqual(
      sopToolFailure(plain, { sourceCode }),
    );
    expect(classifyChildExecution(end, checkedRead)).toEqual(
      checked === 'SOP_TOOL_NOT_FOUND'
        ? sopToolFailure(checked)
        : sopToolFailure(checked, { sourceCode }),
    );
    const failure = classifyChildExecution(end, writing);
    expect(failure).toEqual(
      sopToolFailure('SOP_TOOL_UNKNOWN_OUTCOME', { sourceCode }),
    );
    expect(ledgerStateForFailure(failure, false)).toBe('unknown');
  });
});
