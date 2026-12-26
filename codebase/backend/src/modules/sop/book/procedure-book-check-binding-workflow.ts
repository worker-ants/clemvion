import {
  checkOutputMapping,
  checkValueExpressions,
} from './procedure-book-check-binding-common';
import type {
  ToolCheck,
  WorkflowBinding,
} from './procedure-book-check-binding-context';
import { checkResponseExample } from './procedure-book-check-binding-example';
import { checkOwner } from './procedure-book-check-binding-owner';
import { readsOutputOrOwner } from './procedure-book-response-path';

/**
 * 워크플로우 바인딩 검사. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」 · 「워크플로우」.
 *
 * 절차집에는 이름표만 있어서 실제 워크플로우를 보지 않는다. 파라미터가 맞는지와 입력을 기다리는 노드가 있는지는 노드의 그래프 경고와
 * 실행 때의 확인이 본다. 워크플로우가 조회만 하는지도 알 수 없어서 읽기 계약에는 경고를 낸다.
 */
export function checkWorkflowBinding(
  t: ToolCheck,
  binding: WorkflowBinding,
): void {
  for (const [name, value] of Object.entries(binding.params ?? {})) {
    checkValueExpressions(t, value, `binding.params.${name}`);
  }
  if (t.tool.type === 'read') {
    t.issues.warning(
      'binding-workflow-read-unverified',
      t.at,
      { operation: binding.operation },
      'binding.operation',
    );
  }
  if (readsOutputOrOwner(binding)) checkResponseExample(t, binding);
  checkOutputMapping(t, binding);
  checkOwner(t, binding);
}
