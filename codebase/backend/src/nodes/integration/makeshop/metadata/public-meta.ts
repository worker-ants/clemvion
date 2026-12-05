/**
 * MakeShop Shop API — frontend-facing operation metadata.
 *
 * Internal `MakeshopOperationMetadata` (`./types.ts`) carries `method` / `path`
 * for the runtime HTTP dispatcher. Frontend does NOT need those — the dynamic
 * form only renders labels + typed fields. We expose a strict subset to:
 *
 *   1. avoid leaking URL structure into client bundles, and
 *   2. force a deliberate decision when a new metadata field appears
 *      (Public type controls what reaches frontend).
 *
 * Mirrors the Cafe24 public-meta shape (`../../cafe24/metadata/public-meta.ts`)
 * minus the `restrictedApproval` / planned channels — every MakeShop operation
 * is supported (no planned tier yet).
 */

import type {
  OpDescriber,
  OpDescription,
  OpEffect,
} from '../../_ops/integration-ops.types.js';
import {
  MAKESHOP_OPERATIONS_BY_RESOURCE,
  type MakeshopFieldSpec,
  type MakeshopOperationMetadata,
  type MakeshopResource,
} from './index.js';

export interface PublicMakeshopField {
  name: string;
  type: MakeshopFieldSpec['type'];
  /** Position in the HTTP request — kept so the dynamic form can label
   *  fields by their semantic role (path / query / body). Not used for
   *  dispatch by the frontend; backend is the only HTTP caller. */
  location: MakeshopFieldSpec['location'];
  required: boolean;
  description?: string;
  enum?: readonly string[];
  default?: unknown;
}

export interface PublicMakeshopOperation {
  status: 'supported';
  id: string;
  /**
   * Frontend i18n dict (`makeshopCatalog.<key>`) lookup key. 형식:
   * `makeshop.<resource>.<id>`. SoT: spec/conventions/makeshop-api-metadata.md §2.
   * dict lookup miss 시 frontend 는 본 키를 그대로 노출 (fallback) — drift 즉시 감지.
   */
  labelKey: string;
  description: string;
  scope: 'read' | 'write';
  /**
   * 부수효과. 실행 층 dry-run 판정 규칙 1 의 값이다([CLE-NODE-INT-COMMON-OPS] 「dry-run 판정」).
   * `scope`(권한 범위)와 다를 수 있어서 부수효과는 이 값으로 본다. MakeShop 은 응답 필드를 싣지 않는다.
   */
  effect: OpEffect;
  paginated: boolean;
  requiredFields: readonly string[];
  fields: readonly PublicMakeshopField[];
}

export interface PublicMakeshopExtras {
  operationsByResource: Record<
    MakeshopResource,
    readonly PublicMakeshopOperation[]
  >;
}

/**
 * Project an internal `MakeshopOperationMetadata` into its public shape.
 * `method` and `path` are intentionally dropped — frontend renders the
 * form from labels + field types only.
 *
 * @param op - Internal operation metadata row from `MAKESHOP_OPERATIONS_BY_RESOURCE`.
 * @param resource - MakeShop resource key (e.g. `"product"`). Used to build `labelKey`.
 * @param described - 실행 층 `describe` 가 낸 값. `effect` 만 싣는다.
 */
export function toPublicMakeshopOperation(
  op: MakeshopOperationMetadata,
  resource: MakeshopResource,
  described: Pick<OpDescription, 'effect'>,
): PublicMakeshopOperation {
  const required = new Set(op.requiredFields);
  const fields: PublicMakeshopField[] = Object.entries(op.fields).map(
    ([name, spec]) => ({
      name,
      type: spec.type,
      location: spec.location,
      required: required.has(name),
      description: spec.description,
      enum: spec.enum,
      default: spec.default,
    }),
  );
  return {
    status: 'supported',
    id: op.id,
    labelKey: `makeshop.${resource}.${op.id}`,
    description: op.description,
    scope: op.scopeType,
    effect: described.effect,
    paginated: op.paginated === true,
    requiredFields: op.requiredFields,
    fields,
  };
}

/**
 * Build the full `extras` payload for the makeshop node. Pure derivation from
 * compile-time data — `makeshop.component.ts` builds it once and returns the
 * same object on every `GET /nodes/definitions` request.
 *
 * @param describe - MakeShop operation 을 설명하는 실행 층 함수. 메타데이터의 operation 을 모르면 던진다.
 */
export function buildMakeshopExtras(
  describe: OpDescriber,
): PublicMakeshopExtras {
  const operationsByResource = {} as Record<
    MakeshopResource,
    readonly PublicMakeshopOperation[]
  >;

  for (const [resource, ops] of Object.entries(
    MAKESHOP_OPERATIONS_BY_RESOURCE,
  ) as Array<[MakeshopResource, readonly MakeshopOperationMetadata[]]>) {
    operationsByResource[resource] = ops.map((op) => {
      const described = describe(op.id);
      if (!described) {
        throw new Error(
          `makeshop operation '${op.id}' 을 실행 층 describe 가 찾지 못했다`,
        );
      }
      return toPublicMakeshopOperation(op, resource, described);
    });
  }

  return { operationsByResource };
}
