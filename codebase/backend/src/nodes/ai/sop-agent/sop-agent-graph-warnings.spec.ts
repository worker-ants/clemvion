import type { ProcedureBookBinding } from '../../../modules/sop/book/procedure-book-definition.schema';
import {
  evaluateSopAgentGraphWarnings,
  type SopAgentGraphWarningDeps,
  type SopApprovedBookFacts,
  type SopConnectionFacts,
  type SopIdentityTriggerFacts,
} from './sop-agent-graph-warnings';

const BOOK = '11111111-1111-4111-8111-111111111111';
const OTHER_BOOK = '22222222-2222-4222-8222-222222222222';
const CAFE24 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_CAFE24 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MAKESHOP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const HTTP = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const KB = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const OTHER_KB = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

const SCOPES: Record<string, string> = {
  orders_get: 'mall.read_order',
  order_cancel: 'mall.write_order',
  products_get: 'mall.read_product',
};

function cafe24(
  operation: string,
  extra: Partial<ProcedureBookBinding> = {},
): ProcedureBookBinding {
  return { service: 'cafe24', operation, ...extra } as ProcedureBookBinding;
}

function node(config: Record<string, unknown>, id = 'n1') {
  return { id, type: 'sop_agent', config };
}

function makeDeps(
  options: {
    books?: Record<string, SopApprovedBookFacts>;
    connections?: Record<string, SopConnectionFacts>;
    triggers?: SopIdentityTriggerFacts[];
    knowledgeBases?: string[];
  } = {},
) {
  const loadApprovedBooks = jest.fn((ids: readonly string[]) =>
    Promise.resolve(
      new Map(
        ids.flatMap((id) =>
          options.books?.[id] ? [[id, options.books[id]] as const] : [],
        ),
      ),
    ),
  );
  const loadConnections = jest.fn((ids: readonly string[]) =>
    Promise.resolve(
      new Map(
        ids.flatMap((id) =>
          options.connections?.[id]
            ? [[id, options.connections[id]] as const]
            : [],
        ),
      ),
    ),
  );
  const loadIdentityTriggers = jest.fn(() =>
    Promise.resolve(options.triggers ?? []),
  );
  const loadKnowledgeBases = jest.fn((ids: readonly string[]) =>
    Promise.resolve(
      new Set(ids.filter((id) => options.knowledgeBases?.includes(id))),
    ),
  );
  const deps: SopAgentGraphWarningDeps = {
    loadApprovedBooks,
    loadConnections,
    loadIdentityTriggers,
    loadKnowledgeBases,
    cafe24RequiredScope: (op) => SCOPES[op] ?? null,
  };
  return {
    deps,
    loadApprovedBooks,
    loadConnections,
    loadIdentityTriggers,
    loadKnowledgeBases,
  };
}

const granted = (...scopes: string[]): SopConnectionFacts => ({
  grantedScopes: new Set(scopes),
});

describe('evaluateSopAgentGraphWarnings', () => {
  it('SOP 에이전트 노드가 없거나 절차집을 고르지 않았으면 아무것도 조회하지 않는다', async () => {
    const { deps, loadApprovedBooks } = makeDeps();
    const results = await evaluateSopAgentGraphWarnings(
      [
        { id: 'a', type: 'ai_agent', config: { procedureBookId: BOOK } },
        node({ procedureBookId: '' }, 'b'),
        node({}, 'c'),
        { id: 'd', type: 'sop_agent', config: null },
      ],
      deps,
    );
    expect(results).toEqual([]);
    expect(loadApprovedBooks).not.toHaveBeenCalled();
  });

  describe('sop_agent:book-not-approved', () => {
    it('절차집이 지워졌거나 승인 버전이 없으면 절차집 ID 를 params 로 낸다', async () => {
      const { deps, loadConnections } = makeDeps();
      const results = await evaluateSopAgentGraphWarnings(
        [node({ procedureBookId: BOOK, connections: { cafe24: CAFE24 } })],
        deps,
      );
      expect(results).toEqual([
        {
          ruleId: 'sop_agent:book-not-approved',
          severity: 'warning',
          nodeId: 'n1',
          message: expect.stringContaining('procedure book'),
          params: { procedureBookId: BOOK },
        },
      ]);
      expect(loadConnections).not.toHaveBeenCalled();
    });

    it('같은 절차집을 고른 노드가 여럿이어도 절차집은 한 번만 조회한다', async () => {
      const { deps, loadApprovedBooks } = makeDeps({
        books: {
          [BOOK]: { services: [], bindings: [], usesKnowledgeBase: false },
        },
      });
      const results = await evaluateSopAgentGraphWarnings(
        [
          node({ procedureBookId: BOOK }, 'n1'),
          node({ procedureBookId: BOOK }, 'n2'),
          node({ procedureBookId: OTHER_BOOK }, 'n3'),
        ],
        deps,
      );
      expect(loadApprovedBooks).toHaveBeenCalledTimes(1);
      expect(loadApprovedBooks).toHaveBeenCalledWith([BOOK, OTHER_BOOK]);
      expect(results.map((r) => [r.ruleId, r.nodeId])).toEqual([
        ['sop_agent:book-not-approved', 'n3'],
      ]);
    });
  });

  describe('sop_agent:connection-missing', () => {
    it('승인 버전의 서비스마다 연결이 없거나 통합이 지워졌으면 서비스별로 낸다', async () => {
      const { deps, loadConnections } = makeDeps({
        books: {
          [BOOK]: {
            services: ['cafe24', 'http', 'makeshop'],
            bindings: [],
            usesKnowledgeBase: false,
          },
        },
        connections: { [HTTP]: { grantedScopes: null } },
      });
      const results = await evaluateSopAgentGraphWarnings(
        [
          node({
            procedureBookId: BOOK,
            connections: { cafe24: CAFE24, http: HTTP, makeshop: '' },
          }),
        ],
        deps,
      );
      expect(loadConnections).toHaveBeenCalledWith([CAFE24, HTTP]);
      expect(results).toEqual([
        {
          ruleId: 'sop_agent:connection-missing',
          severity: 'warning',
          nodeId: 'n1',
          message: expect.stringContaining('cafe24'),
          params: { service: 'cafe24' },
        },
        {
          ruleId: 'sop_agent:connection-missing',
          severity: 'warning',
          nodeId: 'n1',
          message: expect.stringContaining('makeshop'),
          params: { service: 'makeshop' },
        },
      ]);
    });

    it('승인 버전이 쓰지 않는 서비스의 연결은 보지 않는다', async () => {
      const { deps, loadConnections } = makeDeps({
        books: {
          [BOOK]: { services: [], bindings: [], usesKnowledgeBase: false },
        },
      });
      const results = await evaluateSopAgentGraphWarnings(
        [node({ procedureBookId: BOOK, connections: { cafe24: CAFE24 } })],
        deps,
      );
      expect(results).toEqual([]);
      expect(loadConnections).not.toHaveBeenCalled();
    });

    it('connections 가 객체가 아니면 연결이 없는 것으로 본다', async () => {
      const { deps } = makeDeps({
        books: {
          [BOOK]: {
            services: ['http'],
            bindings: [],
            usesKnowledgeBase: false,
          },
        },
      });
      const results = await evaluateSopAgentGraphWarnings(
        [node({ procedureBookId: BOOK, connections: 'nope' })],
        deps,
      );
      expect(results.map((r) => r.params)).toEqual([{ service: 'http' }]);
    });
  });

  describe('sop_agent:connection-permission', () => {
    const book = (bindings: ProcedureBookBinding[]): SopApprovedBookFacts => ({
      services: ['cafe24'],
      bindings,
      usesKnowledgeBase: false,
    });

    it('권한 범위가 목록에 없는 operation 을 처음 나온 순서로 한 번씩 이어 낸다', async () => {
      const { deps } = makeDeps({
        books: {
          [BOOK]: book([
            cafe24('order_cancel'),
            cafe24('orders_get'),
            cafe24('products_get'),
            cafe24('order_cancel'),
          ]),
        },
        connections: { [CAFE24]: granted('mall.read_order') },
      });
      const results = await evaluateSopAgentGraphWarnings(
        [node({ procedureBookId: BOOK, connections: { cafe24: CAFE24 } })],
        deps,
      );
      expect(results).toEqual([
        {
          ruleId: 'sop_agent:connection-permission',
          severity: 'warning',
          nodeId: 'n1',
          message: expect.stringContaining('order_cancel, products_get'),
          params: {
            service: 'cafe24',
            operations: 'order_cancel, products_get',
          },
        },
      ]);
    });

    it('쓰기 범위가 읽기 범위를 포함한다고 보지 않는다', async () => {
      const { deps } = makeDeps({
        books: { [BOOK]: book([cafe24('orders_get')]) },
        connections: { [CAFE24]: granted('mall.write_order') },
      });
      const results = await evaluateSopAgentGraphWarnings(
        [node({ procedureBookId: BOOK, connections: { cafe24: CAFE24 } })],
        deps,
      );
      expect(results.map((r) => r.params)).toEqual([
        { service: 'cafe24', operations: 'orders_get' },
      ]);
    });

    it('모르는 operation 은 권한 범위가 없는 것으로 본다', async () => {
      const { deps } = makeDeps({
        books: { [BOOK]: book([cafe24('gone_op')]) },
        connections: { [CAFE24]: granted('mall.read_order') },
      });
      const results = await evaluateSopAgentGraphWarnings(
        [node({ procedureBookId: BOOK, connections: { cafe24: CAFE24 } })],
        deps,
      );
      expect(results.map((r) => r.params)).toEqual([
        { service: 'cafe24', operations: 'gone_op' },
      ]);
    });

    it('scopes 목록이 없는 연결은 판정하지 않는다', async () => {
      const { deps } = makeDeps({
        books: { [BOOK]: book([cafe24('gone_op')]) },
        connections: { [CAFE24]: { grantedScopes: null } },
      });
      const results = await evaluateSopAgentGraphWarnings(
        [node({ procedureBookId: BOOK, connections: { cafe24: CAFE24 } })],
        deps,
      );
      expect(results).toEqual([]);
    });

    it('권한 범위가 모두 있으면 내지 않는다', async () => {
      const { deps } = makeDeps({
        books: { [BOOK]: book([cafe24('orders_get')]) },
        connections: { [CAFE24]: granted('mall.read_order', 'x') },
      });
      const results = await evaluateSopAgentGraphWarnings(
        [node({ procedureBookId: BOOK, connections: { cafe24: CAFE24 } })],
        deps,
      );
      expect(results).toEqual([]);
    });

    it('MakeShop 연결은 권한 범위를 판정하지 않는다', async () => {
      const { deps } = makeDeps({
        books: {
          [BOOK]: {
            services: ['makeshop'],
            usesKnowledgeBase: false,
            bindings: [
              {
                service: 'makeshop',
                operation: 'gone_op',
              } as ProcedureBookBinding,
            ],
          },
        },
        connections: { [MAKESHOP]: granted() },
      });
      const results = await evaluateSopAgentGraphWarnings(
        [node({ procedureBookId: BOOK, connections: { makeshop: MAKESHOP } })],
        deps,
      );
      expect(results).toEqual([]);
    });

    it('기본 권한 범위 조회는 실행 층 메타데이터를 쓴다', async () => {
      const { deps } = makeDeps({
        books: { [BOOK]: book([cafe24('no_such_operation_for_test')]) },
        connections: { [CAFE24]: granted('mall.read_order') },
      });
      delete deps.cafe24RequiredScope;
      const results = await evaluateSopAgentGraphWarnings(
        [node({ procedureBookId: BOOK, connections: { cafe24: CAFE24 } })],
        deps,
      );
      expect(results.map((r) => r.params)).toEqual([
        { service: 'cafe24', operations: 'no_such_operation_for_test' },
      ]);
    });
  });

  describe('sop_agent:knowledge-base-missing (REQ-SOPNODE-051)', () => {
    const searching: SopApprovedBookFacts = {
      services: [],
      bindings: [],
      usesKnowledgeBase: true,
    };
    const missing = (nodeId: string) => ({
      ruleId: 'sop_agent:knowledge-base-missing',
      severity: 'warning',
      nodeId,
      message:
        'Choose a knowledge base for this node to search. If none is chosen or the chosen one was deleted, the agent replies without search results.',
    });

    it('고르지 않았거나 없는 저장소면 구별하지 않고 params 없이 낸다', async () => {
      const { deps } = makeDeps({
        books: { [BOOK]: searching },
        knowledgeBases: [KB],
      });
      const results = await evaluateSopAgentGraphWarnings(
        [
          node({ procedureBookId: BOOK }, 'none'),
          node({ procedureBookId: BOOK, knowledgeBaseId: '' }, 'empty'),
          node({ procedureBookId: BOOK, knowledgeBaseId: OTHER_KB }, 'gone'),
          node({ procedureBookId: BOOK, knowledgeBaseId: KB }, 'ok'),
        ],
        deps,
      );
      expect(results).toEqual([
        missing('none'),
        missing('empty'),
        missing('gone'),
      ]);
    });

    it('저장소는 이 계약이 있는 노드가 고른 것만 모아 한 번에 읽는다', async () => {
      const { deps, loadKnowledgeBases } = makeDeps({
        books: {
          [BOOK]: searching,
          [OTHER_BOOK]: { ...searching, usesKnowledgeBase: false },
        },
        knowledgeBases: [KB],
      });
      const results = await evaluateSopAgentGraphWarnings(
        [
          node({ procedureBookId: BOOK, knowledgeBaseId: KB }, 'n1'),
          node({ procedureBookId: BOOK, knowledgeBaseId: KB }, 'n2'),
          node({ procedureBookId: OTHER_BOOK, knowledgeBaseId: OTHER_KB }, 'x'),
          node({ procedureBookId: 'gone', knowledgeBaseId: OTHER_KB }, 'y'),
        ],
        deps,
      );
      expect(loadKnowledgeBases.mock.calls).toEqual([[[KB]]]);
      expect(results.map((r) => [r.ruleId, r.nodeId])).toEqual([
        ['sop_agent:book-not-approved', 'y'],
      ]);
    });

    it('고른 저장소가 하나도 없으면 조회하지 않고 경고만 낸다', async () => {
      const { deps, loadKnowledgeBases } = makeDeps({
        books: { [BOOK]: searching },
      });
      const results = await evaluateSopAgentGraphWarnings(
        [node({ procedureBookId: BOOK })],
        deps,
      );
      expect(loadKnowledgeBases).not.toHaveBeenCalled();
      expect(results).toEqual([missing('n1')]);
    });
  });

  describe('sop_agent:member-source-mismatch', () => {
    const ownerBook: SopApprovedBookFacts = {
      services: ['cafe24'],
      bindings: [cafe24('orders_get', { owner: { path: 'member_id' } })],
      usesKnowledgeBase: false,
    };
    const config = { procedureBookId: BOOK, connections: { cafe24: CAFE24 } };
    const connections = { [CAFE24]: { grantedScopes: null } };

    it('대상 트리거에 출처가 없으면 params 없이 낸다', async () => {
      const { deps } = makeDeps({
        books: { [BOOK]: ownerBook },
        connections,
        triggers: [{ memberSourceIntegrationId: null }],
      });
      const results = await evaluateSopAgentGraphWarnings([node(config)], deps);
      expect(results).toEqual([
        {
          ruleId: 'sop_agent:member-source-mismatch',
          severity: 'warning',
          nodeId: 'n1',
          message:
            "Set the web chat trigger's member ID source to this node's Cafe24 connection. If the source isn't this store, tools that need identity verification can't be used.",
        },
      ]);
    });

    it('대상 트리거 가운데 하나라도 다른 통합을 가리키면 노드마다 하나만 낸다', async () => {
      const { deps } = makeDeps({
        books: { [BOOK]: ownerBook },
        connections,
        triggers: [
          { memberSourceIntegrationId: CAFE24 },
          { memberSourceIntegrationId: OTHER_CAFE24 },
          { memberSourceIntegrationId: null },
        ],
      });
      const results = await evaluateSopAgentGraphWarnings([node(config)], deps);
      expect(results.map((r) => r.ruleId)).toEqual([
        'sop_agent:member-source-mismatch',
      ]);
    });

    it('대상 트리거가 모두 노드의 Cafe24 연결을 가리키면 내지 않는다', async () => {
      const { deps } = makeDeps({
        books: { [BOOK]: ownerBook },
        connections,
        triggers: [
          { memberSourceIntegrationId: CAFE24 },
          { memberSourceIntegrationId: CAFE24 },
        ],
      });
      expect(await evaluateSopAgentGraphWarnings([node(config)], deps)).toEqual(
        [],
      );
    });

    it('대상 트리거가 없으면 내지 않는다', async () => {
      const { deps } = makeDeps({
        books: { [BOOK]: ownerBook },
        connections,
        triggers: [],
      });
      expect(await evaluateSopAgentGraphWarnings([node(config)], deps)).toEqual(
        [],
      );
    });

    it('$principal.userId 를 쓰는 Cafe24 바인딩도 출처를 본다', async () => {
      const { deps } = makeDeps({
        books: {
          [BOOK]: {
            services: ['cafe24'],
            usesKnowledgeBase: false,
            bindings: [
              cafe24('orders_get', {
                params: { member_id: '$principal.userId' },
              } as Partial<ProcedureBookBinding>),
            ],
          },
        },
        connections,
        triggers: [{ memberSourceIntegrationId: OTHER_CAFE24 }],
      });
      const results = await evaluateSopAgentGraphWarnings([node(config)], deps);
      expect(results.map((r) => r.ruleId)).toEqual([
        'sop_agent:member-source-mismatch',
      ]);
    });

    it('소유자 확인도 $principal.userId 도 없으면 트리거를 조회하지 않는다', async () => {
      const { deps, loadIdentityTriggers } = makeDeps({
        books: {
          [BOOK]: {
            services: ['cafe24', 'makeshop'],
            usesKnowledgeBase: false,
            bindings: [
              cafe24('orders_get', {
                params: { limit: 10 },
              } as Partial<ProcedureBookBinding>),
              {
                service: 'makeshop',
                operation: 'orders_get',
                owner: { path: 'member_id' },
              } as ProcedureBookBinding,
            ],
          },
        },
        connections,
        triggers: [{ memberSourceIntegrationId: null }],
      });
      const results = await evaluateSopAgentGraphWarnings(
        [
          node({
            ...config,
            connections: { cafe24: CAFE24, makeshop: MAKESHOP },
          }),
        ],
        deps,
      );
      expect(results.map((r) => r.ruleId)).toEqual([
        'sop_agent:connection-missing',
      ]);
      expect(loadIdentityTriggers).not.toHaveBeenCalled();
    });

    it('Cafe24 연결이 비어 있으면 출처가 정해진 트리거도 어긋난 것으로 본다', async () => {
      const { deps } = makeDeps({
        books: { [BOOK]: ownerBook },
        triggers: [{ memberSourceIntegrationId: CAFE24 }],
      });
      const results = await evaluateSopAgentGraphWarnings(
        [node({ procedureBookId: BOOK })],
        deps,
      );
      expect(results.map((r) => r.ruleId)).toEqual([
        'sop_agent:connection-missing',
        'sop_agent:member-source-mismatch',
      ]);
    });

    it('트리거는 노드가 여럿이어도 한 번만 조회한다', async () => {
      const { deps, loadIdentityTriggers } = makeDeps({
        books: { [BOOK]: ownerBook },
        connections,
        triggers: [{ memberSourceIntegrationId: null }],
      });
      const results = await evaluateSopAgentGraphWarnings(
        [node(config, 'n1'), node(config, 'n2')],
        deps,
      );
      expect(results.map((r) => r.nodeId)).toEqual(['n1', 'n2']);
      expect(loadIdentityTriggers).toHaveBeenCalledTimes(1);
    });
  });

  it('조회가 실패하면 오류를 그대로 올린다', async () => {
    const { deps } = makeDeps();
    deps.loadApprovedBooks = () => Promise.reject(new Error('db down'));
    await expect(
      evaluateSopAgentGraphWarnings([node({ procedureBookId: BOOK })], deps),
    ).rejects.toThrow('db down');
  });
});
