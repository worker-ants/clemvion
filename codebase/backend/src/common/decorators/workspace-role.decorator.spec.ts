import 'reflect-metadata';
import { ExecutionContext } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import {
  CurrentWorkspaceRole,
  recordVerifiedWorkspaceRole,
  verifiedWorkspaceRoleOf,
  WorkspaceRoleFallbackPipe,
  type WorkspaceRoleLookup,
} from './workspace-role.decorator';
import { WorkspacesService } from '../../modules/workspaces/workspaces.service';
import { HEADER_WS, TOKEN_WS } from '../__test-utils__/workspace-id-fixtures';

class Target {
  handler(@CurrentWorkspaceRole() _role: string | null) {
    return _role;
  }
}

/** `@CurrentWorkspaceRole()` 이 `ROUTE_ARGS_METADATA` 에 등록한 팩토리와 파이프. */
function registeredArg(): {
  factory: (data: unknown, ctx: ExecutionContext) => WorkspaceRoleLookup;
  pipes: unknown[];
} {
  const meta = Reflect.getMetadata(
    ROUTE_ARGS_METADATA,
    Target,
    'handler',
  ) as Record<string, { factory: never; pipes: unknown[] }>;
  const entries = Object.values(meta);
  expect(entries).toHaveLength(1);
  return entries[0];
}

function contextOf(request: object): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('CurrentWorkspaceRole', () => {
  describe('가드가 남긴 역할', () => {
    it('워크스페이스 id 로 찾는다 · 다른 워크스페이스는 없다', () => {
      const request = {};
      recordVerifiedWorkspaceRole(request, TOKEN_WS, 'admin');
      expect(verifiedWorkspaceRoleOf(request, TOKEN_WS)).toBe('admin');
      expect(verifiedWorkspaceRoleOf(request, HEADER_WS)).toBeUndefined();
    });

    it('요청마다 따로다', () => {
      const a = {};
      recordVerifiedWorkspaceRole(a, TOKEN_WS, 'admin');
      expect(verifiedWorkspaceRoleOf({}, TOKEN_WS)).toBeUndefined();
    });
  });

  describe('팩토리 — 핸들러의 워크스페이스를 @WorkspaceId() 와 같게 정한다', () => {
    it('헤더가 없으면 토큰 워크스페이스의 기록을 쓴다', () => {
      const request = {
        headers: {},
        user: { sub: 'user-1', workspaceId: TOKEN_WS },
      };
      recordVerifiedWorkspaceRole(request, TOKEN_WS, 'editor');
      expect(registeredArg().factory(undefined, contextOf(request))).toEqual({
        workspaceId: TOKEN_WS,
        userId: 'user-1',
        verifiedRole: 'editor',
      });
    });

    it('헤더가 있으면 헤더 워크스페이스를 본다 — 토큰 워크스페이스의 기록은 쓰지 않는다', () => {
      const request = {
        headers: { 'x-workspace-id': HEADER_WS },
        user: { sub: 'user-1', workspaceId: TOKEN_WS },
      };
      recordVerifiedWorkspaceRole(request, TOKEN_WS, 'owner');
      expect(registeredArg().factory(undefined, contextOf(request))).toEqual({
        workspaceId: HEADER_WS,
        userId: 'user-1',
        verifiedRole: undefined,
      });
    });

    it('워크스페이스 컨텍스트가 없으면 기록을 찾지 않는다', () => {
      const request = { headers: {}, user: { sub: 'user-1' } };
      expect(registeredArg().factory(undefined, contextOf(request))).toEqual({
        workspaceId: undefined,
        userId: 'user-1',
        verifiedRole: undefined,
      });
    });

    it('파이프로 WorkspaceRoleFallbackPipe 를 단다', () => {
      expect(registeredArg().pipes).toEqual([WorkspaceRoleFallbackPipe]);
    });
  });

  describe('WorkspaceRoleFallbackPipe', () => {
    let getMemberRole: jest.Mock;
    let pipe: WorkspaceRoleFallbackPipe;

    beforeEach(() => {
      getMemberRole = jest.fn().mockResolvedValue('viewer');
      pipe = new WorkspaceRoleFallbackPipe({
        getMemberRole,
      } as unknown as WorkspacesService);
    });

    it('가드가 남긴 역할이 있으면 다시 읽지 않는다', async () => {
      await expect(
        pipe.transform({
          workspaceId: TOKEN_WS,
          userId: 'user-1',
          verifiedRole: 'admin',
        }),
      ).resolves.toBe('admin');
      expect(getMemberRole).not.toHaveBeenCalled();
    });

    it('없으면 getMemberRole 로 읽는다', async () => {
      await expect(
        pipe.transform({
          workspaceId: HEADER_WS,
          userId: 'user-1',
          verifiedRole: undefined,
        }),
      ).resolves.toBe('viewer');
      expect(getMemberRole).toHaveBeenCalledWith(HEADER_WS, 'user-1');
    });

    it('비멤버면 getMemberRole 의 null 을 그대로 돌려준다', async () => {
      getMemberRole.mockResolvedValue(null);
      await expect(
        pipe.transform({
          workspaceId: HEADER_WS,
          userId: 'user-1',
          verifiedRole: undefined,
        }),
      ).resolves.toBeNull();
    });

    it.each([
      ['워크스페이스', { workspaceId: undefined, userId: 'user-1' }],
      ['사용자', { workspaceId: TOKEN_WS, userId: undefined }],
    ])('%s가 없으면 조회 없이 null', async (_label, lookup) => {
      await expect(
        pipe.transform({ ...lookup, verifiedRole: undefined }),
      ).resolves.toBeNull();
      expect(getMemberRole).not.toHaveBeenCalled();
    });
  });
});
