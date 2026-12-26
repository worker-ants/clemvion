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
 * `binding-owner-path-on-write` · `binding-owner-check-invalid`)은 MakeShop 이 아닌 바인딩이 받는다. MakeShop 바인딩의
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
    t.issues.error('binding-owner-missing', t.at, {}, 'binding.owner');
  } else if (owner && t.tool.type !== 'read') {
    if (owner.path !== undefined) {
      t.issues.error(
        'binding-owner-path-on-write:path',
        t.at,
        {},
        'binding.owner',
      );
    } else if (ownerAccess && owner.check === undefined) {
      t.issues.error(
        'binding-owner-path-on-write:no-check',
        t.at,
        {},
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
  const at = 'binding.owner.check';
  const target = t.toolById.get(checkId);
  if (!target) {
    t.issues.error(
      'binding-owner-check-invalid:not-found',
      t.at,
      { tool: checkId },
      at,
    );
    return;
  }
  if (checkId === t.tool.id) {
    t.issues.error('binding-owner-check-invalid:self', t.at, {}, at);
    return;
  }
  if (target.type !== 'read') {
    t.issues.error(
      'binding-owner-check-invalid:not-read',
      t.at,
      { tool: checkId },
      at,
    );
  }
  const targetOwner = target.binding?.owner;
  if (targetOwner?.check !== undefined) {
    t.issues.error(
      'binding-owner-check-invalid:nested',
      t.at,
      { tool: checkId },
      at,
    );
  } else if (targetOwner?.path === undefined) {
    t.issues.error(
      'binding-owner-check-invalid:no-owner-path',
      t.at,
      { tool: checkId },
      at,
    );
  }
  for (const key of Object.keys(params)) {
    if (!Object.hasOwn(target.input, key)) {
      t.issues.error(
        'binding-owner-check-invalid:unknown-param',
        t.at,
        { field: key },
        `binding.owner.params.${key}`,
      );
    }
  }
  for (const [name, field] of Object.entries(target.input)) {
    if (!field.optional && !Object.hasOwn(params, name)) {
      t.issues.error(
        'binding-owner-check-invalid:missing-param',
        t.at,
        { field: name },
        'binding.owner.params',
      );
    }
  }
}
