import {
  DOCUMENT_ERROR_MESSAGES,
  DocumentError,
  documentErrorMessage,
  documentRetryAfterMs,
  isRetryableDocumentError,
  modelCall,
} from './document-error';

const failedModelCall = (message: string) =>
  modelCall(() => Promise.reject(new Error(message))).catch(
    (err: unknown) => err as Error,
  );

describe('documentErrorMessage', () => {
  it.each([
    'password',
    'corrupt',
    'too_many_pages',
    'timeout',
    'memory',
    'dimension_mismatch',
    'empty_vector',
  ] as const)('%s 는 정한 문구를 쓴다', (kind) => {
    expect(documentErrorMessage(new DocumentError(kind, '로그용 설명'))).toBe(
      DOCUMENT_ERROR_MESSAGES[kind],
    );
  });

  it('모델 호출의 에러는 LLM 서비스의 고정 문구로 바꾼다', async () => {
    expect(
      documentErrorMessage(await failedModelCall('401 invalid key sk-abc')),
    ).toBe('Authentication failed. Please check your API key.');
  });

  it('연결 테스트용 기본 문구는 쓰지 않는다', async () => {
    expect(
      documentErrorMessage(await failedModelCall('unexpected payload')),
    ).toBe(DOCUMENT_ERROR_MESSAGES.other);
  });

  it.each([
    ['파일 저장소', new Error('403 Forbidden: s3://bucket/key')],
    ['데이터베이스', new Error('connection timed out')],
    ['Error 가 아닌 값', 'boom'],
  ])(
    '%s 에러를 모델 설정 문제처럼 알리지 않고 원문도 담지 않는다',
    (_name, err) => {
      expect(documentErrorMessage(err)).toBe(DOCUMENT_ERROR_MESSAGES.other);
    },
  );
});

describe('isRetryableDocumentError', () => {
  it('문구가 정해진 에러는 설명에 재시도할 만한 말이 있어도 재시도하지 않는다', () => {
    expect(
      isRetryableDocumentError(new DocumentError('timeout', 'timed out')),
    ).toBe(false);
  });

  it.each([
    ['Request timed out after 60000ms', true],
    ['503 service unavailable', true],
    ['fetch failed', true],
    ['401 unauthorized', false],
    ['unexpected payload', false],
  ])(
    '모델 호출의 에러 「%s」는 원문으로 판정한다',
    async (message, expected) => {
      expect(isRetryableDocumentError(await failedModelCall(message))).toBe(
        expected,
      );
    },
  );

  it('모델이 상태 코드로 알린 408 · 409 는 감싼 뒤에도 재시도한다', async () => {
    for (const status of [408, 409]) {
      const err = Object.assign(new Error('request failed'), { status });
      const wrapped = await modelCall(() => Promise.reject(err)).catch(
        (err_: unknown) => err_ as Error,
      );
      expect(isRetryableDocumentError(wrapped)).toBe(true);
    }
  });

  it('모델 호출이 아닌 일시 에러도 재시도한다', () => {
    expect(isRetryableDocumentError(new Error('read ECONNRESET'))).toBe(true);
  });
});

describe('documentRetryAfterMs', () => {
  const waitOf = async (retryAfter?: string) => {
    const err = Object.assign(new Error('429 Too Many Requests'), {
      headers: new Headers(retryAfter ? { 'retry-after': retryAfter } : {}),
    });
    return documentRetryAfterMs(
      await modelCall(() => Promise.reject(err)).catch(
        (err_: unknown) => err_ as Error,
      ),
    );
  };

  it('프로바이더가 알린 시간을 60초까지 지킨다', async () => {
    expect(await waitOf('20')).toBe(20_000);
    expect(await waitOf('3600')).toBe(60_000);
  });

  it('알린 시간이 없거나 모델 호출의 에러가 아니면 0 이다', async () => {
    expect(await waitOf()).toBe(0);
    expect(documentRetryAfterMs(new Error('read ECONNRESET'))).toBe(0);
  });
});

describe('modelCall', () => {
  it('성공한 결과를 그대로 돌려준다', async () => {
    await expect(modelCall(() => Promise.resolve([1]))).resolves.toEqual([1]);
  });

  it('원래 문구만 옮기고 응답 헤더가 든 원본은 붙이지 않는다', async () => {
    const original = Object.assign(new Error('boom'), {
      headers: { 'x-request-id': 'req-1' },
    });
    const thrown = await modelCall(() => Promise.reject(original)).catch(
      (err: unknown) => err,
    );

    expect(thrown).toMatchObject({ message: 'boom' });
    expect(thrown).not.toHaveProperty('cause');
    expect(thrown).not.toHaveProperty('headers');
  });
});
