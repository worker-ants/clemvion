import {
  type NodeExecution,
  NodeExecutionStatus,
} from '../../node-executions/entities/node-execution.entity';
import { loadFinishedNodes } from './finished-nodes';

describe('loadFinishedNodes — 노드마다 최신 출력', () => {
  const row = (
    id: string,
    nodeId: string,
    second: number,
    over: Partial<NodeExecution>,
  ): NodeExecution =>
    ({
      id,
      nodeId,
      executionId: 'e1',
      parentNodeExecutionId: null,
      startedAt: new Date(Date.UTC(2027, 0, 1, 0, 0, second)),
      status: NodeExecutionStatus.COMPLETED,
      outputData: { config: {}, output: { from: id } },
      error: null,
      ...over,
    }) as unknown as NodeExecution;

  /** `rows` 는 DB 조회처럼 늦게 시작한 차례로 준다. */
  const load = (rows: NodeExecution[]) =>
    loadFinishedNodes('e1', null, {
      nodeExecutions: {
        find: jest.fn().mockResolvedValue(rows),
        findOneBy: jest.fn().mockResolvedValue(null),
      },
      nodes: { find: jest.fn().mockResolvedValue([]) },
    });

  const skipped: Partial<NodeExecution> = {
    status: NodeExecutionStatus.SKIPPED,
    outputData: null as never,
    error: { message: 'boom' },
  };

  it('다시 실행해 건너뛴 노드는 앞서 완료한 행의 출력을 되살리지 않는다', async () => {
    const { outputs } = await load([
      row('a2', 'a', 3, skipped),
      row('b1', 'b', 2, {}),
      row('a1', 'a', 1, {}),
    ]);

    expect(outputs.has('a')).toBe(false);
    expect(outputs.get('b')?.structured.output).toEqual({ from: 'b1' });
  });

  it('비활성으로 지나간 행은 앞서 완료한 행의 출력을 지우지 않는다', async () => {
    const { outputs } = await load([
      row('a2', 'a', 2, { ...skipped, error: null }),
      row('a1', 'a', 1, {}),
    ]);

    expect(outputs.get('a')?.structured.output).toEqual({ from: 'a1' });
  });

  it('건너뛴 뒤 다시 완료한 노드는 마지막 출력을 되살린다', async () => {
    const { outputs } = await load([
      row('a3', 'a', 3, {}),
      row('a2', 'a', 2, skipped),
      row('a1', 'a', 1, {}),
    ]);

    expect(outputs.get('a')?.structured.output).toEqual({ from: 'a3' });
  });
});
