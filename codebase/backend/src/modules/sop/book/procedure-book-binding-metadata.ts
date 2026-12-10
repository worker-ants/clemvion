import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import { listAllCafe24Operations } from '../../../nodes/integration/cafe24/metadata';
import { listAllMakeshopOperations } from '../../../nodes/integration/makeshop/metadata';
import type {
  BindingOperationConstraint,
  BindingOperationInfo,
  BindingOperationLookup,
  BindingOperationService,
} from './procedure-book-binding-operations';

/**
 * 서버의 operation 메타데이터로 만든 {@link BindingOperationLookup}. 근거: NERV `CLE-SOP-BOOK-CHECK` 「메타데이터」.
 *
 * - 입력 필드 · 필드 종류 · 위치 · 필수 입력 · 조건부 필수 입력 · 별도 승인 표시는 Cafe24 · MakeShop 메타데이터에서 읽는다.
 * - 부수효과 `effect` 와 응답 필드 목록 `responseFields` 는 공통 실행 층의 operation 설명(`IntegrationOps.describe`)에서
 *   읽는다. 노드 정의 API 의 `operationsByResource` 가 화면에 주는 값과 같은 출처다.
 * - operation 이름은 리소스 없이 operation ID 하나로 찾는다(`order_get`). 공통 실행 층이 찾는 방식과 같다.
 *
 * 통합 노드 모듈을 가져오므로 절차집 모듈의 진입점(`index.ts`)에서 내보내지 않는다. 검사 모듈은 인터페이스만 본다.
 */

interface MetadataOperation {
  id: string;
  fields: BindingOperationInfo['fields'];
  requiredFields: readonly string[];
  constraints?: ReadonlyArray<{ kind: string; fields?: readonly string[] }>;
  restrictedApproval?: unknown;
}

function byOperationId(
  entries: ReadonlyArray<{ operation: MetadataOperation }>,
): ReadonlyMap<string, MetadataOperation> {
  return new Map(entries.map(({ operation }) => [operation.id, operation]));
}

/** 값에 따라 달라지는 제약(`implies` · `impliesValue`)은 승인 때 보지 않는다. */
function requiredGroups(
  operation: MetadataOperation,
): BindingOperationConstraint[] {
  return (operation.constraints ?? []).flatMap((constraint) =>
    (constraint.kind === 'oneOf' || constraint.kind === 'allOrNone') &&
    constraint.fields
      ? [{ kind: constraint.kind, fields: constraint.fields }]
      : [],
  );
}

export function createBindingOperationLookup(
  ops: Pick<IntegrationOps, 'describe'> = new IntegrationOps(),
): BindingOperationLookup {
  const metadata: Readonly<
    Record<BindingOperationService, ReadonlyMap<string, MetadataOperation>>
  > = {
    cafe24: byOperationId(listAllCafe24Operations()),
    makeshop: byOperationId(listAllMakeshopOperations()),
  };
  return {
    describe(service, operation) {
      const found = metadata[service].get(operation);
      const description = ops.describe(service, operation);
      if (!found || !description) return null;
      return {
        fields: found.fields,
        requiredFields: found.requiredFields,
        constraints: requiredGroups(found),
        effect: description.effect,
        ...(description.responseFields
          ? { responseFields: description.responseFields }
          : {}),
        restrictedApproval: found.restrictedApproval !== undefined,
      };
    },
  };
}
