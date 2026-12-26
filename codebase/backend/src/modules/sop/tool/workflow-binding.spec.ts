import type { ProcedureBookBinding } from '../book';
import type { ValueExpressionContext } from './value-expression';
import {
  fitWorkflowParameters,
  workflowBindingAdapter,
  type WorkflowBinding,
} from './workflow-binding';

const binding = (extra: Partial<WorkflowBinding> = {}): WorkflowBinding =>
  ({
    service: 'workflow',
    operation: '교환 접수',
    ...extra,
  }) as ProcedureBookBinding as WorkflowBinding;

const ctx = (input: Record<string, unknown>): ValueExpressionContext => ({
  inputFields: new Set(['orderId', 'reason', 'items']),
  input,
  principalUserId: 'member-1',
});

const resolve = (b: WorkflowBinding) => {
  const resolved = workflowBindingAdapter(b);
  if (resolved === null) throw new Error('expected a resolved binding');
  return resolved;
};

describe('workflowBindingAdapter', () => {
  it('이름표를 operation 으로 쓰고 읽기 계약도 dry-run 에서 모의로 대신한다', () => {
    expect(resolve(binding())).toMatchObject({
      operation: '교환 접수',
      operationWrite: false,
      mocksReadInDryRun: true,
      scopeOperation: null,
      mainWriteContext: {},
    });
  });

  it('값 식을 풀고 값이 없는 선택 입력은 그 파라미터를 뺀다', () => {
    const target = resolve(
      binding({
        params: {
          orderId: '$input.orderId',
          reason: '$input.reason',
          member: '$principal.userId',
          option: { list: ['$input.orderId', 'fixed'] },
        },
      }),
    ).buildTarget(ctx({ orderId: 'A-1' }), { write: true });
    expect(target).toEqual({
      service: 'workflow',
      label: '교환 접수',
      names: ['orderId', 'reason', 'member', 'option'],
      params: {
        orderId: 'A-1',
        member: 'member-1',
        option: { list: ['A-1', 'fixed'] },
      },
    });
  });

  it('params 가 없으면 빈 입력이다', () => {
    expect(
      resolve(binding()).buildTarget(ctx({}), { write: false }),
    ).toMatchObject({ names: [], params: {} });
  });

  it('읽을 것이 없으면 응답을 보지 않고 있으면 최종 출력을 그대로 뿌리로 둔다', () => {
    expect(resolve(binding()).readBody('무엇이든')).toEqual({
      ok: true,
      body: {},
    });
    expect(
      resolve(binding({ output: { 접수번호: 'ticket' } })).readBody({
        ticket: 'T-1',
      }),
    ).toEqual({ ok: true, body: { ticket: 'T-1' } });
  });
});

describe('fitWorkflowParameters', () => {
  const definitions = [
    { name: 'orderId', type: 'string', required: true },
    { name: 'count', type: 'number', required: true },
    { name: 'channel', type: 'string', defaultValue: 'chat' },
  ] as const;
  const fit = (names: string[], params: Record<string, unknown>) =>
    fitWorkflowParameters([...definitions], { names, params });

  it('기본값을 채우고 형을 바꾼다', () => {
    expect(fit(['orderId', 'count'], { orderId: 'A-1', count: '2' })).toEqual({
      ok: true,
      parameters: { orderId: 'A-1', count: 2, channel: 'chat' },
    });
  });

  it('정의에 없는 이름과 바인딩에 아예 없는 필수 파라미터는 바인딩이 어긋난 것이다', () => {
    expect(
      fit(['orderId', 'ghost'], { orderId: 'A-1', ghost: '비밀 값' }),
    ).toEqual({
      ok: false,
      code: 'SOP_TOOL_BINDING_INVALID',
      reason: 'workflow-params unknown=ghost missing=count',
    });
  });

  it('값이 비었거나 형 변환에 실패하면 입력 오류이고 까닭에는 이름과 사유만 있다', () => {
    const refused = fit(['orderId', 'count'], { count: '두 개' });
    expect(refused).toEqual({
      ok: false,
      code: 'SOP_TOOL_INVALID_INPUT',
      reason: 'workflow-params orderId:missing_required count:coerce_failed',
    });
    expect(JSON.stringify(refused)).not.toContain('두 개');
  });

  it('값이 빠진 선택 파라미터가 정의에 있으면 기본값을 쓴다', () => {
    expect(
      fit(['orderId', 'count', 'channel'], { orderId: 'A-1', count: 1 }),
    ).toMatchObject({ ok: true, parameters: { channel: 'chat' } });
  });

  it('파라미터 정의가 없는 워크플로우는 빈 바인딩만 받는다', () => {
    expect(fitWorkflowParameters([], { names: [], params: {} })).toEqual({
      ok: true,
      parameters: {},
    });
    expect(
      fitWorkflowParameters([], { names: ['x'], params: { x: 1 } }),
    ).toMatchObject({ ok: false, code: 'SOP_TOOL_BINDING_INVALID' });
  });
});
