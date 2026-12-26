import type { Repository } from 'typeorm';
import { SUB_WORKFLOW_MAX_RECURSION_DEPTH } from '../../nodes/core/node-types.constants';
import type { Node } from '../nodes/entities/node.entity';
import { workflowWaitsForUserInput } from './workflow-input-wait';

const WORKSPACE = 'ws-1';
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Row = Pick<Node, 'type' | 'config'>;
interface FindArgs {
  where: {
    workflowId: { value: string[] };
    type: { value: string[] };
    isDisabled: boolean;
    workflow: { workspaceId: string };
  };
}

/** 워크플로우 ID 별 켜진 노드. 조회 조건의 유형 · 워크스페이스 · 꺼짐은 이 mock 이 아니라 호출 인자로 본다 */
function repositoryOf(graphs: Record<string, Row[]>) {
  const find = jest.fn(({ where }: FindArgs) =>
    Promise.resolve(
      where.workflowId.value.flatMap((w) =>
        (graphs[w] ?? []).filter((node) =>
          where.type.value.includes(node.type),
        ),
      ),
    ),
  );
  return { find, repository: { find } as unknown as Repository<Node> };
}

const call = (
  workflowId: unknown,
  config: Record<string, unknown> = {},
): Row => ({ type: 'workflow', config: { workflowId, ...config } });
const FORM: Row = { type: 'form', config: {} };

describe('workflowWaitsForUserInput (CLE-EXEC-AWAIT 「입력을 기다리는 노드」)', () => {
  it('입력을 기다리는 노드가 있으면 참이고 없으면 거짓이다', async () => {
    const { repository } = repositoryOf({
      [id(1)]: [{ type: 'code', config: {} }, FORM],
      [id(2)]: [{ type: 'table', config: { buttons: [] } }],
    });
    await expect(
      workflowWaitsForUserInput(repository, id(1), WORKSPACE),
    ).resolves.toBe(true);
    await expect(
      workflowWaitsForUserInput(repository, id(2), WORKSPACE),
    ).resolves.toBe(false);
  });

  it('켜 둔 노드만, 같은 워크스페이스에서만 찾는다', async () => {
    const { find, repository } = repositoryOf({});
    await workflowWaitsForUserInput(repository, id(1), WORKSPACE);
    expect(find).toHaveBeenCalledTimes(1);
    expect(find.mock.calls[0][0].where).toMatchObject({
      isDisabled: false,
      workflow: { workspaceId: WORKSPACE },
    });
  });

  it('동기 호출은 안쪽까지 따라간다', async () => {
    const { repository } = repositoryOf({
      // 모드를 적지 않으면 동기 호출이다.
      [id(1)]: [call(id(2))],
      [id(2)]: [call(id(3), { mode: 'sync' })],
      [id(3)]: [FORM],
    });
    await expect(
      workflowWaitsForUserInput(repository, id(1), WORKSPACE),
    ).resolves.toBe(true);
  });

  it('비동기 호출은 따라가지 않는다', async () => {
    const { find, repository } = repositoryOf({
      [id(1)]: [call(id(2), { mode: 'async' })],
      [id(2)]: [FORM],
    });
    await expect(
      workflowWaitsForUserInput(repository, id(1), WORKSPACE),
    ).resolves.toBe(false);
    expect(find).toHaveBeenCalledTimes(1);
  });

  it('서로 부르는 워크플로우에서 끝난다', async () => {
    const { find, repository } = repositoryOf({
      [id(1)]: [call(id(2)), call(id(1))],
      [id(2)]: [call(id(1))],
    });
    await expect(
      workflowWaitsForUserInput(repository, id(1), WORKSPACE),
    ).resolves.toBe(false);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it('재귀 깊이 한도까지만 따라간다', async () => {
    const chain = (length: number) =>
      Object.fromEntries(
        Array.from({ length }, (_, i) => [
          id(i),
          i === length - 1 ? [FORM] : [call(id(i + 1))],
        ]),
      );
    const within = repositoryOf(chain(SUB_WORKFLOW_MAX_RECURSION_DEPTH + 1));
    await expect(
      workflowWaitsForUserInput(within.repository, id(0), WORKSPACE),
    ).resolves.toBe(true);

    // 한도 밖의 자식은 실행도 거부한다.
    const beyond = repositoryOf(chain(SUB_WORKFLOW_MAX_RECURSION_DEPTH + 2));
    await expect(
      workflowWaitsForUserInput(beyond.repository, id(0), WORKSPACE),
    ).resolves.toBe(false);
    expect(beyond.find).toHaveBeenCalledTimes(
      SUB_WORKFLOW_MAX_RECURSION_DEPTH + 1,
    );
  });

  it.each([[undefined], [null], [''], ['{{ $params.workflow }}'], [7]])(
    '워크플로우 ID 가 %p 인 호출은 조회하지 않는다',
    async (workflowId) => {
      const { find, repository } = repositoryOf({
        [id(1)]: [call(workflowId)],
      });
      await expect(
        workflowWaitsForUserInput(repository, id(1), WORKSPACE),
      ).resolves.toBe(false);
      expect(find).toHaveBeenCalledTimes(1);
    },
  );
});
