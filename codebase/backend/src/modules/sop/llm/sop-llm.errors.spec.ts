import { BadRequestException, NotFoundException } from '@nestjs/common';
import { classifySopLlmError } from './sop-llm.errors';

/** SDK 에러 모양을 흉내 낸다. OpenAI · Anthropic `APIError` 는 `status` · `code` · `headers` 를 단다. */
function apiError(
  status: number | undefined,
  message: string,
  extra: Record<string, unknown> = {},
): Error {
  return Object.assign(new Error(message), { status, ...extra });
}

describe('classifySopLlmError', () => {
  it.each([
    [
      'OpenAI 사용 한도(insufficient_quota 코드)',
      apiError(429, 'x', { code: 'insufficient_quota' }),
    ],
    [
      'OpenAI 사용 한도(메시지)',
      apiError(
        429,
        'You exceeded your current quota, please check your plan and billing details.',
      ),
    ],
    [
      'Anthropic 잔액 부족(400)',
      apiError(
        400,
        'Your credit balance is too low to access the Anthropic API.',
      ),
    ],
    ['402 결제 필요', apiError(402, 'Payment Required')],
  ])('%s → quota', (_label, err) => {
    expect(classifySopLlmError(err).kind).toBe('quota');
  });

  it.each([
    ['429', apiError(429, 'Rate limit reached for requests')],
    [
      'Google RESOURCE_EXHAUSTED(429)',
      apiError(
        429,
        '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"Resource has been exhausted (e.g. check quota)."}}',
      ),
    ],
    ['상태 코드 없는 rate limit 메시지', new Error('429 Too Many Requests')],
  ])('%s → rate_limit', (_label, err) => {
    expect(classifySopLlmError(err).kind).toBe('rate_limit');
  });

  it.each([
    ['401', apiError(401, 'Incorrect API key provided')],
    ['403', apiError(403, 'Permission denied')],
    [
      'SDK 키 없음',
      new Error('The OPENAI_API_KEY environment variable is missing or empty'),
    ],
  ])('%s → auth', (_label, err) => {
    expect(classifySopLlmError(err).kind).toBe('auth');
  });

  it.each([
    ['500', apiError(500, 'Internal Server Error')],
    ['503', apiError(503, 'Service Unavailable')],
    ['409', apiError(409, 'Conflict')],
    ['Anthropic 529 overloaded', apiError(529, 'Overloaded')],
    [
      '연결 거부(errno)',
      Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }),
    ],
    ['fetch failed', new TypeError('fetch failed')],
    ['소켓 끊김', new Error('socket hang up')],
    ['분류할 수 없는 에러', new Error('something odd')],
    ['에러가 아닌 값', 'boom'],
  ])('%s → unavailable', (_label, err) => {
    expect(classifySopLlmError(err).kind).toBe('unavailable');
  });

  it.each([
    ['LlmService 앱 시한', new Error('Request timed out after 60000ms')],
    [
      'SDK 요청 시한',
      Object.assign(new Error('Request timed out.'), {
        name: 'APIConnectionTimeoutError',
      }),
    ],
    ['408', apiError(408, 'Request Timeout')],
    ['ETIMEDOUT', Object.assign(new Error('connect'), { code: 'ETIMEDOUT' })],
  ])('%s → timeout', (_label, err) => {
    expect(classifySopLlmError(err).kind).toBe('timeout');
  });

  it.each([
    ['400', apiError(400, 'Invalid schema for response_format')],
    ['404 모델 없음', apiError(404, 'The model does not exist')],
    ['422', apiError(422, 'Unprocessable')],
  ])('%s → invalid_request', (_label, err) => {
    expect(classifySopLlmError(err).kind).toBe('invalid_request');
  });

  it('Nest HttpException 은 getStatus() 로 상태 코드를 읽는다', () => {
    expect(classifySopLlmError(new BadRequestException('bad')).kind).toBe(
      'invalid_request',
    );
    expect(classifySopLlmError(new NotFoundException('gone')).status).toBe(404);
  });

  it('Retry-After 헤더를 ms 로 읽는다', () => {
    const err = apiError(429, 'rate limit', {
      headers: { 'retry-after': '3' },
    });
    expect(classifySopLlmError(err)).toEqual({
      kind: 'rate_limit',
      status: 429,
      retryAfterMs: 3000,
    });
  });

  it('Retry-After 가 없으면 retryAfterMs 는 null 이다', () => {
    expect(
      classifySopLlmError(apiError(429, 'rate limit')).retryAfterMs,
    ).toBeNull();
  });
});
