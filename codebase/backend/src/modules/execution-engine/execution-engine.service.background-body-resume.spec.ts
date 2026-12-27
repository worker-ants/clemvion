import { Node } from '../nodes/entities/node.entity';
import { NodeExecutionStatus } from '../node-executions/entities/node-execution.entity';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import { workflowId } from './__test-utils__/engine-service-harness';
import {
  SUB_WF,
  type StoredRowsHarness,
  call,
  callStackOf,
  createStoredRowsHarness,
  inSub,
  trigger,
} from './__test-utils__/stored-rows-harness';

/**
 * 메인이 입력을 기다리는 동안 Background 본문이 같은 `executionId` 로 행을 남긴 뒤 메인을 재개한다.
 * 본문의 결과는 메인에 돌려주지 않는다(`CLE-NODE-BACKGROUND` 「격리 계약」).
 */
describe('Background 본문이 행을 남긴 뒤 메인을 재개한다', () => {
  let s: StoredRowsHarness;

  beforeEach(async () => {
    s = await createStoredRowsHarness();
  });

  it('메인 워크플로우의 본문이 지나간 노드를 메인이 다시 실행하지 않는다', async () => {
    s.armNodes({
      [workflowId]: {
        nodes: [
          trigger('t', workflowId),
          graphNode('bg', 'background'),
          graphNode('wait', 'form'),
          graphNode('after', 'step'),
          ...['b1', 'b2', 'b3'].map((id) => graphNode(id, 'step')),
        ],
        edges: [
          graphEdge('t', 'out', 'bg'),
          graphEdge('bg', 'main', 'wait'),
          graphEdge('wait', 'out', 'after'),
          graphEdge('bg', 'background', 'b1'),
          graphEdge('b1', 'out', 'b2'),
          graphEdge('b2', 'out', 'b3'),
        ],
      },
    });
    s.row('row-t', 't');
    s.row('row-bg', 'bg', { port: 'main' });
    s.waitingRow('row-wait', 'wait');
    for (const id of ['b1', 'b2', 'b3']) {
      s.row(`row-${id}`, id, { parentNodeExecutionId: 'row-bg' });
    }

    await s.resume('row-wait');

    expect(s.ran).toEqual(['after']);
  });

  describe('메인과 본문이 같은 서브 워크플로우를 부른다', () => {
    const callStack = callStackOf([SUB_WF, 'call-main']);

    let waitNode: Partial<Node>;

    beforeEach(() => {
      waitNode = inSub('wait', 'form');
      s.armNodes({
        [workflowId]: {
          nodes: [
            trigger('t', workflowId),
            graphNode('bg', 'background'),
            call('call-main'),
            call('call-body'),
          ],
          edges: [
            graphEdge('t', 'out', 'bg'),
            graphEdge('bg', 'main', 'call-main'),
            graphEdge('bg', 'background', 'call-body'),
          ],
        },
        [SUB_WF]: {
          nodes: [
            trigger('st', SUB_WF),
            inSub('route', 'route'),
            waitNode,
            inSub('after', 'step'),
            inSub('o1', 'step'),
            inSub('o2', 'step'),
          ],
          edges: [
            graphEdge('st', 'out', 'route'),
            graphEdge('route', 'ask', 'wait'),
            graphEdge('wait', 'out', 'after'),
            graphEdge('wait', 'b1', 'after'),
            graphEdge('route', 'other', 'o1'),
            graphEdge('o1', 'out', 'o2'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('row-bg', 'bg', { port: 'main' });
      s.row('row-call-main', 'call-main', {
        status: NodeExecutionStatus.RUNNING,
      });
      const inMain = { parentNodeExecutionId: 'row-call-main' };
      s.row('row-st', 'st', inMain);
      s.row('row-route', 'route', { ...inMain, port: 'ask' });
      s.waitingRow('row-wait', 'wait', inMain);
    });

    it('본문이 다른 갈래로 간 노드를 메인이 이어서 실행하지 않는다', async () => {
      s.row('row-call-body', 'call-body', { parentNodeExecutionId: 'row-bg' });
      const inBody = { parentNodeExecutionId: 'row-call-body' };
      s.row('body-st', 'st', inBody);
      s.row('body-route', 'route', { ...inBody, port: 'other' });
      s.row('body-o1', 'o1', inBody);
      s.row('body-o2', 'o2', inBody);

      await s.resume('row-wait', undefined, callStack);

      expect(s.ran).toEqual(['after']);
    });

    it.each([
      [
        '폼',
        'form',
        { interactionType: 'form' },
        { type: 'form_submitted', formData: { ok: true } },
      ],
      [
        '버튼',
        'buttons',
        { interactionType: 'buttons' },
        { type: 'button_click', buttonId: 'b1' },
      ],
    ])(
      '본문이 같은 %s에서 끝난 더 늦은 행을 두고 메인의 대기 행을 닫는다',
      async (_name, type, meta, payload) => {
        waitNode.type = type;
        const closed = {
          status: NodeExecutionStatus.SKIPPED,
          error: { code: 'BACKGROUND_BODY_INPUT_WAIT', message: '본문 끝' },
        };
        s.rowOf('row-wait').outputData = {
          config: {
            buttonConfig: {
              buttons: [{ id: 'b1', type: 'port', label: '예' }],
            },
          },
          output: {},
          status: 'waiting_for_input',
          meta,
        };
        s.row('row-call-body', 'call-body', {
          ...closed,
          parentNodeExecutionId: 'row-bg',
        });
        const inBody = { parentNodeExecutionId: 'row-call-body' };
        s.row('body-st', 'st', inBody);
        s.row('body-route', 'route', { ...inBody, port: 'ask' });
        s.row('body-wait', 'wait', { ...closed, ...inBody });

        await s.resume('row-wait', payload, callStack);

        expect(s.rowOf('row-wait').status).toBe(NodeExecutionStatus.COMPLETED);
        expect(s.rowOf('body-wait')).toMatchObject(closed);
        expect(s.ran).toEqual(['after']);
      },
    );
  });

  /** 같은 워크플로우를 두 번 부르면 두 호출의 행은 `nodeId` 가 같고 부모 행만 다르다. */
});
