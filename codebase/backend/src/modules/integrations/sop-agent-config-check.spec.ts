import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { UNREADABLE_KEY } from './services/credentials-transformer';
import {
  type SopAgentConfigCheckNode,
  assertSopAgentConfigShapes,
  assertSopAgentConfigsSavable,
} from './sop-agent-config-check';

const HTTP_WITH_URL = '11111111-1111-4111-8111-111111111111';
const HTTP_NO_URL = '22222222-2222-4222-8222-222222222222';
const CAFE24 = '33333333-3333-4333-8333-333333333333';
const MAKESHOP = '44444444-4444-4444-8444-444444444444';
const MISSING = '55555555-5555-4555-8555-555555555555';
const HTTP_UNREADABLE = '66666666-6666-4666-8666-666666666666';

const ROWS = [
  {
    id: HTTP_WITH_URL,
    serviceType: 'http',
    credentials: { base_url: 'https://api.example.com', token: 't' },
  },
  { id: HTTP_NO_URL, serviceType: 'http', credentials: { base_url: '  ' } },
  { id: CAFE24, serviceType: 'cafe24', credentials: { mall_id: 'm' } },
  { id: MAKESHOP, serviceType: 'makeshop', credentials: {} },
  {
    id: HTTP_UNREADABLE,
    serviceType: 'http',
    credentials: { [UNREADABLE_KEY]: true },
  },
];

function makeManager() {
  const find = jest.fn(
    async (_entity: unknown, options: { where: { id: { value: string[] } } }) =>
      ROWS.filter((row) => options.where.id.value.includes(row.id)),
  );
  // `EntityManager.find` 는 제네릭이라 mock 을 그대로 넘기지 못한다.
  return { find } as unknown as EntityManager & { find: typeof find };
}

function sopNode(
  config: Record<string, unknown>,
  extra: Partial<SopAgentConfigCheckNode> = {},
): SopAgentConfigCheckNode {
  return { type: 'sop_agent', config, fieldPrefix: '', ...extra };
}

async function rejection(
  nodes: SopAgentConfigCheckNode[],
  manager = makeManager(),
): Promise<unknown> {
  return assertSopAgentConfigsSavable(manager, {
    workspaceId: 'ws-1',
    nodes,
  }).catch((err: unknown) => err);
}

function detailsOf(error: unknown) {
  expect(error).toBeInstanceOf(BadRequestException);
  const body = (error as BadRequestException).getResponse() as {
    code: string;
    details: Array<{ field: string; message: string; code: string }>;
  };
  expect(body.code).toBe('VALIDATION_ERROR');
  for (const detail of body.details) expect(detail.code).toBe('INVALID_FIELD');
  return body.details.map(({ field, message }) => ({ field, message }));
}

describe('assertSopAgentConfigsSavable (CLE-NODE-SOP-CONFIG 「저장 검증」)', () => {
  it('SOP 에이전트 노드가 없으면 아무것도 읽지 않는다', async () => {
    const manager = makeManager();
    await expect(
      assertSopAgentConfigsSavable(manager, {
        workspaceId: 'ws-1',
        nodes: [
          {
            type: 'cafe24',
            config: { connections: { shopify: 'x' } },
            fieldPrefix: '',
          },
        ],
      }),
    ).resolves.toBeUndefined();
    expect(manager.find).not.toHaveBeenCalled();
  });

  it('설정 모양 문제를 노드 경로를 붙여 400 VALIDATION_ERROR 로 거절한다', async () => {
    const details = detailsOf(
      await rejection([
        sopNode({ maxTurns: 999 }, { fieldPrefix: 'nodes[3].' }),
      ]),
    );
    expect(details).toHaveLength(1);
    expect(details[0].field).toBe('nodes[3].config.maxTurns');
  });

  it('키와 서비스 유형이 맞는 연결은 통과한다', async () => {
    await expect(
      assertSopAgentConfigsSavable(makeManager(), {
        workspaceId: 'ws-1',
        nodes: [
          sopNode({
            connections: {
              http: HTTP_WITH_URL,
              cafe24: CAFE24,
              makeshop: MAKESHOP,
            },
          }),
        ],
      }),
    ).resolves.toBeUndefined();
  });

  it('워크스페이스 안에서 바꾼 연결의 통합만 한 번에 읽는다', async () => {
    const manager = makeManager();
    await assertSopAgentConfigsSavable(manager, {
      workspaceId: 'ws-1',
      nodes: [
        sopNode({ connections: { cafe24: CAFE24, makeshop: MAKESHOP } }),
        sopNode({ connections: { cafe24: CAFE24 } }),
      ],
    });
    expect(manager.find).toHaveBeenCalledTimes(1);
    const options = manager.find.mock.calls[0][1];
    expect(options.where).toMatchObject({ workspaceId: 'ws-1' });
    expect(options.where.id.value).toEqual([CAFE24, MAKESHOP]);
  });

  it.each([
    ['cafe24', MAKESHOP, 'Select a Cafe24 integration for this connection.'],
    ['makeshop', CAFE24, 'Select a MakeShop integration for this connection.'],
    ['email', CAFE24, 'Select an email integration for this connection.'],
    ['webhook', CAFE24, 'Select a webhook integration for this connection.'],
    ['mcp', CAFE24, 'Select an MCP integration for this connection.'],
    ['http', CAFE24, 'Select an HTTP integration for this connection.'],
  ])(
    'connections.%s 에 다른 서비스 유형의 통합을 넣으면 거절한다',
    async (key, integrationId, message) => {
      expect(
        detailsOf(
          await rejection([
            sopNode(
              { connections: { [key]: integrationId } },
              { fieldPrefix: 'nodes[0].' },
            ),
          ]),
        ),
      ).toEqual([
        {
          field: `nodes[0].config.connections.${key}`,
          message,
        },
      ]);
    },
  );

  it('connections.http 의 통합에 기준 URL 이 없으면 거절한다', async () => {
    expect(
      detailsOf(
        await rejection([sopNode({ connections: { http: HTTP_NO_URL } })]),
      ),
    ).toEqual([
      {
        field: 'config.connections.http',
        message: 'Select an HTTP integration that has a base URL.',
      },
    ]);
  });

  it('자격 증명을 읽지 못한 HTTP 통합은 기준 URL 로 막지 않는다', async () => {
    // 복호화에 실패한 통합은 재인증이 필요하다는 표시로 드러난다. 기준 URL 이 없다고 단정하지 않는다.
    await expect(
      assertSopAgentConfigsSavable(makeManager(), {
        workspaceId: 'ws-1',
        nodes: [sopNode({ connections: { http: HTTP_UNREADABLE } })],
      }),
    ).resolves.toBeUndefined();
  });

  it('바꾸지 않은 연결은 서비스 유형 · 기준 URL 을 다시 보지 않는다', async () => {
    const manager = makeManager();
    const config = { connections: { cafe24: MAKESHOP, http: HTTP_NO_URL } };
    await expect(
      assertSopAgentConfigsSavable(manager, {
        workspaceId: 'ws-1',
        nodes: [
          sopNode(
            { ...config, maxTurns: 3 },
            { stored: { type: 'sop_agent', config } },
          ),
        ],
      }),
    ).resolves.toBeUndefined();
    expect(manager.find).not.toHaveBeenCalled();
  });

  it('워크스페이스에 없는 통합은 통합 참조 검사가 거절하므로 여기서 다시 짚지 않는다', async () => {
    await expect(
      assertSopAgentConfigsSavable(makeManager(), {
        workspaceId: 'ws-1',
        nodes: [sopNode({ connections: { cafe24: MISSING } })],
      }),
    ).resolves.toBeUndefined();
  });

  it('모양 문제와 연결 문제를 한 응답에 모은다', async () => {
    expect(
      detailsOf(
        await rejection([
          sopNode(
            { toolTimeoutSec: 1, connections: { cafe24: MAKESHOP } },
            { fieldPrefix: 'nodes[0].' },
          ),
        ]),
      ).map((d) => d.field),
    ).toEqual([
      'nodes[0].config.toolTimeoutSec',
      'nodes[0].config.connections.cafe24',
    ]);
  });
});

describe('assertSopAgentConfigShapes (가져오기)', () => {
  it('SOP 에이전트 노드의 모양 문제만 DB 없이 거절한다', () => {
    let error: unknown;
    try {
      assertSopAgentConfigShapes([
        {
          type: 'text_classifier',
          config: { maxTurns: 999 },
          fieldPrefix: 'nodes[0].',
        },
        sopNode(
          { connections: { shopify: CAFE24 } },
          { fieldPrefix: 'nodes[1].' },
        ),
      ]);
    } catch (err) {
      error = err;
    }
    expect(detailsOf(error)).toEqual([
      {
        field: 'nodes[1].config.connections.shopify',
        message:
          'Unknown connection key. Use http, cafe24, makeshop, email, webhook or mcp.',
      },
    ]);
  });

  it('모양이 맞으면 통과한다', () => {
    expect(() =>
      assertSopAgentConfigShapes([sopNode({ procedureBookId: '' })]),
    ).not.toThrow();
  });
});
