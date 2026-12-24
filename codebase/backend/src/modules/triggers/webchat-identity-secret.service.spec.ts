import { Logger, NotFoundException } from '@nestjs/common';
import { WebChatIdentitySecretService } from './webchat-identity-secret.service';
import {
  WEBCHAT_IDENTITY_SECRET_GRACE_MS,
  identityPreviousSigningSecretRef,
  identitySigningSecretRef,
} from './webchat-identity-secret';

// 근거: [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치 「고객 식별 시크릿」 · 「시크릿 교체와 유예」](CLE-WEBCHAT-IDENTITY-SECRET),
//       [트리거 관리 「동시 쓰기 직렬화」](CLE-TRIG-MANAGE#동시-쓰기-직렬화)

const TRIGGER_ID = 't1';
const WS = 'ws1';
const BASE_REF = identitySigningSecretRef(TRIGGER_ID);
const PREV_REF = identityPreviousSigningSecretRef(TRIGGER_ID);
const CURRENT = `wci_${'c'.repeat(64)}`;

function webChatRow(identity?: Record<string, unknown>) {
  return {
    id: TRIGGER_ID,
    type: 'webhook',
    config: {
      path: 'keep-me',
      interaction: {
        enabled: true,
        tokenStrategy: 'per_execution',
        ...(identity ? { identity } : {}),
      },
    },
  };
}

const ISSUED = {
  mode: 'required',
  memberSource: { service: 'cafe24', integrationId: 'int-1' },
  maskedSecret: '***cccc',
  issuedAt: '2026-12-01T00:00:00.000Z',
  previousExpiresAt: null,
};

describe('WebChatIdentitySecretService', () => {
  let query: jest.Mock;
  let findOne: jest.Mock;
  let update: jest.Mock;
  let resolve: jest.Mock;
  let rotate: jest.Mock;
  let del: jest.Mock;
  let manager: Record<string, jest.Mock>;
  let service: WebChatIdentitySecretService;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    query = jest.fn().mockResolvedValue(undefined);
    findOne = jest.fn();
    update = jest.fn().mockResolvedValue({ affected: 1 });
    resolve = jest.fn().mockResolvedValue(CURRENT);
    rotate = jest.fn().mockResolvedValue(undefined);
    del = jest.fn().mockResolvedValue(undefined);
    manager = { query, findOne, update };
    const repo = {
      manager: {
        transaction: jest.fn((fn: (m: unknown) => Promise<unknown>) =>
          fn(manager),
        ),
      },
    };
    service = new WebChatIdentitySecretService(
      repo as never,
      { resolve, rotate, delete: del } as never,
    );
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => warn.mockRestore());

  /** `m.update` 가 받은 `config.interaction.identity`. */
  const writtenIdentity = () =>
    (
      update.mock.calls[0][2] as {
        config: { interaction: { identity: Record<string, unknown> } };
      }
    ).config.interaction.identity;

  describe('rotate', () => {
    it('잠금을 잡은 뒤 워크스페이스로 좁혀 다시 읽는다', async () => {
      findOne.mockResolvedValue(webChatRow());
      await service.rotate(TRIGGER_ID, WS, false);
      expect(query).toHaveBeenCalledWith(
        'SELECT pg_advisory_xact_lock(hashtext($1))',
        [`trigger-config:${TRIGGER_ID}`],
      );
      expect(query.mock.invocationCallOrder[0]).toBeLessThan(
        findOne.mock.invocationCallOrder[0],
      );
      expect(findOne.mock.calls[0][1]).toMatchObject({
        where: { id: TRIGGER_ID, workspaceId: WS },
      });
    });

    it('첫 발급 — 기본 참조에 새 값을 쓰고 직전 참조는 지우며 유예가 없다', async () => {
      findOne.mockResolvedValue(webChatRow({ mode: 'off' }));
      const result = await service.rotate(TRIGGER_ID, WS, true);

      expect(result.kind).toBe('rotated');
      if (result.kind !== 'rotated') return;
      expect(result.secret).toMatch(/^wci_[0-9a-f]{64}$/);
      expect(result).toMatchObject({
        firstIssue: true,
        revokePrevious: false,
        previousExpiresAt: null,
        maskedSecret: `***${result.secret.slice(-4)}`,
      });
      expect(resolve).not.toHaveBeenCalled();
      expect(del).toHaveBeenCalledWith(PREV_REF, manager);
      expect(rotate).toHaveBeenCalledWith(BASE_REF, WS, result.secret, manager);
      expect(rotate).toHaveBeenCalledTimes(1);
      expect(writtenIdentity()).toEqual({
        mode: 'off',
        maskedSecret: result.maskedSecret,
        issuedAt: result.issuedAt,
        previousExpiresAt: null,
      });
    });

    it('교체 — 현재 값을 직전 참조로 옮기고 24시간 유예한다', async () => {
      findOne.mockResolvedValue(webChatRow(ISSUED));
      const result = await service.rotate(TRIGGER_ID, WS, false);

      expect(result.kind).toBe('rotated');
      if (result.kind !== 'rotated') return;
      expect(result.firstIssue).toBe(false);
      expect(result.revokePrevious).toBe(false);
      expect(resolve).toHaveBeenCalledWith(BASE_REF, manager);
      expect(rotate).toHaveBeenNthCalledWith(1, PREV_REF, WS, CURRENT, manager);
      expect(rotate).toHaveBeenNthCalledWith(
        2,
        BASE_REF,
        WS,
        result.secret,
        manager,
      );
      expect(del).not.toHaveBeenCalled();
      expect(
        Date.parse(result.previousExpiresAt as string) -
          Date.parse(result.issuedAt),
      ).toBe(WEBCHAT_IDENTITY_SECRET_GRACE_MS);
      // 출처 · 모드와 `config` 의 다른 키는 이어받는다.
      expect(writtenIdentity()).toMatchObject({
        mode: 'required',
        memberSource: ISSUED.memberSource,
        maskedSecret: result.maskedSecret,
      });
      const written = update.mock.calls[0][2] as {
        config: Record<string, unknown>;
      };
      expect(written.config.path).toBe('keep-me');
      expect(update.mock.calls[0][1]).toEqual({
        id: TRIGGER_ID,
        workspaceId: WS,
      });
    });

    it('교체 + revokePrevious — 현재 값을 읽지 않고 직전 참조를 지운다', async () => {
      findOne.mockResolvedValue(
        webChatRow({
          ...ISSUED,
          previousExpiresAt: '2026-12-02T00:00:00.000Z',
        }),
      );
      const result = await service.rotate(TRIGGER_ID, WS, true);

      expect(result).toMatchObject({
        kind: 'rotated',
        firstIssue: false,
        revokePrevious: true,
        previousExpiresAt: null,
      });
      expect(resolve).not.toHaveBeenCalled();
      expect(del).toHaveBeenCalledWith(PREV_REF, manager);
      expect(rotate).toHaveBeenCalledTimes(1);
      expect(rotate.mock.calls[0][0]).toBe(BASE_REF);
    });

    it('교체인데 현재 값이 저장소에 없으면 직전 시크릿 없이 교체한다', async () => {
      findOne.mockResolvedValue(webChatRow(ISSUED));
      resolve.mockRejectedValue(new NotFoundException('Secret not found'));
      const result = await service.rotate(TRIGGER_ID, WS, false);

      expect(result).toMatchObject({
        kind: 'rotated',
        firstIssue: false,
        revokePrevious: false,
        previousExpiresAt: null,
      });
      expect(del).toHaveBeenCalledWith(PREV_REF, manager);
      expect(rotate).toHaveBeenCalledTimes(1);
    });

    it('현재 값을 읽다 다른 오류가 나면 그대로 던진다', async () => {
      findOne.mockResolvedValue(webChatRow(ISSUED));
      resolve.mockRejectedValue(new Error('Secret decryption failed'));
      await expect(service.rotate(TRIGGER_ID, WS, false)).rejects.toThrow(
        'Secret decryption failed',
      );
      expect(update).not.toHaveBeenCalled();
    });

    it('다시 읽은 행이 없으면 absent 이고 아무것도 쓰지 않는다', async () => {
      findOne.mockResolvedValue(null);
      expect(await service.rotate(TRIGGER_ID, WS, false)).toEqual({
        kind: 'absent',
      });
      expect(rotate).not.toHaveBeenCalled();
      expect(del).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it.each([
      [
        '인터랙션을 껐다',
        {
          id: TRIGGER_ID,
          type: 'webhook',
          config: { interaction: { enabled: false } },
        },
      ],
      [
        '웹훅이 아니다',
        {
          id: TRIGGER_ID,
          type: 'schedule',
          config: { interaction: { enabled: true } },
        },
      ],
    ])(
      '다시 읽은 행이 웹채팅 인스턴스가 아니면(%s) not_instance 다',
      async (_label, row) => {
        findOne.mockResolvedValue(row);
        expect(await service.rotate(TRIGGER_ID, WS, false)).toEqual({
          kind: 'not_instance',
        });
        expect(rotate).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
      },
    );

    it('config 쓰기가 0행이면 트랜잭션 안에서 던져 롤백하고 absent 를 돌려준다', async () => {
      findOne.mockResolvedValue(webChatRow(ISSUED));
      update.mockResolvedValue({ affected: 0 });
      let thrownInside: unknown;
      const repo = {
        manager: {
          transaction: jest.fn(async (fn: (m: unknown) => Promise<unknown>) => {
            try {
              return await fn(manager);
            } catch (err) {
              thrownInside = err;
              throw err;
            }
          }),
        },
      };
      service = new WebChatIdentitySecretService(
        repo as never,
        { resolve, rotate, delete: del } as never,
      );

      expect(await service.rotate(TRIGGER_ID, WS, false)).toEqual({
        kind: 'absent',
      });
      expect(thrownInside).toBeInstanceOf(Error);
    });

    it('결과와 config 쓰기에 평문은 secret 하나뿐이다', async () => {
      findOne.mockResolvedValue(webChatRow(ISSUED));
      const result = await service.rotate(TRIGGER_ID, WS, false);
      if (result.kind !== 'rotated') throw new Error('rotated 여야 한다');
      expect(JSON.stringify(update.mock.calls)).not.toContain(result.secret);
      expect(JSON.stringify(update.mock.calls)).not.toContain(CURRENT);
    });
  });

  describe('deleteAfterUnset', () => {
    it('다시 읽은 행에 시크릿이 없으면 두 참조를 이 트랜잭션에서 지운다', async () => {
      findOne.mockResolvedValue({ id: TRIGGER_ID, config: {} });
      await service.deleteAfterUnset(TRIGGER_ID);
      expect(query).toHaveBeenCalled();
      expect(del).toHaveBeenCalledWith(BASE_REF, manager);
      expect(del).toHaveBeenCalledWith(PREV_REF, manager);
    });

    it('행이 없어도(그사이 삭제) 지운다', async () => {
      findOne.mockResolvedValue(null);
      await service.deleteAfterUnset(TRIGGER_ID);
      expect(del).toHaveBeenCalledTimes(2);
    });

    it('그사이 다시 발급했으면 지우지 않는다', async () => {
      findOne.mockResolvedValue(webChatRow(ISSUED));
      await service.deleteAfterUnset(TRIGGER_ID);
      expect(del).not.toHaveBeenCalled();
    });

    it('실패해도 던지지 않고 warn 만 남긴다', async () => {
      findOne.mockResolvedValue({ id: TRIGGER_ID, config: {} });
      del.mockRejectedValue(new Error('db down'));
      await expect(
        service.deleteAfterUnset(TRIGGER_ID),
      ).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(TRIGGER_ID));
    });
  });
});
