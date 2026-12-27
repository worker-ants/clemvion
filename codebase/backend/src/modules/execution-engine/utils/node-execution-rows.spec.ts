import { FindOperator, IsNull } from 'typeorm';
import {
  type NodeExecution,
  NodeExecutionStatus,
} from '../../node-executions/entities/node-execution.entity';
import {
  groupRowsByCall,
  latestRowInCall,
  withoutBackgroundBodyRows,
} from './node-execution-rows';

describe('latestRowInCall', () => {
  it('서브 워크플로우 안이면 호출 노드 행을 부모로 둔 행만 찾는다', () => {
    expect(
      latestRowInCall('exec', 'node', { parentNodeExecutionId: 'row-call' }),
    ).toEqual({
      where: {
        executionId: 'exec',
        nodeId: 'node',
        parentNodeExecutionId: 'row-call',
      },
      order: { startedAt: 'DESC' },
    });
  });

  it('맨 바깥이면 부모가 없는 행만 찾는다', () => {
    expect(latestRowInCall('exec', 'node', {}).where).toEqual({
      executionId: 'exec',
      nodeId: 'node',
      parentNodeExecutionId: IsNull(),
    });
  });
});

describe('groupRowsByCall', () => {
  type Row = Pick<
    NodeExecution,
    'id' | 'nodeId' | 'parentNodeExecutionId' | 'status' | 'error'
  >;
  /** ID 가 곧 노드 ID 다. 같은 노드의 행이 여럿이면 `nodeId` 로 따로 준다. */
  const row = (
    id: string,
    parent: string | null = null,
    {
      nodeId = id,
      status = NodeExecutionStatus.COMPLETED,
      error = null,
    }: Partial<Row> = {},
  ): Row => ({ id, nodeId, parentNodeExecutionId: parent, status, error });

  /**
   * `started` 는 시작한 순서다. `types` 는 노드 종류이고 없으면 보통 노드다. `others` 는 끝나지 않아 넘기지 않은 행이다.
   */
  const group = async (
    started: Row[],
    anchor: Row | null,
    types: Record<string, string>,
    others: Row[] = [],
  ) => {
    const idsOf = (operator: FindOperator<string>) =>
      operator.value as unknown as string[];
    const nodeExecutions = {
      find: jest.fn(({ where }) =>
        Promise.resolve(
          [...started, ...others].filter((r) => idsOf(where.id).includes(r.id)),
        ),
      ),
    };
    const nodes = {
      find: jest.fn(({ where }) =>
        Promise.resolve(
          idsOf(where.id)
            .filter((id) => idsOf(where.type).includes(types[id]))
            .map((id) => ({ id, type: types[id] })),
        ),
      ),
    };
    const result = await groupRowsByCall(started.toReversed(), anchor, {
      nodeExecutions,
      nodes,
    } as unknown as Parameters<typeof groupRowsByCall>[2]);
    return {
      calls: result.calls.map((entries) =>
        entries.map((entry) =>
          entry.withinRowId
            ? `${entry.row.id}@${entry.withinRowId}`
            : entry.row.id,
        ),
      ),
      firstRows: result.firstRows.map((r) => r?.id ?? null),
      rows: result.rows.map((r) => r.id),
      nodeExecutions,
      nodes,
    };
  };
  const { FAILED } = NodeExecutionStatus;

  it('부모가 있는 행이 없으면 조회하지 않고 시작한 순서로 돌려준다', async () => {
    const { calls, firstRows, rows, nodeExecutions, nodes } = await group(
      [row('a'), row('b')],
      row('wait'),
      {},
    );
    expect(calls).toEqual([['a', 'b']]);
    expect(firstRows).toEqual(['a']);
    expect(rows).toEqual(['b', 'a']);
    expect(nodeExecutions.find).not.toHaveBeenCalled();
    expect(nodes.find).not.toHaveBeenCalled();
  });

  it('같은 서브 워크플로우를 되풀이해 부르면 이어서 실행할 호출의 행만 그 호출에 넣는다', async () => {
    const { calls, firstRows, rows } = await group(
      [
        row('t'),
        row('call-1', null),
        row('ask-1', 'call-1', { nodeId: 'ask' }),
        row('pre-2', 'call-2', { nodeId: 'pre' }),
      ],
      row('ask-2', 'call-2', { nodeId: 'ask' }),
      { 'call-1': 'workflow', 'call-2': 'workflow' },
      [row('call-2')],
    );
    expect(calls).toEqual([['t', 'call-1'], ['pre-2']]);
    expect(firstRows).toEqual(['t', 'pre-2']);
    // 앞 호출의 출력은 `$node["…"]` 로 읽을 수 있어 남긴다.
    expect(rows).toEqual(['pre-2', 'ask-1', 'call-1', 't']);
  });

  it('자기 자신을 부르는 워크플로우는 겹친 깊이마다 나눈다', async () => {
    const self = { nodeId: 'self' };
    const { calls } = await group(
      [
        row('a-0', null, { nodeId: 'a' }),
        row('a-1', 'self-0', { nodeId: 'a' }),
        row('a-2', 'self-1', { nodeId: 'a' }),
      ],
      row('ask', 'self-1'),
      { self: 'workflow' },
      [row('self-0', null, self), row('self-1', 'self-0', self)],
    );
    expect(calls).toEqual([['a-0'], ['a-1'], ['a-2']]);
  });

  it('첫 노드에서 기다리면 그 행이 호출의 첫 행이다', async () => {
    const { calls, firstRows } = await group(
      [row('t')],
      row('ask', 'call'),
      { call: 'workflow' },
      [row('call')],
    );
    expect(calls).toEqual([['t'], []]);
    expect(firstRows).toEqual(['t', 'ask']);
  });

  it('Parallel 과 컨테이너의 본문 행에는 가장 바깥 노드의 행을 붙인다', async () => {
    const { calls } = await group(
      [row('p'), row('b1', 'p'), row('loop', 'p'), row('item', 'loop')],
      row('wait'),
      { p: 'parallel', loop: 'loop' },
    );
    expect(calls).toEqual([['p', 'b1@p', 'loop@p', 'item@p']]);
  });

  it('Background 본문의 행과 본문이 부른 서브 워크플로우의 행을 뺀다', async () => {
    // bg → 본문 b1 · 호출 노드 call(실행 중) → 서브 노드 s1 → 더 안쪽 호출 deep(실행 중) → d1
    const { calls, rows, nodeExecutions } = await group(
      [
        row('t'),
        row('bg'),
        row('b1', 'bg'),
        row('s1', 'call'),
        row('d1', 'deep'),
      ],
      null,
      { bg: 'background', call: 'workflow', deep: 'workflow' },
      [row('deep', 'call'), row('call', 'bg')],
    );
    expect(calls).toEqual([['t', 'bg']]);
    expect(rows).toEqual(['bg', 't']);
    // 받은 행(bg)은 다시 읽지 않고 모르는 부모는 단계마다 한 번에 읽는다.
    expect(
      nodeExecutions.find.mock.calls.map(
        ([{ where }]) => where.id.value as string[],
      ),
    ).toEqual([['deep', 'call']]);
  });

  it('부모 행이 지워졌거나 부모가 서로를 가리켜도 끝난다', async () => {
    const { calls } = await group(
      [row('orphan', 'gone'), row('x', 'y')],
      null,
      {},
      [row('y', 'x')],
    );
    expect(calls).toEqual([['orphan', 'x']]);
  });

  it('호출의 첫 행을 고를 때 비활성 노드는 지나치고 정책으로 건너뛴 노드는 지나치지 않는다', async () => {
    const status = NodeExecutionStatus.SKIPPED;
    const firstRowOf = async (error: Row['error']) =>
      (
        await group(
          [
            row('t'),
            row('off', 'call', { status, error }),
            row('next', 'call'),
          ],
          row('ask', 'call'),
          { call: 'workflow' },
          [row('call')],
        )
      ).firstRows[1];

    expect(await firstRowOf(null)).toBe('next');
    expect(await firstRowOf({ message: '실패' })).toBe('off');
  });

  it('서버가 멈춰 처음부터 다시 부른 호출에는 앞 호출의 행을 붙이지 않는다', async () => {
    const call = { nodeId: 'call' };
    const { calls } = await group(
      [
        row('t'),
        row('call-1', null, { ...call, status: NodeExecutionStatus.FAILED }),
        row('pre-1', 'call-1', { nodeId: 'pre' }),
        row('work-1', 'call-1', {
          nodeId: 'work',
          status: NodeExecutionStatus.FAILED,
        }),
        row('pre-2', 'call-2', { nodeId: 'pre' }),
      ],
      row('ask', 'call-2'),
      { call: 'workflow' },
      [row('call-2', null, call)],
    );
    expect(calls).toEqual([['t'], ['pre-2']]);
  });

  describe('마지막 턴 재시도', () => {
    it('재시도한 노드의 실패 행은 빼고 앞 행을 남긴다', async () => {
      const { calls, rows } = await group(
        [row('t'), row('ai-1', null, { nodeId: 'ai', status: FAILED })],
        row('ai-2', null, { nodeId: 'ai' }),
        {},
      );
      expect(calls).toEqual([['t']]);
      expect(rows).toEqual(['t']);
    });

    it('안쪽 노드를 재시도하면 실패한 옛 호출에서 끝난 행을 새 호출에 이어 붙인다', async () => {
      const call = { nodeId: 'call' };
      const ai = { nodeId: 'ai' };
      const { calls, firstRows, rows } = await group(
        [
          row('t'),
          row('call-1', null, { ...call, status: FAILED }),
          row('pre', 'call-1'),
          row('ai-1', 'call-1', { ...ai, status: FAILED }),
          row('call-2', null, { ...call, status: FAILED }),
          row('ai-2', 'call-2', { ...ai, status: FAILED }),
        ],
        row('ai-3', 'call-3', ai),
        { call: 'workflow' },
        [row('call-3', null, call)],
      );
      expect(calls).toEqual([['t'], ['pre']]);
      expect(firstRows).toEqual(['t', 'pre']);
      expect(rows).toEqual(['pre', 't']);
    });

    it('에러 포트에서 되돌아와 다시 부른 호출에는 앞 호출의 행을 붙이지 않는다', async () => {
      const call = { nodeId: 'call' };
      const { calls } = await group(
        [
          row('t'),
          row('call-1', null, { ...call, status: FAILED }),
          row('pre-1', 'call-1', { nodeId: 'pre' }),
          row('http-1', 'call-1', { nodeId: 'http', status: FAILED }),
          row('fix'),
          row('pre-2', 'call-2', { nodeId: 'pre' }),
        ],
        row('ask', 'call-2'),
        { call: 'workflow' },
        [row('call-2', null, call)],
      );
      expect(calls).toEqual([['t', 'call-1', 'fix'], ['pre-2']]);
    });
  });
});

describe('withoutBackgroundBodyRows', () => {
  it('본문의 행과 본문이 부른 서브 워크플로우의 행만 뺀다', async () => {
    const link = (id: string, parentNodeExecutionId: string | null = null) => ({
      id,
      nodeId: id,
      parentNodeExecutionId,
    });
    const idsOf = (operator: FindOperator<string>) =>
      operator.value as unknown as string[];
    const types: Record<string, string> = {
      bg: 'background',
      'call-body': 'workflow',
      'call-main': 'workflow',
    };
    const kept = await withoutBackgroundBodyRows(
      [
        link('call-main'),
        link('in-main', 'call-main'),
        link('call-body', 'bg'),
        link('in-body', 'call-body'),
      ],
      {
        nodeExecutions: {
          find: ({ where }: { where: { id: FindOperator<string> } }) =>
            Promise.resolve(
              [link('bg')].filter(({ id }) => idsOf(where.id).includes(id)),
            ),
        },
        nodes: {
          find: ({ where }: { where: { id: FindOperator<string> } }) =>
            Promise.resolve(
              idsOf(where.id)
                .filter((id) => id in types)
                .map((id) => ({ id, type: types[id] })),
            ),
        },
      } as unknown as Parameters<typeof withoutBackgroundBodyRows>[1],
    );
    expect(kept.map(({ id }) => id)).toEqual(['call-main', 'in-main']);
  });
});
