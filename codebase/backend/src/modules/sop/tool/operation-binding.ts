import type {
  OperationOpTarget,
  OperationService,
} from '../../../nodes/integration/_ops/integration-ops.types';
import type { ProcedureBookBinding } from '../book';
import type { BindingOperationInfo } from '../book/procedure-book-binding-operations';
import {
  resolveBindingJson,
  resolveValueExpression,
  SopBindingInvalidError,
  type ValueExpressionContext,
} from './value-expression';

/**
 * Cafe24 · MakeShop 바인딩을 실행 층 operation 호출로 바꾼다. 정본은 NERV `CLE-SOP-TOOL-STEPS` 「값 식」 ·
 * 「배열 · 객체 입력」 · 「페이지」와 `CLE-SOP-TOOL-SERVICE` 「Cafe24 · MakeShop」이다.
 */

/** Cafe24 · MakeShop 바인딩. */
export type OperationBinding = Extract<
  ProcedureBookBinding,
  { service: OperationService }
>;

export function isOperationBinding(
  binding: ProcedureBookBinding,
): binding is OperationBinding {
  return binding.service !== 'http';
}

/**
 * 바인딩 `params` 를 operation 입력으로 푼다.
 *
 * - 단일 값 입력은 값 식 하나로 푼다. 값이 없는 선택 입력이면 그 키를 뺀다.
 * - 배열 · 객체 입력은 적힌 JSON 값의 잎마다 푼다. 값이 없는 선택 입력인 잎은 배열 원소 안에서도 그 키를 뺀다
 *   (HTTP `params.body` 와 같은 규칙, `resolveBindingJson`).
 * - 페이지 인자를 따로 넣지 않는다. 바인딩에 적힌 값만 넘긴다.
 *
 * @throws SopBindingInvalidError operation 입력에 없는 필드, 단일 값 입력에 JSON 배열 · 객체를 적었거나 배열 · 객체 입력에
 *   단일 값 식을 적었을 때, 값 식 자체의 결함. 모두 승인 검사가 먼저 거르는 결함이다.
 */
export function resolveOperationParams(
  binding: OperationBinding,
  info: BindingOperationInfo,
  ctx: ValueExpressionContext,
): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(binding.params ?? {})) {
    const field = Object.hasOwn(info.fields, key) ? info.fields[key] : null;
    if (field === null) {
      // 승인 뒤 메타데이터에서 빠진 필드다. 실행 층은 모르는 키를 조용히 버리므로 거르는 조건이 빠진 채 나갈 수 있다.
      throw new SopBindingInvalidError(
        `operation input field "${key}" is not defined`,
      );
    }
    const expectsStructured = field.type === 'array' || field.type === 'object';
    const isStructured = typeof value === 'object';
    if (expectsStructured !== isStructured) {
      throw new SopBindingInvalidError(
        `operation input field "${key}" kind mismatch`,
      );
    }
    const resolved = isStructured
      ? resolveBindingJson(value, ctx)
      : resolveValueExpression(value, ctx);
    if (resolved.kind === 'value') params[key] = resolved.value;
  }
  return params;
}

/** 실행 층에 넘길 operation 호출. 쓰기 계약이면 메타데이터가 읽기여도 쓰기로 보내게 선언한다. */
export function operationTarget(
  binding: OperationBinding,
  params: Record<string, unknown>,
  write: boolean,
): OperationOpTarget {
  return {
    service: binding.service,
    operationId: binding.operation,
    params,
    ...(write ? { declaredEffect: 'write' as const } : {}),
  };
}

/**
 * 응답 경로의 뿌리. 실행 층이 돌려준 Cafe24 · MakeShop 응답 본문이다. 본문이 없으면 빈 객체로 둔다(HTTP 와 같다).
 */
export function operationResponseRoot(body: unknown): unknown {
  return body === undefined || body === null ? {} : body;
}
