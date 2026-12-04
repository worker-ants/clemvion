import { Repository } from 'typeorm';
import { Trigger } from '../triggers/entities/trigger.entity';
import { Workspace } from '../workspaces/entities/workspace.entity';
import { EmbedConfigService } from './embed-config.service';

function makeService(opts: {
  trigger?: Partial<Trigger> | null;
  workspace?: Partial<Workspace> | null;
  triggerThrows?: boolean;
}) {
  const triggerRepository = {
    findOne: opts.triggerThrows
      ? jest.fn().mockRejectedValue(new Error('db down'))
      : jest.fn().mockResolvedValue(opts.trigger ?? null),
  } as unknown as Repository<Trigger>;
  const workspaceRepository = {
    findOne: jest.fn().mockResolvedValue(opts.workspace ?? null),
  } as unknown as Repository<Workspace>;
  const svc = new EmbedConfigService(triggerRepository, workspaceRepository);
  return { svc, triggerRepository, workspaceRepository };
}

describe('EmbedConfigService', () => {
  it('allowlist 설정된 워크스페이스 → enforce=true', async () => {
    const { svc } = makeService({
      trigger: { workspaceId: 'ws1' } as Partial<Trigger>,
      workspace: {
        settings: {
          interactionAllowedOrigins: [
            'https://a.example.com',
            'https://b.example.com',
          ],
        },
      } as Partial<Workspace>,
    });
    const r = await svc.resolve('abc');
    expect(r).toEqual({
      allowlist: ['https://a.example.com', 'https://b.example.com'],
      enforce: true,
      identityRequired: false,
    });
  });

  it('allowlist 미설정(빈) → enforce=false (allow-all)', async () => {
    const { svc } = makeService({
      trigger: { workspaceId: 'ws1' } as Partial<Trigger>,
      workspace: { settings: {} } as Partial<Workspace>,
    });
    const r = await svc.resolve('abc');
    expect(r).toEqual({
      allowlist: [],
      enforce: false,
      identityRequired: false,
    });
  });

  it('비-문자열 origin 은 필터링', async () => {
    const { svc } = makeService({
      trigger: { workspaceId: 'ws1' } as Partial<Trigger>,
      workspace: {
        settings: {
          interactionAllowedOrigins: ['https://a.example.com', 123, null],
        },
      } as unknown as Partial<Workspace>,
    });
    const r = await svc.resolve('abc');
    expect(r).toEqual({
      allowlist: ['https://a.example.com'],
      enforce: true,
      identityRequired: false,
    });
  });

  it('trigger 미존재 → 빈 allowlist(allow-all, 존재 노출 회피)', async () => {
    const { svc, workspaceRepository } = makeService({ trigger: null });
    const r = await svc.resolve('nope');
    expect(r).toEqual({
      allowlist: [],
      enforce: false,
      identityRequired: false,
    });
    expect(workspaceRepository.findOne).not.toHaveBeenCalled();
  });

  it('조회 오류 → allow-all 로 degrade(위젯 비파손)', async () => {
    const { svc } = makeService({ triggerThrows: true });
    const r = await svc.resolve('abc');
    expect(r).toEqual({
      allowlist: [],
      enforce: false,
      identityRequired: false,
    });
  });

  it('인증 webhook(authConfigId NOT NULL) → trigger findOne 결과 없음 → 빈 allowlist(W4 필터)', async () => {
    // authConfigId: IsNull() 필터로 인증 webhook은 findOne 결과가 null 이어야 함.
    // 서비스 자체에서는 trigger===null → allow-all 를 반환하므로, 인증 webhook의
    // workspace allowlist 정보가 공개 노출되지 않음을 테스트.
    const { svc, workspaceRepository } = makeService({ trigger: null });
    const r = await svc.resolve('authenticated-endpoint');
    expect(r).toEqual({
      allowlist: [],
      enforce: false,
      identityRequired: false,
    });
    expect(workspaceRepository.findOne).not.toHaveBeenCalled();
  });

  // 근거: [웹채팅 고객 식별 「부팅과 차단」](CLE-WEBCHAT-IDENTITY#부팅과-차단) REQ-WCIDENT-032 · REQ-WCSEC-012
  describe('identityRequired', () => {
    const webChat = (identity?: Record<string, unknown>): Partial<Trigger> => ({
      workspaceId: 'ws1',
      type: 'webhook',
      config: {
        interaction: { enabled: true, ...(identity ? { identity } : {}) },
      },
    });

    it('모드 required 인 웹채팅 인스턴스만 true', async () => {
      const { svc, triggerRepository } = makeService({
        trigger: webChat({ mode: 'required' }),
        workspace: { settings: {} } as Partial<Workspace>,
      });
      const r = await svc.resolve('abc');
      expect(r).toEqual({
        allowlist: [],
        enforce: false,
        identityRequired: true,
      });
      // 모드 판정에 type · config 를 함께 읽는다(인증 웹훅 제외 필터는 그대로).
      expect(triggerRepository.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          select: { workspaceId: true, type: true, config: true },
        }),
      );
    });

    it.each([
      ['optional', webChat({ mode: 'optional' })],
      ['off', webChat({ mode: 'off' })],
      ['모드 없음', webChat()],
      ['알 수 없는 모드 값', webChat({ mode: 'REQUIRED' })],
      [
        '인터랙션을 끈 트리거',
        {
          workspaceId: 'ws1',
          type: 'webhook',
          config: {
            interaction: { enabled: false, identity: { mode: 'required' } },
          },
        } as Partial<Trigger>,
      ],
    ])('%s → false', async (_label, trigger) => {
      const { svc } = makeService({
        trigger,
        workspace: { settings: {} } as Partial<Workspace>,
      });
      const r = await svc.resolve('abc');
      expect(r.identityRequired).toBe(false);
    });

    it('워크스페이스 조회 오류는 required 인스턴스여도 균일 응답(false)', async () => {
      const { svc, workspaceRepository } = makeService({
        trigger: webChat({ mode: 'required' }),
      });
      (workspaceRepository.findOne as jest.Mock).mockRejectedValue(
        new Error('db down'),
      );
      const r = await svc.resolve('abc');
      expect(r).toEqual({
        allowlist: [],
        enforce: false,
        identityRequired: false,
      });
    });
  });
});
