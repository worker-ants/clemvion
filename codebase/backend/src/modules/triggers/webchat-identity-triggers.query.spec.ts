import type { Repository } from 'typeorm';
import type { Trigger } from './entities/trigger.entity';
import { WebChatIdentityTriggersQuery } from './webchat-identity-triggers.query';

const WORKSPACE = 'ws-uuid-1';
const WORKFLOW = 'wf-uuid-1';
const INTEGRATION = '7b000000-0000-4000-8000-0000000000c3';

const webchat = (identity: unknown) => ({
  id: 't-1',
  type: 'webhook',
  config: { interaction: { enabled: true, identity } },
});

describe('WebChatIdentityTriggersQuery', () => {
  let find: jest.Mock;
  let query: WebChatIdentityTriggersQuery;

  beforeEach(() => {
    find = jest.fn().mockResolvedValue([]);
    query = new WebChatIdentityTriggersQuery({
      find,
    } as unknown as Repository<Trigger>);
  });

  it('같은 워크플로우 · 워크스페이스의 웹훅 트리거만 조회한다', async () => {
    await query.findByWorkflow(WORKFLOW, WORKSPACE);

    expect(find).toHaveBeenCalledTimes(1);
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workflowId: WORKFLOW,
          workspaceId: WORKSPACE,
          type: 'webhook',
        },
        select: { id: true, type: true, config: true },
      }),
    );
  });

  it('고객 식별 모드가 off 가 아닌 웹채팅 트리거의 회원 ID 출처만 돌려준다', async () => {
    find.mockResolvedValue([
      webchat({
        mode: 'required',
        memberSource: { integrationId: INTEGRATION },
      }),
      webchat({ mode: 'optional' }),
      webchat({ mode: 'off', memberSource: { integrationId: 'ignored' } }),
      { id: 't-4', type: 'webhook', config: {} },
    ]);

    await expect(query.findByWorkflow(WORKFLOW, WORKSPACE)).resolves.toEqual([
      { memberSourceIntegrationId: INTEGRATION },
      { memberSourceIntegrationId: null },
    ]);
  });

  it.each<[string, unknown]>([
    ['memberSource 가 문자열이다', INTEGRATION],
    ['memberSource 가 배열이다', [{ integrationId: INTEGRATION }]],
    ['memberSource 가 null 이다', null],
    ['integrationId 가 빈 문자열이다', { integrationId: '' }],
    ['integrationId 가 문자열이 아니다', { integrationId: 42 }],
    ['integrationId 가 없다', {}],
  ])('%s → 회원 ID 출처를 정하지 않은 것으로 읽는다', async (_l, source) => {
    find.mockResolvedValue([
      webchat({ mode: 'required', memberSource: source }),
    ]);

    await expect(query.findByWorkflow(WORKFLOW, WORKSPACE)).resolves.toEqual([
      { memberSourceIntegrationId: null },
    ]);
  });
});
