import { checkValueExpressions } from './procedure-book-check-binding-common';
import type { ToolCheck } from './procedure-book-check-binding-context';
import type {
  ProcedureBookBinding,
  ValueExpression,
} from './procedure-book-definition.schema';

/**
 * 바인딩 검사의 소유자 확인. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」 · 「Cafe24 와 MakeShop」.
 *
 * 사전 조회 `params` 의 값 식은 모든 바인딩에서 본다. 소유자 규칙(`binding-owner-missing` ·
 * `binding-owner-path-on-write` · `binding-owner-check-invalid`)은 Cafe24 · HTTP 바인딩만 받는다. MakeShop 바인딩의
 * 소유자 확인은 1단계에서 `binding-owner-service` 가 막는다(`procedure-book-check-binding-operation.ts`).
 *
 * `binding-owner-path-on-write` 는 상태를 바꾸는 계약의 바인딩에 `owner.path` 가 있으면 `access` 와 무관하게 낸다.
 * 상태를 바꾸는 `access: owner` 계약에 `owner.check` 가 없을 때도 낸다(「쓰기 계약의 소유자는 사전 조회로만 확인한다」).
 * 실행기도 같은 조합을 외부 호출 없이 막는다(`sop-tool-owner.ts` `findBindingConflict`).
 */
export function checkOwner(t: ToolCheck, binding: ProcedureBookBinding): void {
  const owner = binding.owner;
  for (const [key, value] of Object.entries(owner?.params ?? {})) {
    checkValueExpressions(t, value, `binding.owner.params.${key}`);
  }
  if (binding.service === 'makeshop') return;

  const ownerAccess = t.tool.access === 'owner';
  if (ownerAccess && !owner) {
    t.issues.error(
      'binding-owner-missing',
      t.at,
      '소유자 확인 계약(access: owner)에 owner.path 와 owner.check 가 모두 없습니다',
      'binding.owner',
    );
  } else if (owner && t.tool.type !== 'read') {
    if (owner.path !== undefined) {
      t.issues.error(
        'binding-owner-path-on-write',
        t.at,
        '상태를 바꾸는 계약의 바인딩에는 owner.path 를 쓰지 못합니다. 소유자는 owner.check 사전 조회로 확인합니다',
        'binding.owner',
      );
    } else if (ownerAccess && owner.check === undefined) {
      t.issues.error(
        'binding-owner-path-on-write',
        t.at,
        '상태를 바꾸는 소유자 확인 계약은 owner.check 로 사전 조회해야 합니다',
        'binding.owner',
      );
    }
  }
  if (owner?.check !== undefined) {
    checkOwnerCheck(t, owner.check, owner.params ?? {});
  }
}

function checkOwnerCheck(
  t: ToolCheck,
  checkId: string,
  params: Readonly<Record<string, ValueExpression>>,
): void {
  const invalid = (message: string, at = 'binding.owner.check'): void =>
    t.issues.error('binding-owner-check-invalid', t.at, message, at);

  const target = t.toolById.get(checkId);
  if (!target) {
    invalid(`사전 조회 계약이 없습니다: ${checkId}`);
    return;
  }
  if (checkId === t.tool.id) {
    invalid('사전 조회 계약으로 자기 자신을 가리키지 못합니다');
    return;
  }
  if (target.type !== 'read') {
    invalid(`사전 조회 계약은 read 계약이어야 합니다: ${checkId}`);
  }
  const targetOwner = target.binding?.owner;
  if (targetOwner?.check !== undefined) {
    invalid(`사전 조회 계약이 다시 owner.check 로 사전 조회합니다: ${checkId}`);
  } else if (targetOwner?.path === undefined) {
    invalid(`사전 조회 계약의 바인딩에 owner.path 가 없습니다: ${checkId}`);
  }
  for (const key of Object.keys(params)) {
    if (!Object.hasOwn(target.input, key)) {
      invalid(
        `사전 조회 계약 입력에 없는 필드입니다: ${key}`,
        `binding.owner.params.${key}`,
      );
    }
  }
  for (const [name, field] of Object.entries(target.input)) {
    if (!field.optional && !Object.hasOwn(params, name)) {
      invalid(
        `사전 조회 계약의 필수 입력을 채우지 않았습니다: ${name}`,
        'binding.owner.params',
      );
    }
  }
}
