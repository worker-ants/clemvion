import { BadRequestException } from '@nestjs/common';
import { RESERVED_INPUT_MAPPING_PARAM_MESSAGE } from '../../nodes/flow/workflow/workflow.schema';
import { assertWorkflowNodeConfigsSavable } from './workflow-node-save-check';

const IDENTITY_MAPPING = {
  workflowId: 'wf-child',
  inputMapping: [
    { paramName: 'orderId', expression: '{{ $input.orderId }}' },
    { paramName: 'identity', expression: '{{ $identity }}' },
  ],
};

function catchError(run: () => void): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  throw new Error('예외가 나지 않았다');
}

function bodyOf(error: unknown) {
  expect(error).toBeInstanceOf(BadRequestException);
  return (error as BadRequestException).getResponse() as {
    code: string;
    message: string;
    details: Array<{ field: string; message: string; code: string }>;
  };
}

describe('assertWorkflowNodeConfigsSavable (REQ-SUBWF-033)', () => {
  it('identity 입력 매핑이 있으면 VALIDATION_ERROR · INVALID_FIELD 로 거부한다', () => {
    const body = bodyOf(
      catchError(() =>
        assertWorkflowNodeConfigsSavable([
          {
            type: 'workflow',
            config: IDENTITY_MAPPING,
            fieldPrefix: 'nodes[2].',
          },
        ]),
      ),
    );
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.details).toEqual([
      {
        field: 'nodes[2].config.inputMapping[1].paramName',
        message: RESERVED_INPUT_MAPPING_PARAM_MESSAGE,
        code: 'INVALID_FIELD',
      },
    ]);
  });

  it('접두어가 빈 문자열이면 config 부터 시작하는 경로를 낸다(노드 API)', () => {
    const body = bodyOf(
      catchError(() =>
        assertWorkflowNodeConfigsSavable([
          { type: 'workflow', config: IDENTITY_MAPPING, fieldPrefix: '' },
        ]),
      ),
    );
    expect(body.details.map((detail) => detail.field)).toEqual([
      'config.inputMapping[1].paramName',
    ]);
  });

  it('여러 노드의 문제를 한 번에 모아 거부한다', () => {
    const body = bodyOf(
      catchError(() =>
        assertWorkflowNodeConfigsSavable([
          {
            type: 'workflow',
            config: IDENTITY_MAPPING,
            fieldPrefix: 'nodes[0].',
          },
          {
            type: 'workflow',
            config: { inputMapping: [{ paramName: 'p', expression: 'x' }] },
            fieldPrefix: 'nodes[1].',
          },
          {
            type: 'workflow',
            config: {
              inputMapping: [{ paramName: 'identity', expression: 'y' }],
            },
            fieldPrefix: 'nodes[4].',
          },
        ]),
      ),
    );
    expect(body.details.map((detail) => detail.field)).toEqual([
      'nodes[0].config.inputMapping[1].paramName',
      'nodes[4].config.inputMapping[0].paramName',
    ]);
  });

  it('워크플로우 호출 노드가 아니면 같은 모양의 config 도 검사하지 않는다', () => {
    expect(() =>
      assertWorkflowNodeConfigsSavable([
        {
          type: 'sop_agent',
          config: IDENTITY_MAPPING,
          fieldPrefix: 'nodes[0].',
        },
        { type: 'code', config: IDENTITY_MAPPING, fieldPrefix: 'nodes[1].' },
      ]),
    ).not.toThrow();
  });

  it('문제가 없으면 통과한다', () => {
    expect(() =>
      assertWorkflowNodeConfigsSavable([
        {
          type: 'workflow',
          config: {
            inputMapping: [{ paramName: 'identityId', expression: 'x' }],
          },
          fieldPrefix: 'nodes[0].',
        },
        { type: 'workflow', config: {}, fieldPrefix: 'nodes[1].' },
      ]),
    ).not.toThrow();
    expect(() => assertWorkflowNodeConfigsSavable([])).not.toThrow();
  });
});
