import {
  createServer,
  type AddressInfo,
  type Server,
  type Socket,
} from 'node:net';

/**
 * 이메일 전송 시험이 쓰는 가짜 SMTP 서버. loopback 에 뜨고 밖으로 아무것도 보내지 않는다. 실제 nodemailer 가 이 서버와
 * SMTP 대화를 한다. 응답을 단계마다 바꿔 거절 · 끊김 · 무응답을 재현한다.
 *
 * loopback 은 사설망 차단에 걸리므로 시험에서 `ALLOW_PRIVATE_HOST_TARGETS=true` 로 둔다.
 */

/** 응답 한 줄. `close` 는 답하지 않고 연결을 끊고 `silent` 는 답하지 않고 연결을 둔다. */
export type SmtpAnswer = { say: string } | 'close' | 'silent';

export interface FakeSmtpScript {
  greeting?: SmtpAnswer;
  /** 명령 한 줄의 응답. `undefined` 면 정상 응답이다. */
  onCommand?: (line: string) => SmtpAnswer | undefined;
  /** 본문을 다 받은 뒤의 응답. 없으면 접수한다. */
  onMessage?: () => SmtpAnswer;
}

export interface FakeSmtpServer {
  host: string;
  port: number;
  /** 받은 연결 수. */
  connections: () => number;
  /** 받은 명령 줄(본문 제외). */
  commands: () => string[];
  /** 끝(`.`)까지 받은 메시지 원문. */
  messages: () => string[];
  close: () => Promise<void>;
}

function verbOf(line: string): string {
  return line.split(' ')[0].toUpperCase();
}

function defaultReply(line: string): string {
  switch (verbOf(line)) {
    case 'EHLO':
      return '250-fake.test\r\n250 AUTH PLAIN';
    case 'AUTH':
      return '235 authenticated';
    case 'DATA':
      return '354 go ahead';
    case 'QUIT':
      return '221 bye';
    default:
      return '250 ok';
  }
}

export async function startFakeSmtpServer(
  script: FakeSmtpScript = {},
): Promise<FakeSmtpServer> {
  const commands: string[] = [];
  const messages: string[] = [];
  const sockets = new Set<Socket>();
  let connections = 0;

  const answer = (socket: Socket, reply: SmtpAnswer): void => {
    if (reply === 'close') socket.destroy();
    else if (reply !== 'silent') socket.write(`${reply.say}\r\n`);
  };

  const server: Server = createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    let buffer = '';
    let content: string[] | null = null;
    answer(socket, script.greeting ?? { say: '220 fake.test ESMTP' });
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let end: number;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (content) {
          if (line !== '.') {
            content.push(line);
            continue;
          }
          messages.push(content.join('\r\n'));
          content = null;
          answer(socket, script.onMessage?.() ?? { say: '250 queued' });
          continue;
        }
        commands.push(line);
        const reply = script.onCommand?.(line) ?? { say: defaultReply(line) };
        answer(socket, reply);
        if (
          verbOf(line) === 'DATA' &&
          typeof reply === 'object' &&
          reply.say.startsWith('354')
        ) {
          content = [];
        }
        if (verbOf(line) === 'QUIT') socket.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    host: '127.0.0.1',
    port: (server.address() as AddressInfo).port,
    connections: () => connections,
    commands: () => [...commands],
    messages: () => [...messages],
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** 가짜 서버로 보내는 이메일 통합의 자격 증명. 값은 이 시험에서만 쓴다. */
export function fakeSmtpCredentials(
  server: Pick<FakeSmtpServer, 'host' | 'port'>,
): Record<string, unknown> {
  return {
    host: server.host,
    port: server.port,
    secure: 'none',
    username: 'mailer',
    password: 'test-only-password',
    default_from: 'Shop <shop@example.com>',
  };
}
