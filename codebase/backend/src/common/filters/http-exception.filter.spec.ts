import {
  ArgumentsHost,
  BadGatewayException,
  BadRequestException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { GlobalExceptionFilter } from './http-exception.filter';

function mockHost(): {
  host: ArgumentsHost;
  status: jest.Mock;
  json: jest.Mock;
} {
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
      getRequest: () => ({}),
    }),
  } as unknown as ArgumentsHost;
  return { host, status, json };
}

function bodyOf(json: jest.Mock): {
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: unknown;
  };
} {
  return json.mock.calls[0][0];
}

describe('GlobalExceptionFilter', () => {
  // Logger spy 복원을 afterEach 로 통일(B-5) — 예외로 테스트가 중단돼도 spy 가 누설되지 않는다.
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('maps 413 PayloadTooLargeException to PAYLOAD_TOO_LARGE envelope', () => {
    const { host, status, json } = mockHost();
    new GlobalExceptionFilter().catch(new PayloadTooLargeException(), host);

    expect(status).toHaveBeenCalledWith(413);
    const body = bodyOf(json);
    expect(body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(body.error.message).toBe('Request payload too large.');
    expect(body.error.requestId).toBeDefined();
  });

  describe('code 를 지정하지 않은 HttpException 413 의 message (CWE-209, CLE-T-8MQMGQ)', () => {
    // `@nestjs/platform-express` 의 `transformException` 은 multer `LIMIT_FILE_SIZE` 를
    // `new PayloadTooLargeException(error.message)` 로 바꾼다. 응답 객체는
    // `{ message: 'File too large', error: 'Payload Too Large', statusCode: 413 }` 이다.
    // 아바타 · 지식 저장소 업로드가 모두 이 모양으로 413 을 낸다.
    it('multer 원문 "File too large" 를 싣지 않고 고정 문구로 바꾼다', () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const { host, status, json } = mockHost();
      new GlobalExceptionFilter().catch(
        new PayloadTooLargeException('File too large'),
        host,
      );

      expect(status).toHaveBeenCalledWith(413);
      const body = bodyOf(json);
      expect(body.error.code).toBe('PAYLOAD_TOO_LARGE');
      expect(body.error.message).toBe('Request payload too large.');
      // 원문은 서버 로그에만 남긴다(http-error 분기와 같은 규칙).
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('File too large'),
      );
    });

    it('문자열 응답으로 만든 413 HttpException 도 고정 문구로 바꾼다', () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const { host, json } = mockHost();
      new GlobalExceptionFilter().catch(
        new HttpException('/tmp/upload/abc: too big', 413),
        host,
      );

      const body = bodyOf(json);
      expect(body.error.code).toBe('PAYLOAD_TOO_LARGE');
      expect(body.error.message).toBe('Request payload too large.');
    });

    it('nested code 를 지정한 413(공개 웹훅 본문 한도)은 code · message 를 그대로 싣는다', () => {
      const { host, status, json } = mockHost();
      new GlobalExceptionFilter().catch(
        new PayloadTooLargeException({
          error: {
            code: 'PUBLIC_WEBHOOK_BODY_TOO_LARGE',
            message: 'Webhook body exceeds 32768 bytes',
          },
        }),
        host,
      );

      expect(status).toHaveBeenCalledWith(413);
      const body = bodyOf(json);
      expect(body.error.code).toBe('PUBLIC_WEBHOOK_BODY_TOO_LARGE');
      expect(body.error.message).toBe('Webhook body exceeds 32768 bytes');
    });

    it('최상위 code 를 지정한 413 도 message 를 그대로 싣는다', () => {
      const { host, json } = mockHost();
      new GlobalExceptionFilter().catch(
        new PayloadTooLargeException({
          code: 'SOME_DOMAIN_LIMIT',
          message: 'Domain limit exceeded',
        }),
        host,
      );

      const body = bodyOf(json);
      expect(body.error.code).toBe('SOME_DOMAIN_LIMIT');
      expect(body.error.message).toBe('Domain limit exceeded');
    });

    it('413 이 아닌 상태의 원문은 바꾸지 않는다 (정규화 범위는 413 하나)', () => {
      const { host, json } = mockHost();
      new GlobalExceptionFilter().catch(
        new BadRequestException('Unexpected field - avatar'),
        host,
      );

      const body = bodyOf(json);
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.message).toBe('Unexpected field - avatar');
    });
  });

  it('maps a plain http-error (status, non-HttpException) 4xx to its envelope', () => {
    // body-parser 의 PayloadTooLargeError 처럼 NestJS HttpException 이 아니지만
    // 숫자 status 를 가진 오류 → mapHttpErrorLike 경로.
    const { host, status, json } = mockHost();
    const err = Object.assign(new Error('request entity too large'), {
      status: 413,
      statusCode: 413,
    });
    new GlobalExceptionFilter().catch(err, host);

    expect(status).toHaveBeenCalledWith(413);
    const body = bodyOf(json);
    expect(body.error.code).toBe('PAYLOAD_TOO_LARGE');
    // 내부 message 를 echo 하지 않고 일반 문구만 반환한다(CWE-209).
    expect(body.error.message).not.toBe('request entity too large');
    expect(body.error.message).toBe('Request payload too large.');
  });

  it('maps a non-413 4xx http-error to a generic message + logs the original', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { host, status, json } = mockHost();
    const err = Object.assign(new Error('some internal 400 detail'), {
      status: 400,
    });
    new GlobalExceptionFilter().catch(err, host);

    expect(status).toHaveBeenCalledWith(400);
    const body = bodyOf(json);
    expect(body.error.code).toBe('VALIDATION_ERROR'); // getCodeFromStatus(400)
    expect(body.error.requestId).toBeDefined(); // 413 케이스와 대칭(B-6)
    // CWE-209: 내부 원문 미노출, 일반 문구만. 원문은 logger.warn 로만 남는다.
    expect(body.error.message).toBe('The request could not be processed.');
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('some internal 400 detail'),
    );
    // spy 복원은 afterEach(jest.restoreAllMocks) 가 담당.
  });

  it('masks a plain 5xx-ish error (no/≥500 status) as 500 INTERNAL_ERROR', () => {
    const { host, status, json } = mockHost();
    const err = Object.assign(new Error('internal detail leak'), {
      status: 502,
    });
    new GlobalExceptionFilter().catch(err, host);

    expect(status).toHaveBeenCalledWith(500);
    const body = bodyOf(json);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).not.toContain('internal detail leak');
    expect(body.error.requestId).toBeDefined(); // 5xx 도 requestId 항상 발급
  });

  it('maps a unique-violation QueryFailedError (23505) to 409 RESOURCE_CONFLICT', () => {
    // typeorm race-window unique 위반 → 클라이언트엔 409 가 옳다(isUniqueViolation 분기).
    const { host, status, json } = mockHost();
    const driverError = Object.assign(new Error('duplicate key value'), {
      code: '23505',
    });
    const err = new QueryFailedError('INSERT ...', [], driverError);
    new GlobalExceptionFilter().catch(err, host);

    expect(status).toHaveBeenCalledWith(409);
    const body = bodyOf(json);
    expect(body.error.code).toBe('RESOURCE_CONFLICT');
    expect(body.error.requestId).toBeDefined();
    // 드라이버 원문(컬럼·제약명)을 echo 하지 않고 고정 문구만 — 양성 단언으로 문구 pin.
    expect(body.error.message).not.toContain('duplicate key value');
    expect(body.error.message).toBe(
      'Resource already exists or has been modified concurrently.',
    );
  });

  it('raw 표면(최상위 `err.code`) 23505 도 409 RESOURCE_CONFLICT 로 간다', () => {
    // **회귀 고정** — 종전 로컬 `isUniqueViolation` 은 `err instanceof QueryFailedError` 를
    // 먼저 요구해 이 형태를 통째로 놓쳤고, 그래서 500 으로 떨어졌다. `pg-error.ts` 를 SoT 로
    // 세운 이유가 정확히 **두 표면**(`err.code` / `err.driverError.code`)인데, 국소 처리가
    // 없는 대다수 서비스가 지나는 이 fallback 에만 좁은 판이 남아 있었다.
    //
    // 위 QueryFailedError 케이스와 **다른 것을 단언한다**: 저쪽은 wrap 된 표면,
    // 이쪽은 wrap 되지 않은 표면이다. 한쪽만 있으면 판정이 좁아져도 초록이다.
    const { host, status, json } = mockHost();
    const err = Object.assign(new Error('duplicate key value'), {
      code: '23505',
    });
    new GlobalExceptionFilter().catch(err, host);

    expect(status).toHaveBeenCalledWith(409);
    const body = bodyOf(json);
    expect(body.error.code).toBe('RESOURCE_CONFLICT');
    expect(body.error.message).not.toContain('duplicate key value');
  });

  it('raw 표면의 non-23505 는 409 로 새지 않는다', () => {
    // 위 단언의 짝 — 넓힌 판이 **아무 에러나** 409 로 만들지 않는지 확인한다.
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const { host, status, json } = mockHost();
    const err = Object.assign(new Error('null value violation'), {
      code: '23502',
    });
    new GlobalExceptionFilter().catch(err, host);

    expect(status).toHaveBeenCalledWith(500);
    expect(bodyOf(json).error.code).toBe('INTERNAL_ERROR');
    error.mockRestore();
  });

  it('non-23505 QueryFailedError → 500 INTERNAL_ERROR (RESOURCE_CONFLICT 분기 회피)', () => {
    // 23505(unique) 가 아닌 제약 위반(예 23502 not-null)은 409 가 아니라 generic 500 으로 마스킹된다.
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const { host, status, json } = mockHost();
    const driverError = Object.assign(new Error('null value violation'), {
      code: '23502',
    });
    const err = new QueryFailedError('INSERT ...', [], driverError);
    new GlobalExceptionFilter().catch(err, host);

    expect(status).toHaveBeenCalledWith(500);
    expect(bodyOf(json).error.code).toBe('INTERNAL_ERROR');
    error.mockRestore();
  });

  // 잠금 대기 상한(`SET LOCAL lock_timeout`)을 넘긴 요청은 503 `SERVICE_UNAVAILABLE` 이다
  // (CLE-ACCT-DATA 「잠금 대기 초과는 503 `SERVICE_UNAVAILABLE` 로 낸다」, NERV Task `CLE-T-1C2JE0`).
  // 23505 처럼 두 표면(wrap 된 `driverError.code`, 최상위 `code`)을 따로 단언한다.
  it.each([
    [
      'QueryFailedError 로 wrap 된 표면',
      () =>
        new QueryFailedError(
          'DELETE ...',
          [],
          Object.assign(new Error('canceling statement due to lock timeout'), {
            code: '55P03',
          }),
        ),
    ],
    [
      '최상위 `err.code` 표면',
      () =>
        Object.assign(new Error('canceling statement due to lock timeout'), {
          code: '55P03',
        }),
    ],
  ])(
    '잠금 대기 초과(55P03)는 503 SERVICE_UNAVAILABLE 로 간다 — %s',
    (_label, makeErr) => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const { host, status, json } = mockHost();
      new GlobalExceptionFilter().catch(makeErr(), host);

      expect(status).toHaveBeenCalledWith(503);
      const body = bodyOf(json);
      expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
      expect(body.error.requestId).toBeDefined();
      // 드라이버 원문은 응답에 싣지 않고 서버 로그에만 남긴다.
      expect(body.error.message).toBe(
        'The service is temporarily unavailable.',
      );
      expect(body.error.message).not.toContain('lock timeout');
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('canceling statement due to lock timeout'),
      );
      // 신고와 서버 로그를 잇는 requestId 가 로그에도 있다.
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`requestId=${body.error.requestId}`),
      );
      warn.mockRestore();
    },
  );

  it('55P03 이 아닌 잠금 계열 오류(40P01 교착)는 503 으로 새지 않는다', () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const { host, status, json } = mockHost();
    const err = Object.assign(new Error('deadlock detected'), {
      code: '40P01',
    });
    new GlobalExceptionFilter().catch(err, host);

    expect(status).toHaveBeenCalledWith(500);
    expect(bodyOf(json).error.code).toBe('INTERNAL_ERROR');
    error.mockRestore();
  });

  it('복합 FK 위반(23503)은 500 INTERNAL_ERROR 로 가리고 제약 이름은 서버 로그에만 남긴다', () => {
    // 저장 시점 검사를 빠뜨린 쓰기가 DB 의 범위 FK(V141~V146, CLE-PLAT-DATA 「워크스페이스 범위 참조를 복합 FK 로도
    // 막는다」)에 걸린 경우다. 사용자가 고칠 수 없는 서버 결함이라 새 코드 없이 500 이다.
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const { host, status, json } = mockHost();
    const driverError = Object.assign(
      new Error(
        'insert or update on table "trigger" violates foreign key constraint "fk_trigger_workflow_id"',
      ),
      { code: '23503', constraint: 'fk_trigger_workflow_id' },
    );
    const err = new QueryFailedError('UPDATE trigger ...', [], driverError);
    new GlobalExceptionFilter().catch(err, host);
    // mockRestore 는 호출 기록을 지우므로 먼저 옮겨 둔다
    const logged = error.mock.calls.map((c) => String(c[0]));
    error.mockRestore();

    expect(status).toHaveBeenCalledWith(500);
    expect(bodyOf(json).error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(bodyOf(json))).not.toContain(
      'fk_trigger_workflow_id',
    );
    expect(logged.some((m) => m.includes('fk_trigger_workflow_id'))).toBe(true);
  });

  it('recognizes nested { error: { code, message, details } } envelope (API §5.3 shape)', () => {
    // interaction 모듈처럼 nested error shape 으로 throw 하는 코드도 정상 직렬화한다.
    const { host, status, json } = mockHost();
    new GlobalExceptionFilter().catch(
      new HttpException(
        {
          error: {
            code: 'STATE_MISMATCH',
            message: 'state conflict',
            details: [{ field: 'x' }],
          },
        },
        HttpStatus.CONFLICT,
      ),
      host,
    );

    expect(status).toHaveBeenCalledWith(409);
    const body = bodyOf(json);
    expect(body.error.code).toBe('STATE_MISMATCH');
    expect(body.error.message).toBe('state conflict');
    expect(body.error.details).toEqual([{ field: 'x' }]);
    expect(body.error.requestId).toBeDefined();
  });

  it('passes through an explicit code + details', () => {
    const { host, status, json } = mockHost();
    new GlobalExceptionFilter().catch(
      new BadRequestException({
        code: 'INVALID_WEBHOOK_PAYLOAD',
        message: 'Invalid webhook payload',
        details: [{ field: 'orderId', code: 'MISSING_REQUIRED_FIELD' }],
      }),
      host,
    );

    expect(status).toHaveBeenCalledWith(400);
    const body = bodyOf(json);
    expect(body.error.code).toBe('INVALID_WEBHOOK_PAYLOAD');
    expect(body.error.details).toEqual([
      { field: 'orderId', code: 'MISSING_REQUIRED_FIELD' },
    ]);
  });

  describe('5xx HttpException 의 message (CWE-209, CLE-T-KKJ2A0)', () => {
    /** 5xx 가 싣는 고정 문구 — 매핑 안 된 Error · 비-Error throw 와 같은 하나의 문구다(CLE-T-V11GV1). */
    const MASKED = 'An unexpected error occurred. Please try again later.';

    let errorSpy: jest.SpyInstance;
    beforeEach(() => {
      errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    });

    it('code 를 지정한 502 는 상태와 code 를 두고 message 만 고정 문구로 바꾼다', () => {
      // 저장소의 첫 502 실사용 경로(chat-channel setupChannel §5.4). 상태 · code 는 프런트가
      // 문구를 고르는 데 쓰므로 그대로 둔다.
      const { host, status, json } = mockHost();
      new GlobalExceptionFilter().catch(
        new BadGatewayException({
          code: 'CHAT_CHANNEL_SETUP_FAILED',
          message: 'Chat channel setup failed after rotation.',
        }),
        host,
      );

      expect(status).toHaveBeenCalledWith(502);
      const body = bodyOf(json);
      expect(body.error.code).toBe('CHAT_CHANNEL_SETUP_FAILED');
      expect(body.error.message).toBe(MASKED);
    });

    it('환경 변수 이름이 든 원문(OAUTH_CONFIG_MISSING)은 응답에 싣지 않고 requestId 와 로그에 남긴다', () => {
      const { host, status, json } = mockHost();
      const error = errorSpy;
      new GlobalExceptionFilter().catch(
        new InternalServerErrorException({
          code: 'OAUTH_CONFIG_MISSING',
          message: 'OAuth client ID (GOOGLE_CLIENT_ID) is not configured',
        }),
        host,
      );

      expect(status).toHaveBeenCalledWith(500);
      const body = bodyOf(json);
      expect(body.error.code).toBe('OAUTH_CONFIG_MISSING');
      expect(body.error.message).toBe(MASKED);
      expect(JSON.stringify(body)).not.toContain('GOOGLE_CLIENT_ID');
      expect(error).toHaveBeenCalledTimes(1);
      const logged = String(error.mock.calls[0][0]);
      expect(logged).toContain('GOOGLE_CLIENT_ID');
      expect(logged).toContain('OAUTH_CONFIG_MISSING');
      expect(logged).toContain(`requestId=${body.error.requestId}`);
    });

    it('nested `{ error: { code, message } }` 모양의 503 도 code 를 두고 가린다', () => {
      const { host, status, json } = mockHost();
      new GlobalExceptionFilter().catch(
        new ServiceUnavailableException({
          error: {
            code: 'EXECUTION_ENQUEUE_FAILED',
            message:
              'Command could not be queued (continuation bus unavailable). Please retry.',
          },
        }),
        host,
      );

      expect(status).toHaveBeenCalledWith(503);
      const body = bodyOf(json);
      expect(body.error.code).toBe('EXECUTION_ENQUEUE_FAILED');
      expect(body.error.message).toBe(MASKED);
    });

    it('code 를 지정하지 않은 5xx 는 INTERNAL_ERROR 와 고정 문구다', () => {
      const { host, status, json } = mockHost();
      new GlobalExceptionFilter().catch(
        new InternalServerErrorException('pool exhausted at /srv/db.ts:42'),
        host,
      );

      expect(status).toHaveBeenCalledWith(500);
      const body = bodyOf(json);
      expect(body.error.code).toBe('INTERNAL_ERROR');
      expect(body.error.message).toBe(MASKED);
    });

    it('문자열 응답으로 만든 5xx HttpException 도 가린다', () => {
      const { host, status, json } = mockHost();
      new GlobalExceptionFilter().catch(
        new HttpException('raw internal detail', HttpStatus.GATEWAY_TIMEOUT),
        host,
      );

      expect(status).toHaveBeenCalledWith(504);
      const body = bodyOf(json);
      expect(body.error.code).toBe('INTERNAL_ERROR');
      expect(body.error.message).toBe(MASKED);
    });

    it('5xx HttpException 의 details 도 응답에 싣지 않는다', () => {
      const { host, json } = mockHost();
      new GlobalExceptionFilter().catch(
        new InternalServerErrorException({
          code: 'OAUTH_CONFIG_MISSING',
          message: 'not configured',
          details: { env: 'GOOGLE_CLIENT_ID', path: '/srv/app/.env' },
        }),
        host,
      );

      const body = bodyOf(json);
      expect(body.error.details).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain('GOOGLE_CLIENT_ID');
    });

    it('4xx HttpException 은 가리지 않고 로그도 남기지 않는다 (가림 범위는 5xx)', () => {
      const { host, json } = mockHost();
      const error = errorSpy;
      new GlobalExceptionFilter().catch(
        new BadRequestException({
          code: 'INVALID_WEBHOOK_PAYLOAD',
          message: 'Invalid webhook payload',
        }),
        host,
      );

      expect(bodyOf(json).error.message).toBe('Invalid webhook payload');
      expect(error).not.toHaveBeenCalled();
    });

    it('로그의 두 번째 인자로 예외의 stack 을 넘긴다', () => {
      const { host } = mockHost();
      const exception = new BadGatewayException({
        code: 'CHAT_CHANNEL_SETUP_FAILED',
        message: 'upstream refused',
      });
      new GlobalExceptionFilter().catch(exception, host);

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const [, stack] = errorSpy.mock.calls[0] as [string, string | undefined];
      expect(stack).toBeDefined();
      expect(stack).toBe(exception.stack);
    });

    it('로그에는 message 만 남기고 details 는 남기지 않는다', () => {
      const { host } = mockHost();
      new GlobalExceptionFilter().catch(
        new InternalServerErrorException({
          code: 'OAUTH_CONFIG_MISSING',
          message: 'not configured',
          details: { env: 'DETAILS_ONLY_MARKER' },
        }),
        host,
      );

      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(errorSpy.mock.calls[0])).not.toContain(
        'DETAILS_ONLY_MARKER',
      );
    });

    // 가림 경계는 `status >= 500` 이다. 499 는 Nest 표준 예외가 없어 HttpException 으로 만든다.
    it.each([
      { status: 499, masked: false },
      { status: 500, masked: true },
      { status: 501, masked: true },
      { status: 599, masked: true },
    ])(
      '상태 $status 의 가림 여부는 $masked 다',
      ({ status: httpStatus, masked }) => {
        const { host, status, json } = mockHost();
        new GlobalExceptionFilter().catch(
          new HttpException(
            {
              code: 'BOUNDARY_CODE',
              message: 'boundary original text',
              details: { hint: 'boundary details' },
            },
            httpStatus,
          ),
          host,
        );

        expect(status).toHaveBeenCalledWith(httpStatus);
        const body = bodyOf(json);
        expect(body.error.code).toBe('BOUNDARY_CODE');
        if (masked) {
          expect(body.error.message).toBe(MASKED);
          expect(body.error.details).toBeUndefined();
          expect(errorSpy).toHaveBeenCalledTimes(1);
        } else {
          expect(body.error.message).toBe('boundary original text');
          expect(body.error.details).toEqual({ hint: 'boundary details' });
          expect(errorSpy).not.toHaveBeenCalled();
        }
      },
    );

    it('code 없는 5xx 객체 응답은 INTERNAL_ERROR 로 두고 message · details 를 가린다', () => {
      const { host, status, json } = mockHost();
      new GlobalExceptionFilter().catch(
        new HttpException(
          {
            message: 'redis at 10.0.0.7:6379 refused',
            details: { host: '10.0.0.7' },
          },
          HttpStatus.SERVICE_UNAVAILABLE,
        ),
        host,
      );

      expect(status).toHaveBeenCalledWith(503);
      const body = bodyOf(json);
      expect(body.error.code).toBe('INTERNAL_ERROR');
      expect(body.error.message).toBe(MASKED);
      expect(body.error.details).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain('10.0.0.7');
      expect(String(errorSpy.mock.calls[0][0])).toContain('10.0.0.7');
    });

    it.each([
      { status: HttpStatus.BAD_REQUEST, code: 'VALIDATION_ERROR' },
      { status: HttpStatus.UNAUTHORIZED, code: 'AUTH_REQUIRED' },
      { status: HttpStatus.FORBIDDEN, code: 'FORBIDDEN' },
      { status: HttpStatus.NOT_FOUND, code: 'RESOURCE_NOT_FOUND' },
      { status: HttpStatus.CONFLICT, code: 'RESOURCE_CONFLICT' },
      { status: HttpStatus.UNPROCESSABLE_ENTITY, code: 'INVALID_STATE' },
      { status: HttpStatus.TOO_MANY_REQUESTS, code: 'RATE_LIMITED' },
    ])(
      '4xx($status) 는 message · details 를 그대로 싣고 error 로그를 남기지 않는다',
      ({ status: httpStatus, code }) => {
        const { host, status, json } = mockHost();
        new GlobalExceptionFilter().catch(
          new HttpException(
            { message: 'client facing text', details: { field: 'name' } },
            httpStatus,
          ),
          host,
        );

        expect(status).toHaveBeenCalledWith(httpStatus);
        const body = bodyOf(json);
        expect(body.error.code).toBe(code);
        expect(body.error.message).toBe('client facing text');
        expect(body.error.details).toEqual({ field: 'name' });
        expect(errorSpy).not.toHaveBeenCalled();
      },
    );
  });

  it('defaults unknown errors to 500 INTERNAL_ERROR', () => {
    const { host, status, json } = mockHost();
    new GlobalExceptionFilter().catch(new Error('boom'), host);

    expect(status).toHaveBeenCalledWith(500);
    expect(bodyOf(json).error.code).toBe('INTERNAL_ERROR');
  });

  it('매핑 안 된 Error 의 원문은 requestId 와 함께 로그에만 남긴다', () => {
    const { host, json } = mockHost();
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    new GlobalExceptionFilter().catch(new Error('boom detail'), host);

    const body = bodyOf(json);
    expect(body.error.message).toBe(
      'An unexpected error occurred. Please try again later.',
    );
    const logged = String(error.mock.calls[0][0]);
    expect(logged).toContain('boom detail');
    expect(logged).toContain(`requestId=${body.error.requestId}`);
  });

  it('비-Error 값 throw(문자열 등)도 같은 고정 문구로 500 처리하고 requestId 와 로그에 남긴다', () => {
    // Error 인스턴스가 아닌 값(문자열·객체)이 throw 되면 어떤 분기에도 안 걸린다. 그래도
    // INTERNAL_ERROR 의 문구는 하나다(CLE-T-V11GV1). stack 이 없어 로그에는 값만 남는다.
    const { host, status, json } = mockHost();
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    new GlobalExceptionFilter().catch('a raw string thrown', host);

    expect(status).toHaveBeenCalledWith(500);
    const body = bodyOf(json);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).toBe(
      'An unexpected error occurred. Please try again later.',
    );
    const logged = String(error.mock.calls[0][0]);
    expect(logged).toContain('a raw string thrown');
    expect(logged).toContain(`requestId=${body.error.requestId}`);
  });

  it('프로토타입이 없는 객체를 throw 해도 필터가 다시 throw 하지 않는다', () => {
    // `String(Object.create(null))` 은 TypeError 다. 로그 문자열을 만들다 필터가 터지면 응답이 나가지 않는다.
    const { host, status, json } = mockHost();
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    new GlobalExceptionFilter().catch(Object.create(null), host);

    expect(status).toHaveBeenCalledWith(500);
    expect(bodyOf(json).error.code).toBe('INTERNAL_ERROR');
    expect(String(error.mock.calls[0][0])).toContain('<object>');
  });

  /**
   * `cause` 비노출 불변식 — 이 describe 가 그 **계측 지점**이다.
   *
   * `CLE-OBS-LOGGING` 「에러를 감쌀 때 `Error.cause` 를 붙이는 기준」에 따라 저장소 곳곳이 `cause: err` 를 단다
   * (`expression-resolver.service.ts` · `code.handler.ts`). 그 부착이 안전한 근거는
   * **"이 세 경로의 `cause` 를 클라이언트 응답으로 직렬화하는 곳이 없다"** 는 **부재 주장**인데,
   * 부재는 아무도 지키지 않으면 조용히 참이 아니게 된다 — 이 필터가 언젠가 APM·구조적 로깅
   * 유틸을 붙이며 에러 객체를 통째로 펼치면(`...exception`, `serializeError(exception)`),
   * `cause` 안의 원본 드라이버 메시지·SQL·경로가 그대로 클라이언트로 나간다(CWE-209).
   *
   * **부재 주장의 참인 범위를 좁게 적어 둔다** — "저장소 전체에 `cause` 를 읽는 곳이 없다" 는
   * **거짓**이다(`chat-channel/providers/telegram/telegram-client.ts` 의 `describeFetchError`
   * 가 `err.cause` 를 읽는다). 참인 것은 "**클라이언트 응답 봉투를 만드는 경로**가 `cause` 를
   * 싣지 않는다" 이고, 그 경로의 단일 출구가 이 필터다. 그래서 계측을 여기 둔다.
   *
   * **봉투 키를 닫힌 집합으로 단언하는 것이 요점이다.** `expect(body.error.cause)
   * .toBeUndefined()` 만 두면 `cause` 라는 **이름**만 막는다 — `errorCause`·`originalError`·
   * `stack` 처럼 다른 이름으로 새는 것은 그대로 통과한다. 전수 열거라야 "새 필드가 생기면
   * 여기서 멈춘다" 가 성립한다.
   */
  describe('`cause` 비노출 불변식 (계측 지점)', () => {
    /** `cause` 에만 담기는 표식 — 응답 어디에도 이 문자열이 나타나면 안 된다. */
    const CAUSE_MARKER = 'SENSITIVE-CAUSE-DETAIL-a1b2c3';

    /** `error` 봉투가 (details 없이) 싣는 닫힌 키 집합 — 아래 두 곳에서 재사용한다. */
    const CLOSED_ENVELOPE_KEYS = ['code', 'message', 'requestId'];

    /**
     * 표식을 **enumerable own key 로** 심는다. `JSON.stringify` 는 enumerable own key 만
     * 보고 표준 `message`/`stack` 은 non-enumerable 이라 안 잡히므로, 표식을 message 에만
     * 두면 유출돼도 `{}` 로 직렬화돼 **단언이 조용히 통과한다**.
     *
     * 이건 가정이 아니라 실측이다 — 처음엔 표식을 안쪽 에러에만 뒀더니 아래
     * `HttpException` 케이스가 유출 뮤턴트를 **놓쳤다**(봉투에 `"cause":{}` 만 실림).
     * 저장소가 `expression-resolver.service.spec.ts` 의 조건 2 캐너리에서 "축이 enumerable
     * own key 인 이유" 로 적어 둔 바로 그 함정이다.
     */
    function sensitiveCause(): Error {
      return Object.assign(
        new Error(`ECONNREFUSED ${CAUSE_MARKER} at /srv/app/secret.ts:42`),
        { query: `SELECT * FROM secrets -- ${CAUSE_MARKER}` },
      );
    }

    /** 필터에 직접 넘길 에러 — `.cause` 가 표식을 지닌다. */
    function errorWithCause(): Error {
      return new Error('wrapped failure', { cause: sensitiveCause() });
    }

    it('fixture 자체는 유출되면 표식이 보이는 형태다 (vacuity 방지)', () => {
      // 위 단언들이 "표식이 없다" 를 보는 이상, fixture 가 애초에 표식을 직렬화하지 못하는
      // 형태면 전부 공허하게 통과한다. 그 전제를 여기서 한 번 못 박는다.
      expect(JSON.stringify({ cause: sensitiveCause() })).toContain(
        CAUSE_MARKER,
      );
      expect(
        JSON.stringify({
          cause: (errorWithCause() as { cause?: unknown }).cause,
        }),
      ).toContain(CAUSE_MARKER);
    });

    it('매핑 안 된 내부 Error 의 `cause` 는 응답 봉투 어디에도 실리지 않는다', () => {
      const { host, status, json } = mockHost();
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      new GlobalExceptionFilter().catch(errorWithCause(), host);

      expect(status).toHaveBeenCalledWith(500);
      const body = bodyOf(json);
      // 봉투 전체를 직렬화해 표식이 어느 깊이에도 없음을 본다 — 특정 키만 보지 않는다.
      expect(JSON.stringify(body)).not.toContain(CAUSE_MARKER);
      expect(body.error.message).toBe(
        'An unexpected error occurred. Please try again later.',
      );
    });

    it('`HttpException` 에 `cause` 가 달려 있어도 마찬가지다', () => {
      // Nest 의 HttpException 도 두 번째 인자로 `cause` 를 받는다 — 매핑 경로가 달라서
      // 위 케이스와 별도로 고정한다(같은 이름의 방어가 분기마다 있는지가 관건).
      const { host, status, json } = mockHost();
      const exception = new HttpException(
        { code: 'STATE_MISMATCH', message: 'state conflict' },
        HttpStatus.CONFLICT,
        // 표식을 지닌 에러를 **직접** cause 로 준다 — 한 겹 더 감싸면 바깥 에러의
        // enumerable own key 가 비어 직렬화가 `{}` 가 되고 단언이 공허해진다(위 실측).
        { cause: sensitiveCause() },
      );
      new GlobalExceptionFilter().catch(exception, host);

      expect(status).toHaveBeenCalledWith(409);
      expect(JSON.stringify(bodyOf(json))).not.toContain(CAUSE_MARKER);
    });

    it('http-error(4xx) 매핑 경로에서도 `cause` 가 새지 않는다', () => {
      // mapHttpErrorLike 는 상태 기반 고정 문구만 쓰지만, 그 분기도 같은 봉투를 만든다.
      const { host, status, json } = mockHost();
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const err = Object.assign(errorWithCause(), { status: 413 });
      new GlobalExceptionFilter().catch(err, host);

      expect(status).toHaveBeenCalledWith(413);
      expect(JSON.stringify(bodyOf(json))).not.toContain(CAUSE_MARKER);
    });

    // **분기마다 `cause` 를 실제로 달아 둔다.** 처음엔 `new Error('boom')` 처럼 cause 가
    // 없는 fixture 를 썼더니, 유출 뮤턴트의 조건(`exception.cause` 가 truthy)이 아예 발화하지
    // 않아 이 열거 전체가 뮤턴트를 **놓쳤다**. 닫힌 집합 단언은 "새 키가 생기면 잡는다" 가
    // 요점인데, 그 새 키를 만들 재료가 fixture 에 없으면 공허하다.
    it.each([
      ['매핑 안 된 Error', () => errorWithCause()],
      [
        'http-error 4xx',
        () => Object.assign(errorWithCause(), { status: 404 }) as unknown,
      ],
      [
        'HttpException(객체 응답)',
        () =>
          new HttpException(
            { code: 'X', message: 'y' },
            HttpStatus.BAD_REQUEST,
            {
              cause: sensitiveCause(),
            },
          ),
      ],
      [
        'QueryFailedError(23505)',
        () =>
          Object.assign(
            new QueryFailedError(
              'INSERT ...',
              [],
              Object.assign(new Error('duplicate key value'), {
                code: '23505',
              }),
            ),
            { cause: sensitiveCause() },
          ),
      ],
    ])(
      '봉투 `error` 의 키는 닫힌 집합이다 — %s (새 필드가 생기면 여기서 멈춘다)',
      (_label, make) => {
        const { host, json } = mockHost();
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        new GlobalExceptionFilter().catch(make(), host);

        // `details` 는 호출자가 명시적으로 실은 경우에만 붙는 선택 키다 — 위 4개 fixture 는
        // `details` 를 안 싣는다. 아래 CLOSED_ENVELOPE_KEYS 3개 키를 벗어난 키가 생기면
        // (= 에러 객체를 통째로 펼치는 변경) 여기서 RED.
        expect(Object.keys(bodyOf(json).error).sort()).toEqual(
          CLOSED_ENVELOPE_KEYS,
        );
        // 키 이름만으로는 값 안에 `cause` 내용이 섞여 드는 것(예: message 필드에 원본
        // 드라이버 메시지를 이어붙이는 변경)을 못 잡는다 — 4개 분기 전부에 값 누출 부재
        // 단언을 함께 건다(WARNING: QueryFailedError(23505) 분기는 이 단언이 없으면
        // 뮤테이션으로 GREEN 그대로 통과함을 실측 확인).
        expect(JSON.stringify(bodyOf(json))).not.toContain(CAUSE_MARKER);
      },
    );

    it('비-Error 값 fallthrough 도 같은 닫힌 집합이다', () => {
      // 문자열 throw 는 `cause` 를 가질 수 없어 유출 뮤턴트를 가르지 못한다 — 그래서 위
      // 열거에서 빼고 여기 따로 둔다. 이 케이스가 고정하는 축은 "fallthrough 도 같은 봉투를
      // 만든다" 이지 `cause` 비노출이 아니다. 축이 다른 것을 한 열거에 섞지 않는다.
      const { host, json } = mockHost();
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      new GlobalExceptionFilter().catch('a raw string thrown', host);

      expect(Object.keys(bodyOf(json).error).sort()).toEqual(
        CLOSED_ENVELOPE_KEYS,
      );
    });
  });
});
