/**
 * Cafe24 Admin API — frontend-facing operation metadata.
 *
 * Internal `Cafe24OperationMetadata` (`./types.ts`) carries `method` / `path`
 * for the runtime HTTP dispatcher. Frontend does NOT need those — the dynamic
 * form only renders labels + typed fields. We expose a strict subset to:
 *
 *   1. avoid leaking URL structure into client bundles, and
 *   2. force a deliberate decision when a new metadata field appears
 *      (Public type controls what reaches frontend).
 *
 * Ships through `GET /nodes/definitions` as
 * `cafe24NodeDefinition.extras.operationsByResource[<resource>][i]`. See
 * `spec/4-nodes/4-integration/4-cafe24.md` §9.3 + `cafe24.component.ts`.
 */

import type {
  OpDescriber,
  OpDescription,
  OpEffect,
} from '../../_ops/integration-ops.types.js';
import {
  CAFE24_OPERATIONS_BY_RESOURCE,
  type Cafe24FieldSpec,
  type Cafe24OperationMetadata,
  type Cafe24Resource,
  type Cafe24RestrictedApproval,
} from './index.js';
import {
  CAFE24_PLANNED_BY_RESOURCE,
  type Cafe24PlannedOperationEntry,
} from './planned.js';

export interface PublicCafe24Field {
  name: string;
  type: Cafe24FieldSpec['type'];
  /** Position in the HTTP request — kept so the dynamic form can label
   *  fields by their semantic role (path / query / body). Not used for
   *  dispatch by the frontend; backend is the only HTTP caller. */
  location: Cafe24FieldSpec['location'];
  required: boolean;
  description?: string;
  enum?: readonly string[];
  default?: unknown;
}

export interface PublicCafe24OperationSupported {
  status: 'supported';
  id: string;
  /**
   * Frontend i18n dict (`cafe24Catalog.<key>`) lookup key. 형식:
   * `cafe24.<resource>.<id>`. SoT: spec/conventions/cafe24-api-metadata.md §7.5.
   * dict lookup miss 시 frontend 는 본 키를 그대로 노출 (fallback) — drift 즉시 감지.
   */
  labelKey: string;
  description: string;
  scope: 'read' | 'write';
  /**
   * 부수효과. 실행 층 dry-run 판정 규칙 1 의 값이다([CLE-NODE-INT-COMMON-OPS] 「dry-run 판정」).
   * `scope`(권한 범위)와 다를 수 있어서 부수효과는 이 값으로 본다.
   */
  effect: OpEffect;
  paginated: boolean;
  requiredFields: readonly string[];
  fields: readonly PublicCafe24Field[];
  /**
   * 응답 본문 필드 경로(`order.order_id`, 배열 첨자 없음). 생성 파일에 operation 이 없으면 싣지 않는다
   * ([CLE-C24-META] §9 「응답 필드」).
   */
  responseFields?: readonly string[];
  /**
   * Cafe24 partner-approval marker. Present iff backend metadata declares
   * `restrictedApproval` for this operation. Frontend renders a ⚠ badge
   * + tooltip when set. SoT: `spec/conventions/cafe24-restricted-scopes.md`.
   */
  restrictedApproval?: Cafe24RestrictedApproval;
}

export interface PublicCafe24OperationPlanned {
  status: 'planned';
  id: string;
  /** `cafe24.<resource>.<id>` — same shape as supported. */
  labelKey: string;
  paginated: boolean;
}

export type PublicCafe24Operation =
  PublicCafe24OperationSupported | PublicCafe24OperationPlanned;

export interface PublicCafe24Extras {
  operationsByResource: Record<
    Cafe24Resource,
    readonly PublicCafe24OperationSupported[]
  >;
  plannedByResource: Record<
    Cafe24Resource,
    readonly PublicCafe24OperationPlanned[]
  >;
}

/**
 * Project an internal `Cafe24OperationMetadata` into its public shape.
 * `method` and `path` are intentionally dropped — frontend renders the
 * form from labels + field types only.
 *
 * @param op - Internal operation metadata row from `CAFE24_OPERATIONS_BY_RESOURCE`.
 * @param resource - Cafe24 resource key (e.g. `"product"`). Used to build `labelKey`.
 * @param described - 실행 층 `describe` 가 낸 `effect` · `responseFields`.
 */
export function toPublicSupportedOperation(
  op: Cafe24OperationMetadata,
  resource: Cafe24Resource,
  described: Pick<OpDescription, 'effect' | 'responseFields'>,
): PublicCafe24OperationSupported {
  const required = new Set(op.requiredFields);
  const fields: PublicCafe24Field[] = Object.entries(op.fields).map(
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
    labelKey: `cafe24.${resource}.${op.id}`,
    description: op.description,
    scope: op.scopeType,
    effect: described.effect,
    paginated: op.paginated === true,
    requiredFields: op.requiredFields,
    fields,
    ...(described.responseFields
      ? { responseFields: described.responseFields }
      : {}),
    ...(op.restrictedApproval
      ? { restrictedApproval: op.restrictedApproval }
      : {}),
  };
}

/**
 * @param op - Planned operation entry from `CAFE24_PLANNED_BY_RESOURCE`.
 * @param resource - Cafe24 resource key. Used to build `labelKey`.
 */
function toPublicPlannedOperation(
  op: Cafe24PlannedOperationEntry,
  resource: Cafe24Resource,
): PublicCafe24OperationPlanned {
  return {
    status: 'planned',
    id: op.id,
    labelKey: `cafe24.${resource}.${op.id}`,
    paginated: op.paginated === true,
  };
}

/**
 * Build the full `extras` payload for the cafe24 node — called once per
 * `GET /nodes/definitions` request. Cheap (pure map over compile-time data).
 *
 * @param describe - Cafe24 operation 을 설명하는 실행 층 함수. 메타데이터의 operation 을 모르면 던진다.
 */
export function buildCafe24Extras(describe: OpDescriber): PublicCafe24Extras {
  const operationsByResource = {} as Record<
    Cafe24Resource,
    readonly PublicCafe24OperationSupported[]
  >;
  const plannedByResource = {} as Record<
    Cafe24Resource,
    readonly PublicCafe24OperationPlanned[]
  >;

  for (const [resource, ops] of Object.entries(
    CAFE24_OPERATIONS_BY_RESOURCE,
  ) as Array<[Cafe24Resource, readonly Cafe24OperationMetadata[]]>) {
    operationsByResource[resource] = ops.map((op) => {
      const described = describe(op.id);
      if (!described) {
        throw new Error(
          `cafe24 operation '${op.id}' 을 실행 층 describe 가 찾지 못했다`,
        );
      }
      return toPublicSupportedOperation(op, resource, described);
    });
  }
  for (const [resource, ops] of Object.entries(
    CAFE24_PLANNED_BY_RESOURCE,
  ) as Array<[Cafe24Resource, readonly Cafe24PlannedOperationEntry[]]>) {
    plannedByResource[resource] = ops.map((op) =>
      toPublicPlannedOperation(op, resource),
    );
  }

  return { operationsByResource, plannedByResource };
}
