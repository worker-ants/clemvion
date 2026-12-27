import { NodeExecutionStatus } from '../node-executions/entities/node-execution.entity';
import type { Node } from '../nodes/entities/node.entity';
import { mockOutput } from './__test__/mock-output';
import { registerHandler } from './__test-utils__/engine-spec-helpers';
import {
  executionId,
  workflowId,
} from './__test-utils__/engine-service-harness';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import {
  SUB_WF,
  type StoredRowsHarness,
  callStackOf,
  createStoredRowsHarness,
  inSub,
  trigger,
} from './__test-utils__/stored-rows-harness';

/**
 * 재개 · 재구동은 남은 노드를 실행하기 전에 끝난 행을 시작한 순서로 되짚어 다음에 실행할 노드를 정한다
 * ([「이어서 실행할 노드」](CLE-EXEC-RECOVERY-RESTORE#이어서-실행할-노드)). 중단 없이 이어 간 실행과 같은 노드를 실행해야
 * 한다.
 */
describe('끝난 행에서 이어서 실행할 노드를 되살린다', () => {
  let s: StoredRowsHarness;

  const callOf = (id: string, wf: string): Partial<Node> =>
    graphNode(id, 'workflow', { workflowId: wf, mode: 'sync' });
  const askButtons = (...ids: string[]) => ({
    config: {
      buttonConfig: {
        buttons: ids.map((id) => ({ id, type: 'port', label: id })),
      },
    },
    output: {},
    status: 'waiting_for_input',
    meta: { interactionType: 'buttons' },
  });
  /** 실행되면 `port` 를 고르는 `pick` 노드를 등록한다. */
  const pickPort = (port: string) =>
    registerHandler(s.h.handlerRegistry, 'pick', (_i, _c, context) => {
      s.ran.push(context.nodeId as string);
      return Promise.resolve({ ...mockOutput({}), port });
    });
  const { FAILED, RUNNING, SKIPPED } = NodeExecutionStatus;

  beforeEach(async () => {
    s = await createStoredRowsHarness();
  });

  it('대기 노드와 나란히 갈라진 갈래도 실행한다', async () => {
    // 같은 단계의 노드는 ID 순서로 실행한다. 그래서 먼저 실행한 `a-wait` 에서 기다리면 `b-other` 가 남는다.
    s.armNodes({
      [workflowId]: {
        nodes: [
          trigger('t', workflowId),
          graphNode('a-wait', 'form'),
          graphNode('b-other', 'step'),
          graphNode('c-after', 'step'),
        ],
        edges: [
          graphEdge('t', 'out', 'a-wait'),
          graphEdge('t', 'out', 'b-other'),
          graphEdge('a-wait', 'out', 'c-after'),
        ],
      },
    });
    s.row('row-t', 't');
    s.waitingRow('row-wait', 'a-wait');

    await s.resume('row-wait');

    expect(s.ran).toEqual(['b-other', 'c-after']);
  });

  it('비활성 노드 뒤는 실행하지 않고 실패해서 건너뛴 노드 뒤는 실행한다', async () => {
    s.armNodes({
      [workflowId]: {
        nodes: [
          trigger('t', workflowId),
          graphNode('off', 'step', {}, { isDisabled: true }),
          graphNode('skip', 'step'),
          graphNode('wait', 'form'),
          graphNode('afterOff', 'step'),
          graphNode('afterSkip', 'step'),
        ],
        edges: [
          graphEdge('t', 'out', 'off'),
          graphEdge('t', 'out', 'skip'),
          graphEdge('t', 'out', 'wait'),
          graphEdge('off', 'out', 'afterOff'),
          graphEdge('skip', 'out', 'afterSkip'),
        ],
      },
    });
    s.row('row-t', 't');
    s.row('row-off', 'off', { status: SKIPPED, outputData: null as never });
    s.row('row-skip', 'skip', {
      status: SKIPPED,
      outputData: null as never,
      error: { message: '실패' },
    });
    s.waitingRow('row-wait', 'wait');

    await s.resume('row-wait');

    expect(s.ran).toEqual(['afterSkip']);
  });

  it.each([
    [
      '핸들러가 고른 에러 포트',
      { config: {}, output: { error: { code: 'E' } }, port: 'error' },
    ],
    ['에러 포트로 보내는 처리 방식', { error: { code: 'E', message: '실패' } }],
  ])(
    '에러 포트로 끝난 노드의 출력을 되살린다: %s',
    async (_name, outputData) => {
      let seen: unknown;
      let input: unknown;
      registerHandler(s.h.handlerRegistry, 'merge', (given, _c, context) => {
        input = given;
        seen = context.nodeOutputCache['http'];
        return Promise.resolve(mockOutput({}));
      });
      s.armNodes({
        [workflowId]: {
          nodes: [
            trigger('t', workflowId),
            graphNode('http', 'step'),
            graphNode('wait', 'form'),
            graphNode('merge', 'merge'),
          ],
          edges: [
            graphEdge('t', 'out', 'http'),
            graphEdge('http', 'error', 'wait'),
            graphEdge('http', 'error', 'merge'),
            graphEdge('wait', 'out', 'merge'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('row-http', 'http', { status: FAILED, outputData });
      s.waitingRow('row-wait', 'wait');

      await s.resume('row-wait');

      expect(seen).toMatchObject({ error: { code: 'E' } });
      expect(Object.keys(input as object).sort()).toEqual(['http', 'wait']);
    },
  );

  describe('되돌아온 바퀴', () => {
    const loop = (...extra: Partial<Node>[]) => ({
      nodes: [trigger('t', workflowId), ...extra],
    });

    it('두 번째 바퀴에서 앞 바퀴의 갈래를 실행하지 않는다', async () => {
      s.armNodes({
        [workflowId]: {
          ...loop(
            graphNode('menu', 'buttons'),
            graphNode('onA', 'step'),
            graphNode('onB', 'step'),
          ),
          edges: [
            graphEdge('t', 'out', 'menu'),
            graphEdge('menu', 'a', 'onA'),
            graphEdge('menu', 'b', 'onB'),
            graphEdge('onA', 'out', 'menu'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('menu-1', 'menu', { port: 'a' });
      s.row('onA-1', 'onA');
      s.waitingRow('menu-2', 'menu', { outputData: askButtons('a', 'b') });

      await s.resume('menu-2', { type: 'button_click', buttonId: 'b' });

      expect(s.ran).toEqual(['onB']);
    });

    it('고른 버튼이 앞 노드로 되돌아가면 그 노드부터 다시 실행한다', async () => {
      pickPort('end');
      s.armNodes({
        [workflowId]: {
          ...loop(
            graphNode('pick', 'pick'),
            graphNode('menu', 'buttons'),
            graphNode('end', 'step'),
          ),
          edges: [
            graphEdge('t', 'out', 'pick'),
            graphEdge('pick', 'menu', 'menu'),
            graphEdge('pick', 'end', 'end'),
            graphEdge('menu', 'back', 'pick'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('pick-1', 'pick', { port: 'menu' });
      s.waitingRow('menu-1', 'menu', { outputData: askButtons('back') });

      await s.resume('menu-1', { type: 'button_click', buttonId: 'back' });

      expect(s.ran).toEqual(['pick', 'end']);
    });

    describe('서버가 멈춘 뒤 다시 돌린다', () => {
      beforeEach(() => {
        registerHandler(s.h.handlerRegistry, 'check', (_i, _c, context) => {
          s.ran.push(context.nodeId as string);
          return Promise.resolve({ ...mockOutput({}), port: 'done' });
        });
        s.armNodes({
          [workflowId]: {
            ...loop(
              graphNode('work', 'step'),
              graphNode('check', 'check'),
              graphNode('end', 'step'),
            ),
            edges: [
              graphEdge('t', 'out', 'work'),
              graphEdge('work', 'out', 'check'),
              graphEdge('check', 'again', 'work'),
              graphEdge('check', 'done', 'end'),
            ],
          },
        });
        s.row('row-t', 't');
        s.row('work-1', 'work');
        s.row('check-1', 'check', { port: 'again' });
      });

      it('되돌아가자마자 멈췄으면 돌아간 노드부터 실행한다', async () => {
        await s.redrive();
        expect(s.ran).toEqual(['work', 'check', 'end']);
      });

      it('두 번째 바퀴의 가운데서 멈췄으면 멈춘 노드부터 실행한다', async () => {
        s.row('work-2', 'work');
        s.row('check-2', 'check', { status: RUNNING });
        await s.redrive();
        expect(s.ran).toEqual(['check', 'end']);
      });
    });
  });

  it('앞서 끝난 Parallel 의 본문은 다시 실행하지 않고 다음 노드를 실행한다', async () => {
    s.armNodes({
      [workflowId]: {
        nodes: [
          trigger('t', workflowId),
          graphNode('p', 'parallel', { branchCount: 2 }),
          graphNode('wait', 'form'),
          graphNode('b1', 'step'),
          graphNode('b2', 'step'),
          graphNode('join', 'step'),
        ],
        edges: [
          graphEdge('t', 'out', 'p'),
          graphEdge('t', 'out', 'wait'),
          graphEdge('p', 'branch_0', 'b1'),
          graphEdge('p', 'branch_1', 'b2'),
          graphEdge('b1', 'out', 'join'),
          graphEdge('b2', 'out', 'join'),
        ],
      },
    });
    s.row('row-t', 't');
    s.row('row-p', 'p', { port: 'done' });
    s.row('row-b1', 'b1', { parentNodeExecutionId: 'row-p' });
    s.row('row-b2', 'b2', { parentNodeExecutionId: 'row-p' });
    s.waitingRow('row-wait', 'wait');

    await s.resume('row-wait');

    expect(s.ran).toEqual(['join']);
  });

  describe('서브 워크플로우 안에서 기다린다', () => {
    const inCall = (id: string) => ({ parentNodeExecutionId: id });

    it('첫 노드에서 기다렸으면 나란한 갈래에 호출 입력을 넘긴다', async () => {
      s.armNodes({
        [workflowId]: {
          nodes: [trigger('t', workflowId), callOf('call', SUB_WF)],
          edges: [graphEdge('t', 'out', 'call')],
        },
        [SUB_WF]: {
          nodes: [
            trigger('st', SUB_WF),
            inSub('ask', 'form'),
            inSub('side', 'step'),
          ],
          edges: [
            graphEdge('st', 'out', 'ask'),
            graphEdge('st', 'out', 'side'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('row-call', 'call', { status: RUNNING });
      s.waitingRow('row-ask', 'ask', {
        ...inCall('row-call'),
        inputData: { order: 'A-1' },
      });

      await s.resume('row-ask', undefined, callStackOf([SUB_WF, 'call']));

      expect(s.ran).toEqual(['side']);
      expect(s.inputs['side']).toEqual({ order: 'A-1' });
    });

    it('행을 저장된 호출대로 나누지 못하면 경고를 한 번 남긴다', async () => {
      s.armNodes({
        [workflowId]: {
          nodes: [trigger('t', workflowId), callOf('call', SUB_WF)],
          edges: [graphEdge('t', 'out', 'call')],
        },
        [SUB_WF]: {
          nodes: [trigger('st', SUB_WF), inSub('ask', 'form')],
          edges: [graphEdge('st', 'out', 'ask')],
        },
      });
      const warn = jest.spyOn(s.h.service['logger'], 'warn');
      const mismatches = () =>
        warn.mock.calls.filter(([message]) =>
          String(message).startsWith('Restored call count'),
        );
      s.row('row-t', 't');
      s.row('row-call', 'call', { status: RUNNING });
      s.waitingRow('row-ask', 'ask', inCall('row-call'));
      const stack = callStackOf([SUB_WF, 'call']);

      await s.resume('row-ask', undefined, stack);
      expect(mismatches()).toEqual([]);

      // 호출한 노드의 행이 지워지면 부모 링크도 비워진다.
      s.rowOf('row-ask').parentNodeExecutionId = null;
      s.rowOf('row-ask').status = NodeExecutionStatus.WAITING_FOR_INPUT;
      await s.resume('row-ask', undefined, stack);
      expect(mismatches()).toEqual([
        [expect.stringContaining('Restored call count 1 differs')],
      ]);
    });

    it('고른 버튼이 앞 노드로 되돌아가면 그 노드부터 다시 실행한다', async () => {
      pickPort('end');
      s.armNodes({
        [workflowId]: {
          nodes: [
            trigger('t', workflowId),
            callOf('call', SUB_WF),
            graphNode('after', 'step'),
          ],
          edges: [
            graphEdge('t', 'out', 'call'),
            graphEdge('call', 'out', 'after'),
          ],
        },
        [SUB_WF]: {
          nodes: [
            trigger('st', SUB_WF),
            inSub('pick', 'pick'),
            inSub('menu', 'buttons'),
            inSub('end', 'step'),
          ],
          edges: [
            graphEdge('st', 'out', 'pick'),
            graphEdge('pick', 'menu', 'menu'),
            graphEdge('pick', 'end', 'end'),
            graphEdge('menu', 'back', 'pick'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('row-call', 'call', { status: RUNNING });
      s.row('pick-1', 'pick', { ...inCall('row-call'), port: 'menu' });
      s.waitingRow('menu-1', 'menu', {
        ...inCall('row-call'),
        outputData: askButtons('back'),
      });

      await s.resume(
        'menu-1',
        { type: 'button_click', buttonId: 'back' },
        callStackOf([SUB_WF, 'call']),
      );

      expect(s.ran).toEqual(['pick', 'end', 'after']);
    });

    it('비활성 트리거 뒤의 노드는 실행하지 않는다', async () => {
      s.armNodes({
        [workflowId]: {
          nodes: [trigger('t', workflowId), callOf('call', SUB_WF)],
          edges: [graphEdge('t', 'out', 'call')],
        },
        [SUB_WF]: {
          nodes: [
            trigger('st', SUB_WF),
            { ...trigger('st-off', SUB_WF), isDisabled: true },
            inSub('ask', 'form'),
            inSub('side', 'step'),
            inSub('z-off', 'step'),
          ],
          edges: [
            graphEdge('st', 'out', 'ask'),
            graphEdge('st', 'out', 'side'),
            graphEdge('st-off', 'out', 'z-off'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('row-call', 'call', { status: RUNNING });
      s.row('row-st-off', 'st-off', {
        ...inCall('row-call'),
        status: SKIPPED,
        outputData: null,
      });
      s.waitingRow('row-ask', 'ask', inCall('row-call'));

      await s.resume('row-ask', undefined, callStackOf([SUB_WF, 'call']));

      expect(s.ran).toEqual(['side']);
    });

    it('첫 노드가 비활성이어도 나란한 갈래에 호출 입력을 넘긴다', async () => {
      s.armNodes({
        [workflowId]: {
          nodes: [trigger('t', workflowId), callOf('call', SUB_WF)],
          edges: [graphEdge('t', 'out', 'call')],
        },
        [SUB_WF]: {
          nodes: [
            trigger('st', SUB_WF),
            { ...inSub('a-off', 'step'), isDisabled: true },
            inSub('ask', 'form'),
            inSub('side', 'step'),
          ],
          edges: [
            graphEdge('st', 'out', 'a-off'),
            graphEdge('st', 'out', 'ask'),
            graphEdge('st', 'out', 'side'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('row-call', 'call', { status: RUNNING });
      s.row('row-off', 'a-off', {
        ...inCall('row-call'),
        status: SKIPPED,
        outputData: null,
      });
      s.waitingRow('row-ask', 'ask', {
        ...inCall('row-call'),
        inputData: { order: 'A-1' },
      });

      await s.resume('row-ask', undefined, callStackOf([SUB_WF, 'call']));

      expect(s.ran).toEqual(['side']);
      expect(s.inputs['side']).toEqual({ order: 'A-1' });
    });

    it('두 단계 안에서 기다렸으면 가운데 호출의 나란한 갈래에 그 호출의 입력을 넘긴다', async () => {
      const INNER_WF = 'inner-wf';
      s.armNodes({
        [workflowId]: {
          nodes: [trigger('t', workflowId), callOf('call', SUB_WF)],
          edges: [graphEdge('t', 'out', 'call')],
        },
        [SUB_WF]: {
          nodes: [
            trigger('st', SUB_WF),
            { ...callOf('deeper', INNER_WF), workflowId: SUB_WF },
            inSub('side', 'step'),
          ],
          edges: [
            graphEdge('st', 'out', 'deeper'),
            graphEdge('st', 'out', 'side'),
          ],
        },
        [INNER_WF]: {
          nodes: [
            trigger('it', INNER_WF),
            graphNode('ask', 'form', {}, { workflowId: INNER_WF }),
          ],
          edges: [graphEdge('it', 'out', 'ask')],
        },
      });
      s.row('row-t', 't');
      s.row('row-call', 'call', { status: RUNNING });
      s.row('row-deeper', 'deeper', {
        ...inCall('row-call'),
        status: RUNNING,
        inputData: { order: 'A-1' },
      });
      s.waitingRow('row-ask', 'ask', {
        ...inCall('row-deeper'),
        inputData: { item: 'B-2' },
      });

      await s.resume(
        'row-ask',
        undefined,
        callStackOf([SUB_WF, 'call'], [INNER_WF, 'deeper']),
      );

      expect(s.ran).toEqual(['side']);
      expect(s.inputs['side']).toEqual({ order: 'A-1' });
    });

    it('재시도로 새로 생긴 호출은 실패한 옛 호출에서 끝난 노드를 이어받는다', async () => {
      let input: unknown;
      registerHandler(s.h.handlerRegistry, 'merge', (given) => {
        input = given;
        return Promise.resolve(mockOutput({}));
      });
      s.armNodes({
        [workflowId]: {
          nodes: [
            trigger('t', workflowId),
            callOf('call', SUB_WF),
            graphNode('end', 'step'),
          ],
          edges: [
            graphEdge('t', 'out', 'call'),
            graphEdge('call', 'out', 'end'),
          ],
        },
        [SUB_WF]: {
          nodes: [
            trigger('st', SUB_WF),
            inSub('pre', 'step'),
            inSub('ask', 'form'),
            inSub('merge', 'merge'),
          ],
          edges: [
            graphEdge('st', 'out', 'pre'),
            graphEdge('pre', 'out', 'ask'),
            graphEdge('pre', 'out', 'merge'),
            graphEdge('ask', 'out', 'merge'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('call-1', 'call', { status: FAILED });
      s.row('row-pre', 'pre', inCall('call-1'));
      s.row('ask-1', 'ask', { ...inCall('call-1'), status: FAILED });
      s.row('call-2', 'call', { status: RUNNING });
      s.waitingRow('ask-2', 'ask', inCall('call-2'));

      await s.resume('ask-2', undefined, callStackOf([SUB_WF, 'call']));

      expect(s.ran).toEqual(['end']);
      expect(input).toMatchObject({ pre: { by: 'row-pre' } });
    });

    it('에러 포트에서 되돌아와 다시 부른 호출은 앞 호출이 간 갈래를 실행하지 않는다', async () => {
      s.armNodes({
        [workflowId]: {
          nodes: [
            trigger('t', workflowId),
            callOf('call', SUB_WF),
            graphNode('fix', 'step'),
          ],
          edges: [
            graphEdge('t', 'out', 'call'),
            graphEdge('call', 'error', 'fix'),
            graphEdge('fix', 'out', 'call'),
          ],
        },
        [SUB_WF]: {
          nodes: [
            trigger('st', SUB_WF),
            inSub('pick', 'route'),
            inSub('fast', 'step'),
            inSub('ask', 'form'),
            inSub('afterFast', 'step'),
          ],
          edges: [
            graphEdge('st', 'out', 'pick'),
            graphEdge('pick', 'fast', 'fast'),
            graphEdge('pick', 'ask', 'ask'),
            graphEdge('fast', 'out', 'afterFast'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('call-1', 'call', {
        status: FAILED,
        outputData: { config: {}, output: { error: {} }, port: 'error' },
      });
      s.row('pick-1', 'pick', { ...inCall('call-1'), port: 'fast' });
      s.row('fast-1', 'fast', inCall('call-1'));
      s.row('afterFast-1', 'afterFast', {
        ...inCall('call-1'),
        status: FAILED,
      });
      s.row('row-fix', 'fix');
      s.row('call-2', 'call', { status: RUNNING });
      s.row('pick-2', 'pick', { ...inCall('call-2'), port: 'ask' });
      s.waitingRow('ask-2', 'ask', inCall('call-2'));

      await s.resume('ask-2', undefined, callStackOf([SUB_WF, 'call']));

      expect(s.ran).toEqual([]);
    });
  });

  describe('같은 서브 워크플로우를 되풀이해 부른다', () => {
    it('앞선 호출이 간 갈래를 나중 호출이 실행하지 않는다', async () => {
      s.armNodes({
        [workflowId]: {
          nodes: [
            trigger('t', workflowId),
            callOf('w1', SUB_WF),
            callOf('w2', SUB_WF),
            graphNode('end', 'step'),
          ],
          edges: [
            graphEdge('t', 'out', 'w1'),
            graphEdge('w1', 'out', 'w2'),
            graphEdge('w2', 'out', 'end'),
          ],
        },
        [SUB_WF]: {
          nodes: [
            trigger('st', SUB_WF),
            inSub('ask', 'buttons'),
            inSub('onYes', 'step'),
            inSub('onNo', 'step'),
          ],
          edges: [
            graphEdge('st', 'out', 'ask'),
            graphEdge('ask', 'yes', 'onYes'),
            graphEdge('ask', 'no', 'onNo'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('row-w1', 'w1');
      const first = { parentNodeExecutionId: 'row-w1' };
      s.row('w1-st', 'st', first);
      s.row('w1-ask', 'ask', { ...first, port: 'yes' });
      s.row('w1-onYes', 'onYes', first);
      s.row('row-w2', 'w2', { status: NodeExecutionStatus.RUNNING });
      const second = { parentNodeExecutionId: 'row-w2' };
      s.row('w2-st', 'st', second);
      s.waitingRow('w2-ask', 'ask', {
        ...second,
        outputData: askButtons('yes', 'no'),
      });

      await s.resume(
        'w2-ask',
        { type: 'button_click', buttonId: 'no' },
        callStackOf([SUB_WF, 'w2']),
      );

      expect(s.ran).toEqual(['onNo', 'end']);
    });

    it('자기 자신을 부른 워크플로우의 바깥 호출이 안쪽 호출의 노드를 실행하지 않는다', async () => {
      s.armNodes({
        [workflowId]: {
          nodes: [
            trigger('t', workflowId),
            graphNode('pick', 'route'),
            callOf('again', workflowId),
            graphNode('tail', 'step'),
            graphNode('ask', 'form'),
            graphNode('done', 'step'),
          ],
          edges: [
            graphEdge('t', 'out', 'pick'),
            graphEdge('pick', 'deeper', 'again'),
            graphEdge('again', 'out', 'tail'),
            graphEdge('pick', 'leaf', 'ask'),
            graphEdge('ask', 'out', 'done'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('row-pick', 'pick', { port: 'deeper' });
      s.row('row-again', 'again', { status: NodeExecutionStatus.RUNNING });
      const inner = { parentNodeExecutionId: 'row-again' };
      s.row('inner-t', 't', inner);
      s.row('inner-pick', 'pick', { ...inner, port: 'leaf' });
      s.waitingRow('inner-ask', 'ask', inner);

      await s.resume(
        'inner-ask',
        undefined,
        callStackOf([workflowId, 'again']),
      );

      expect(s.ran).toEqual(['done', 'tail']);
    });

    it('서버가 멈춘 뒤 다시 돌리면 바깥 노드는 안쪽 호출의 출력을 받지 않는다', async () => {
      s.armNodes({
        [workflowId]: {
          nodes: [
            trigger('t', workflowId),
            graphNode('src', 'route'),
            callOf('again', workflowId),
            graphNode('tail', 'step'),
          ],
          edges: [
            graphEdge('t', 'out', 'src'),
            graphEdge('src', 'deeper', 'again'),
            graphEdge('src', 'deeper', 'tail'),
            graphEdge('again', 'out', 'tail'),
          ],
        },
      });
      s.row('row-t', 't');
      s.row('outer-src', 'src', { port: 'deeper' });
      s.row('row-again', 'again');
      s.row('inner-src', 'src', {
        parentNodeExecutionId: 'row-again',
        port: 'leaf',
      });
      s.row('row-tail', 'tail', { status: RUNNING });

      await s.redrive();

      expect(s.ran).toEqual(['tail']);
      expect(s.inputs['tail']).toMatchObject({ src: { by: 'outer-src' } });
    });
  });

  it('앞선 재개가 남긴 실행 컨텍스트를 다시 써도 끝난 노드는 새로 읽는다', async () => {
    s.armNodes({
      [workflowId]: {
        nodes: [
          trigger('t', workflowId),
          graphNode('a-wait', 'form'),
          graphNode('b-done', 'step'),
          graphNode('c-side', 'step'),
        ],
        edges: [
          graphEdge('t', 'out', 'a-wait'),
          graphEdge('t', 'out', 'b-done'),
          graphEdge('t', 'out', 'c-side'),
        ],
      },
    });
    s.row('row-t', 't');
    s.row('row-done', 'b-done');
    s.waitingRow('row-wait', 'a-wait');
    const context = s.h.contextService.createContext(executionId, workflowId);
    context._restoredCalls = [{ steps: [] }];

    await s.resume('row-wait');

    expect(s.ran).toEqual(['c-side']);
  });
});
