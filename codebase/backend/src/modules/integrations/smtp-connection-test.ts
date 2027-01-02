import { lookup } from 'node:dns';
import type { Socket } from 'node:net';
import { createTransport } from 'nodemailer';
import {
  createSmtpGetSocket,
  type SmtpGetSocket,
} from '../../common/utils/ssrf/socket-adapters';
import { guardedSmtpGetSocket } from '../../nodes/integration/send-email/smtp-host-guard';

/** 연결 · 인사 · 무응답 하나하나의 상한(ms). */
const SMTP_TEST_STEP_TIMEOUT_MS = 10_000;

/**
 * 연결부터 로그인까지 전체의 상한(ms). nodemailer 의 타임아웃 셋은 단계마다 따로 세어서 합계를 묶지 못한다. 앞선 host
 * 검사의 lookup(약 5초)을 더해도 연결 테스트 하나의 상한인 약 31초(`connection-test-queue.ts`)를 넘지 않는 값이다.
 */
export const SMTP_TEST_TOTAL_TIMEOUT_MS = 20_000;

export interface SmtpTestTarget {
  host: string;
  port: number;
  secure: 'none' | 'starttls' | 'tls';
  username: string;
  password: string;
}

/**
 * SMTP 서버에 연결해 로그인까지 확인한다. 실패하면 던진다. 전체 시간이 `totalTimeoutMs` 를 넘으면 소켓을 닫고 시간 초과
 * 오류를 던진다. 먼저 응답하고 연결을 남겨 두는 방식이 아니라서 반환한 뒤에는 대화가 이어지지 않는다.
 *
 * 소켓을 닫으려면 이 함수가 소켓을 들고 있어야 한다. `transporter.close()` 는 `verify()` 가 연 연결을 닫지 않는다. 그래서
 * 사설망을 허용한 설치(`guardedSmtpGetSocket()` 이 `undefined`)에서도 소켓을 직접 연다. 이때 이름은 OS 해석기로 풀어서
 * nodemailer 가 직접 푸는 Send Email 노드와 결과가 다를 수 있다.
 */
export async function verifySmtpConnection(
  target: SmtpTestTarget,
  totalTimeoutMs = SMTP_TEST_TOTAL_TIMEOUT_MS,
): Promise<void> {
  const openSocket: SmtpGetSocket =
    guardedSmtpGetSocket() ?? createSmtpGetSocket(lookup);
  let socket: Socket | undefined;
  let timedOut = false;

  const transporter = createTransport({
    host: target.host,
    port: target.port,
    secure: target.secure === 'tls',
    requireTLS: target.secure === 'starttls',
    auth: { user: target.username, pass: target.password },
    connectionTimeout: SMTP_TEST_STEP_TIMEOUT_MS,
    greetingTimeout: SMTP_TEST_STEP_TIMEOUT_MS,
    socketTimeout: SMTP_TEST_STEP_TIMEOUT_MS,
    getSocket: ((options, callback) =>
      openSocket(options, (err, opened) => {
        socket = opened?.connection;
        if (timedOut) {
          socket?.destroy();
          callback(smtpTestTimeoutError());
          return;
        }
        callback(err, opened);
      })) satisfies SmtpGetSocket,
  });
  const timer = setTimeout(() => {
    timedOut = true;
    socket?.destroy();
  }, totalTimeoutMs);
  try {
    await transporter.verify();
  } catch (err) {
    // 소켓을 닫으면 nodemailer 는 「연결이 끊겼다」 로 실패한다. 실제 이유로 바꾼다.
    throw timedOut ? smtpTestTimeoutError() : err;
  } finally {
    clearTimeout(timer);
    transporter.close();
  }
}

function smtpTestTimeoutError(): Error {
  return new Error('SMTP connection test timed out');
}
