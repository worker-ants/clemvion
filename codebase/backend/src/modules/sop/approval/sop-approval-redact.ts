import { deepRedactSecrets } from '../../../shared/utils/sanitize-error-message';
import type { SopApprovalActionCopy } from '../runner/sop-runner.types';
import { redactSopNamedValue } from '../trace/sop-credential-name';

/**
 * 담당자에게 보일 사본에서 자격 증명을 가린다. 이름이 자격 증명을 뜻하는 입력값을 먼저 가리고 공용 마스킹을 건다.
 * 계약의 입력 이름은 `pw` 처럼 짧을 수 있어 고객이 본 표시 이름도 본다. 저장하기 전과 조회 응답에서 함께 쓴다. 승인한
 * action 은 체크포인트의 값으로 실행하므로 사본을 가려도 달라지지 않는다. 근거: NERV `CLE-SOP-APPROVAL-DATA`
 * 「자격 증명은 가려서 보인다」.
 */
export function redactSopApprovalAction(
  action: SopApprovalActionCopy,
): SopApprovalActionCopy {
  const params = action.params.map((param) => ({
    ...param,
    value: redactSopNamedValue(
      param.label,
      redactSopNamedValue(param.name, param.value),
    ),
  }));
  return deepRedactSecrets({ ...action, params }) as SopApprovalActionCopy;
}
