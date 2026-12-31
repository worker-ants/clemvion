import type { GraphEdge } from '../graph/graph-builder';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../../node-executions/entities/node-execution.entity';
import { RETRY_STATE_KEY } from './resume-state.schema';
import {
  callInputOf,
  firstInputOf,
  restoreRow,
  restoredCallOf,
  routingOf,
} from './restored-step';

describe('restoreRow', () => {
  const restore = (
    status: NodeExecutionStatus,
    outputData: unknown,
    error: unknown = null,
  ) =>
    restoreRow({
      row: { id: 'r', nodeId: 'n', status, outputData, error } as NodeExecution,
    });
  const { COMPLETED, FAILED, SKIPPED, CANCELLED } = NodeExecutionStatus;
  const base = { rowId: 'r', nodeId: 'n' };

  it('완료한 행은 고른 포트로 이어 가고 출력은 캐시에 넣을 값에만 남긴다', () => {
    const restored = restore(COMPLETED, {
      config: { a: 1 },
      output: { b: 2 },
      port: 'yes',
    });
    expect(restored?.step).toEqual({
      ...base,
      routing: { _selectedPort: 'yes' },
      opensNext: true,
    });
    expect(restored?.stored?.flat).toMatchObject({
      b: 2,
      _selectedPort: 'yes',
    });
    expect(restored?.stored?.structured).toMatchObject({
      output: { b: 2 },
      port: 'yes',
    });
  });

  it.each([
    [{ _selectedPort: 'x', a: 1 }],
    [{ config: {}, output: { a: 1 }, port: 'x' }],
    [{ port: 'x', data: { a: 1 } }],
    [{ status: 'waiting_for_input', a: 1 }],
  ])(
    '에러가 남은 완료 행(기본 출력)은 저장한 값이 %j 이어도 포트를 고르거나 대기하지 않는다',
    (outputData) => {
      const restored = restore(COMPLETED, outputData, { message: '실패' });
      expect(restored?.step).toEqual({
        ...base,
        routing: {},
        opensNext: true,
      });
      expect(restored?.stored?.flat).not.toHaveProperty('_selectedPort');
      expect(restored?.stored?.flat).not.toHaveProperty(
        'status',
        'waiting_for_input',
      );
    },
  );

  it('출력이 없는 완료 행도 이어 간다', () => {
    expect(restore(COMPLETED, null)).toEqual({
      step: { ...base, opensNext: true },
    });
  });

  it('건너뛴 행은 에러가 있을 때만 이어 간다', () => {
    expect(restore(SKIPPED, null, { message: '실패' })?.step.opensNext).toBe(
      true,
    );
    expect(restore(SKIPPED, null)?.step.opensNext).toBe(false);
  });

  it.each([
    ['핸들러의 출력', { config: {}, output: { x: 1 }, port: 'error' }],
    ['처리 방식이 저장한 출력', { error: { code: 'E', message: 'm' } }],
  ])('에러 포트로 끝난 실패는 끝난 노드다: %s', (_name, outputData) => {
    const restored = restore(FAILED, outputData);
    expect(restored?.step).toMatchObject({ failed: true, opensNext: true });
    expect(restored?.step.routing).toEqual({ _selectedPort: 'error' });
    expect(restored?.stored?.structured.port).toBe('error');
  });

  it.each([
    ['출력 없음', FAILED, null],
    ['다른 포트', FAILED, { config: {}, output: {}, port: 'out' }],
    ['에러가 아닌 옛 출력', FAILED, { partial: true }],
    ['원시값', FAILED, 'text'],
    ['취소', CANCELLED, null],
  ])('실행을 멈춘 행은 끝난 노드가 아니다: %s', (_name, status, output) => {
    expect(restore(status, output)).toBeNull();
  });
});

describe('routingOf', () => {
  it.each([
    ['고른 포트', { _selectedPort: 'a', b: 1 }, { _selectedPort: 'a' }],
    ['Parallel 의 분기 수', { count: 3, branches: [1] }, { branchCount: 3 }],
    ['분기 수가 없는 Parallel 출력', { branches: [1, 2] }, { branchCount: 2 }],
    ['숫자가 아닌 count', { count: '3' }, {}],
    ['원시값', 'text', {}],
    ['없음', null, {}],
  ])('다음 노드를 고를 때 읽는 값만 남긴다: %s', (_name, flat, expected) => {
    expect(routingOf(flat)).toEqual(expected);
  });
});

describe('restoredCallOf', () => {
  const step = (nodeId: string) => ({ rowId: nodeId, nodeId, opensNext: true });
  const calls = [
    { steps: [step('a')] },
    { steps: [step('b')], firstInput: { nodeId: 'b', input: {} } },
  ];

  it('깊이에 맞는 호출을 돌려준다', () => {
    expect(restoredCallOf(calls, 1, 2)).toBe(calls[1]);
  });

  it('호출 수가 다르면 모든 호출의 단계를 순서대로 합친다', () => {
    expect(restoredCallOf(calls, 1, 3)).toEqual({
      steps: [step('a'), step('b')],
    });
  });

  it('되살린 호출이 없으면 빈 단계다', () => {
    expect(restoredCallOf(undefined, 0, 1)).toEqual({ steps: [] });
  });
});

describe('callInputOf', () => {
  const edges = (...sources: string[]) =>
    new Map([
      ['n', sources.map((sourceNodeId) => ({ sourceNodeId }) as GraphEdge)],
    ]);
  const first = (input: Record<string, unknown>) =>
    firstInputOf({ nodeId: 'n', inputData: input });

  it('연결선이 하나면 노드의 입력이 그대로 호출의 입력이다', () => {
    expect(callInputOf(first({ a: 1 }), ['t'], edges('t'))).toEqual({ a: 1 });
  });

  it('연결선이 여럿이면 트리거의 몫만 꺼낸다', () => {
    const input = first({ t: { a: 1 }, back: { b: 2 } });
    expect(callInputOf(input, ['t'], edges('t', 'back'))).toEqual({ a: 1 });
    expect(callInputOf(input, ['other'], edges('t', 'back'))).toBeUndefined();
  });

  it('재시도가 넣어 둔 상태는 입력에서 뺀다', () => {
    expect(
      callInputOf(first({ a: 1, [RETRY_STATE_KEY]: {} }), ['t'], edges('t')),
    ).toEqual({ a: 1 });
  });

  it('시작한 노드가 없으면 알 수 없다', () => {
    expect(callInputOf(undefined, ['t'], edges('t'))).toBeUndefined();
  });
});
