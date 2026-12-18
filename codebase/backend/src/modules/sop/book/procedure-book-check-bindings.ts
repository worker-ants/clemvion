import type { BindingOperationLookup } from './procedure-book-binding-operations';
import type {
  BindingIssueCollector,
  ToolCheck,
} from './procedure-book-check-binding-context';
import { checkHttpBinding } from './procedure-book-check-binding-http';
import { checkOperationBinding } from './procedure-book-check-binding-operation';
import { toolTarget } from './procedure-book-check-context';
import {
  CheckIssueCollector,
  type ProcedureBookCheckResult,
  summarizeProcedureBookCheck,
} from './procedure-book-check-issues';
import type { ProcedureBookDefinition } from './procedure-book-definition.schema';

/**
 * 승인 검증의 바인딩 검사 진입점. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」 · 「결과 형식」.
 *
 * 정규형 정의와 operation 메타데이터({@link BindingOperationLookup})만 본다. 연결 · 외부 API 를 부르지 않는다.
 * 실행할 때 같은 종류를 다시 확인하는 것은 도구 실행기의 몫이다(`CLE-SOP-TOOL`).
 *
 * 계약마다 바인딩이 있어야 하는지 보고 바인딩 종류별 검사로 넘긴다. Cafe24 · MakeShop 은
 * `procedure-book-check-binding-operation.ts`, HTTP 는 `procedure-book-check-binding-http.ts` 다.
 * 코드 목록과 검사 파일들이 함께 쓰는 타입은 `procedure-book-check-binding-context.ts` 에 있다.
 */

export {
  type BindingCheckErrorCode,
  type BindingCheckWarningCode,
  PROCEDURE_BOOK_BINDING_CHECK_ERRORS,
  PROCEDURE_BOOK_BINDING_CHECK_WARNINGS,
} from './procedure-book-check-binding-context';

/** 바인딩 검사를 돌려 발견을 정의 순서(계약 순서)로 돌려준다. */
export function checkProcedureBookBindings(
  definition: ProcedureBookDefinition,
  operations: BindingOperationLookup,
): ProcedureBookCheckResult {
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
  return summarizeProcedureBookCheck(issues.issues());
}

function checkToolBinding(
  t: ToolCheck,
  operations: BindingOperationLookup,
): void {
  const { binding } = t.tool;
  if (t.tool.returns === 'guides') {
    if (binding) {
      t.issues.error(
        'binding-not-allowed',
        t.at,
        '안내 문서 검색 계약(returns: guides)에는 바인딩을 적지 않습니다',
        'binding',
      );
    }
    return;
  }
  if (!binding) {
    t.issues.error('binding-missing', t.at, '바인딩이 없습니다', 'binding');
    return;
  }
  if (binding.service === 'http') {
    checkHttpBinding(t, binding);
  } else {
    checkOperationBinding(t, binding, operations);
  }
}
