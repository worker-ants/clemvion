import { createHash } from 'node:crypto';
import { createTransport, type Transporter } from 'nodemailer';
import type Mail from 'nodemailer/lib/mailer';
import type { SmtpGetSocket } from '../../../common/utils/ssrf/socket-adapters.js';
import { guardedSmtpGetSocket } from '../send-email/smtp-host-guard.js';
import { markNotConnected } from './smtp-failure.js';

/** 이메일 통합(`service_type=email`)의 자격 증명. */
export interface SmtpCredentials {
  host: string;
  port: number;
  secure: 'none' | 'starttls' | 'tls';
  username: string;
  password: string;
  default_from: string;
}

const SMTP_FIELDS: readonly (keyof SmtpCredentials)[] = [
  'host',
  'port',
  'secure',
  'username',
  'password',
  'default_from',
];

/** 비어 있는 필수 자격 증명 이름. 비어 있지 않은 목록이면 보내지 않는다. */
export function missingSmtpFields(creds: Partial<SmtpCredentials>): string[] {
  return SMTP_FIELDS.filter(
    (field) =>
      creds[field] === undefined ||
      creds[field] === null ||
      (creds[field] as unknown) === '',
  );
}

export interface SmtpSendInfo {
  messageId?: string;
  accepted?: string[];
  rejected?: string[];
}

export type SmtpSendResult =
  | { ok: true; info: SmtpSendInfo }
  /** `contentStarted` 는 메일 내용을 읽기 시작한 뒤의 오류인지다. */
  | { ok: false; error: unknown; contentStarted: boolean };

interface PooledTransport {
  transporter: Transporter;
  credentialHash: string;
}

/**
 * SMTP 연결 풀([CLE-NODE-INT-COMMON-OPS-MSG] 「SMTP 연결 풀」). 통합마다 transport 를 하나 두고 연결을 다시 쓴다. 보낼
 * 때마다 자격 증명의 해시를 견주고 바뀌었으면 새로 만든다. 메일 내용은 남기지 않는다.
 */
export class SmtpTransportPool {
  private readonly transports = new Map<string, PooledTransport>();

  /**
   * 메일 한 통을 보낸다. 실패는 던지지 않고 돌려준다. `signal` 이 끊기면 그 메일을 보내던 연결만 닫는다. 이 메서드는 다시
   * 보내지 않는다. nodemailer 는 메일 내용을 한 바이트도 읽기 전에 끊긴 연결에서만 새 연결로 다시 시도한다.
   */
  async send(
    integrationId: string,
    credentials: SmtpCredentials,
    mail: Mail.Options,
    signal?: AbortSignal,
  ): Promise<SmtpSendResult> {
    const probe = new ContentProbe();
    try {
      const transporter = this.resolve(integrationId, credentials);
      const info = (await transporter.sendMail({
        ...mail,
        from: credentials.default_from,
        // 스키마에 `path` 를 두지 않는 것에 더해 라이브러리에서도 파일 · URL 로 첨부를 읽지 못하게 막는다.
        disableFileAccess: true,
        disableUrlAccess: true,
        ...(signal ? { signal } : {}),
        [PROBE_KEY]: probe,
      } as Mail.Options)) as SmtpSendInfo;
      return { ok: true, info };
    } catch (err) {
      return { ok: false, error: err, contentStarted: probe.started };
    }
  }

  /** 통합 하나의 연결을 닫는다. 다음 전송이 새로 연결한다. */
  invalidate(integrationId: string): void {
    const pooled = this.transports.get(integrationId);
    if (!pooled) return;
    this.transports.delete(integrationId);
    closeQuietly(pooled.transporter);
  }

  /** 모든 연결을 닫는다. 닫은 뒤에 보내면 새로 연결한다. */
  close(): void {
    const pooled = [...this.transports.values()];
    this.transports.clear();
    for (const { transporter } of pooled) closeQuietly(transporter);
  }

  private resolve(
    integrationId: string,
    credentials: SmtpCredentials,
  ): Transporter {
    const credentialHash = hashCredentials(credentials);
    const existing = this.transports.get(integrationId);
    if (existing?.credentialHash === credentialHash) {
      return existing.transporter;
    }
    if (existing) closeQuietly(existing.transporter);

    const transporter = createTransport({
      host: credentials.host,
      port: credentials.port,
      secure: credentials.secure === 'tls',
      requireTLS: credentials.secure === 'starttls',
      auth: { user: credentials.username, pass: credentials.password },
      pool: true,
      maxConnections: 3,
      maxMessages: 100,
      // 연결할 때 푼 주소를 공용 대역표로 다시 본다. 우회 플래그가 켜져 있으면 undefined 라 nodemailer 가 직접 연결한다.
      getSocket: markingGetSocket(),
    }) as Transporter;
    transporter.use('stream', watchContent);
    this.transports.set(integrationId, { transporter, credentialHash });
    return transporter;
  }
}

/** 소켓을 열지 못한 오류에 표시를 남긴다. 실패 분류가 「연결 전」임을 필드 없이도 안다. */
function markingGetSocket(): SmtpGetSocket | undefined {
  const getSocket = guardedSmtpGetSocket();
  if (!getSocket) return undefined;
  return (options, callback) =>
    getSocket(options, (err, socket) => {
      if (err) markNotConnected(err);
      callback(err, socket);
    });
}

/**
 * 메일 내용을 읽기 시작했는지 본다. nodemailer 는 로그인을 마친 연결에서만 내용 스트림을 만들고 서버가 `DATA` 를 받아들인
 * 뒤에 읽는다. 라이브러리도 다시 시도할지를 같은 값(`readableDidRead`)으로 정한다.
 */
class ContentProbe {
  private content: { readableDidRead: boolean } | undefined;

  watch(content: { readableDidRead: boolean }): void {
    this.content = content;
  }

  get started(): boolean {
    return this.content?.readableDidRead ?? false;
  }
}

/** 메일마다 넘기는 {@link ContentProbe} 의 자리. nodemailer 는 모르는 메일 옵션을 `mail.data` 에 그대로 둔다. */
const PROBE_KEY = 'clemvionContentProbe';

const watchContent: Parameters<Transporter['use']>[1] = (mail, done) => {
  const probe = (mail.data as unknown as Record<string, unknown>)[PROBE_KEY];
  if (probe instanceof ContentProbe) {
    const { message } = mail;
    const createReadStream = message.createReadStream.bind(
      message,
    ) as typeof message.createReadStream;
    message.createReadStream = (options) => {
      const content = createReadStream(options);
      probe.watch(content);
      return content;
    };
  }
  done();
};

function closeQuietly(transporter: Transporter): void {
  try {
    transporter.close();
  } catch {
    // 이미 닫힌 transport 다. 닫기의 실패는 결과를 바꾸지 않는다.
  }
}

function hashCredentials(credentials: SmtpCredentials): string {
  const fingerprint = SMTP_FIELDS.map((field) => credentials[field]).join('|');
  return createHash('sha256').update(fingerprint).digest('hex');
}
