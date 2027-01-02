import { createServer, type AddressInfo, type Server, Socket } from 'node:net';
import { restoreEnvAfterEach } from '../../shared/testing/env';
import {
  verifySmtpConnection,
  type SmtpTestTarget,
} from './smtp-connection-test';

/** 이 프로세스의 가짜 SMTP 서버와 실제 nodemailer 로 본다. 외부로 나가지 않는다. */
describe('verifySmtpConnection (실제 nodemailer)', () => {
  let server: Server;
  let target: SmtpTestTarget;
  /** EHLO 에 답할지. 끄면 인사만 하고 답하지 않는다. */
  let answers = true;
  const open = new Set<Socket>();
  restoreEnvAfterEach('ALLOW_PRIVATE_HOST_TARGETS');

  beforeAll(async () => {
    server = createServer((socket) => {
      open.add(socket);
      socket.on('close', () => open.delete(socket));
      socket.on('error', () => undefined);
      socket.write('220 test ESMTP\r\n');
      socket.on('data', (chunk) => {
        const line = chunk.toString('utf8').toUpperCase();
        if (!answers) return;
        if (line.startsWith('EHLO')) {
          socket.write('250-test\r\n250 AUTH PLAIN\r\n');
        } else if (line.startsWith('AUTH')) {
          const ok = line.includes(
            Buffer.from('\0user\0right').toString('base64').toUpperCase(),
          );
          socket.write(ok ? '235 ok\r\n' : '535 bad credentials\r\n');
        } else if (line.startsWith('QUIT')) {
          socket.end('221 bye\r\n');
        }
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    target = {
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      secure: 'none',
      username: 'user',
      password: 'right',
    };
  });

  beforeEach(() => {
    answers = true;
  });

  afterAll(async () => {
    for (const socket of open) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });

  // 사설망 허용 여부에 따라 소켓을 여는 함수가 다르다. 둘 다 이 함수가 소켓을 닫을 수 있어야 한다.
  describe.each(['true', undefined])(
    'ALLOW_PRIVATE_HOST_TARGETS=%s',
    (allow) => {
      beforeEach(() => {
        if (allow === undefined) delete process.env.ALLOW_PRIVATE_HOST_TARGETS;
        else process.env.ALLOW_PRIVATE_HOST_TARGETS = allow;
      });

      it('로그인까지 되면 성공한다', async () => {
        await expect(verifySmtpConnection(target)).resolves.toBeUndefined();
      });

      it('로그인이 거절되면 서버의 답으로 실패한다', async () => {
        await expect(
          verifySmtpConnection({ ...target, password: 'wrong' }),
        ).rejects.toThrow('535');
      });

      it('전체 시간을 넘으면 연결을 닫고 시간 초과로 실패한다', async () => {
        answers = false;
        const connected = new Promise<Socket>((resolve) =>
          server.once('connection', resolve),
        );

        const outcome = verifySmtpConnection(target, 300);
        const closed = connected.then(
          (socket) => new Promise((resolve) => socket.once('close', resolve)),
        );

        await expect(outcome).rejects.toThrow('SMTP connection test timed out');
        await closed;
      });
    },
  );
});
