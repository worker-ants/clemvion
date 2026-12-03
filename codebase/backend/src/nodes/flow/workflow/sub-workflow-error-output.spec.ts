import {
  buildSubWorkflowErrorOutput,
  buildWorkflowConfigEcho,
} from './sub-workflow-error-output.js';
import { ErrorCode } from '../../core/error-codes.js';
import { WorkflowNotFoundError } from '../../../modules/execution-engine/workflow-errors.js';

/**
 * 서브 워크플로우 호출 실패의 노드 출력(REQ-SUBWF-018 · 025). 대기 없이 실패한 호출은 `WorkflowHandler` 가,
 * park 뒤 재개한 호출의 실패는 엔진(`routeCalledFrameFailure`)이 이 두 함수로 출력을 만든다. 두 경로의 출력이
 * 같아야 하므로 모양을 여기서 고정한다. 에러 코드 매핑(`mapSubWorkflowError`)의 경우별 검증은
 * `workflow.handler.spec.ts` 에 있다.
 */
describe('buildWorkflowConfigEcho', () => {
  it('설정 에코는 원문 설정의 다섯 필드만 싣고 평가 전 표현식을 그대로 둔다', () => {
    const echo = buildWorkflowConfigEcho({
      workflowId: 'wf-sub',
      workflowName: 'Sub',
      mode: 'async',
      inputMapping: [{ paramName: 'p', expression: '{{ $input.data }}' }],
      timeout: 30,
      extra: 'dropped',
    });

    expect(echo).toEqual({
      workflowId: 'wf-sub',
      workflowName: 'Sub',
      mode: 'async',
      inputMapping: [{ paramName: 'p', expression: '{{ $input.data }}' }],
      timeout: 30,
    });
  });

  it('mode 가 없으면 sync 로 싣고 나머지 빈 필드는 undefined 로 둔다', () => {
    expect(buildWorkflowConfigEcho({})).toEqual({
      workflowId: undefined,
      workflowName: undefined,
      mode: 'sync',
      inputMapping: undefined,
      timeout: undefined,
    });
  });
});

describe('buildSubWorkflowErrorOutput', () => {
  const echo = buildWorkflowConfigEcho({ workflowId: 'wf-sub', mode: 'sync' });

  it('에러 출력은 설정 에코 · 에러 봉투 · error 포트를 싣는다', () => {
    expect(buildSubWorkflowErrorOutput(echo, new Error('boom'))).toEqual({
      config: echo,
      output: {
        error: {
          code: ErrorCode.SUB_WORKFLOW_FAILED,
          message: 'boom',
          details: { workflowId: 'wf-sub', mode: 'sync' },
        },
      },
      port: 'error',
    });
  });

  it('에러 코드는 던진 에러의 종류로 정한다', () => {
    const out = buildSubWorkflowErrorOutput(
      echo,
      new WorkflowNotFoundError('wf-sub'),
    );

    expect(out.output.error.code).toBe(ErrorCode.SUB_WORKFLOW_NOT_FOUND);
  });

  it('Error 가 아닌 값을 던져도 문자열로 바꿔 메시지에 싣는다', () => {
    expect(
      buildSubWorkflowErrorOutput(echo, 'plain').output.error.message,
    ).toBe('plain');
  });

  it('긴 메시지는 잘라서 싣는다', () => {
    const message = buildSubWorkflowErrorOutput(
      echo,
      new Error('x'.repeat(2000)),
    ).output.error.message;

    expect(message.length).toBeLessThan(2000);
    expect(message.startsWith('x'.repeat(100))).toBe(true);
  });
});
