import type { OpFailure, OpRefusal } from './integration-ops.types.js';

/**
 * 전송 라이브러리(nodemailer)의 오류를 「나갔는지」와 「서버가 거절했는지」로 나눈다. 분류표의 정본은
 * [CLE-NODE-INT-COMMON-OPS-MSG] 「실패 분류」다.
 *
 * 오류의 필드(`code` · `command` · `responseCode` · `timeoutType` · `syscall`)만 본다. 문구는 보지 않는다. 라이브러리
 * 버전이 바뀌면 문구로 정한 분류가 조용히 틀린다. 필드로 단계를 알 수 없으면 나갔다고 본다.
 */

export type SmtpFailureOutcome = Pick<OpFailure, 'requestSent' | 'refused'>;

const NOT_SENT: SmtpFailureOutcome = { requestSent: false };

/** 로그인 전에 끝나는 시한. `SOCKET_TIMEOUT` 은 본문을 보낸 뒤일 수 있어 넣지 않는다. */
const CONNECT_PHASE_TIMEOUTS = new Set<unknown>([
  'CONNECT_TIMEOUT',
  'GREETING_TIMEOUT',
  'UPGRADE_TIMEOUT',
]);
const HELLO_COMMANDS = new Set<unknown>(['EHLO', 'HELO', 'LHLO']);
/** 소켓이 연결되기 전에만 나는 시스템 호출 오류. */
const CONNECT_SYSCALLS = new Set<unknown>(['connect', 'getaddrinfo']);

/** 소켓을 열지 못했다고 표시한 오류. 우리가 넘긴 `getSocket` 이 돌려준 오류라 필드 없이도 연결 전임을 안다. */
const notConnected = new WeakSet<object>();

export function markNotConnected(err: object): void {
  notConnected.add(err);
}

interface SmtpErrorFields {
  code?: unknown;
  command?: unknown;
  responseCode?: unknown;
  timeoutType?: unknown;
  syscall?: unknown;
  cause?: unknown;
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

function isMarkedNotConnected(err: SmtpErrorFields): boolean {
  return (
    notConnected.has(err) ||
    (isObject(err.cause) && notConnected.has(err.cause))
  );
}

function endedBeforeLogin(
  err: SmtpErrorFields,
  contentStarted: boolean,
): boolean {
  if (isMarkedNotConnected(err)) return true;
  if (err.code === 'EDNS' || CONNECT_SYSCALLS.has(err.syscall)) return true;
  if (CONNECT_PHASE_TIMEOUTS.has(err.timeoutType)) return true;
  if (HELLO_COMMANDS.has(err.command)) return true;
  if (err.code === 'ETLS') return true;
  // 인사말 거절과 전송 도중의 뜻밖의 응답은 필드가 같다. 메일 내용을 읽기 시작했는지로 가른다.
  return err.code === 'EPROTOCOL' && err.command === 'CONN' && !contentStarted;
}

function refusalOf({
  code,
  responseCode,
}: SmtpErrorFields): OpRefusal | undefined {
  if (code !== 'EAUTH' && code !== 'EENVELOPE' && code !== 'EMESSAGE') {
    return undefined;
  }
  const final = code === 'EAUTH' ? 'auth' : 'permanent';
  // 응답 코드가 없으면 라이브러리가 보내기 전에 거절했다(주소 형식, 서버가 알린 크기 한도, 자격 증명 누락).
  if (typeof responseCode !== 'number') return final;
  if (responseCode >= 500 && responseCode < 600) return final;
  return responseCode >= 400 && responseCode < 500 ? 'temporary' : undefined;
}

/**
 * `contentStarted` 는 전송 라이브러리가 메일 내용을 읽기 시작했는지다. 모르면 `true` 로 넘긴다. 접수됐을 수 있는 메일을
 * 나가지 않았다고 보지 않는다.
 */
export function classifySmtpFailure(
  err: unknown,
  contentStarted = true,
): SmtpFailureOutcome {
  if (!isObject(err)) return { requestSent: true };
  if (endedBeforeLogin(err, contentStarted)) return NOT_SENT;
  const refused = refusalOf(err);
  return refused ? { requestSent: true, refused } : { requestSent: true };
}
