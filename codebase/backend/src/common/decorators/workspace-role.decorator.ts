import {
  createParamDecorator,
  ExecutionContext,
  Injectable,
  PipeTransform,
} from '@nestjs/common';
import { WorkspacesService } from '../../modules/workspaces/workspaces.service';
import { resolveRequestWorkspaceContext } from '../utils/workspace-context.util';

/**
 * `RolesGuard` 가 이번 요청에서 조회한 워크스페이스 역할. 키는 요청 객체, 값은 «워크스페이스 id → 역할» 이다.
 *
 * 요청 객체에 속성을 더하지 않고 모듈 안 `WeakMap` 에 둔다. 클라이언트가 보낸 값과 섞일 자리가 없고 요청이 끝나면
 * 함께 사라진다.
 */
const verifiedRoles = new WeakMap<object, Map<string, string>>();

/**
 * 가드가 `getMemberRole` 로 읽은 역할을 요청에 남긴다. 판정한 워크스페이스 id 와 함께 남겨서, 핸들러가 다른
 * 워크스페이스를 쓰면 이 값을 쓰지 않게 한다(경로 워크스페이스 라우트에서 가드는 경로 값을, 핸들러의
 * `@WorkspaceId()` 는 헤더 · 토큰 값을 본다).
 */
export function recordVerifiedWorkspaceRole(
  request: object,
  workspaceId: string,
  role: string,
): void {
  let roles = verifiedRoles.get(request);
  if (!roles) {
    roles = new Map();
    verifiedRoles.set(request, roles);
  }
  roles.set(workspaceId, role);
}

/** 가드가 이 요청에서 `workspaceId` 에 대해 읽은 역할. 읽지 않았으면 `undefined` 다. */
export function verifiedWorkspaceRoleOf(
  request: object,
  workspaceId: string,
): string | undefined {
  return verifiedRoles.get(request)?.get(workspaceId);
}

/** 데코레이터가 파이프에 넘기는 값. 파이프가 역할을 채운다. */
export interface WorkspaceRoleLookup {
  /** 핸들러의 워크스페이스. `@WorkspaceId()` 와 같은 header-first 규칙으로 정한다. 없으면 `undefined`. */
  workspaceId: string | undefined;
  userId: string | undefined;
  /** 가드가 같은 워크스페이스에 대해 읽어 둔 역할. 없으면 `undefined` 라 파이프가 다시 읽는다. */
  verifiedRole: string | undefined;
}

function extractWorkspaceRoleLookup(
  _data: unknown,
  ctx: ExecutionContext,
): WorkspaceRoleLookup {
  const request: {
    headers: Record<string, string | string[] | undefined>;
    user?: { sub?: string; workspaceId?: string };
  } = ctx.switchToHttp().getRequest();
  // `@WorkspaceId()` 와 같은 헬퍼로 정해야 «역할을 읽은 워크스페이스» 와 «핸들러가 쓰는 워크스페이스» 가 갈라지지
  // 않는다. 형식이 깨진 헤더는 가드가 먼저 400 으로 끊었다.
  const { workspaceId } = resolveRequestWorkspaceContext(
    request.headers,
    request.user?.workspaceId,
  );
  return {
    workspaceId,
    userId: request.user?.sub,
    verifiedRole: workspaceId
      ? verifiedWorkspaceRoleOf(request, workspaceId)
      : undefined,
  };
}

/**
 * 가드가 남긴 역할이 없을 때만 `getMemberRole` 로 읽는다. 역할 조회에 DI 가 필요해 데코레이터 팩토리가 아니라 파이프에
 * 둔다. 파라미터 파이프는 컨트롤러가 속한 모듈의 injectable 로 등록되고 `WorkspacesService` 는 전역 모듈이 내보낸다.
 */
@Injectable()
export class WorkspaceRoleFallbackPipe implements PipeTransform<
  WorkspaceRoleLookup,
  Promise<string | null>
> {
  constructor(private readonly workspacesService: WorkspacesService) {}

  async transform(lookup: WorkspaceRoleLookup): Promise<string | null> {
    if (lookup.verifiedRole !== undefined) return lookup.verifiedRole;
    // 워크스페이스나 사용자가 없으면 멤버가 아닌 것으로 본다. `@Roles()` 라우트는 가드가 이 경우를 먼저 막는다.
    if (!lookup.workspaceId || !lookup.userId) return null;
    return this.workspacesService.getMemberRole(
      lookup.workspaceId,
      lookup.userId,
    );
  }
}

const workspaceRoleDecorator = createParamDecorator(extractWorkspaceRoleLookup);

/**
 * 요청자의 워크스페이스 역할(멤버가 아니면 `null`). 워크스페이스는 `@WorkspaceId()` 와 같다.
 *
 * `@Roles()` 라우트는 가드가 이미 `getMemberRole` 로 역할을 읽었으므로 그 값을 그대로 쓴다. 가드가 그 워크스페이스를
 * 읽지 않았으면(`@Roles()` 없는 라우트, 경로 워크스페이스만 판정한 라우트) 한 번 더 읽는다. 근거: Task CLE-T-22Y9NQ,
 * 같은 요청에서 `workspace_member` 를 두 번 읽던 통합 컨트롤러.
 *
 * 잠금 안에서 다시 읽어야 하는 판정(통합 `rotate` 의 조직 범위 판정)은 이 값을 쓰지 않는다.
 *
 * `common/decorators/index.ts` 에서 다시 내보내지 않는다. 이 파일은 파이프가 `WorkspacesService` 를 가져오므로,
 * 배럴에 넣으면 `@CurrentUser()` 같은 데코레이터만 쓰는 모듈도 워크스페이스 모듈을 끌어온다. 이 파일 경로로 직접 가져온다.
 */
export const CurrentWorkspaceRole = (): ParameterDecorator =>
  workspaceRoleDecorator(undefined, WorkspaceRoleFallbackPipe);
