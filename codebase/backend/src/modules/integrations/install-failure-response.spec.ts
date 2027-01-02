import { describe, expect, it, jest } from '@jest/globals';
import {
  type ArgumentsHost,
  BadGatewayException,
  BadRequestException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { GlobalExceptionFilter } from '../../common/filters/http-exception.filter';
import {
  currentRequestId,
  requestContextMiddleware,
} from '../../common/logging/request-context';
import {
  classifyHttpFailure,
  INSTALL_UNEXPECTED_ERROR_MESSAGE,
  installErrorBody,
  installRequestId,
  resolveInstallFailure,
} from './install-failure-response';

describe('resolveInstallFailure', () => {
  it('keeps the status, code and message of a coded HttpException', () => {
    const failure = resolveInstallFailure(
      new NotFoundException({
        code: 'CAFE24_INSTALL_INVALID_TOKEN',
        message: 'install_token not found',
      }),
      'CAFE24_INSTALL_FAILED',
    );
    expect(failure).toEqual({
      status: 404,
      code: 'CAFE24_INSTALL_INVALID_TOKEN',
      message: 'install_token not found',
      unexpected: false,
    });
  });

  it('falls back to the provider code when the HttpException has a string response', () => {
    const failure = resolveInstallFailure(
      new HttpException('Teapot refused', 418),
      'MAKESHOP_INSTALL_FAILED',
    );
    expect(failure).toEqual({
      status: 418,
      code: 'MAKESHOP_INSTALL_FAILED',
      message: 'Teapot refused',
      unexpected: false,
    });
  });

  it('uses the exception message when the response message is not a string', () => {
    // class-validator 형 응답은 message 가 배열이다.
    const err = new BadRequestException({ message: ['a must be a string'] });
    const failure = resolveInstallFailure(err, 'CAFE24_INSTALL_FAILED');
    expect(failure.status).toBe(400);
    expect(failure.code).toBe('CAFE24_INSTALL_FAILED');
    expect(failure.message).toBe(err.message);
    expect(failure.unexpected).toBe(false);
  });

  it('ignores an empty code in the response', () => {
    const failure = resolveInstallFailure(
      new BadRequestException({ code: '', message: 'bad' }),
      'CAFE24_INSTALL_FAILED',
    );
    expect(failure.code).toBe('CAFE24_INSTALL_FAILED');
  });

  it('masks the message of a coded 5xx HttpException but keeps its status and code (CLE-T-KKJ2A0)', () => {
    // OAUTH_CONFIG_MISSING 의 원문에는 환경 변수 이름이 들어 있다. 원문은 호출부가 requestId 와 로그에 남긴다.
    const failure = resolveInstallFailure(
      new InternalServerErrorException({
        code: 'OAUTH_CONFIG_MISSING',
        message: 'CAFE24_CLIENT_ID / CAFE24_CLIENT_SECRET env not configured',
      }),
      'CAFE24_INSTALL_FAILED',
    );
    expect(failure).toEqual({
      status: 500,
      code: 'OAUTH_CONFIG_MISSING',
      message: INSTALL_UNEXPECTED_ERROR_MESSAGE,
      unexpected: true,
    });
  });

  it('masks an uncoded 5xx HttpException with the provider code and keeps its status', () => {
    const failure = resolveInstallFailure(
      new BadGatewayException('upstream 10.0.0.5 refused'),
      'MAKESHOP_INSTALL_FAILED',
    );
    expect(failure).toEqual({
      status: 502,
      code: 'MAKESHOP_INSTALL_FAILED',
      message: INSTALL_UNEXPECTED_ERROR_MESSAGE,
      unexpected: true,
    });
  });

  it.each([
    ['Error', new Error('connect ECONNREFUSED 10.0.0.5:5432')],
    [
      'duck-typed status object',
      Object.assign(new Error('x'), { status: 403 }),
    ],
    ['string', 'boom'],
    ['undefined', undefined],
  ])(
    'masks a non-HttpException (%s) as 500 with the fixed message',
    (_l, err) => {
      expect(resolveInstallFailure(err, 'CAFE24_INSTALL_FAILED')).toEqual({
        status: 500,
        code: 'CAFE24_INSTALL_FAILED',
        message: INSTALL_UNEXPECTED_ERROR_MESSAGE,
        unexpected: true,
      });
    },
  );
});

// 설치 콜백은 `@Res` 라 전역 예외 필터를 거치지 않는다. 잠금 대기 초과는 여기서 같은 503 으로 낸다(CLE-T-TQ9Q0H).
describe('resolveInstallFailure — 잠금 대기 초과(55P03)', () => {
  const pgError = (fields: Record<string, unknown>) =>
    Object.assign(new Error('canceling statement due to lock timeout'), fields);

  it.each([
    ['driverError 표면', pgError({ driverError: { code: '55P03' } })],
    ['최상위 표면', pgError({ code: '55P03' })],
  ])(
    '%s 의 55P03 은 503 SERVICE_UNAVAILABLE 이고 원문을 싣지 않는다',
    (_label, err) => {
      const failure = resolveInstallFailure(err, 'MAKESHOP_INSTALL_FAILED');
      expect(failure).toEqual({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'The service is temporarily unavailable.',
        unexpected: true,
      });
      expect(failure.message).not.toContain('lock timeout');
    },
  );

  it('전역 예외 필터가 같은 55P03 에 내는 상태 · 코드 · 문구와 같다', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    const json = jest.fn();
    const status = jest.fn<(code: number) => { json: typeof json }>(() => ({
      json,
    }));
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({
          url: '/api/integrations/makeshop/install',
          method: 'GET',
          headers: {},
        }),
      }),
    } as unknown as ArgumentsHost;
    const err = pgError({ code: '55P03' });

    new GlobalExceptionFilter().catch(err, host);

    const failure = resolveInstallFailure(err, 'MAKESHOP_INSTALL_FAILED');
    expect(status).toHaveBeenCalledWith(failure.status);
    const body = json.mock.calls[0][0] as {
      error: { code: string; message: string };
    };
    expect(body.error.code).toBe(failure.code);
    expect(body.error.message).toBe(failure.message);
    warn.mockRestore();
  });

  it.each(['40P01', '23505'])(
    '55P03 이 아닌 %s 는 지금처럼 500 fallbackCode 로 가린다',
    (code) => {
      expect(
        resolveInstallFailure(pgError({ code }), 'CAFE24_INSTALL_FAILED'),
      ).toEqual({
        status: 500,
        code: 'CAFE24_INSTALL_FAILED',
        message: INSTALL_UNEXPECTED_ERROR_MESSAGE,
        unexpected: true,
      });
    },
  );
});

describe('installErrorBody · installRequestId', () => {
  it('요청을 처리하는 중에는 그 요청의 requestId 를 쓴다', () => {
    const req = {} as Request;
    let seen: Array<string | undefined> = [];
    requestContextMiddleware(req, {} as Response, () => {
      seen = [installRequestId(), installRequestId(), currentRequestId(req)];
    });
    expect(seen[2]).toBeDefined();
    expect(new Set(seen).size).toBe(1);
  });

  it('builds the error envelope with a uuid v4 requestId', () => {
    const requestId = installRequestId();
    expect(requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(installErrorBody('C', 'm', requestId)).toEqual({
      error: { code: 'C', message: 'm', requestId },
    });
  });
});

describe('classifyHttpFailure', () => {
  it.each([
    ['Error', new Error('db down')],
    ['string', 'boom'],
    ['null', null],
  ])('masks a non-HttpException (%s) as 500', (_label, err) => {
    expect(classifyHttpFailure(err)).toEqual({
      masked: true,
      status: 500,
      fields: {},
      message: '',
    });
  });

  it('does not mask 499 but masks exactly 500', () => {
    expect(classifyHttpFailure(new HttpException('x', 499)).masked).toBe(false);
    expect(classifyHttpFailure(new HttpException('x', 500)).masked).toBe(true);
  });

  it('returns empty fields and the string body as message for a string response', () => {
    const shape = classifyHttpFailure(new HttpException('plain', 400));
    expect(shape.fields).toEqual({});
    expect(shape.message).toBe('plain');
    expect(shape.status).toBe(400);
  });

  it('returns the response object as fields and its message', () => {
    const shape = classifyHttpFailure(
      new BadRequestException({ code: 'C', message: 'custom' }),
    );
    expect(shape).toEqual({
      masked: false,
      status: 400,
      fields: { code: 'C', message: 'custom' },
      message: 'custom',
    });
  });

  it('falls back to err.message when the response message is an array', () => {
    const err = new BadRequestException({ message: ['a', 'b'] });
    const shape = classifyHttpFailure(err);
    expect(shape.message).toBe(err.message);
    expect(Array.isArray(shape.fields.message)).toBe(true);
  });
});
