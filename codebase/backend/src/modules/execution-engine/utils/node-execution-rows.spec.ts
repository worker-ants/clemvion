import { FindOperator, IsNull } from 'typeorm';
import type { NodeExecution } from '../../node-executions/entities/node-execution.entity';
import {
  excludeBackgroundBodyRows,
  latestRowInCall,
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

describe('excludeBackgroundBodyRows', () => {
  type Row = Pick<NodeExecution, 'id' | 'nodeId' | 'parentNodeExecutionId'>;
  const row = (id: string, parent: string | null = null, nodeId = id): Row =>
    ({ id, nodeId, parentNodeExecutionId: parent }) as Row;

  /** `stored` 는 넘기지 않은 행까지 든 저장소다. `background` 는 Background 노드의 ID 다. */
  const exclude = async (rows: Row[], stored: Row[], background: string[]) => {
    const idsOf = (where: { id: FindOperator<string> }) =>
      where.id.value as unknown as string[];
    const nodeExecutions = {
      find: jest.fn(({ where }) =>
        Promise.resolve(stored.filter((r) => idsOf(where).includes(r.id))),
      ),
    };
    const nodes = {
      find: jest.fn(({ where }) => {
        expect(where.type).toBe('background');
        return Promise.resolve(
          background
            .filter((id) => idsOf(where).includes(id))
            .map((id) => ({ id })),
        );
      }),
    };
    const kept = await excludeBackgroundBodyRows(rows, {
      nodeExecutions,
      nodes,
    } as unknown as Parameters<typeof excludeBackgroundBodyRows>[1]);
    return { kept: kept.map((r) => r.id), nodeExecutions, nodes };
  };

  it('부모가 있는 행이 없으면 조회하지 않는다', async () => {
    const { kept, nodeExecutions, nodes } = await exclude(
      [row('a'), row('b')],
      [],
      [],
    );
    expect(kept).toEqual(['a', 'b']);
    expect(nodeExecutions.find).not.toHaveBeenCalled();
    expect(nodes.find).not.toHaveBeenCalled();
  });

  it('본문의 행과 본문이 부른 서브 워크플로우의 행을 뺀다', async () => {
    // bg(완료) → 본문 b1 · 호출 노드 call(넘기지 않은 행) → 서브 노드 s1 → 더 안쪽 호출 deep → d1
    const { kept, nodeExecutions } = await exclude(
      [row('d1', 'deep'), row('s1', 'call'), row('b1', 'bg'), row('bg')],
      [row('deep', 'call'), row('call', 'bg')],
      ['bg'],
    );
    expect(kept).toEqual(['bg']);
    // 넘겨받은 행(bg)은 다시 읽지 않고 모르는 부모는 단계마다 한 번에 읽는다.
    expect(
      nodeExecutions.find.mock.calls.map(
        ([{ where }]) => where.id.value as string[],
      ),
    ).toEqual([['deep', 'call']]);
  });

  it('메인이 부른 서브 워크플로우와 컨테이너의 행은 남기고 순서도 지킨다', async () => {
    const { kept } = await exclude(
      [
        row('s2', 'call-main', 'shared'),
        row('s1', 'call-body', 'shared'),
        row('item', 'loop'),
        row('t'),
      ],
      [row('call-main'), row('loop'), row('call-body', 'bg'), row('bg')],
      ['bg'],
    );
    expect(kept).toEqual(['s2', 'item', 't']);
  });

  it('부모 행이 지워졌거나 부모가 서로를 가리켜도 끝난다', async () => {
    const { kept } = await exclude(
      [row('orphan', 'gone'), row('x', 'y'), row('b', 'bg')],
      [row('y', 'x'), row('bg')],
      ['bg'],
    );
    expect(kept).toEqual(['orphan', 'x']);
  });
});
