import { ConfigService } from '@nestjs/config';
import { Logger, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { EntityManager, Repository } from 'typeorm';
import { SecretStore } from './entities/secret-store.entity';
import {
  SecretResolverService,
  SecretWorkspaceMismatchError,
} from './secret-resolver.service';

/**
 * 단위 테스트 — DB 접근은 in-memory Map 으로 stub.
 *
 * 실 DB 통합 테스트는 e2e 의 secret-store 시나리오에서 검증.
 */

type Row = SecretStore;

/** 마지막으로 실행된 delete 쿼리의 조건문·바인딩 값 — 쿼리 **형태**를 단언하기 위한 관측점. */
interface LastDeleteQuery {
  condition?: string;
  pattern?: string;
}

type InMemoryRepository = Repository<SecretStore> & {
  _dump: () => unknown;
  _lastDeleteQuery: LastDeleteQuery;
};

function createInMemoryRepository(): InMemoryRepository {
  const store = new Map<string, Row>();
  const lastDeleteQuery: LastDeleteQuery = {};
  const repo = {
    async findOne({ where }: { where: { ref: string } }): Promise<Row | null> {
      return store.get(where.ref) ?? null;
    },
    async insert(row: Partial<Row>): Promise<void> {
      if (!row.ref) throw new Error('ref required');
      store.set(row.ref, {
        ref: row.ref,
        workspaceId: row.workspaceId!,
        encrypted: row.encrypted as Buffer,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    },
    async update(where: { ref: string }, patch: Partial<Row>): Promise<void> {
      const existing = store.get(where.ref);
      if (!existing) return;
      store.set(where.ref, { ...existing, ...patch });
    },
    async delete(where: { ref: string }): Promise<void> {
      store.delete(where.ref);
    },
    async count({ where }: { where: { ref: string } }): Promise<number> {
      return store.has(where.ref) ? 1 : 0;
    },
    createQueryBuilder() {
      const qb = {
        _lastPrefix: undefined as string | undefined,
        delete() {
          return this;
        },
        where(condition: string, params: { prefix: string }) {
          lastDeleteQuery.condition = condition;
          lastDeleteQuery.pattern = params.prefix;
          // `prefix` 파라미터는 'secret://...%' 형식 — 끝의 '%' 를 제거해 startsWith 로 비교.
          //
          // **이 치환이 SQL `LIKE` 와 동치인 것은 나머지에 메타문자가 없을 때뿐이다.**
          // Postgres 는 `_` 를 임의 1글자, `%` 를 임의 문자열로 해석하므로, 메타문자가
          // 섞인 패턴에서 `startsWith` 는 실제보다 **적게** 지운다 — 즉 mock 이
          // 과다삭제를 조용히 감춘다. 그 전제는 `deleteByPrefix` 의 입력 거부 가드가
          // 세워 주므로, **여기서 전제를 직접 단언**한다. 가드가 사라지면 이 스위트가
          // 조용히 GREEN 으로 남는 대신 아래 throw 로 그 사실이 드러난다.
          //
          // LIKE 해석기를 여기 구현하지 않는 이유: 테스트가 DB 를 흉내 내다 틀릴 새 위험을
          // 만든다. 실제 와일드카드 의미론은 실 Postgres 가 고정한다
          // (`test/secret-store-like-prefix.e2e-spec.ts`).
          const literalPart = params.prefix.replace(/%$/, '');
          if (/[%_\\]/.test(literalPart)) {
            // **문구는 서비스 가드의 에러와 겹치지 않아야 한다.** 가드 쪽 메시지에도 있는
            // 단어(`메타문자`)를 여기 쓰면, 가드를 지우는 회귀가 와도 위 `toThrow(/메타문자/)`
            // 단언들이 이 mock 의 throw 로 **그대로 충족돼** 스위트가 GREEN 으로 남는다
            // (실측: 그 문구로 처음 작성했다가 가드 제거 뮤턴트가 47/47 통과했다).
            throw new Error(
              'in-memory repository mock: LIKE 와일드카드가 섞인 패턴은 startsWith 로 ' +
                `모사할 수 없습니다 (받음: "${params.prefix}"). deleteByPrefix 의 입력 ` +
                '거부 가드가 사라졌는지 확인하세요 — 실 Postgres 는 이 패턴에서 의도보다 ' +
                '넓게 삭제합니다.',
            );
          }
          this._lastPrefix = literalPart;
          return this;
        },
        async execute() {
          let n = 0;
          for (const k of store.keys()) {
            if (qb._lastPrefix !== undefined && k.startsWith(qb._lastPrefix)) {
              store.delete(k);
              n++;
            }
          }
          return { affected: n };
        },
      };
      return qb;
    },
    // helper for tests
    _dump: () => Array.from(store.entries()),
    _lastDeleteQuery: lastDeleteQuery,
  } as unknown as InMemoryRepository;
  return repo;
}

function createConfigService(key: string | undefined): ConfigService {
  return {
    get: (path: string) => (path === 'llm.encryptionKey' ? key : undefined),
  } as unknown as ConfigService;
}

const validKey = randomBytes(32).toString('hex');

describe('SecretResolverService', () => {
  describe('onModuleInit', () => {
    it('정상 — 64-char hex 키', () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      expect(() => svc.onModuleInit()).not.toThrow();
    });

    it('실패 — ENCRYPTION_KEY 미설정', () => {
      const origEnv = process.env.ENCRYPTION_KEY;
      delete process.env.ENCRYPTION_KEY;
      try {
        const svc = new SecretResolverService(
          createInMemoryRepository(),
          createConfigService(undefined),
        );
        expect(() => svc.onModuleInit()).toThrow(/ENCRYPTION_KEY is not set/);
      } finally {
        if (origEnv !== undefined) process.env.ENCRYPTION_KEY = origEnv;
      }
    });

    it('정상 — 임의 길이 문자열 키도 SHA-256 derive 로 부팅 통과', () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService('not-hex-passphrase'),
      );
      expect(() => svc.onModuleInit()).not.toThrow();
    });
  });

  describe('round-trip store/resolve', () => {
    it('정상 — store 후 resolve 로 plaintext 복구', async () => {
      const repo = createInMemoryRepository();
      const svc = new SecretResolverService(
        repo,
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/bot-token';
      await svc.store(ref, 'ws-1', '1234567890:AAAAA');
      const result = await svc.resolve(ref);
      expect(result).toBe('1234567890:AAAAA');
    });

    it('실패 — 미존재 ref 는 NotFoundException', async () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      await expect(
        svc.resolve('secret://triggers/abc/missing'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    // 어댑터 실패 원문으로 화면에 보이는 필드(`chat_channel_last_error`)에 저장될 수 있다. 참조는
    // 내부 저장 위치라 메시지에 싣지 않고 서버 로그에만 남긴다([시크릿 저장소 「규칙」](CLE-INT-SECRET#규칙)
    // 18, 응답 비노출은 규칙 4, NERV Task `CLE-T-H0GF4K`).
    it('실패 — 미존재 메시지에 참조를 싣지 않고 로그에만 남긴다', async () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/missing';
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const err = await svc.resolve(ref).catch((err_: unknown) => err_);
        expect(err).toBeInstanceOf(NotFoundException);
        expect((err as Error).message).toBe('Secret not found');
        expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
          ref,
        );
      } finally {
        warn.mockRestore();
      }
    });

    it('실패 — 잘못된 ref 형식', async () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      await expect(svc.resolve('not-a-ref')).rejects.toThrow(
        /invalid ref format/,
      );
    });

    // CLE-T-CQDP71 · INT-SECRET 규칙 18: ref 자리에 평문 시크릿을 잘못 넘기면 형식 오류 메시지가
    // `chat_channel_last_error` 등에 저장될 수 있다. 메시지는 입력의 어떤 글자도 싣지 않고 길이와
    // 접두 일치 여부만 싣는다.
    it.each([
      ['평문 토큰', 'xoxb-1234567890-abcdefghij', false],
      ['접두는 맞고 형식이 틀린 ref', 'secret://BAD_SCOPE/x/y', true],
    ])(
      '형식 오류 메시지에 입력 앞부분을 싣지 않는다 — %s',
      async (_label, input, hasPrefix) => {
        const svc = new SecretResolverService(
          createInMemoryRepository(),
          createConfigService(validKey),
        );
        svc.onModuleInit();
        const err = await svc.resolve(input).then(
          () => null,
          (err_: unknown) => err_ as Error,
        );
        expect(err).toBeInstanceOf(Error);
        const message = err!.message;
        expect(message).toMatch(/invalid ref format/);
        expect(message).toContain(`input length=${input.length}`);
        expect(message).toContain(`has_scheme_prefix=${hasPrefix}`);
        // 입력의 앞 4자도 메시지에 없다(종전에는 앞 8자를 실었다).
        expect(message).not.toContain(input.slice(0, 4));
      },
    );

    it('실패 — store 시 중복 ref 면 throw', async () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/bot-token';
      await svc.store(ref, 'ws-1', 'a');
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const err = await svc
          .store(ref, 'ws-1', 'b')
          .then(() => null)
          .catch((err_: unknown) => err_);
        expect((err as Error).message).toMatch(/이미 존재/);
        // 같은 이유로 참조는 메시지가 아니라 로그에만 남긴다.
        expect((err as Error).message).not.toContain('secret://');
        expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
          ref,
        );
      } finally {
        warn.mockRestore();
      }
    });

    /**
     * `resolve()` catch 분기에 걸린 `eslint-disable-next-line preserve-caught-error`
     * 의 보안 불변식을 잠근다 — cause 를 보존하면 crypto 에러 상세가 Activity API 로
     * 노출된다(SS-SE-05, `#814` 근거). 메시지만 단언하면 vacuous 하다: disable 주석이
     * 실수로 지워지고 `throw new Error(msg, { cause: err })` 로 바뀌어도 메시지 단언은
     * 여전히 통과하기 때문이다 — 그래서 `cause` 부재를 **함께** 단언한다.
     */
    it('실패 — 복호화 실패(authTag 위조) 시 메시지만 노출되고 cause 는 보존되지 않는다', async () => {
      const repo = createInMemoryRepository();
      const svc = new SecretResolverService(
        repo,
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/bot-token';
      // 형식은 유효(IV 12B + ciphertext 4B + tag 16B)하지만 전부 0 — AES-GCM authTag
      // 검증이 반드시 실패해 decryptSecret 내부에서 crypto 상세 에러를 던진다.
      await repo.insert({
        ref,
        workspaceId: 'ws-1',
        encrypted: Buffer.alloc(12 + 4 + 16),
      });

      expect.assertions(3);
      try {
        await svc.resolve(ref);
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toBe('Secret decryption failed');
        expect((err as Error).cause).toBeUndefined();
      }
    });
  });

  describe('rotate', () => {
    it('정상 — 기존 ref 의 plaintext 를 newPlaintext 로 교체', async () => {
      const repo = createInMemoryRepository();
      const svc = new SecretResolverService(
        repo,
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/bot-token';
      await svc.store(ref, 'ws-1', 'old');
      await svc.rotate(ref, 'ws-1', 'new');
      expect(await svc.resolve(ref)).toBe('new');
      const row = await repo.findOne({ where: { ref } });
      expect(row?.workspaceId).toBe('ws-1');
    });

    it('정상 — 미존재 ref 는 UPSERT', async () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/bot-token.v2';
      await svc.rotate(ref, 'ws-1', 'fresh');
      expect(await svc.resolve(ref)).toBe('fresh');
    });

    // 트리거 설정 잠금을 쥔 트랜잭션 안에서 부르는 호출부(`TriggersService`)가 매니저를 넘긴다. 넘기지 않으면
    // 풀에서 연결을 하나 더 빌린다(NERV Task `CLE-T-M6PERB`, ai-review W1).
    describe('manager 를 넘기면 호출자의 트랜잭션 안에서 읽고 쓴다', () => {
      function managerOver(repo: Repository<SecretStore>): {
        manager: EntityManager;
        getRepository: jest.Mock;
      } {
        const getRepository = jest.fn(() => repo);
        return {
          manager: { getRepository } as unknown as EntityManager,
          getRepository,
        };
      }

      it('주입된 저장소를 건드리지 않고 매니저의 저장소로 쓴다', async () => {
        const injected = createInMemoryRepository();
        const inTx = createInMemoryRepository();
        const { manager, getRepository } = managerOver(inTx);
        const svc = new SecretResolverService(
          injected,
          createConfigService(validKey),
        );
        svc.onModuleInit();
        const ref = 'secret://triggers/abc/notification-signing';
        await svc.rotate(ref, 'ws-1', 'first', manager);
        await svc.rotate(ref, 'ws-1', 'second', manager);
        expect(getRepository).toHaveBeenCalledWith(SecretStore);
        // 두 번째 호출은 첫 호출이 같은 저장소에 넣은 행을 보고 갱신한다.
        expect(await inTx.findOne({ where: { ref } })).toMatchObject({
          ref,
          workspaceId: 'ws-1',
        });
        expect(await injected.findOne({ where: { ref } })).toBeNull();
      });

      it('다른 워크스페이스의 기존 행은 매니저로도 거부한다', async () => {
        const inTx = createInMemoryRepository();
        const { manager } = managerOver(inTx);
        const svc = new SecretResolverService(
          createInMemoryRepository(),
          createConfigService(validKey),
        );
        svc.onModuleInit();
        const ref = 'secret://triggers/abc/notification-signing';
        await svc.rotate(ref, 'ws-owner', 'owner', manager);
        const errorSpy = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        try {
          await expect(
            svc.rotate(ref, 'ws-other', 'attacker', manager),
          ).rejects.toBeInstanceOf(SecretWorkspaceMismatchError);
        } finally {
          errorSpy.mockRestore();
        }
        expect((await inTx.findOne({ where: { ref } }))?.workspaceId).toBe(
          'ws-owner',
        );
      });
    });

    // NERV Task `CLE-T-XYR067`. 종전엔 UPSERT 가 기존 행의 `workspace_id` 까지 호출자 값으로 덮어써서
    // 다른 워크스페이스의 참조로 rotate 하면 그 비밀과 소유가 함께 넘어갔다(CLE-T-M9QKKX 의 재현).
    it('실패 — 기존 행의 워크스페이스가 다르면 거부하고 값 · 소유를 바꾸지 않는다', async () => {
      const repo = createInMemoryRepository();
      const svc = new SecretResolverService(
        repo,
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/bot-token';
      await svc.store(ref, 'ws-owner', 'owner-token');
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      // `mockRestore()` 는 호출 기록까지 지우므로 복원 전에 옮겨 둔다.
      let logged: unknown[];
      try {
        await expect(
          svc.rotate(ref, 'ws-other', 'attacker-token'),
        ).rejects.toBeInstanceOf(SecretWorkspaceMismatchError);
        logged = errorSpy.mock.calls.map((call) => call[0]);
      } finally {
        errorSpy.mockRestore();
      }

      // 참조와 두 워크스페이스는 서버 로그에만 남고 평문은 남지 않는다.
      expect(logged).toHaveLength(1);
      expect(logged[0]).toEqual(expect.stringContaining(ref));
      expect(logged[0]).toEqual(expect.stringContaining('ws-owner'));
      expect(logged[0]).toEqual(expect.stringContaining('ws-other'));
      expect(logged[0]).not.toEqual(expect.stringContaining('attacker-token'));

      expect(await svc.resolve(ref)).toBe('owner-token');
      const row = await repo.findOne({ where: { ref } });
      expect(row?.workspaceId).toBe('ws-owner');
    });

    // 호출자가 이 메시지를 화면에 보이는 필드(`chat_channel_last_error`)에 저장할 수 있다. 참조도
    // 내부 저장 위치라 싣지 않는다(CLE-INT-SECRET 규칙 4).
    it('실패 메시지에 평문 · 참조 · 워크스페이스 id 를 싣지 않는다', async () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/bot-token';
      await svc.store(ref, 'ws-owner', 'owner-token');

      const err = await svc
        .rotate(ref, 'ws-other', 'attacker-token')
        .then(() => null)
        .catch((err_: unknown) => err_);

      expect(err).toBeInstanceOf(Error);
      const message = (err as Error).message;
      expect(message).not.toContain('secret://');
      expect(message).not.toContain('attacker-token');
      expect(message).not.toContain('owner-token');
      expect(message).not.toContain('ws-owner');
      expect(message).not.toContain('ws-other');
    });
  });

  // 평문이 문자열이 아니거나 비었거나 공백만 있으면 store · rotate 가 행을 만들거나 바꾸지 않고 throw 한다
  // (NERV Task `CLE-T-94Z6A5`). 생성 경로는 호출부 가드가 빠져 빈 시크릿을 먼저 저장한 뒤 프로바이더 호출에서
  // 실패했다. PATCH 경로도 필드만 뺐다면 `?? ''` 가 저장된 토큰을 빈 값으로 덮었을 것이다(R-CC-21). 저장소가
  // 마지막에 막는다.
  describe('빈 평문 거부', () => {
    const blankValues: Array<[string, unknown]> = [
      ['빈 문자열', ''],
      ['공백만', '   '],
      ['탭 · 줄바꿈만', '\t\n'],
      ['undefined', undefined],
      ['null', null],
      ['숫자', 12345],
    ];

    const newService = (repo = createInMemoryRepository()) => {
      const svc = new SecretResolverService(
        repo,
        createConfigService(validKey),
      );
      svc.onModuleInit();
      return { svc, repo };
    };

    const captureRejection = (promise: Promise<unknown>) =>
      promise.then(() => null).catch((err_: unknown) => err_);

    // 메시지는 고정 문구다. 호출자가 화면에 보이는 필드(`chat_channel_last_error`)에 저장할 수 있어 참조 ·
    // 워크스페이스를 싣지 않는다(CLE-INT-SECRET 규칙 4). 참조는 서버 로그에만 남긴다.
    const expectFixedMessageAndLoggedRef = (
      err: unknown,
      ref: string,
      warn: jest.SpiedFunction<Logger['warn']>,
    ) => {
      expect(err).toBeInstanceOf(Error);
      const message = (err as Error).message;
      expect(message).toMatch(/빈 값/);
      expect(message).not.toContain('secret://');
      expect(message).not.toContain('ws-1');
      expect(message).not.toContain('12345');
      expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
        ref,
      );
    };

    it.each(blankValues)(
      'store — %s 이면 throw 하고 행을 만들지 않는다',
      async (_label, value) => {
        const { svc, repo } = newService();
        const ref = 'secret://triggers/abc/bot-token';
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        try {
          const err = await captureRejection(
            svc.store(ref, 'ws-1', value as string),
          );
          expectFixedMessageAndLoggedRef(err, ref, warn);
          expect(await repo.findOne({ where: { ref } })).toBeNull();
        } finally {
          warn.mockRestore();
        }
      },
    );

    it.each(blankValues)(
      'rotate — 기존 행이 있으면 %s 으로 덮지 않는다',
      async (_label, value) => {
        const { svc, repo } = newService();
        const ref = 'secret://triggers/abc/bot-token';
        await svc.store(ref, 'ws-1', 'old-token');
        const before = await repo.findOne({ where: { ref } });
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        try {
          const err = await captureRejection(
            svc.rotate(ref, 'ws-1', value as string),
          );
          expectFixedMessageAndLoggedRef(err, ref, warn);
        } finally {
          warn.mockRestore();
        }
        const after = await repo.findOne({ where: { ref } });
        expect(after?.encrypted).toEqual(before?.encrypted);
        expect(await svc.resolve(ref)).toBe('old-token');
      },
    );

    it.each(blankValues)(
      'rotate — 미존재 ref 에 %s 이면 행을 만들지 않는다',
      async (_label, value) => {
        const { svc, repo } = newService();
        const ref = 'secret://triggers/abc/bot-token.v2';
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        try {
          const err = await captureRejection(
            svc.rotate(ref, 'ws-1', value as string),
          );
          expectFixedMessageAndLoggedRef(err, ref, warn);
          expect(await repo.findOne({ where: { ref } })).toBeNull();
        } finally {
          warn.mockRestore();
        }
      },
    );

    // 호출자의 트랜잭션 매니저를 받아도 저장소를 건드리기 전에 거부한다.
    it('rotate — manager 를 넘겨도 저장소를 읽거나 쓰기 전에 거부한다', async () => {
      const { svc } = newService();
      const getRepository = jest.fn();
      const manager = { getRepository } as unknown as EntityManager;
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const err = await captureRejection(
          svc.rotate('secret://triggers/abc/bot-token', 'ws-1', '', manager),
        );
        expect(err).toBeInstanceOf(Error);
      } finally {
        warn.mockRestore();
      }
      expect(getRepository).not.toHaveBeenCalled();
    });

    it('앞뒤 공백이 붙은 비지 않은 값은 그대로 저장한다 — 형식 판정은 호출부 몫이다', async () => {
      const { svc } = newService();
      const ref = 'secret://triggers/abc/bot-token';
      await svc.store(ref, 'ws-1', ' a ');
      expect(await svc.resolve(ref)).toBe(' a ');
    });
  });

  // 웹채팅 고객 식별 시크릿 교체(`WebChatIdentitySecretService.rotate`)가 트리거 설정 잠금을 쥔 트랜잭션 안에서 현재
  // 값을 읽어 직전 참조로 옮긴다(NERV Task `CLE-T-95Q05C`). 넘기지 않으면 풀에서 연결을 하나 더 빌린다.
  describe('resolve — manager', () => {
    it('manager 를 넘기면 주입된 저장소를 건드리지 않고 매니저의 저장소에서 읽는다', async () => {
      const injected = createInMemoryRepository();
      const inTx = createInMemoryRepository();
      const injectedFindOne = jest.spyOn(injected, 'findOne');
      const getRepository = jest.fn(() => inTx);
      const manager = { getRepository } as unknown as EntityManager;
      const svc = new SecretResolverService(
        injected,
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/identity-signing';
      await svc.rotate(ref, 'ws-1', 'in-tx', manager);

      await expect(svc.resolve(ref, manager)).resolves.toBe('in-tx');
      expect(getRepository).toHaveBeenCalledWith(SecretStore);
      expect(injectedFindOne).not.toHaveBeenCalled();
    });

    it('manager 의 저장소에 행이 없으면 NotFoundException 이다', async () => {
      const injected = createInMemoryRepository();
      const inTx = createInMemoryRepository();
      const manager = {
        getRepository: jest.fn(() => inTx),
      } as unknown as EntityManager;
      const svc = new SecretResolverService(
        injected,
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/identity-signing';
      await svc.store(ref, 'ws-1', 'only-injected');

      await expect(svc.resolve(ref, manager)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  // 알림 해제 뒤 정리(`NotificationSigningSecretService.deleteAfterUnset`)가 트리거 설정 잠금을 쥔 트랜잭션의 매니저를
  // 넘긴다(NERV Task `CLE-T-919WVA`). 넘기지 않으면 풀에서 연결을 하나 더 빌린다.
  describe('delete', () => {
    it('manager 를 넘기면 주입된 저장소를 건드리지 않고 매니저의 저장소에서 지운다', async () => {
      const injected = createInMemoryRepository();
      const inTx = createInMemoryRepository();
      const getRepository = jest.fn(() => inTx);
      const manager = { getRepository } as unknown as EntityManager;
      const svc = new SecretResolverService(
        injected,
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/notification-signing';
      await svc.rotate(ref, 'ws-1', 'in-tx', manager);
      await svc.store(ref, 'ws-1', 'injected');

      await svc.delete(ref, manager);

      expect(getRepository).toHaveBeenCalledWith(SecretStore);
      expect(await inTx.findOne({ where: { ref } })).toBeNull();
      expect(await injected.findOne({ where: { ref } })).not.toBeNull();
    });

    it('manager 가 없으면 주입된 저장소에서 지우고 미존재 ref 는 noop', async () => {
      const injected = createInMemoryRepository();
      const svc = new SecretResolverService(
        injected,
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/notification-signing';
      await svc.store(ref, 'ws-1', 'plain');
      await svc.delete(ref);
      await svc.delete(ref);
      expect(await injected.findOne({ where: { ref } })).toBeNull();
    });

    it('잘못된 ref 형식이면 형식 검사가 먼저 거부하고 어느 저장소도 건드리지 않는다', async () => {
      const injected = createInMemoryRepository();
      const injectedDelete = jest.spyOn(injected, 'delete');
      const getRepository = jest.fn();
      const manager = { getRepository } as unknown as EntityManager;
      const svc = new SecretResolverService(
        injected,
        createConfigService(validKey),
      );
      svc.onModuleInit();

      await expect(svc.delete('not-a-ref', manager)).rejects.toThrow(
        /invalid ref format/,
      );
      expect(getRepository).not.toHaveBeenCalled();
      expect(injectedDelete).not.toHaveBeenCalled();
    });
  });

  describe('deleteByPrefix', () => {
    it('정상 — prefix 매칭 건만 삭제, 나머지는 보존', async () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      await svc.store('secret://triggers/t1/bot-token', 'ws-1', 'a');
      await svc.store('secret://triggers/t1/inbound-signing', 'ws-1', 'b');
      await svc.store('secret://triggers/t2/bot-token', 'ws-1', 'c');

      const affected = await svc.deleteByPrefix('secret://triggers/t1/');
      expect(affected).toBe(2);
      // t1 의 두 ref 는 삭제됨
      await expect(
        svc.resolve('secret://triggers/t1/bot-token'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        svc.resolve('secret://triggers/t1/inbound-signing'),
      ).rejects.toBeInstanceOf(NotFoundException);
      // t2 의 ref 는 보존됨
      expect(await svc.resolve('secret://triggers/t2/bot-token')).toBe('c');
    });

    it('0건 매칭 시 affected=0 반환', async () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      await svc.store('secret://triggers/t1/bot-token', 'ws-1', 'a');

      const affected = await svc.deleteByPrefix('secret://triggers/t99/');
      expect(affected).toBe(0);
      // t1 의 ref 는 보존됨
      expect(await svc.resolve('secret://triggers/t1/bot-token')).toBe('a');
    });

    it('실패 — secret:// 로 시작하지 않는 prefix 는 throw', async () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      await expect(svc.deleteByPrefix('triggers/t1/')).rejects.toThrow(
        /secret:\/\//,
      );
    });

    /**
     * prefix 는 `LIKE` 패턴으로 쓰이므로 `%`·`_` 가 섞이면 **의도보다 넓게 지워진다**.
     * 삭제는 되돌릴 수 없어 방향이 나쁘다. 현재 호출부는 내부 생성 UUID 경로뿐이지만
     * 그 안전은 호출부 목록이 그대로일 때만 참이라 입력 자체를 거부한다.
     */
    it.each([
      ['%', 'secret://triggers/%/'],
      ['_', 'secret://triggers/t_/'],
      ['백슬래시(ESCAPE 절 도입 시 의미가 생긴다)', 'secret://triggers/t\\1/'],
      ['전체를 노리는 형태', 'secret://%'],
    ])('실패 — prefix 에 LIKE 메타문자 %s 는 throw', async (_label, prefix) => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      await expect(svc.deleteByPrefix(prefix)).rejects.toThrow(/메타문자/);
    });

    /**
     * 가드의 **존재 근거**("메타문자가 섞이면 실 DB 가 과다삭제한다")를 실행 가능하게
     * 만드는 두 축 중 이쪽 — "prefix 가 정말 `LIKE` 패턴으로 쓰이는가".
     *
     * 나머지 축(그래서 `_`·`%` 가 와일드카드로 해석된다)은 in-memory mock 이 `startsWith`
     * 라 재현할 수 없어 실 Postgres 가 맡는다
     * (`test/secret-store-like-prefix.e2e-spec.ts`). mock 에 LIKE 해석기를 넣는 대신
     * 축을 가른 이유는 그쪽이 **테스트가 DB 를 흉내 내다 틀릴** 새 위험을 만들기 때문이다.
     *
     * 이 단언이 두 축의 연결점이다 — e2e 가 증명한 사실이 이 코드에 적용되려면 쿼리가
     * `LIKE` 여야 하고 패턴이 `<prefix>%` 여야 한다. 쿼리가 `LIKE` 를 떠나거나 `ESCAPE`
     * 절이 붙으면 여기서 RED 가 나고, 그때는 e2e 의 전제도 다시 봐야 한다.
     */
    it('prefix 는 `ref LIKE :prefix` 로 바인딩된다 — e2e 가 고정한 과다삭제 전제의 연결점', async () => {
      const repo = createInMemoryRepository();
      const svc = new SecretResolverService(
        repo,
        createConfigService(validKey),
      );
      svc.onModuleInit();

      await svc.deleteByPrefix('secret://triggers/t1/');

      expect(repo._lastDeleteQuery.condition).toBe('ref LIKE :prefix');
      expect(repo._lastDeleteQuery.pattern).toBe('secret://triggers/t1/%');
      // `ESCAPE` 절이 **없다**는 것도 계약의 일부다. 붙는 순간 메타문자가 리터럴로
      // 바뀌어 가드의 전제(메타문자는 와일드카드로 해석된다)가 무효가 된다.
      expect(repo._lastDeleteQuery.condition).not.toMatch(/escape/i);
    });

    it('mock 이 자기 전제를 단언한다 — 메타문자 패턴에서 조용히 적게 지우지 않고 throw', () => {
      // 가드를 제거하는 회귀가 오면 메타문자 패턴이 이 mock 까지 내려온다. 그때
      // `startsWith` 는 아무 일 없다는 듯 **적게** 지워 스위트를 GREEN 으로 통과시킨다 —
      // 실 DB 의 동작과 정반대 방향이라 가장 나쁜 침묵이다. 그 침묵을 여기서 닫는다.
      const repo = createInMemoryRepository();
      expect(() =>
        repo
          .createQueryBuilder()
          .delete()
          .where('ref LIKE :prefix', { prefix: 'secret://triggers/t_/%' }),
      ).toThrow(/startsWith 로/);
    });

    it('통과 — 실제 호출부 형태(내부 생성 UUID 경로)는 그대로 동작한다', async () => {
      // 가드가 정상 경로까지 막으면 trigger 삭제가 조용히 실패한다 — 그 방향도 고정한다.
      const repo = createInMemoryRepository();
      const svc = new SecretResolverService(
        repo,
        createConfigService(validKey),
      );
      svc.onModuleInit();
      await svc.store(
        'secret://triggers/8f3c6b1a-0d2e-4a7e-9c1d-2f0e5a8b1234/token',
        'ws-1',
        'v',
      );
      const affected = await svc.deleteByPrefix(
        'secret://triggers/8f3c6b1a-0d2e-4a7e-9c1d-2f0e5a8b1234/',
      );
      expect(affected).toBe(1);
    });
  });

  describe('delete / exists', () => {
    it('exists — 존재 시 true, 미존재 시 false', async () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      const ref = 'secret://triggers/abc/bot-token';
      expect(await svc.exists(ref)).toBe(false);
      await svc.store(ref, 'ws-1', 'x');
      expect(await svc.exists(ref)).toBe(true);
    });

    it('exists — 잘못된 형식은 false (throw 안 함)', async () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      expect(await svc.exists('garbage')).toBe(false);
    });

    it('delete — 미존재 ref noop', async () => {
      const svc = new SecretResolverService(
        createInMemoryRepository(),
        createConfigService(validKey),
      );
      svc.onModuleInit();
      await expect(
        svc.delete('secret://triggers/abc/nope'),
      ).resolves.toBeUndefined();
    });
  });
});
