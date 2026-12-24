import { ForbiddenException } from '@nestjs/common';

/**
 * 워크스페이스 역할 서열 — `RolesGuard` 의 `@Roles()` 판정과 서비스 계층의 Admin 판정이 **같은 표**를 본다.
 *
 * 종전엔 가드의 숫자 서열(`ROLE_HIERARCHY`)과 두 서비스(`workspaces.service.ts` ·
 * `workspace-invitations.service.ts`)의 `ADMIN_ROLES` 집합이 각자 따로 있었다. 경로 워크스페이스
 * 라우트가 가드와 서비스 양쪽에서 같은 요구를 판정하게 되면서(2026-09-25) 두 표현이 갈리면 두 선이
 * 서로 다른 답을 내게 됐다 — 서열 하나에서 파생한다. `integrations.service.ts` 의 같은 값 로컬 `ADMIN_ROLES`
 * (통합 관리 권한)도 뒤이어 이 표로 옮겼다 — 동명이인 상수가 남으면 한쪽만 바뀌는 날 두 판정이 갈린다.
 */
export const WORKSPACE_ROLE_LEVEL = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
} as const satisfies Record<string, number>;

/** 역할 이름 — `@Roles(...)` 가 받는 값. 오탈자는 컴파일에서 막힌다(미등록 문자열은 서열 0 이라 요구가 사라진다). */
export type WorkspaceRoleName = keyof typeof WORKSPACE_ROLE_LEVEL;

/** 역할의 서열. 계층 밖 문자열(프로토타입 키 포함)은 0 — 어떤 요구도 충족하지 못한다. */
export function workspaceRoleLevel(role: string): number {
  return Object.hasOwn(WORKSPACE_ROLE_LEVEL, role)
    ? WORKSPACE_ROLE_LEVEL[role as WorkspaceRoleName]
    : 0;
}

/**
 * 요구 역할 중 실제 문턱 — **가장 낮은** 역할. 여럿 중 하나라도 충족하면 통과하므로 가장 낮은 것이 문턱이다.
 *
 * `workspaceRoleRejection`(`RolesGuard` 와 WebSocket 게이트웨이의 판정)과 저장소 가드 `forbidden-response-codes` 가 이 함수를 함께 쓴다 — 검사가 식을 따로 옮겨 적으면
 * 둘이 갈리는 날 검사가 가드가 내지 않는 코드를 요구한다. 서열 밖 문자열(서열 0)이 섞이면 그것이 문턱이 되고, 어떤 멤버도 그
 * 문턱을 넘으므로 요구가 사라진다 — `@Roles(...)` 가 `WorkspaceRoleName` 만 받아 컴파일에서 막힌다.
 *
 * `requiredRoles` 는 비어 있지 않아야 한다(비면 `reduce` 가 던진다). `workspaceRoleRejection` 은 빈 목록을 먼저 걸러 낸다.
 * 매개변수가 `WorkspaceRoleName[]` 이 아니라 `string[]` 인 이유: 가드 · 검사 모두 reflection 메타데이터(타입이 지워진 문자열)를
 * 넘긴다.
 */
export function lowestRequiredRole(requiredRoles: readonly string[]): string {
  return requiredRoles.reduce((lowest, required) =>
    workspaceRoleLevel(required) < workspaceRoleLevel(lowest)
      ? required
      : lowest,
  );
}

/** Admin 이상(admin · owner). 서비스 계층의 Admin 판정이 쓴다. */
export const ADMIN_ROLES: ReadonlySet<string> = new Set(
  Object.keys(WORKSPACE_ROLE_LEVEL).filter(
    (role) => workspaceRoleLevel(role) >= workspaceRoleLevel('admin'),
  ),
);

/**
 * Admin 이상(admin · owner)인지. 참이면 `role` 을 `WorkspaceRoleName` 으로 좁힌다.
 *
 * 이름에 «OrAbove» 를 붙여 아래 `assertMayChangeAdminRole` 의 «admin role»(정확히 `'admin'` 한 역할)과 구분한다.
 * 서비스의 `requireAdminOrAbove` 가 이 판정으로 요청자를 거른 뒤 돌려준 역할을 `assertMayChangeAdminRole` 에 넘긴다.
 */
export function isAdminOrAbove(role: string): role is WorkspaceRoleName {
  return ADMIN_ROLES.has(role);
}

/** 거부 본문 — `ForbiddenException` 에 넘기는 `{ code, message }`. */
export interface WorkspaceRoleRejection {
  readonly code: string;
  readonly message: string;
}

/**
 * 비멤버 거부. `RolesGuard` 와 서비스 계층(`WorkspacesService`)이 같은 본문을 낸다 — 두 선이 같은
 * 실패에 다른 문장을 내지 않게 한 표에 둔다. 예외에 넘길 때는 펼쳐서(`{ ...NOT_A_MEMBER }`) 공유
 * 객체가 요청 사이에 새지 않게 한다.
 */
export const NOT_A_MEMBER: WorkspaceRoleRejection = {
  code: 'NOT_A_MEMBER',
  message: 'You are not a member of this workspace.',
};

/**
 * 멤버의 역할 미달 거부 — **요구한 최소 역할**의 본문. 키가 `WorkspaceRoleName` 전부라 서열에 역할이
 * 늘면 여기서 컴파일이 막힌다. `viewer` 는 멤버십과 같아 비멤버와 같은 본문이다(멤버는 누구나 viewer
 * 이상이라 DB 에 계층 밖 역할 문자열이 있을 때만 닿는다).
 */
export const ROLE_REQUIRED: Readonly<
  Record<WorkspaceRoleName, WorkspaceRoleRejection>
> = {
  viewer: NOT_A_MEMBER,
  editor: {
    code: 'EDITOR_REQUIRED',
    message: 'Editor role or higher is required.',
  },
  admin: {
    code: 'ADMIN_REQUIRED',
    message: 'Admin role or higher is required.',
  },
  owner: { code: 'OWNER_REQUIRED', message: 'Owner role is required.' },
};

/**
 * 읽은 역할이 요구를 충족하는지 판정하고, 거부면 그 본문을 돌려준다(충족하면 `null`).
 *
 * `RolesGuard`(HTTP)와 WebSocket 게이트웨이의 재개 명령이 이 함수를 함께 쓴다. 역할 조회 결과(`role`)가 없으면 요구 역할과
 * 무관하게 `NOT_A_MEMBER` 다. `requiredRoles` 가 비면 멤버십만 본다. 여럿이면 가장 낮은 역할이 문턱이다. 돌려준 본문은 공유
 * 객체라 예외에 넘길 때 펼친다.
 */
export function workspaceRoleRejection(
  role: string | null,
  requiredRoles: readonly string[],
): WorkspaceRoleRejection | null {
  if (!role) return NOT_A_MEMBER;
  if (requiredRoles.length === 0) return null;
  const threshold = lowestRequiredRole(requiredRoles);
  if (workspaceRoleLevel(role) >= workspaceRoleLevel(threshold)) return null;
  // 여기 닿았다면 문턱의 서열이 0 보다 높다. 서열 0 인 미등록 문자열은 문턱이 될 수 없어 `threshold` 는 늘 등록된 역할이다.
  return ROLE_REQUIRED[threshold as WorkspaceRoleName];
}

/**
 * 소유자가 아닌 멤버가 관리자 역할을 주거나 빼려 할 때의 거부(NERV CLE-ACCT-WS-MEMBER 「관리자 역할 규칙」).
 * 역할 변경 · 직접 추가 · 초대가 같은 본문을 낸다. 코드는 가드의 owner 미달과 같은 `OWNER_REQUIRED` 이고
 * 문장은 이 동작에 맞춘 고유 문구다. 예외에 넘길 때는 `NOT_A_MEMBER` 처럼 펼쳐서 넘긴다.
 */
export const ADMIN_ROLE_CHANGE_REQUIRES_OWNER: WorkspaceRoleRejection = {
  code: ROLE_REQUIRED.owner.code,
  message: 'Only the owner can grant or revoke the admin role.',
};

/**
 * 관리자 역할을 주거나 빼는 변경은 소유자만 한다(NERV CLE-ACCT-WS-MEMBER 「관리자 역할 규칙」). 여기서 관리자 역할은 정확히
 * `'admin'` 한 역할이다(`isAdminOrAbove` 의 «admin 이상» 과 다르다). `touchedRoles` 는 그 변경이 건드리는
 * 역할이다 — 역할 변경이면 대상의 지금 역할과 새 역할, 직접 추가 · 초대면 새 역할, 대기 중인 초대를 덮어쓰면 그 초대의 지금
 * 역할이다. 하나라도 admin 이고 요청자가 owner 가 아니면 `ADMIN_ROLE_CHANGE_REQUIRES_OWNER` 로 거부한다.
 * 규칙과 거부 본문을 서비스마다 다시 쓰지 않게 이 함수 하나가 가진다. 역할 값이 없는 칸(`null` · `undefined`)은 건드리지 않은
 * 것으로 본다.
 */
export function assertMayChangeAdminRole(
  requesterRole: string,
  ...touchedRoles: ReadonlyArray<string | null | undefined>
): void {
  if (
    touchedRoles.includes('admin') &&
    workspaceRoleLevel(requesterRole) < WORKSPACE_ROLE_LEVEL.owner
  ) {
    throw new ForbiddenException({ ...ADMIN_ROLE_CHANGE_REQUIRES_OWNER });
  }
}
