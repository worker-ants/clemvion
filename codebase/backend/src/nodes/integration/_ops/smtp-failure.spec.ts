import { classifySmtpFailure, markNotConnected } from './smtp-failure';

function smtpError(fields: Record<string, unknown>, message = 'x'): Error {
  return Object.assign(new Error(message), fields);
}

// nodemailer 10 이 싣는 필드 조합이다. 실제 서버와의 대화는 `email-operation.spec.ts` 가 본다.
describe('classifySmtpFailure', () => {
  it.each([
    ['host 를 찾지 못함', { code: 'EDNS', command: 'CONN' }],
    [
      '연결 거부',
      {
        code: 'ESOCKET',
        originalCode: 'ECONNREFUSED',
        syscall: 'connect',
        command: 'CONN',
      },
    ],
    [
      '연결 시한',
      { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'CONNECT_TIMEOUT' },
    ],
    [
      '인사말 시한',
      { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'GREETING_TIMEOUT' },
    ],
    [
      'TLS 전환 시한',
      { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'UPGRADE_TIMEOUT' },
    ],
    ['TLS 를 맺지 못함', { code: 'ETLS', command: 'CONN' }],
    ['EHLO 거절', { code: 'ECONNECTION', command: 'EHLO', responseCode: 550 }],
    ['HELO 거절', { code: 'EPROTOCOL', command: 'HELO', responseCode: 550 }],
    ['STARTTLS 거절', { code: 'ETLS', command: 'STARTTLS', responseCode: 454 }],
  ])('%s 은 나가지 않았다', (_label, fields) => {
    expect(classifySmtpFailure(smtpError(fields))).toEqual({
      requestSent: false,
    });
  });

  it('인사말 거절과 뜻밖의 응답은 필드가 같아 내용을 읽기 시작했는지로 가른다', () => {
    const err = smtpError({
      code: 'EPROTOCOL',
      command: 'CONN',
      responseCode: 421,
    });
    expect(classifySmtpFailure(err, false)).toEqual({ requestSent: false });
    expect(classifySmtpFailure(err, true)).toEqual({ requestSent: true });
    // 모르면 나갔다고 본다.
    expect(classifySmtpFailure(err)).toEqual({ requestSent: true });
  });

  it('소켓을 열지 못했다고 표시한 오류는 필드가 없어도 나가지 않았다', () => {
    const err = new Error('resolver exploded');
    expect(classifySmtpFailure(err)).toEqual({ requestSent: true });
    markNotConnected(err);
    expect(classifySmtpFailure(err)).toEqual({ requestSent: false });
    expect(classifySmtpFailure(new Error('wrapped', { cause: err }))).toEqual({
      requestSent: false,
    });
  });

  it.each([
    [{ code: 'EAUTH', command: 'AUTH PLAIN', responseCode: 535 }, 'auth'],
    [{ code: 'EAUTH', command: 'API' }, 'auth'],
    [{ code: 'EAUTH', command: 'AUTH PLAIN', responseCode: 454 }, 'temporary'],
    [
      { code: 'EENVELOPE', command: 'MAIL FROM', responseCode: 451 },
      'temporary',
    ],
    [
      { code: 'EENVELOPE', command: 'MAIL FROM', responseCode: 550 },
      'permanent',
    ],
    [{ code: 'EENVELOPE', command: 'RCPT TO', responseCode: 450 }, 'temporary'],
    [{ code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550 }, 'permanent'],
    [{ code: 'EENVELOPE', command: 'DATA', responseCode: 554 }, 'permanent'],
    [{ code: 'EENVELOPE', command: 'API' }, 'permanent'],
    [{ code: 'EMESSAGE', command: 'DATA', responseCode: 421 }, 'temporary'],
    [{ code: 'EMESSAGE', command: 'DATA', responseCode: 552 }, 'permanent'],
    [{ code: 'EMESSAGE', command: 'MAIL FROM' }, 'permanent'],
  ])('서버가 답한 거절 %j 은 %s 다', (fields, refused) => {
    expect(classifySmtpFailure(smtpError(fields))).toEqual({
      requestSent: true,
      refused,
    });
  });

  it.each([
    ['응답 없이 끊김', { code: 'ECONNECTION', command: 'CONN' }],
    [
      '연결한 뒤 응답 시한',
      { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'SOCKET_TIMEOUT' },
    ],
    [
      '단계를 알 수 없는 421',
      { code: 'ECONNECTION', command: 'CONN', responseCode: 421 },
    ],
    [
      '연결한 뒤 소켓 오류',
      { code: 'ESOCKET', command: 'CONN', syscall: 'read' },
    ],
    [
      '거절이 아닌 응답 코드',
      { code: 'EMESSAGE', command: 'DATA', responseCode: 354 },
    ],
    ['필드가 없는 예외', {}],
  ])('%s 은 결과를 알 수 없다', (_label, fields) => {
    expect(classifySmtpFailure(smtpError(fields))).toEqual({
      requestSent: true,
    });
  });

  it('Error 가 아닌 값도 결과를 알 수 없다', () => {
    expect(classifySmtpFailure('boom')).toEqual({ requestSent: true });
    expect(classifySmtpFailure(undefined)).toEqual({ requestSent: true });
  });
});
