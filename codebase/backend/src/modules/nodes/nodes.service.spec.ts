import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { In } from 'typeorm';
import { NodesService } from './nodes.service';
import { Node, NodeCategory } from './entities/node.entity';
import { Workflow } from '../workflows/entities/workflow.entity';
import { Integration } from '../integrations/entities/integration.entity';
import { UpdateNodeDto } from './dto/update-node.dto';

const WS = 'ws-1';
const USER = 'user-1';

function makeWorkflow(id: string, workspaceId: string) {
  return { id, workspaceId };
}

function makeNode(
  id: string,
  label: string,
  workflowId = 'wf-1',
  workspaceId = WS,
): Node {
  const node = new Node();
  node.id = id;
  node.label = label;
  node.workflowId = workflowId;
  // update()/remove() load the node with its `workflow` relation and check
  // workflow.workspaceId in a single query (IDOR guard).
  node.workflow = makeWorkflow(
    workflowId,
    workspaceId,
  ) as unknown as Node['workflow'];
  node.type = 'http_request';
  node.category = NodeCategory.INTEGRATION;
  node.positionX = 0;
  node.positionY = 0;
  node.config = {};
  node.isDisabled = false;
  return node;
}

describe('NodesService', () => {
  let service: NodesService;
  let mockRepo: any;
  let mockWorkflowRepo: any;
  let txManager: {
    findOne: jest.Mock;
    find: jest.Mock;
    getRepository: jest.Mock;
    query: jest.Mock;
  };

  beforeEach(() => {
    mockRepo = {
      find: jest.fn(),
      findOne: jest.fn(),
      create: jest.fn((data: any) => ({ ...data }) as Node),
      save: jest.fn((node: any) => Promise.resolve(node)),
      remove: jest.fn(),
    };
    mockWorkflowRepo = {
      // Default: workflow belongs to the caller's workspace.
      findOne: jest.fn().mockResolvedValue(makeWorkflow('wf-1', WS)),
    };
    // 생성 · 수정은 워크플로우 행을 잠근 트랜잭션에서 저장한다. 잠금(`findOne(Workflow, …)`)은 워크플로우 저장소 mock 으로,
    // 노드 조회 · 저장은 노드 저장소 mock 으로 보낸다. `query` 는 통합 참조 판정의 통합 조회이고 `find` 는 SOP 에이전트
    // 연결 검사의 통합 조회다.
    txManager = {
      findOne: jest.fn((entity: unknown, options: unknown) =>
        entity === Workflow
          ? mockWorkflowRepo.findOne(options)
          : mockRepo.findOne(options),
      ),
      find: jest.fn().mockResolvedValue([]),
      getRepository: jest.fn(() => mockRepo),
      query: jest.fn().mockResolvedValue([]),
    };
    mockRepo.manager = {
      transaction: jest.fn((cb: (m: unknown) => unknown) => cb(txManager)),
    };
    service = new NodesService(mockRepo, mockWorkflowRepo);
  });

  describe('cross-workspace authorization (IDOR guard)', () => {
    it('findByWorkflow throws NotFoundException for a workflow in another workspace', async () => {
      mockWorkflowRepo.findOne.mockResolvedValue(null);
      await expect(service.findByWorkflow('wf-other', WS)).rejects.toThrow(
        NotFoundException,
      );
      expect(mockRepo.find).not.toHaveBeenCalled();
    });

    it('create throws NotFoundException for a workflow in another workspace', async () => {
      mockWorkflowRepo.findOne.mockResolvedValue(null);
      await expect(
        service.create('wf-other', WS, USER, {
          type: 'http_request',
          category: NodeCategory.INTEGRATION,
          label: 'HTTP Request',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('update throws NotFoundException when the node belongs to another workspace', async () => {
      // Single-query path: the node is loaded with its workflow relation; the
      // workflow lives in a foreign workspace.
      mockRepo.findOne.mockResolvedValue(
        makeNode('n1', 'HTTP Request', 'wf-other', 'ws-other'),
      );
      await expect(
        service.update('n1', WS, USER, { label: 'API Call' }),
      ).rejects.toThrow(NotFoundException);
      expect(mockRepo.save).not.toHaveBeenCalled();
    });

    it('update throws NotFoundException when the node does not exist', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      await expect(
        service.update('missing', WS, USER, { label: 'API Call' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('remove throws NotFoundException when the node belongs to another workspace', async () => {
      // Single-query path: node loaded with workflow relation in a foreign workspace.
      mockRepo.findOne.mockResolvedValue(
        makeNode('n1', 'HTTP Request', 'wf-other', 'ws-other'),
      );
      await expect(service.remove('n1', WS)).rejects.toThrow(NotFoundException);
      expect(mockRepo.remove).not.toHaveBeenCalled();
    });

    it('remove throws NotFoundException when the node does not exist', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      await expect(service.remove('missing', WS)).rejects.toThrow(
        NotFoundException,
      );
      expect(mockRepo.remove).not.toHaveBeenCalled();
    });

    it('removes a node in the caller workspace', async () => {
      mockRepo.findOne.mockResolvedValue(makeNode('n1', 'HTTP Request'));
      await service.remove('n1', WS);
      expect(mockRepo.remove).toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('should create a node when label is unique', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      mockRepo.create.mockReturnValue(makeNode('n1', 'HTTP Request', 'wf-1'));
      mockRepo.save.mockResolvedValue(makeNode('n1', 'HTTP Request', 'wf-1'));

      const result = await service.create('wf-1', WS, USER, {
        type: 'http_request',
        category: NodeCategory.INTEGRATION,
        label: 'HTTP Request',
      });

      expect(result.label).toBe('HTTP Request');
    });

    it('should throw ConflictException when label is duplicated', async () => {
      mockRepo.findOne.mockResolvedValue(
        makeNode('existing', 'HTTP Request', 'wf-1'),
      );

      await expect(
        service.create('wf-1', WS, USER, {
          type: 'http_request',
          category: NodeCategory.INTEGRATION,
          label: 'HTTP Request',
        }),
      ).rejects.toThrow(ConflictException);
    });

    // spec 1-data-model §1.1 — containerId · toolOwnerId 는 같은 워크플로의 노드만.
    it('containerId 는 같은 워크플로의 노드인지 한 번에 조회한다 — 없으면 400 이고 저장하지 않는다', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      mockRepo.find.mockResolvedValueOnce([]);
      const err = await service
        .create('wf-1', WS, USER, {
          type: 'http_request',
          category: NodeCategory.INTEGRATION,
          label: 'HTTP Request',
          containerId: 'box-other',
        })
        .catch((err_: unknown) => err_);
      expect(mockRepo.find).toHaveBeenCalledWith({
        where: { id: In(['box-other']), workflowId: 'wf-1' },
        select: { id: true },
      });
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ field: 'containerId', code: 'INVALID_FIELD' }],
      });
      expect(mockRepo.save).not.toHaveBeenCalled();
    });

    it('containerId · toolOwnerId 가 둘 다 없으면 둘 다 싣는다', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      mockRepo.find.mockResolvedValueOnce([]);
      const err = await service
        .create('wf-1', WS, USER, {
          type: 'http_request',
          category: NodeCategory.INTEGRATION,
          label: 'HTTP Request',
          containerId: 'box-other',
          toolOwnerId: 'agent-other',
        })
        .catch((err_: unknown) => err_);
      expect(
        ((err as BadRequestException).getResponse() as { details: unknown })
          .details,
      ).toStrictEqual([
        {
          field: 'containerId',
          message: 'Container node not found in this workflow',
          code: 'INVALID_FIELD',
        },
        {
          field: 'toolOwnerId',
          message: 'Tool owner node not found in this workflow',
          code: 'INVALID_FIELD',
        },
      ]);
    });
  });

  describe('update', () => {
    it('should allow update when label unchanged', async () => {
      const existing = makeNode('n1', 'HTTP Request', 'wf-1');
      mockRepo.findOne.mockResolvedValue(existing);
      mockRepo.save.mockResolvedValue({ ...existing, config: { url: 'test' } });

      const result = await service.update('n1', WS, USER, {
        label: 'HTTP Request',
        config: { url: 'test' },
      });

      expect(result.config).toEqual({ url: 'test' });
    });

    it('should allow rename to a unique label', async () => {
      const existing = makeNode('n1', 'HTTP Request', 'wf-1');
      // First findOne loads the node with its workflow relation
      mockRepo.findOne
        .mockResolvedValueOnce(existing)
        // 잠근 뒤 다시 읽는다
        .mockResolvedValueOnce(existing)
        // Third findOne for assertLabelUnique
        .mockResolvedValueOnce(null);
      mockRepo.save.mockResolvedValue({ ...existing, label: 'API Call' });

      const result = await service.update('n1', WS, USER, {
        label: 'API Call',
      });
      expect(result.label).toBe('API Call');
    });

    it('should throw ConflictException when renaming to a duplicate label', async () => {
      const existing = makeNode('n1', 'HTTP Request', 'wf-1');
      const conflicting = makeNode('n2', 'API Call', 'wf-1');
      mockRepo.findOne
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce(conflicting);

      await expect(
        service.update('n1', WS, USER, { label: 'API Call' }),
      ).rejects.toThrow(ConflictException);
    });

    // 실제 요청처럼 DTO **인스턴스**를 넘긴다 — 보내지 않은 필드가 `undefined` own property 로 있는 형태다
    // (`useDefineForClassFields`). 걸러내지 않으면 PATCH 응답에서 그 값이 사라지거나 null 로 실렸다.
    it('보내지 않은 필드(undefined)로 로드한 값을 덮지 않는다', async () => {
      const existing = makeNode('n1', 'HTTP Request', 'wf-1');
      Object.assign(existing, {
        description: 'memo',
        containerId: 'box-1',
        positionX: 120,
        isDisabled: true,
        config: { url: 'keep' },
      });
      mockRepo.findOne
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce(null);

      const result = await service.update(
        'n1',
        WS,
        USER,
        Object.assign(new UpdateNodeDto(), { label: 'API Call' }),
      );
      expect(result).toMatchObject({
        label: 'API Call',
        description: 'memo',
        containerId: 'box-1',
        positionX: 120,
        isDisabled: true,
        config: { url: 'keep' },
      });
    });

    it('toolOwnerId 는 대상 노드의 워크플로로 조회한다 — 없으면 400', async () => {
      mockRepo.findOne.mockResolvedValue(
        makeNode('n1', 'HTTP Request', 'wf-1'),
      );
      mockRepo.find.mockResolvedValueOnce([]);
      const err = await service
        .update('n1', WS, USER, { toolOwnerId: 'agent-other' })
        .catch((err_: unknown) => err_);
      expect(mockRepo.find).toHaveBeenCalledWith({
        where: { id: In(['agent-other']), workflowId: 'wf-1' },
        select: { id: true },
      });
      expect((err as BadRequestException).getResponse()).toMatchObject({
        details: [{ field: 'toolOwnerId', code: 'INVALID_FIELD' }],
      });
      expect(mockRepo.save).not.toHaveBeenCalled();
    });

    it('null(배치 해제)은 조회하지 않고 통과한다', async () => {
      const existing = makeNode('n1', 'HTTP Request', 'wf-1');
      mockRepo.findOne
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce(null);
      await service.update('n1', WS, USER, { containerId: null });
      expect(mockRepo.find).not.toHaveBeenCalled();
    });

    // IDOR 검사용으로 함께 읽은 `workflow` 관계가 응답에 부모 워크플로 행째로 실렸다(`NodeDto` 미선언).
    it('응답에 IDOR 검사용 workflow 관계를 싣지 않는다', async () => {
      const existing = makeNode('n1', 'HTTP Request', 'wf-1');
      mockRepo.findOne.mockResolvedValue(existing);

      const result = await service.update('n1', WS, USER, {
        label: 'HTTP Request',
      });
      expect(result).toHaveProperty('workflowId', 'wf-1');
      expect(result).not.toHaveProperty('workflow');
    });

    // §5.5 tri-state 의 나머지 한 칸 — 명시적 `null` 은 «값을 지운다» 는 요청이라 걸러내면 안 된다.
    it('명시적 null 은 로드한 값을 지운다', async () => {
      const existing = makeNode('n1', 'HTTP Request', 'wf-1');
      Object.assign(existing, { description: 'memo', containerId: 'box-1' });
      mockRepo.findOne.mockResolvedValue(existing);

      const result = await service.update(
        'n1',
        WS,
        USER,
        Object.assign(new UpdateNodeDto(), {
          description: null,
          containerId: null,
        }),
      );
      expect(result).toMatchObject({ description: null, containerId: null });
    });
  });

  describe('노드 config 의 통합 참조 (REQ-INTMGMT-054)', () => {
    const PERSONAL = '7e000000-0000-4000-8000-000000000001';
    const OTHER_PERSONAL = '7e000000-0000-4000-8000-000000000002';
    const OWNER = 'owner-1';

    beforeEach(() => {
      mockWorkflowRepo.findOne.mockResolvedValue({
        ...makeWorkflow('wf-1', WS),
        createdBy: OWNER,
      });
      txManager.query.mockImplementation(async (sql: string) =>
        sql.includes('FROM integration')
          ? [
              { id: PERSONAL, scope: 'personal', created_by: OWNER },
              { id: OTHER_PERSONAL, scope: 'personal', created_by: OWNER },
            ]
          : [],
      );
    });

    function mailNode(config: Record<string, unknown>): Node {
      const node = makeNode('n1', 'Mail', 'wf-1');
      node.type = 'send_email';
      node.config = config;
      return node;
    }

    it('create 는 트랜잭션에서 워크플로우 행을 잠그고 남의 개인 통합 참조를 400 으로 거절한다', async () => {
      mockRepo.findOne.mockResolvedValue(null);

      const err = await service
        .create('wf-1', WS, USER, {
          type: 'send_email',
          category: NodeCategory.INTEGRATION,
          label: 'Mail',
          config: { integrationId: PERSONAL },
        })
        .catch((err_: unknown) => err_);

      expect(txManager.findOne).toHaveBeenCalledWith(Workflow, {
        where: { id: 'wf-1', workspaceId: WS },
        lock: { mode: 'for_no_key_update' },
      });
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [
          {
            field: 'config.integrationId',
            code: 'INVALID_FIELD',
            message: 'Integration not found',
          },
        ],
      });
      expect(mockRepo.save).not.toHaveBeenCalled();
    });

    it('create 는 작성자 · 저장자가 소유자인 개인 통합 참조를 저장한다', async () => {
      mockRepo.findOne.mockResolvedValue(null);

      await service.create('wf-1', WS, OWNER, {
        type: 'send_email',
        category: NodeCategory.INTEGRATION,
        label: 'Mail',
        config: { integrationId: PERSONAL },
      });

      expect(mockRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ config: { integrationId: PERSONAL } }),
      );
    });

    it('update 는 config 를 보내지 않으면 통합 참조를 판정하지 않는다', async () => {
      mockRepo.findOne.mockResolvedValue(mailNode({ integrationId: PERSONAL }));

      await service.update('n1', WS, USER, { positionX: 10 });

      expect(txManager.query).not.toHaveBeenCalled();
      expect(mockRepo.save).toHaveBeenCalled();
    });

    it('update 는 저장된 값과 같은 참조를 다시 판정하지 않는다', async () => {
      mockRepo.findOne.mockResolvedValue(mailNode({ integrationId: PERSONAL }));

      await service.update('n1', WS, USER, {
        config: { integrationId: PERSONAL, subject: '바뀐 제목' },
      });

      expect(txManager.query).not.toHaveBeenCalled();
    });

    it('update 는 잠근 뒤 다시 읽은 노드를 기준선으로 바뀐 참조를 가린다', async () => {
      // 잠그기 전에 읽은 노드는 PERSONAL 이었지만 그 사이 다른 저장이 OTHER_PERSONAL 로 바꿨다.
      mockRepo.findOne
        .mockResolvedValueOnce(mailNode({ integrationId: PERSONAL }))
        .mockResolvedValueOnce(mailNode({ integrationId: OTHER_PERSONAL }));

      const err = await service
        .update('n1', WS, USER, { config: { integrationId: PERSONAL } })
        .catch((err_: unknown) => err_);

      expect(err).toBeInstanceOf(BadRequestException);
      expect(mockRepo.findOne).toHaveBeenNthCalledWith(2, {
        where: { id: 'n1', workflowId: 'wf-1' },
      });
      const lockOrder = txManager.findOne.mock.invocationCallOrder.find(
        (_order, i) => txManager.findOne.mock.calls[i][0] === Workflow,
      )!;
      expect(mockRepo.findOne.mock.invocationCallOrder[1]).toBeGreaterThan(
        lockOrder,
      );
      expect(mockRepo.save).not.toHaveBeenCalled();
    });

    it('update 는 잠근 뒤 노드가 지워졌으면 404 다', async () => {
      mockRepo.findOne
        .mockResolvedValueOnce(mailNode({}))
        .mockResolvedValueOnce(null);

      await expect(
        service.update('n1', WS, USER, { label: 'x' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('SOP 에이전트 노드의 저장 검증 (CLE-NODE-SOP-CONFIG 「저장 검증」)', () => {
    const HTTP = '7e000000-0000-4000-8000-0000000000a1';

    function sopNode(config: Record<string, unknown>): Node {
      const node = makeNode('n1', 'SOP', 'wf-1');
      node.type = 'sop_agent';
      node.config = config;
      return node;
    }

    beforeEach(() => {
      txManager.query.mockImplementation(async (sql: string) =>
        sql.includes('FROM integration')
          ? [{ id: HTTP, scope: 'organization', created_by: 'someone' }]
          : [],
      );
      txManager.find.mockImplementation(async (entity: unknown) =>
        entity === Integration
          ? [{ id: HTTP, serviceType: 'http', credentials: {} }]
          : [],
      );
    });

    it('create 는 남의 개인 통합을 다른 서비스 유형의 연결에 넣어도 없는 통합으로 거절한다', async () => {
      // HTTP 통합을 cafe24 자리에 넣었다. 서비스 유형 검사가 먼저 돌면 남의 개인 통합의 유형이 응답에 드러난다.
      mockRepo.findOne.mockResolvedValue(null);
      txManager.query.mockResolvedValue([
        { id: HTTP, scope: 'personal', created_by: 'someone' },
      ]);

      const err = await service
        .create('wf-1', WS, USER, {
          type: 'sop_agent',
          category: NodeCategory.AI,
          label: 'SOP',
          config: { connections: { cafe24: HTTP } },
        })
        .catch((err_: unknown) => err_);

      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toEqual({
        code: 'VALIDATION_ERROR',
        message: 'Integration not found',
        details: [
          {
            field: 'config.connections.cafe24',
            code: 'INVALID_FIELD',
            message: 'Integration not found',
          },
        ],
      });
      expect(txManager.find).not.toHaveBeenCalled();
    });

    it('update 는 남의 개인 통합을 다른 서비스 유형의 연결에 넣어도 없는 통합으로 거절한다', async () => {
      mockRepo.findOne.mockResolvedValue(sopNode({}));
      txManager.query.mockResolvedValue([
        { id: HTTP, scope: 'personal', created_by: 'someone' },
      ]);

      await expect(
        service.update('n1', WS, USER, {
          config: { connections: { cafe24: HTTP } },
        }),
      ).rejects.toMatchObject({
        response: {
          code: 'VALIDATION_ERROR',
          message: 'Integration not found',
          details: [
            {
              field: 'config.connections.cafe24',
              code: 'INVALID_FIELD',
              message: 'Integration not found',
            },
          ],
        },
      });
      expect(txManager.find).not.toHaveBeenCalled();
    });

    it('create 는 설정 모양이 틀리면 400 VALIDATION_ERROR 로 거절한다', async () => {
      mockRepo.findOne.mockResolvedValue(null);

      const err = await service
        .create('wf-1', WS, USER, {
          type: 'sop_agent',
          category: NodeCategory.AI,
          label: 'SOP',
          config: { llmConfigId: '{{ $vars.llm }}' },
        })
        .catch((err_: unknown) => err_);

      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ field: 'config.llmConfigId', code: 'INVALID_FIELD' }],
      });
      expect(mockRepo.save).not.toHaveBeenCalled();
    });

    it('create 는 기준 URL 이 없는 HTTP 통합을 연결로 넣으면 거절한다', async () => {
      mockRepo.findOne.mockResolvedValue(null);

      const err = await service
        .create('wf-1', WS, USER, {
          type: 'sop_agent',
          category: NodeCategory.AI,
          label: 'SOP',
          config: { connections: { http: HTTP } },
        })
        .catch((err_: unknown) => err_);

      expect((err as BadRequestException).getResponse()).toMatchObject({
        details: [
          {
            field: 'config.connections.http',
            code: 'INVALID_FIELD',
            message: 'Select an HTTP integration that has a base URL.',
          },
        ],
      });
      expect(txManager.find).toHaveBeenCalledWith(
        Integration,
        expect.objectContaining({
          where: { id: In([HTTP]), workspaceId: WS },
        }),
      );
    });

    it('update 는 저장된 값과 같은 연결을 다시 보지 않는다', async () => {
      mockRepo.findOne.mockResolvedValue(
        sopNode({ connections: { http: HTTP } }),
      );

      await service.update('n1', WS, USER, {
        config: { connections: { http: HTTP }, maxTurns: 5 },
      });

      expect(txManager.find).not.toHaveBeenCalled();
      expect(mockRepo.save).toHaveBeenCalled();
    });

    it('update 는 config 를 보내지 않으면 저장 검증을 하지 않는다', async () => {
      mockRepo.findOne.mockResolvedValue(sopNode({ maxTurns: 999 }));

      await service.update('n1', WS, USER, { positionX: 10 });

      expect(mockRepo.save).toHaveBeenCalled();
    });
  });

  describe('워크플로우 호출 노드의 identity 입력 매핑 (REQ-SUBWF-033)', () => {
    const IDENTITY_CONFIG = {
      workflowId: 'wf-child',
      inputMapping: [
        { paramName: 'orderId', expression: '{{ $input.orderId }}' },
        { paramName: 'identity', expression: '{{ $identity }}' },
      ],
    };

    function workflowNode(config: Record<string, unknown>): Node {
      const node = makeNode('n1', '하위 호출', 'wf-1');
      node.type = 'workflow';
      node.category = NodeCategory.FLOW;
      node.config = config;
      return node;
    }

    it('create 는 identity 입력 매핑을 400 VALIDATION_ERROR 로 거부한다', async () => {
      mockRepo.findOne.mockResolvedValue(null);

      const err = await service
        .create('wf-1', WS, USER, {
          type: 'workflow',
          category: NodeCategory.FLOW,
          label: '하위 호출',
          config: IDENTITY_CONFIG,
        })
        .catch((err_: unknown) => err_);

      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [
          {
            field: 'config.inputMapping[1].paramName',
            code: 'INVALID_FIELD',
          },
        ],
      });
      expect(mockRepo.save).not.toHaveBeenCalled();
    });

    it('create 는 다른 이름의 매핑이면 저장한다', async () => {
      mockRepo.findOne.mockResolvedValue(null);

      await service.create('wf-1', WS, USER, {
        type: 'workflow',
        category: NodeCategory.FLOW,
        label: '하위 호출',
        config: {
          workflowId: 'wf-child',
          inputMapping: [{ paramName: 'Identity', expression: 'x' }],
        },
      });

      expect(mockRepo.save).toHaveBeenCalled();
    });

    it('update 는 config 에 identity 입력 매핑을 새로 넣으면 거부한다', async () => {
      mockRepo.findOne.mockResolvedValue(
        workflowNode({ workflowId: 'wf-child' }),
      );

      const err = await service
        .update('n1', WS, USER, { config: IDENTITY_CONFIG })
        .catch((err_: unknown) => err_);

      expect((err as BadRequestException).getResponse()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [
          {
            field: 'config.inputMapping[1].paramName',
            code: 'INVALID_FIELD',
          },
        ],
      });
      expect(mockRepo.save).not.toHaveBeenCalled();
    });

    it('update 는 이미 저장된 identity 매핑을 그대로 다시 보내도 거부한다', async () => {
      mockRepo.findOne.mockResolvedValue(workflowNode(IDENTITY_CONFIG));

      const err = await service
        .update('n1', WS, USER, {
          config: { ...IDENTITY_CONFIG, timeout: 30 },
        })
        .catch((err_: unknown) => err_);

      expect(err).toBeInstanceOf(BadRequestException);
      expect(mockRepo.save).not.toHaveBeenCalled();
    });

    it('update 는 config 를 보내지 않으면 저장된 identity 매핑이 있어도 저장한다', async () => {
      mockRepo.findOne.mockResolvedValue(workflowNode(IDENTITY_CONFIG));

      await service.update('n1', WS, USER, { positionX: 10 });

      expect(mockRepo.save).toHaveBeenCalled();
    });

    it('update 는 저장된 노드 유형이 워크플로우 호출이 아니면 같은 모양의 config 를 거부하지 않는다', async () => {
      mockRepo.findOne.mockResolvedValue(makeNode('n1', 'HTTP', 'wf-1'));

      await service.update('n1', WS, USER, { config: IDENTITY_CONFIG });

      expect(mockRepo.save).toHaveBeenCalled();
    });
  });
});
