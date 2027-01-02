import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import type {
  ExecutionContext,
  ParallelBranchContext,
} from '../../nodes/core/node-handler.interface';
import { ForEachHandler } from '../../nodes/logic/foreach/foreach.handler';
import { ParallelHandler } from '../../nodes/logic/parallel/parallel.handler';
import { NodeCategory } from '../nodes/entities/node.entity';
import { ExecutionEventType } from '../websocket/websocket-events.types';
import { mockOutput } from './__test__/mock-output';
import {
  type Graph,
  armGraphs,
  registerHandler,
} from './__test-utils__/engine-spec-helpers';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import {
  type EngineServiceHarness,
  createEngineServiceHarness,
  flushPromises,
  workflowId,
} from './__test-utils__/engine-service-harness';

/**
 * 같은 노드가 여러 번 실행될 때 `skip_node` 로 건너뛴 회차는 앞 회차가 남긴 출력을 물려받지 않는다.
 * 정본은 `CLE-NODE-ERROR` 「에러 처리 정책 다섯 가지」의 노드 건너뛰기 항목이다.
 */
describe('노드 건너뛰기 — 앞서 남긴 출력', () => {
  let h: EngineServiceHarness;
  let registry: NodeHandlerRegistry;

  /** `next` 가 실행될 때 받은 입력과 그때 `work` 의 출력이 캐시에 있었는지. */
  let seen: { input: unknown; flat: boolean; structured: boolean }[];
  /** `next` 가 병렬 분기 안에서 실행될 때 그 분기가 출력을 남긴 노드로 `work` 를 적어 두었는지. */
  let countedAsWritten: (boolean | undefined)[];

  const SKIP = { errorHandling: { policy: 'skip_node' } };

  /** 실행이 끝날 때까지 밀린 비동기 작업을 비운다. 가장 깊은 그래프(병렬 안 반복)도 이 횟수 안에 끝난다. */
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 30; i++) await flushPromises();
  };

  const run = async (graph: Graph): Promise<void> => {
    armGraphs(h, { [workflowId]: graph });
    await h.service.execute(workflowId, {}, { workspaceId: 'ws-1' });
    await settle();
    expect(
      h.mockWebsocketService.emitExecutionEvent.mock.calls.map(
        (c: unknown[]) => c[1],
      ),
    ).toContain(ExecutionEventType.EXECUTION_COMPLETED);
  };

  const source = () =>
    graphNode('src', 'src', {}, { category: NodeCategory.TRIGGER });

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    registry = h.handlerRegistry;
    seen = [];
    countedAsWritten = [];
    registry.register('foreach', new ForEachHandler(), { kind: 'container' });
    registry.register('parallel', new ParallelHandler(), { kind: 'parallel' });
    registerHandler(registry, 'src', () =>
      Promise.resolve(mockOutput({ items: [1, 2] })),
    );
    registerHandler(registry, 'pass', (input) =>
      Promise.resolve(mockOutput(input)),
    );
    let calls = 0;
    // 첫 실행만 성공하고 그다음부터 실패한다.
    registerHandler(registry, 'work', () => {
      calls += 1;
      return calls === 1
        ? Promise.resolve(mockOutput({ from: 'first' }))
        : Promise.reject(new Error('work failed'));
    });
    registerHandler(registry, 'next', (input, _config, context) => {
      const { nodeOutputCache, structuredOutputCache } =
        context as ExecutionContext;
      seen.push({
        input,
        flat: Object.hasOwn(nodeOutputCache, 'work'),
        structured: Object.hasOwn(structuredOutputCache, 'work'),
      });
      countedAsWritten.push(
        (context as Partial<ParallelBranchContext>).branchWrittenNodeIds?.has(
          'work',
        ),
      );
      return Promise.resolve(mockOutput({ n: seen.length }));
    });
  });

  it('컨테이너 본문의 다음 회차에서 건너뛰면 다음 노드의 입력이 빈 값이다', async () => {
    await run({
      nodes: [
        source(),
        graphNode('box', 'foreach', { arrayField: 'items' }),
        graphNode('work', 'work', SKIP, { containerId: 'box' }),
        graphNode('next', 'next', {}, { containerId: 'box' }),
      ],
      edges: [
        graphEdge('src', 'out', 'box'),
        graphEdge('box', 'body', 'work'),
        graphEdge('work', 'out', 'next'),
        graphEdge('next', 'out', 'box', { targetPort: 'emit' }),
      ],
    });

    expect(seen).toEqual([
      { input: { from: 'first' }, flat: true, structured: true },
      { input: undefined, flat: false, structured: false },
    ]);
  });

  it('되돌아가는 연결선으로 다시 실행해 건너뛰어도 다음 노드의 입력이 빈 값이다', async () => {
    let gates = 0;
    registerHandler(registry, 'gate', () => {
      gates += 1;
      return Promise.resolve(
        mockOutput({ gates }, { port: gates === 1 ? 'again' : 'end' }),
      );
    });

    await run({
      nodes: [
        source(),
        graphNode('work', 'work', SKIP),
        graphNode('next', 'next'),
        graphNode('gate', 'gate'),
        graphNode('last', 'pass'),
      ],
      edges: [
        graphEdge('src', 'out', 'work'),
        graphEdge('work', 'out', 'next'),
        graphEdge('next', 'out', 'gate'),
        graphEdge('gate', 'again', 'work'),
        graphEdge('gate', 'end', 'last'),
      ],
    });

    expect(seen).toEqual([
      { input: { from: 'first' }, flat: true, structured: true },
      // `work` 는 입력 연결선이 둘이지만 `next` 는 하나라 값 그대로 받는다.
      { input: undefined, flat: false, structured: false },
    ]);
  });

  it('병렬 분기 안에서 건너뛰면 그 분기의 다음 노드도 앞 회차의 출력을 보지 못한다', async () => {
    await run({
      nodes: [
        source(),
        graphNode('box', 'foreach', { arrayField: 'items' }),
        graphNode(
          'par',
          'parallel',
          { branchCount: 2 },
          { containerId: 'box' },
        ),
        graphNode('work', 'work', SKIP, { containerId: 'box' }),
        graphNode('next', 'next', {}, { containerId: 'box' }),
        graphNode('other', 'pass', {}, { containerId: 'box' }),
        graphNode('join', 'pass', {}, { containerId: 'box' }),
      ],
      edges: [
        graphEdge('src', 'out', 'box'),
        graphEdge('box', 'body', 'par'),
        graphEdge('par', 'branch_0', 'work'),
        graphEdge('work', 'out', 'next'),
        graphEdge('par', 'branch_1', 'other'),
        graphEdge('par', 'done', 'join'),
        graphEdge('join', 'out', 'box', { targetPort: 'emit' }),
      ],
    });

    expect(seen).toEqual([
      { input: { from: 'first' }, flat: true, structured: true },
      { input: undefined, flat: false, structured: false },
    ]);
  });

  it('안쪽 병렬 분기에서 건너뛴 노드의 출력은 바깥 분기에서도 지워진다', async () => {
    await run({
      nodes: [
        source(),
        graphNode('box', 'foreach', { arrayField: 'items' }),
        graphNode(
          'outer',
          'parallel',
          { branchCount: 2 },
          { containerId: 'box' },
        ),
        graphNode(
          'inner',
          'parallel',
          { branchCount: 2 },
          { containerId: 'box' },
        ),
        graphNode('work', 'work', SKIP, { containerId: 'box' }),
        graphNode('i1', 'pass', {}, { containerId: 'box' }),
        // 안쪽 Parallel 이 끝난 뒤 바깥 분기에서 실행된다.
        graphNode('next', 'next', {}, { containerId: 'box' }),
        graphNode('o1', 'pass', {}, { containerId: 'box' }),
        graphNode('join', 'pass', {}, { containerId: 'box' }),
      ],
      edges: [
        graphEdge('src', 'out', 'box'),
        graphEdge('box', 'body', 'outer'),
        graphEdge('outer', 'branch_0', 'inner'),
        graphEdge('inner', 'branch_0', 'work'),
        graphEdge('inner', 'branch_1', 'i1'),
        graphEdge('inner', 'done', 'next'),
        graphEdge('outer', 'branch_1', 'o1'),
        graphEdge('outer', 'done', 'join'),
        graphEdge('join', 'out', 'box', { targetPort: 'emit' }),
      ],
    });

    expect(seen.map(({ flat, structured }) => ({ flat, structured }))).toEqual([
      { flat: true, structured: true },
      { flat: false, structured: false },
    ]);
  });

  describe('병렬 분기 안의 반복', () => {
    /** 병렬 분기 0 에 본문이 `work` 하나인 반복을 두고 `next` 를 `nextAfter` 다음에 잇는다. */
    const loopInBranch = (nextAfter: 'box' | 'par'): Graph => ({
      nodes: [
        source(),
        graphNode('par', 'parallel', { branchCount: 2 }),
        graphNode('box', 'foreach', { arrayField: 'items' }),
        graphNode('work', 'work', SKIP, { containerId: 'box' }),
        graphNode('other', 'pass'),
        graphNode('next', 'next'),
      ],
      edges: [
        graphEdge('src', 'out', 'par'),
        graphEdge('par', 'branch_0', 'box'),
        graphEdge('box', 'body', 'work'),
        graphEdge('work', 'out', 'box', { targetPort: 'emit' }),
        graphEdge('par', 'branch_1', 'other'),
        graphEdge(nextAfter, 'done', 'next'),
      ],
    });

    it('건너뛴 뒤 다음 회차에서 출력을 쓰면 병렬이 끝난 뒤의 노드가 그 출력을 읽는다', async () => {
      let calls = 0;
      registerHandler(registry, 'work', () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new Error('work failed'))
          : Promise.resolve(mockOutput({ from: 'second' }));
      });

      await run(loopInBranch('par'));

      expect(seen.map(({ flat, structured }) => [flat, structured])).toEqual([
        [true, true],
      ]);
    });

    it('출력을 쓴 뒤 다음 회차에서 건너뛰면 그 분기가 출력을 남긴 노드에서 빠진다', async () => {
      await run(loopInBranch('box'));

      expect(seen.map(({ flat, structured }) => [flat, structured])).toEqual([
        [false, false],
      ]);
      expect(countedAsWritten).toEqual([false]);
    });
  });
});
