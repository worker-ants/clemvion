import type { BindingOperationLookup } from './procedure-book-binding-operations';
import type {
  BindingIssueCollector,
  ToolCheck,
} from './procedure-book-check-binding-context';
import { checkHttpBinding } from './procedure-book-check-binding-http';
import { checkMcpBinding } from './procedure-book-check-binding-mcp';
import {
  checkEmailBinding,
  checkWebhookBinding,
} from './procedure-book-check-binding-notify';
import { checkOperationBinding } from './procedure-book-check-binding-operation';
import { checkWorkflowBinding } from './procedure-book-check-binding-workflow';
import { toolTarget } from './procedure-book-check-context';
import {
  CheckIssueCollector,
  type ProcedureBookCheckResult,
  summarizeProcedureBookCheck,
} from './procedure-book-check-issues';
import type {
  ProcedureBookBinding,
  ProcedureBookDefinition,
} from './procedure-book-definition.schema';

/**
 * 승인 검증의 바인딩 검사 진입점. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」 · 「결과 형식」.
 *
 * 정규형 정의와 operation 메타데이터({@link BindingOperationLookup})만 본다. 연결 · 외부 API 를 부르지 않는다.
 * 실행할 때 같은 종류를 다시 확인하는 것은 도구 실행기의 몫이다(`CLE-SOP-TOOL`).
 *
 * 계약마다 바인딩이 있어야 하는지 보고 바인딩 종류별 검사로 넘긴다. Cafe24 · MakeShop 은
 * `procedure-book-check-binding-operation.ts`, HTTP 는 `procedure-book-check-binding-http.ts`, 이메일 · 웹훅은
 * `procedure-book-check-binding-notify.ts`, MCP 는 `procedure-book-check-binding-mcp.ts`, 워크플로우는
 * `procedure-book-check-binding-workflow.ts` 다.
 * 코드 목록과 검사 파일들이 함께 쓰는 타입은 `procedure-book-check-binding-context.ts` 에 있다.
 */

export {
  type BindingCheckErrorCode,
  type BindingCheckWarningCode,
  PROCEDURE_BOOK_BINDING_CHECK_ERRORS,
  PROCEDURE_BOOK_BINDING_CHECK_WARNINGS,
} from './procedure-book-check-binding-context';

type BindingCheck<B extends ProcedureBookBinding> = (
  t: ToolCheck,
  binding: B,
  operations: BindingOperationLookup,
) => void;

/** 바인딩 종류마다 검사 하나. 종류를 더하면 여기에 검사가 없다는 타입 오류가 난다. */
const BINDING_CHECKS: {
  readonly [S in ProcedureBookBinding['service']]: BindingCheck<
    Extract<ProcedureBookBinding, { service: S }>
  >;
} = {
  http: checkHttpBinding,
  cafe24: checkOperationBinding,
  makeshop: checkOperationBinding,
  email: checkEmailBinding,
  webhook: checkWebhookBinding,
  mcp: checkMcpBinding,
  workflow: checkWorkflowBinding,
};

/** 바인딩 검사를 돌려 발견을 모은 수집기를 돌려준다. 정의 검사의 수집기와 함께 결과로 묶을 때 쓴다. */
export function collectBindingIssues(
  definition: ProcedureBookDefinition,
  operations: BindingOperationLookup,
): BindingIssueCollector {
  const issues: BindingIssueCollector = new CheckIssueCollector();
  const toolById = new Map(definition.tools.map((tool) => [tool.id, tool]));
  definition.tools.forEach((tool, index) => {
    checkToolBinding(
      {
        issues,
        tool,
        at: toolTarget(index, tool.id),
        toolById,
        principalPaths: [],
      },
      operations,
    );
  });
  return issues;
}

/** 바인딩 검사를 돌려 발견을 정의 순서(계약 순서)로 돌려준다. */
export function checkProcedureBookBindings(
  definition: ProcedureBookDefinition,
  operations: BindingOperationLookup,
): ProcedureBookCheckResult {
  return summarizeProcedureBookCheck(
    collectBindingIssues(definition, operations),
  );
}

function checkToolBinding(
  t: ToolCheck,
  operations: BindingOperationLookup,
): void {
  const { binding } = t.tool;
  if (t.tool.returns === 'guides') {
    if (binding) {
      t.issues.error('binding-not-allowed', t.at, {}, 'binding');
    }
    return;
  }
  if (!binding) {
    t.issues.error('binding-missing', t.at, {}, 'binding');
    return;
  }
  // 서비스와 검사의 짝은 `BINDING_CHECKS` 가 지킨다. 유니온으로는 그 짝이 드러나지 않아 여기서 한 번만 넓힌다.
  const check = BINDING_CHECKS[
    binding.service
  ] as BindingCheck<ProcedureBookBinding>;
  check(t, binding, operations);
}
