import type {
  ProcedureBookBinding,
  ProcedureBookTool,
  ValueExpression,
} from '../book';
import { readResponsePath } from './response-path';
import type { SopPrincipal, SopToolArg } from './sop-tool.types';
import {
  resolveValueExpression,
  SopBindingInvalidError,
} from './value-expression';

/**
 * 2단계 역할 · 소유권과 6단계 `owner.path` 대조의 규칙. 정본은 NERV `CLE-SOP-TOOL-OWNER` 「역할」 · 「소유권」이다.
 * 실행 순서는 `SopToolExecutor` 가 정한다. 여기에는 순서에 매이지 않는 판정만 둔다.
 */

/** `userId` 가 빈 문자열인 principal 은 없는 것으로 본다(「회원 ID 대조」). */
export function effectivePrincipal(
  principal: SopPrincipal | null,
): SopPrincipal | null {
  return principal !== null && principal.userId !== '' ? principal : null;
}

/** 1단계 범위의 principal 은 모두 고객이다. principal 이 없으면 역할도 없다(「역할」). */
export function principalRoles(principal: SopPrincipal | null): string[] {
  return principal !== null ? ['customer'] : [];
}

/**
 * `owner.path` 로 읽은 값이 principal 의 회원 ID 와 같은가(「회원 ID 대조」).
 *
 * - 문자열은 정규화하지 않고 글자 그대로 견준다.
 * - 정수는 10진 문자열로 바꿔 견준다. JSON 숫자로 온 회원 번호를 글자로 읽는 규칙이다.
 * - 안전 범위(2^53)를 넘는 정수는 불일치다. 응답 JSON 을 읽을 때 이미 가까운 값으로 바뀌어서 서로 다른 회원 번호가
 *   같은 숫자가 될 수 있다. 스펙이 정수 변환을 허용한 근거(10진 표기는 하나뿐이다)가 그 범위에서만 성립한다.
 * - 그 밖의 값(없음 · null · 빈 문자열 · 소수 · 불리언 · 객체 · 배열)은 불일치다.
 */
export function ownerValueMatches(value: unknown, userId: string): boolean {
  if (userId === '') return false;
  if (typeof value === 'string') return value === userId;
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return String(value) === userId;
  }
  return false;
}

/**
 * 목록 응답의 `owner.result`(「목록의 소유권」). 한 행이라도 뺐으면 mismatched 다.
 * 뺀 행이 없고 남은 행이 있으면 matched 이고, 견준 행이 없으면 null 이다.
 */
export function ownerResultForRows(
  dropped: number,
  kept: number,
): 'matched' | 'mismatched' | null {
  if (dropped > 0) return 'mismatched';
  return kept > 0 ? 'matched' : null;
}

/**
 * `root` 에서 `owner.path` 를 읽어 principal 과 견준다. 단건 응답은 응답 본문이, 목록은 행 항목이 `root` 다.
 *
 * @throws SopBindingInvalidError 경로 형식이 틀렸을 때. principal 이 없어도 경로는 먼저 읽는다.
 */
export function ownerMatchesAt(
  root: unknown,
  path: string,
  userId: string | null,
): boolean {
  const read = readResponsePath(root, path);
  if (userId === null || !read.found) return false;
  return ownerValueMatches(read.value, userId);
}

/** 쓸 수 없는 조합의 종류. 로그에만 쓰고 결과 코드는 모두 `SOP_TOOL_BINDING_INVALID` 다. */
export type SopBindingConflict =
  | 'owner-missing'
  | 'owner-invalid'
  | 'owner-path-on-write'
  | 'owner-check-invalid';

/**
 * 2단계 4번 「쓸 수 없는 조합」 중 소유자 줄. 승인 검사가 먼저 거르지만 실행 때 다시 본다.
 * MakeShop 줄은 바인딩 서비스 실행과 함께 CLE-T-FKZKNT 가 맡는다.
 *
 * `owner.path` 를 쓰는 쓰기 계약은 `access` 와 무관하게 막는다. 스펙 표는 `access: owner` 줄만 적었지만
 * `owner` 는 `access` 와 무관하게 적힌 대로 확인한다(「확인 방법」). 쓰기 응답 뒤의 대조는 상대가 이미 처리한 뒤다.
 * 그때 실패로 끝나면 호출 기록이 다시 보내도 되는 상태로 남는다.
 */
export function findBindingConflict(
  tool: ProcedureBookTool,
  binding: ProcedureBookBinding,
  tools: readonly ProcedureBookTool[],
): SopBindingConflict | null {
  const owner = binding.owner;
  if (owner === undefined) {
    return tool.access === 'owner' ? 'owner-missing' : null;
  }
  const hasPath = owner.path !== undefined;
  const hasCheck = owner.check !== undefined;
  if (hasPath === hasCheck || (owner.params !== undefined && !hasCheck)) {
    return 'owner-invalid';
  }
  if (hasPath) return tool.type === 'read' ? null : 'owner-path-on-write';

  const lookup = tools.find((t) => t.id === owner.check);
  const lookupOwner = lookup?.binding?.owner;
  if (
    lookup === undefined ||
    lookup.id === tool.id ||
    lookup.type !== 'read' ||
    lookup.returns === 'guides' ||
    lookupOwner?.path === undefined ||
    lookupOwner.check !== undefined
  ) {
    return 'owner-check-invalid';
  }
  return null;
}

/** 사전 조회 인자. `trusted` 는 참조 필드 출처 검사를 하지 않는 인자 이름이다. */
export interface OwnerCheckArgs {
  args: Record<string, SopToolArg>;
  trusted: Set<string>;
}

const INPUT_PREFIX = '$input.';

/**
 * `owner.check.params` 를 주 계약 인자로 풀어 조회 계약의 인자를 만든다(「사전 조회」 1 · 2).
 *
 * - `$input.<필드>` 는 주 계약 인자의 값과 출처를 그대로 넘긴다. 주 계약이 받지 않은 인자면 넘기지 않는다.
 *   주 계약 입력 규격 검사(3단계)보다 먼저 하므로 값을 고치지 않는다. 값 검사는 조회 계약의 3단계가 한다.
 * - `$principal.userId` 와 리터럴은 대화에서 온 값이 아니라서 출처 검사를 하지 않는다.
 *
 * @throws SopBindingInvalidError 주 계약 입력에 없는 `$input` 필드, 모르는 값 식, principal 없는 `$principal.userId`.
 */
export function ownerCheckArgs(
  params: Readonly<Record<string, ValueExpression>>,
  mainTool: ProcedureBookTool,
  mainArgs: Readonly<Record<string, SopToolArg>>,
  principalUserId: string | null,
): OwnerCheckArgs {
  const args: Record<string, SopToolArg> = {};
  const trusted = new Set<string>();
  for (const [name, expression] of Object.entries(params)) {
    if (typeof expression === 'string' && expression.startsWith(INPUT_PREFIX)) {
      const field = expression.slice(INPUT_PREFIX.length);
      if (!Object.prototype.hasOwnProperty.call(mainTool.input, field)) {
        throw new SopBindingInvalidError(
          `owner.check $input field "${field}" is not in the contract input`,
        );
      }
      if (Object.prototype.hasOwnProperty.call(mainArgs, field)) {
        const arg = mainArgs[field];
        args[name] = { value: arg.value, source: arg.source };
      }
      continue;
    }
    const resolved = resolveValueExpression(expression, {
      inputFields: new Set(),
      input: {},
      principalUserId,
    });
    if (resolved.kind === 'value') {
      args[name] = { value: resolved.value, source: 'default' };
      trusted.add(name);
    }
  }
  return { args, trusted };
}
