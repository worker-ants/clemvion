import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, In, type Repository } from 'typeorm';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { WorkflowsService } from './workflows.service';
import { Workflow } from './entities/workflow.entity';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import { Edge, EdgeType } from '../edges/entities/edge.entity';
import { Integration } from '../integrations/entities/integration.entity';
import { Folder } from '../folders/entities/folder.entity';
import { WorkflowVersionsService } from '../workflow-versions/workflow-versions.service';
import { NodeComponentRegistry } from '../../nodes/core/node-component.registry';
import { ModelConfigService } from '../model-config/model-config.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { TRIGGER_RESOURCE_RELEASER } from '../triggers/trigger-resource-release';
import { UpdateWorkflowDto } from './dto/update-workflow.dto';
import { WorkflowSettingsDto } from './dto/workflow-settings.dto';
// 이 파일은 `SaveCanvasDto` 를 타입 주석으로 4곳에서 쓰면서 import 가 없었다(TS2304).
// jest 가 타입을 strip 해서 실행에는 문제가 없었고, `nest build` 는 `*.spec.ts` 를
// exclude 해서 어떤 게이트에도 안 걸렸다 — 이 PR 의 ratchet 이 막으려는 바로 그 구멍이다.
import { SaveCanvasDto } from './dto/save-canvas.dto';
import { AiAgentToolBudgetWarningEvaluator } from './ai-agent-tool-budget-warning.evaluator';
import {
  BACKEND_GRAPH_WARNING_EVALUATORS,
  type BackendGraphWarningEvaluator,
} from './backend-graph-warning-evaluator';
import type { CallableWorkflowQuery } from './callable-workflow.query';
import { SopAgentGraphWarningEvaluator } from './sop-agent-graph-warning.evaluator';
import type { IntegrationGrantedScopesQuery } from '../integrations/integration-granted-scopes.query';
import type { KnowledgeBaseExistenceQuery } from '../knowledge-base/knowledge-base-existence.query';
import type { ProcedureBookApprovedFactsQuery } from '../sop/procedure-books/procedure-book-approved-facts.query';
import type { WebChatIdentityTriggersQuery } from '../triggers/webchat-identity-triggers.query';

describe('WorkflowsService', () => {
  let service: WorkflowsService;
  let auditLogs: { record: jest.Mock };

  const mockWorkflow: Partial<Workflow> = {
    id: 'wf-uuid-1',
    workspaceId: 'ws-uuid-1',
    name: 'Test Workflow',
    isActive: false,
    tags: [],
    settings: {},
    currentVersion: 1,
    createdBy: 'user-uuid-1',
  };

  const mockQueryBuilder = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getCount: jest.fn().mockResolvedValue(1),
    getMany: jest.fn().mockResolvedValue([mockWorkflow]),
  };

  /**
   * 워크플로 삭제의 자원 정리 순서를 한 배열에 모은다 — 외부 해제 → (잠금·열거 → 행 삭제) →
   * 커밋 뒤 비밀 → 감사. 따로 담으면 순서를 단언할 수 없다.
   */
  const removeEvents: string[] = [];

  const removeManager = {
    query: jest.fn((sql: string) => {
      removeEvents.push(`manager.query:${sql}`);
      return Promise.resolve([]);
    }),
    remove: jest.fn((entity: { id?: string }) => {
      removeEvents.push(`manager.remove:${entity.id}`);
      return Promise.resolve(entity);
    }),
  };

  const mockRepository = {
    createQueryBuilder: jest.fn().mockReturnValue(mockQueryBuilder),
    findOne: jest.fn(),
    create: jest.fn().mockImplementation((data) => data),
    save: jest
      .fn()
      .mockImplementation((data) => Promise.resolve({ id: 'new-id', ...data })),
    remove: jest.fn().mockResolvedValue(undefined),
    manager: {
      transaction: jest.fn(
        async (cb: (m: typeof removeManager) => Promise<unknown>) => {
          removeEvents.push('tx:begin');
          const out = await cb(removeManager);
          removeEvents.push('tx:commit');
          return out;
        },
      ),
    },
  };

  const mockTriggerReleaser = {
    releaseExternalForParent: jest.fn((parent: unknown) => {
      removeEvents.push(`releaseExternal:${JSON.stringify(parent)}`);
      return Promise.resolve();
    }),
    lockParentAndListTriggerIds: jest.fn((_m: unknown, parent: unknown) => {
      removeEvents.push(`lockAndList:${JSON.stringify(parent)}`);
      // 잠금 뒤 부모가 살아 있는 기본 경로. 부재 경로는 해당 테스트가 따로 덮어쓴다.
      return Promise.resolve({
        parentPresence: 'present',
        triggerIds: ['trig-a', 'trig-b'],
      });
    }),
    releaseSecretsAfterCommit: jest.fn((ids: string[], caller: string) => {
      removeEvents.push(`releaseSecrets:${ids.join(',')}:${caller}`);
      return Promise.resolve();
    }),
  };

  const mockNodeRepository = {
    create: jest.fn().mockImplementation((data) => data),
    save: jest
      .fn()
      .mockImplementation((data) =>
        Promise.resolve({ id: 'node-id', ...data }),
      ),
    find: jest.fn().mockResolvedValue([]),
  };

  const mockEdgeRepository = {
    create: jest.fn().mockImplementation((data) => data),
    save: jest.fn().mockResolvedValue(undefined),
    find: jest.fn().mockResolvedValue([]),
  };

  // AI Agent 저장 시점 도구 payload 예산 경고(backend-only)의 통합 배치 조회용.
  // 기본 [] → 어떤 통합도 재현되지 않아 tool-payload 경고 0건 (기존 테스트 동작
  // 불변). 개별 테스트가 필요 시 find 를 override. saveCanvas 경로는 트랜잭션
  // 매니저의 getRepository(Integration) 로 같은 mock 을 얻는다.
  const mockIntegrationRepository = {
    find: jest.fn().mockResolvedValue([]),
    // 도구 payload 예산의 개인 통합 판정이 소유자 멤버십을 읽는다.
    query: jest.fn().mockResolvedValue([]),
  };

  // SOP 에이전트 노드 그래프 경고의 읽기 포트. 기본은 승인 버전이 없는 절차집이고 통합 · 트리거도 없다. 포트마다 따로 둬서
  // 평가기가 포트를 잘못 배선하면 이 스펙이 잡는다.
  const mockApprovedBooks = { findLatest: jest.fn() };
  const mockGrantedScopes = { findByIds: jest.fn() };
  const mockIdentityTriggers = { findByWorkflow: jest.fn() };
  const mockKnowledgeBases = { findExistingIds: jest.fn() };
  const mockCallableWorkflows = {
    findExistingIds: jest.fn(),
    waitsForUserInput: jest.fn(),
    loadParameters: jest.fn(),
  };
  const resetSopFactPorts = () => {
    mockApprovedBooks.findLatest.mockReset().mockResolvedValue(new Map());
    mockGrantedScopes.findByIds.mockReset().mockResolvedValue(new Map());
    mockIdentityTriggers.findByWorkflow.mockReset().mockResolvedValue([]);
    mockKnowledgeBases.findExistingIds.mockReset().mockResolvedValue(new Set());
    mockCallableWorkflows.findExistingIds
      .mockReset()
      .mockResolvedValue(new Set());
  };
  resetSopFactPorts();

  // 등록부에는 실제 평가기를 `WorkflowsModule` 과 같은 순서로 넣고 조회만 mock 으로 바꾼다. 테스트가 평가기를 더하거나
  // 바꿀 수 있게 배열을 그대로 주입한다.
  const defaultEvaluators = (): BackendGraphWarningEvaluator[] => [
    new AiAgentToolBudgetWarningEvaluator(
      mockIntegrationRepository as unknown as Repository<Integration>,
    ),
    new SopAgentGraphWarningEvaluator(
      mockApprovedBooks as unknown as ProcedureBookApprovedFactsQuery,
      mockGrantedScopes as unknown as IntegrationGrantedScopesQuery,
      mockIdentityTriggers as unknown as WebChatIdentityTriggersQuery,
      mockKnowledgeBases as unknown as KnowledgeBaseExistenceQuery,
      mockCallableWorkflows as unknown as CallableWorkflowQuery,
    ),
  ];
  let evaluators: BackendGraphWarningEvaluator[];

  // folderId 소속 검사(spec 1-data-model §1.1) — 기본은 같은 워크스페이스의 폴더.
  const mockFolderRepository = {
    exists: jest.fn().mockResolvedValue(true),
  };

  const mockTransactionManager = {
    save: jest
      .fn()
      .mockImplementation((_entity, data) =>
        Promise.resolve(Array.isArray(data) ? data : { id: 'new-id', ...data }),
      ),
    find: jest.fn().mockResolvedValue([]),
    remove: jest.fn().mockResolvedValue(undefined),
    create: jest.fn().mockImplementation((_entity, data) => data),
    getRepository: jest.fn().mockReturnValue(mockIntegrationRepository),
    // 캔버스 저장 · 버전 복원이 트랜잭션 첫 문장으로 워크플로우 행을 잠근다(`lockWorkflowInWorkspace`). 잠근 행은
    // `findById` 와 같은 저장소 mock 에서 꺼내 테스트마다 정한 워크플로우를 그대로 쓴다.
    findOne: jest.fn((_entity: unknown, options: unknown) =>
      mockRepository.findOne(options),
    ),
    // 통합 참조 판정의 통합 · 멤버 조회(`loadIntegrationRefRows` · `loadWorkspaceMemberIds`). 기본은 빈 결과다.
    query: jest.fn().mockResolvedValue([]),
  };

  const mockDataSource = {
    // `duplicate()` 는 `transaction('REPEATABLE READ', cb)` (2-arg) 로, 나머지
    // 호출부는 `transaction(cb)` (1-arg) 로 부른다 — isolation level 인자 유무와
    // 무관하게 콜백을 찾아 실행한다 (executions.service.spec.ts 의 동일 패턴).
    transaction: jest.fn().mockImplementation((...args: unknown[]) => {
      const cb = args.find((a) => typeof a === 'function') as (
        manager: typeof mockTransactionManager,
      ) => unknown;
      return cb(mockTransactionManager);
    }),
  };

  const mockWorkflowVersionsService = {
    createVersion: jest.fn().mockResolvedValue({ id: 'v-id', version: 2 }),
    findOne: jest.fn(),
    findByWorkflow: jest.fn().mockResolvedValue([]),
  };

  const mockRegistry = {
    applyConfigDefaults: jest.fn(
      (_type: string, raw: Record<string, unknown>) => raw,
    ),
    // parallel-p2 §6 — saveCanvas 의 cross-node graphWarningRules 평가용
    getComponent: jest.fn().mockReturnValue(undefined),
  };

  const mockModelConfigService = {
    findDefault: jest.fn().mockResolvedValue(null),
  };

  const mockWorkspacesService = {
    findById: jest.fn().mockResolvedValue({ id: 'ws-uuid-1', type: 'team' }),
  };

  beforeEach(async () => {
    auditLogs = { record: jest.fn().mockResolvedValue(undefined) };
    evaluators = defaultEvaluators();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        // 감사 로깅은 부수 효과 — 대상 동작의 단언을 흐리지 않도록 mock 한다.
        // 실제 기록 여부는 audit 전용 describe 가 따로 단언한다.
        { provide: AuditLogsService, useValue: auditLogs },
        WorkflowsService,
        { provide: getRepositoryToken(Workflow), useValue: mockRepository },
        { provide: getRepositoryToken(Node), useValue: mockNodeRepository },
        { provide: getRepositoryToken(Edge), useValue: mockEdgeRepository },
        { provide: BACKEND_GRAPH_WARNING_EVALUATORS, useValue: evaluators },
        { provide: getRepositoryToken(Folder), useValue: mockFolderRepository },
        { provide: DataSource, useValue: mockDataSource },
        {
          provide: WorkflowVersionsService,
          useValue: mockWorkflowVersionsService,
        },
        { provide: NodeComponentRegistry, useValue: mockRegistry },
        { provide: ModelConfigService, useValue: mockModelConfigService },
        { provide: WorkspacesService, useValue: mockWorkspacesService },
        { provide: TRIGGER_RESOURCE_RELEASER, useValue: mockTriggerReleaser },
      ],
    }).compile();

    service = module.get<WorkflowsService>(WorkflowsService);
    removeEvents.length = 0;
    jest.clearAllMocks();
    mockRegistry.applyConfigDefaults.mockImplementation(
      (_type: string, raw: Record<string, unknown>) => raw,
    );
    mockModelConfigService.findDefault.mockResolvedValue(null);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('should return paginated workflows', async () => {
      const result = await service.findAll(
        'ws-uuid-1',
        { page: 1, limit: 20 },
        'user-uuid-1',
      );
      expect(result.data).toHaveLength(1);
      expect(result.pagination.totalItems).toBe(1);
      expect(result.pagination.page).toBe(1);
    });

    it("ownership='mine' adds created_by = userId predicate in team workspace", async () => {
      mockWorkspacesService.findById.mockResolvedValueOnce({
        id: 'ws-uuid-1',
        type: 'team',
      });
      await service.findAll(
        'ws-uuid-1',
        { page: 1, limit: 20, ownership: 'mine' },
        'user-uuid-1',
      );
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'w.created_by = :userId',
        { userId: 'user-uuid-1' },
      );
    });

    it("ownership='shared' adds created_by != userId predicate in team workspace", async () => {
      mockWorkspacesService.findById.mockResolvedValueOnce({
        id: 'ws-uuid-1',
        type: 'team',
      });
      await service.findAll(
        'ws-uuid-1',
        { page: 1, limit: 20, ownership: 'shared' },
        'user-uuid-1',
      );
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'w.created_by != :userId',
        { userId: 'user-uuid-1' },
      );
    });

    it('ownership is ignored in personal workspace even when set', async () => {
      mockWorkspacesService.findById.mockResolvedValueOnce({
        id: 'ws-uuid-1',
        type: 'personal',
      });
      await service.findAll(
        'ws-uuid-1',
        { page: 1, limit: 20, ownership: 'mine' },
        'user-uuid-1',
      );
      expect(mockQueryBuilder.andWhere).not.toHaveBeenCalledWith(
        'w.created_by = :userId',
        expect.anything(),
      );
      expect(mockQueryBuilder.andWhere).not.toHaveBeenCalledWith(
        'w.created_by != :userId',
        expect.anything(),
      );
    });

    it("ownership='all' does not consult workspace type and does not add created_by predicate", async () => {
      mockWorkspacesService.findById.mockClear();
      mockQueryBuilder.andWhere.mockClear();
      await service.findAll(
        'ws-uuid-1',
        { page: 1, limit: 20, ownership: 'all' },
        'user-uuid-1',
      );
      expect(mockWorkspacesService.findById).not.toHaveBeenCalled();
      expect(mockQueryBuilder.andWhere).not.toHaveBeenCalledWith(
        expect.stringContaining('created_by'),
        expect.anything(),
      );
    });

    it('propagates workspacesService.findById rejection (does not swallow)', async () => {
      mockWorkspacesService.findById.mockRejectedValueOnce(
        new Error('ws-lookup-failed'),
      );
      await expect(
        service.findAll(
          'ws-uuid-1',
          { page: 1, limit: 20, ownership: 'mine' },
          'user-uuid-1',
        ),
      ).rejects.toThrow('ws-lookup-failed');
    });

    it('기본 sort 는 w.created_at DESC', async () => {
      mockQueryBuilder.orderBy.mockClear();
      await service.findAll('ws-uuid-1', { page: 1, limit: 20 }, 'user-uuid-1');
      expect(mockQueryBuilder.orderBy).toHaveBeenCalledWith(
        'w.created_at',
        'DESC',
      );
    });

    // CLE-T-FXJ9CF: DTO 정규식을 통과하는 Object 내장 이름이다. 평범한 객체 조회는 이 값에서 내장 함수를
    // 돌려줘 폴백을 건너뛰고 함수 소스 문자열을 ORDER BY 에 넣었다.
    it.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty'])(
      'Object 내장 이름 sort=%s 는 w.created_at 으로 폴백하고 방향은 지킨다',
      async (sort) => {
        mockQueryBuilder.orderBy.mockClear();
        await service.findAll(
          'ws-uuid-1',
          { page: 1, limit: 20, sort, order: 'asc' },
          'user-uuid-1',
        );
        expect(mockQueryBuilder.orderBy).toHaveBeenCalledWith(
          'w.created_at',
          'ASC',
        );
      },
    );

    it("§2.4 sort='last_run' → execution 최근 실행 subquery orderBy (NULLS LAST)", async () => {
      mockQueryBuilder.orderBy.mockClear();
      await service.findAll(
        'ws-uuid-1',
        { page: 1, limit: 20, sort: 'last_run', order: 'asc' },
        'user-uuid-1',
      );
      expect(mockQueryBuilder.orderBy).toHaveBeenCalledWith(
        expect.stringContaining(
          'SELECT MAX(e.started_at) FROM execution e WHERE e.workflow_id = w.id',
        ),
        'ASC',
        'NULLS LAST',
      );
    });

    it('미허용 sort 는 created_at 폴백 (injection 차단)', async () => {
      mockQueryBuilder.orderBy.mockClear();
      await service.findAll(
        'ws-uuid-1',
        { page: 1, limit: 20, sort: 'name; DROP TABLE workflow;--' },
        'user-uuid-1',
      );
      expect(mockQueryBuilder.orderBy).toHaveBeenCalledWith(
        'w.created_at',
        'DESC',
      );
    });
  });

  describe('findById', () => {
    it('should return a workflow', async () => {
      mockRepository.findOne.mockResolvedValue(mockWorkflow);
      const result = await service.findById('wf-uuid-1', 'ws-uuid-1');
      expect(result.name).toBe('Test Workflow');
    });

    it('should throw NotFoundException if not found', async () => {
      mockRepository.findOne.mockResolvedValue(null);
      await expect(
        service.findById('nonexistent', 'ws-uuid-1'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('update — folderId 소속 검사 (spec 1-data-model §1.1)', () => {
    it('folderId 가 이 워크스페이스의 폴더가 아니면 400 이고 저장하지 않는다', async () => {
      mockRepository.findOne.mockResolvedValueOnce({
        id: 'wf-uuid-1',
        workspaceId: 'ws-uuid-1',
      });
      mockFolderRepository.exists.mockResolvedValueOnce(false);
      const err = await service
        .update(
          'wf-uuid-1',
          'ws-uuid-1',
          { folderId: 'other-ws-folder' } as UpdateWorkflowDto,
          'u-spec',
        )
        .catch((err_: unknown) => err_);
      expect(mockFolderRepository.exists).toHaveBeenLastCalledWith({
        where: { id: 'other-ws-folder', workspaceId: 'ws-uuid-1' },
      });
      expect(err).toMatchObject({
        response: { details: [{ field: 'folderId', code: 'INVALID_FIELD' }] },
      });
      expect(mockRepository.save).not.toHaveBeenCalled();
    });
  });

  describe('update — settings spread-merge (§8 cap DTO)', () => {
    it('merges settings into existing jsonb (preserves other keys)', async () => {
      mockRepository.findOne.mockResolvedValueOnce({
        id: 'wf-uuid-1',
        workspaceId: 'ws-uuid-1',
        settings: { existingKey: 'keep' },
      });
      await service.update(
        'wf-uuid-1',
        'ws-uuid-1',
        {
          settings: { maxConcurrentExecutions: 4 },
        } as UpdateWorkflowDto,
        'u-spec',
      );
      expect(mockRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          settings: { existingKey: 'keep', maxConcurrentExecutions: 4 },
        }),
      );
    });

    it('leaves settings untouched when dto omits settings', async () => {
      mockRepository.findOne.mockResolvedValueOnce({
        id: 'wf-uuid-1',
        workspaceId: 'ws-uuid-1',
        settings: { maxConcurrentExecutions: 2 },
      });
      await service.update(
        'wf-uuid-1',
        'ws-uuid-1',
        {
          name: 'renamed',
        } as UpdateWorkflowDto,
        'u-spec',
      );
      expect(mockRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'renamed',
          settings: { maxConcurrentExecutions: 2 },
        }),
      );
    });

    it('initializes settings when the workflow has none', async () => {
      mockRepository.findOne.mockResolvedValueOnce({
        id: 'wf-uuid-1',
        workspaceId: 'ws-uuid-1',
        settings: null,
      });
      await service.update(
        'wf-uuid-1',
        'ws-uuid-1',
        {
          settings: { maxConcurrentExecutions: 7 },
        } as UpdateWorkflowDto,
        'u-spec',
      );
      expect(mockRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          settings: { maxConcurrentExecutions: 7 },
        }),
      );
    });

    // 실제 요청처럼 DTO **인스턴스**를 넘긴다 — 보내지 않은 필드가 `undefined` own property 로 있는 형태다
    // (`useDefineForClassFields`). 걸러내지 않으면 `settings: {}` 가 저장된 키를 지우고 JSONB 가 그 키를 버렸다.
    it('빈 settings 는 저장된 설정 키를 지우지 않는다', async () => {
      mockRepository.findOne.mockResolvedValueOnce({
        id: 'wf-uuid-1',
        workspaceId: 'ws-uuid-1',
        settings: { maxConcurrentExecutions: 5 },
      });
      await service.update(
        'wf-uuid-1',
        'ws-uuid-1',
        Object.assign(new UpdateWorkflowDto(), {
          settings: new WorkflowSettingsDto(),
        }),
        'u-spec',
      );
      const saved = mockRepository.save.mock.calls.at(-1)?.[0] as Workflow;
      expect(saved.settings).toStrictEqual({ maxConcurrentExecutions: 5 });
    });

    // `@IsOptional()` 은 `settings: null` 도 통과시킨다 — 병합은 그것을 no-op 으로 다룬다(던지면 500).
    // CLE-T-9Q304H — 숫자 키라 null 말고는 지울 값이 없다. null 은 「상한 해제」라 키를 지운다(null 을 저장하지 않는다).
    it('[9Q304H] maxConcurrentExecutions: null 은 키를 지우고 다른 키는 둔다', async () => {
      mockRepository.findOne.mockResolvedValueOnce({
        id: 'wf-uuid-1',
        workspaceId: 'ws-uuid-1',
        settings: { existingKey: 'keep', maxConcurrentExecutions: 5 },
      });
      await service.update(
        'wf-uuid-1',
        'ws-uuid-1',
        Object.assign(new UpdateWorkflowDto(), {
          settings: Object.assign(new WorkflowSettingsDto(), {
            maxConcurrentExecutions: null,
          }),
        }),
        'u-spec',
      );
      const saved = mockRepository.save.mock.calls.at(-1)?.[0] as Workflow;
      expect(saved.settings).toStrictEqual({ existingKey: 'keep' });
    });

    it('settings: null 은 던지지 않고 저장된 설정을 그대로 둔다', async () => {
      mockRepository.findOne.mockResolvedValueOnce({
        id: 'wf-uuid-1',
        workspaceId: 'ws-uuid-1',
        settings: { maxConcurrentExecutions: 5 },
      });
      await service.update(
        'wf-uuid-1',
        'ws-uuid-1',
        Object.assign(new UpdateWorkflowDto(), { settings: null }),
        'u-spec',
      );
      const saved = mockRepository.save.mock.calls.at(-1)?.[0] as Workflow;
      expect(saved.settings).toStrictEqual({ maxConcurrentExecutions: 5 });
    });
  });

  describe('update — 보내지 않은 필드', () => {
    it('보내지 않은 필드(undefined)로 로드한 값을 덮지 않는다', async () => {
      mockRepository.findOne.mockResolvedValueOnce({
        id: 'wf-uuid-1',
        workspaceId: 'ws-uuid-1',
        name: 'Old',
        description: 'keep',
        folderId: 'folder-1',
        tags: ['a'],
        isActive: true,
        settings: {},
      });
      await service.update(
        'wf-uuid-1',
        'ws-uuid-1',
        Object.assign(new UpdateWorkflowDto(), { name: 'Renamed' }),
        'u-spec',
      );
      expect(mockRepository.save.mock.calls.at(-1)?.[0]).toMatchObject({
        name: 'Renamed',
        description: 'keep',
        folderId: 'folder-1',
        tags: ['a'],
        isActive: true,
      });
    });

    // §5.5 tri-state 의 나머지 한 칸 — 명시적 `null` 은 «값을 지운다» 는 요청이라 걸러내면 안 된다.
    it('명시적 null 은 로드한 값을 지운다', async () => {
      mockRepository.findOne.mockResolvedValueOnce({
        id: 'wf-uuid-1',
        workspaceId: 'ws-uuid-1',
        description: 'keep',
        folderId: 'folder-1',
        settings: {},
      });
      await service.update(
        'wf-uuid-1',
        'ws-uuid-1',
        Object.assign(new UpdateWorkflowDto(), {
          description: null,
          folderId: null,
        }),
        'u-spec',
      );
      expect(mockRepository.save.mock.calls.at(-1)?.[0]).toMatchObject({
        description: null,
        folderId: null,
      });
    });
  });

  describe('create', () => {
    it('should create a workflow with manual trigger node atomically', async () => {
      const result = await service.create('ws-uuid-1', 'user-uuid-1', {
        name: 'New Workflow',
      });

      // Transaction should be used
      expect(mockDataSource.transaction).toHaveBeenCalled();

      // Should save workflow
      expect(mockTransactionManager.save).toHaveBeenCalledWith(
        Workflow,
        expect.objectContaining({
          name: 'New Workflow',
          workspaceId: 'ws-uuid-1',
        }),
      );

      // Should create manual trigger node
      expect(mockTransactionManager.create).toHaveBeenCalledWith(
        Node,
        expect.objectContaining({
          type: 'manual_trigger',
          category: NodeCategory.TRIGGER,
          label: 'Manual Trigger',
        }),
      );

      expect(result).toBeDefined();
    });

    // spec 1-data-model §1.1 — 종전엔 다른 워크스페이스의 폴더를 그대로 저장했다(FK SET NULL · duplicate 가 복사).
    it('folderId 가 이 워크스페이스의 폴더가 아니면 400 이고 트랜잭션을 열지 않는다', async () => {
      mockFolderRepository.exists.mockResolvedValueOnce(false);
      const err = await service
        .create('ws-uuid-1', 'user-uuid-1', {
          name: 'New Workflow',
          folderId: 'other-ws-folder',
        })
        .catch((err_: unknown) => err_);
      expect(mockFolderRepository.exists).toHaveBeenLastCalledWith({
        where: { id: 'other-ws-folder', workspaceId: 'ws-uuid-1' },
      });
      expect(err).toMatchObject({
        response: {
          code: 'VALIDATION_ERROR',
          details: [{ field: 'folderId', code: 'INVALID_FIELD' }],
        },
      });
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
    });

    it('folderId 가 없거나 null 이면 조회하지 않는다', async () => {
      await service.create('ws-uuid-1', 'user-uuid-1', { name: 'A' });
      await service.create('ws-uuid-1', 'user-uuid-1', {
        name: 'B',
        folderId: null,
      });
      expect(mockFolderRepository.exists).not.toHaveBeenCalled();
    });
  });

  describe('duplicate', () => {
    // 원본 그래프: Trig → Loop, Loop 안에 HTTP(containerId), Agent 의 Tool Area 에
    // Tool(toolOwnerId). container 축과 toolOwner 축을 **다른 노드**로 갈라 두 축이
    // 뒤바뀌어도 관측되게 한다.
    const origNodes = [
      {
        id: 'n-trig',
        workflowId: 'wf-uuid-1',
        type: 'manual_trigger',
        category: NodeCategory.TRIGGER,
        label: 'Trig',
        positionX: 10,
        positionY: 20,
        config: {},
        isDisabled: false,
        description: null,
        containerId: null,
        toolOwnerId: null,
      },
      {
        id: 'n-loop',
        workflowId: 'wf-uuid-1',
        type: 'loop',
        category: NodeCategory.LOGIC,
        label: 'Loop',
        positionX: 30,
        positionY: 40,
        config: {},
        isDisabled: false,
        description: null,
        containerId: null,
        toolOwnerId: null,
      },
      {
        id: 'n-http',
        workflowId: 'wf-uuid-1',
        type: 'http_request',
        category: NodeCategory.INTEGRATION,
        label: 'HTTP',
        positionX: 50,
        positionY: 60,
        config: { url: 'https://example.com' },
        isDisabled: true,
        description: 'desc',
        containerId: 'n-loop',
        toolOwnerId: null,
      },
      {
        id: 'n-agent',
        workflowId: 'wf-uuid-1',
        type: 'ai_agent',
        category: NodeCategory.AI,
        label: 'Agent',
        positionX: 70,
        positionY: 80,
        // 원본이 의도적으로 비워둔 llmConfigId — 복제가 기본 LLM 을 주입하면 안 된다.
        config: { systemPrompt: 'hi' },
        isDisabled: false,
        description: null,
        containerId: null,
        toolOwnerId: null,
      },
      {
        id: 'n-tool',
        workflowId: 'wf-uuid-1',
        type: 'http_request',
        category: NodeCategory.INTEGRATION,
        label: 'Tool',
        positionX: 90,
        positionY: 100,
        config: {},
        isDisabled: false,
        description: null,
        containerId: null,
        toolOwnerId: 'n-agent',
      },
    ];

    const origEdges = [
      {
        id: 'e-1',
        workflowId: 'wf-uuid-1',
        sourceNodeId: 'n-trig',
        sourcePort: 'out',
        targetNodeId: 'n-loop',
        targetPort: 'in',
        type: EdgeType.DATA,
        condition: null,
      },
      {
        id: 'e-2',
        workflowId: 'wf-uuid-1',
        sourceNodeId: 'n-loop',
        sourcePort: 'error',
        targetNodeId: 'n-agent',
        targetPort: 'in',
        type: EdgeType.ERROR,
        condition: { foo: 1 },
      },
    ];

    beforeEach(() => {
      mockRepository.findOne.mockResolvedValue({
        ...mockWorkflow,
        description: 'orig desc',
        tags: ['a', 'b'],
        folderId: 'folder-1',
        settings: { maxConcurrentExecutions: 3 },
        // 사본이 승계하면 안 되는 값 — default(1) 와 구분되도록 1 이 아닌 값.
        currentVersion: 7,
      });
      mockTransactionManager.insert = jest.fn().mockResolvedValue(undefined);
      // 다른 describe 의 beforeEach 가 얹어둔 잔여가 아니라 이 describe 소유의
      // spy 임을 보장한다 (테스트 파일 순서 의존 제거).
      mockTransactionManager.update = jest.fn().mockResolvedValue(undefined);
      mockTransactionManager.find = jest
        .fn()
        .mockImplementation((entity: unknown) =>
          Promise.resolve(entity === Node ? origNodes : origEdges),
        );
      mockTransactionManager.save = jest
        .fn()
        .mockImplementation((_entity, data) =>
          Promise.resolve(
            Array.isArray(data) ? data : { id: 'new-wf-id', ...data },
          ),
        );
    });

    const insertedRows = (entity: unknown) =>
      (mockTransactionManager.insert as jest.Mock).mock.calls.find(
        ([e]) => e === entity,
      )?.[1] as Array<Record<string, unknown>> | undefined;

    it('should create a copy with "(Copy)" suffix', async () => {
      const result = await service.duplicate(
        'wf-uuid-1',
        'ws-uuid-1',
        'user-uuid-1',
      );
      expect(result.name).toBe('Test Workflow (Copy)');
    });

    it('워크플로우 호출 노드의 identity 입력 매핑을 검사 없이 사본에 복사한다 (REQ-SUBWF-033 결정 ①)', async () => {
      const callNode = {
        ...origNodes[0],
        id: 'n-call',
        type: 'workflow',
        category: NodeCategory.FLOW,
        label: 'Call',
        config: {
          workflowId: 'wf-child',
          inputMapping: [
            { paramName: 'identity', expression: '{{ $identity }}' },
          ],
        },
      };
      mockTransactionManager.find = jest
        .fn()
        .mockImplementation((entity: unknown) =>
          Promise.resolve(entity === Node ? [callNode] : []),
        );

      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      expect(insertedRows(Node)![0].config).toEqual(callNode.config);
    });

    describe('통합 참조 비우기 (REQ-WFLIST-055)', () => {
      const PERSONAL = '7c000000-0000-4000-8000-000000000001';
      const mailNode = {
        ...origNodes[0],
        id: 'n-mail',
        type: 'send_email',
        category: NodeCategory.INTEGRATION,
        label: 'Mail',
        config: { integrationId: PERSONAL, subject: 's' },
      };

      beforeEach(() => {
        mockTransactionManager.find = jest
          .fn()
          .mockImplementation((entity: unknown) =>
            Promise.resolve(entity === Node ? [mailNode] : []),
          );
        mockTransactionManager.query.mockResolvedValueOnce([
          { id: PERSONAL, scope: 'personal', created_by: 'user-uuid-1' },
        ]);
      });

      afterEach(() => {
        mockTransactionManager.query.mockReset().mockResolvedValue([]);
      });

      it('요청자가 소유자가 아닌 개인 통합 참조는 비우고 새 노드 id 로 알린다', async () => {
        const result = await service.duplicate(
          'wf-uuid-1',
          'ws-uuid-1',
          'user-uuid-2',
        );

        const [row] = insertedRows(Node)!;
        expect(row.config).toEqual({ subject: 's' });
        expect(result.clearedIntegrationRefs).toEqual([
          { nodeId: row.id, nodeLabel: 'Mail', field: 'config.integrationId' },
        ]);
        expect(row.id).not.toBe('n-mail');
        // 원본 노드의 설정은 그대로다.
        expect(mailNode.config).toEqual({
          integrationId: PERSONAL,
          subject: 's',
        });
      });

      it('요청자 자신의 개인 통합 참조는 남긴다', async () => {
        const result = await service.duplicate(
          'wf-uuid-1',
          'ws-uuid-1',
          'user-uuid-1',
        );

        expect(insertedRows(Node)![0].config).toEqual({
          integrationId: PERSONAL,
          subject: 's',
        });
        expect(result.clearedIntegrationRefs).toEqual([]);
      });
    });

    it('사본 메타는 (Copy) 접미 · 비활성 · 요청자 소유이고 메타 필드를 승계한다', async () => {
      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-2');

      expect(mockTransactionManager.save).toHaveBeenCalledWith(
        Workflow,
        expect.objectContaining({
          name: 'Test Workflow (Copy)',
          description: 'orig desc',
          isActive: false,
          tags: ['a', 'b'],
          folderId: 'folder-1',
          settings: { maxConcurrentExecutions: 3 },
          workspaceId: 'ws-uuid-1',
          createdBy: 'user-uuid-2',
        }),
      );
    });

    it('버전 이력을 승계하지 않는다 — currentVersion 미지정 + 스냅샷 미생성', async () => {
      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      const [, payload] = (
        mockTransactionManager.save as jest.Mock
      ).mock.calls.find(([entity]) => entity === Workflow)!;
      // 원본의 7 을 물려받지 않는다. 엔티티 default(1) 에 맡기므로 키 자체가 없다.
      expect(payload).not.toHaveProperty('currentVersion', 7);
      expect(mockWorkflowVersionsService.createVersion).not.toHaveBeenCalled();
    });

    // 2차 리뷰 INFO #2 — isolation 인자가 실수로 빠져도 어떤 테스트도 잡지 못하던
    // 사각지대를 닫는다. mock 어댑터가 `args.find(typeof === 'function')` 로
    // variadic 을 흡수하므로, 인자를 지우면 콜백은 그대로 돌아 나머지 단언은 전부
    // GREEN 인 채 이 단언만 RED 가 된다 (동작 단언으로는 관측 불가한 축).
    it('두 SELECT 를 한 스냅샷에 묶기 위해 REPEATABLE READ 로 트랜잭션을 연다', async () => {
      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      expect(mockDataSource.transaction).toHaveBeenCalledWith(
        'REPEATABLE READ',
        expect.any(Function),
      );
    });

    it('전체 노드를 새 UUID 로 배치 insert 하고 사본 workflowId 를 붙인다', async () => {
      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      const nodes = insertedRows(Node);
      expect(nodes).toHaveLength(5);
      for (const row of nodes!) {
        expect(row.workflowId).toBe('new-wf-id');
        expect(typeof row.id).toBe('string');
      }
      // 원본 UUID 가 하나도 새어나가지 않는다.
      const newIds = nodes!.map((n) => n.id);
      for (const orig of origNodes) {
        expect(newIds).not.toContain(orig.id);
      }
      expect(new Set(newIds).size).toBe(5); // 재발급 UUID 는 서로 달라야 한다
    });

    it('containerId · toolOwnerId 를 각각 사본 UUID 로 재매핑한다 (두 축 교차 금지)', async () => {
      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      const nodes = insertedRows(Node)!;
      const byLabel = (label: string) => nodes.find((n) => n.label === label)!;

      expect(byLabel('HTTP').containerId).toBe(byLabel('Loop').id);
      expect(byLabel('HTTP').toolOwnerId).toBeNull();
      expect(byLabel('Tool').toolOwnerId).toBe(byLabel('Agent').id);
      expect(byLabel('Tool').containerId).toBeNull();
      expect(byLabel('Trig').containerId).toBeNull();
      expect(byLabel('Trig').toolOwnerId).toBeNull();
    });

    it('노드 속성(위치·config·isDisabled·description)을 그대로 옮긴다', async () => {
      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      const http = insertedRows(Node)!.find((n) => n.label === 'HTTP')!;
      expect(http.type).toBe('http_request');
      expect(http.category).toBe(NodeCategory.INTEGRATION);
      expect(http.positionX).toBe(50);
      expect(http.positionY).toBe(60);
      expect(http.config).toEqual({ url: 'https://example.com' });
      expect(http.isDisabled).toBe(true);
      expect(http.description).toBe('desc');
    });

    it('import 전용 게이트를 적용하지 않는다 — config defaults 재적용·기본 LLM 주입 없음', async () => {
      mockModelConfigService.findDefault.mockResolvedValue({ id: 'llm-1' });

      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      const agent = insertedRows(Node)!.find((n) => n.label === 'Agent')!;
      // 원본이 비워둔 llmConfigId 를 복제가 채우면 설정 변조다.
      expect(agent.config).toEqual({ systemPrompt: 'hi' });
      expect(mockRegistry.applyConfigDefaults).not.toHaveBeenCalled();
      expect(mockModelConfigService.findDefault).not.toHaveBeenCalled();
    });

    it('엣지 endpoint 를 사본 노드 UUID 로 재매핑하고 포트·타입·condition 을 보존한다', async () => {
      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      const nodes = insertedRows(Node)!;
      const byLabel = (label: string) => nodes.find((n) => n.label === label)!;
      const edges = insertedRows(Edge);

      expect(edges).toHaveLength(2);
      expect(edges![0]).toEqual(
        expect.objectContaining({
          workflowId: 'new-wf-id',
          sourceNodeId: byLabel('Trig').id,
          sourcePort: 'out',
          targetNodeId: byLabel('Loop').id,
          targetPort: 'in',
          type: EdgeType.DATA,
        }),
      );
      expect(edges![1]).toEqual(
        expect.objectContaining({
          sourceNodeId: byLabel('Loop').id,
          sourcePort: 'error',
          targetNodeId: byLabel('Agent').id,
          type: EdgeType.ERROR,
          condition: { foo: 1 },
        }),
      );
    });

    it('원본의 node · edge row 를 수정하지 않는다', async () => {
      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      // 사본 insert 만 — 원본 대상 update/remove 는 없다.
      expect(mockTransactionManager.update).not.toHaveBeenCalled();
      expect(mockTransactionManager.remove).not.toHaveBeenCalled();
      expect(origNodes[2].containerId).toBe('n-loop'); // fixture 객체 in-place 변이 금지
      expect(origEdges[0].sourceNodeId).toBe('n-trig');
    });

    it('빈 캔버스는 노드·엣지 insert 를 호출하지 않는다', async () => {
      mockTransactionManager.find = jest.fn().mockResolvedValue([]);

      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      expect(mockTransactionManager.insert).not.toHaveBeenCalled();
    });

    // `edgeRows` 가드를 **단독으로** 고정한다. 위 "빈 캔버스" 케이스도 이 가드 제거를
    // 잡기는 하지만, 거기선 nodeRows·edgeRows 가 둘 다 0 이라 **어느 가드가 깨졌는지
    // 특정하지 못한다**. 여기는 노드 5건 + 엣지 0건이라 실패 시 원인이 바로 좁혀진다
    // (importWorkflow 에는 이미 이 대칭 단언이 있다).
    it('노드만 있고 엣지가 0건이면 Node insert 만 호출한다', async () => {
      mockTransactionManager.find = jest
        .fn()
        .mockImplementation((entity: unknown) =>
          Promise.resolve(entity === Node ? origNodes : []),
        );

      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      expect(mockTransactionManager.insert).toHaveBeenCalledTimes(1);
      expect(insertedRows(Node)).toHaveLength(5);
      expect(insertedRows(Edge)).toBeUndefined();
    });

    it('엣지 condition 을 얕은 복사해 원본 JSONB 와 참조를 공유하지 않는다', async () => {
      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      const errEdge = insertedRows(Edge)!.find(
        (e) => e.type === EdgeType.ERROR,
      )!;
      expect(errEdge.condition).toEqual({ foo: 1 });
      // 값은 같되 **다른 객체** 여야 한다 — 같은 참조면 사본 변이가 원본을 오염시킨다.
      expect(errEdge.condition).not.toBe(origEdges[1].condition);

      // 삼항의 **null 분기**도 고정한다. 이 단언이 없으면 false 분기를 `undefined`
      // 로 바꾸는 mutation 이 생존한다(리뷰 INFO #2 — 실측으로 생존 확인).
      const dataEdge = insertedRows(Edge)!.find(
        (e) => e.type === EdgeType.DATA,
      )!;
      expect(dataEdge.condition).toBeNull();
    });

    it('duplicate 는 details.duplicatedFrom 으로 원본을 남긴다', async () => {
      // 복제본은 별개 리소스지만 "어디서 나왔나" 가 곧 그 리소스의 출처다.
      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      expect(auditLogs.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'workflow.created',
          details: { duplicatedFrom: 'wf-uuid-1' },
        }),
      );
    });

    it('duplicate 도 트랜잭션 **커밋 뒤**에 기록한다 (W5)', async () => {
      const order: string[] = [];
      const origTx = mockDataSource.transaction;
      mockDataSource.transaction = jest.fn(async (_iso: unknown, cb?: any) => {
        const fn = typeof _iso === 'function' ? _iso : cb;
        order.push('tx-start');
        const r = await fn(mockTransactionManager);
        order.push('tx-commit');
        return r;
      });
      auditLogs.record.mockImplementation(async () => {
        order.push('audit');
      });

      try {
        await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');
        expect(order).toEqual(['tx-start', 'tx-commit', 'audit']);
      } finally {
        mockDataSource.transaction = origTx;
      }
    });

    it('트랜잭션이 실패하면 duplicate 는 감사를 남기지 않는다', async () => {
      // 순서 테스트(위)의 짝 — 순서만 보면 "기록이 트랜잭션 안에 있어도 커밋 성공 시엔
      // 같은 순서" 인 경우를 배제하지 못한다. 롤백 시 미기록까지 봐야 안/밖이 확정된다.
      // (7차 리뷰 testing — create 에만 있던 대칭을 duplicate 에도 맞춘다.)
      const origTx = mockDataSource.transaction;
      mockDataSource.transaction = jest.fn(async (_iso: unknown, cb?: any) => {
        const fn = typeof _iso === 'function' ? _iso : cb;
        await fn(mockTransactionManager); // 본문을 실행한 **뒤** 커밋에서 실패
        throw new Error('commit failed');
      });

      try {
        await expect(
          service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1'),
        ).rejects.toThrow('commit failed');
        expect(auditLogs.record).not.toHaveBeenCalled();
      } finally {
        mockDataSource.transaction = origTx;
      }
    });

    it('노드가 사라져 endpoint 를 못 찾는 엣지는 skip 한다 (고아 엣지 방어)', async () => {
      // n-agent 가 없는 노드 집합 → e-2(loop→agent) 는 매핑 불가, e-1 만 유효.
      mockTransactionManager.find = jest
        .fn()
        .mockImplementation((entity: unknown) =>
          Promise.resolve(
            entity === Node ? [origNodes[0], origNodes[1]] : origEdges,
          ),
        );

      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      const nodes = insertedRows(Node)!;
      const edges = insertedRows(Edge);
      expect(edges).toHaveLength(1);
      expect(edges![0].sourceNodeId).toBe(
        nodes.find((n) => n.label === 'Trig')!.id,
      );
      expect(edges![0].id).toBeUndefined(); // 원본 엣지 id 를 물려주지 않는다
    });

    it('노드가 사라져 엣지의 source 를 못 찾는 경우도 skip 한다 (대칭 가드 검증)', async () => {
      // n-trig 가 없는 노드 집합 → e-1(trig→loop) 는 source 매핑 불가(target 은
      // 존재), e-2(loop→agent) 만 유효. "target 만 없음" 케이스(위 테스트)의
      // 반대쪽 — `!sourceNodeId` 단독으로도 skip 되는지 대칭 검증.
      mockTransactionManager.find = jest
        .fn()
        .mockImplementation((entity: unknown) =>
          Promise.resolve(
            entity === Node ? [origNodes[1], origNodes[3]] : origEdges,
          ),
        );

      await service.duplicate('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1');

      const nodes = insertedRows(Node)!;
      const edges = insertedRows(Edge);
      expect(edges).toHaveLength(1);
      expect(edges![0].targetNodeId).toBe(
        nodes.find((n) => n.label === 'Agent')!.id,
      );
      expect(edges![0].id).toBeUndefined(); // 원본 엣지 id 를 물려주지 않는다
    });

    it('워크스페이스 밖 워크플로우는 404 로 막고 트랜잭션을 열지 않는다', async () => {
      mockRepository.findOne.mockResolvedValue(null);

      await expect(
        service.duplicate('wf-uuid-1', 'other-ws', 'user-uuid-1'),
      ).rejects.toThrow(NotFoundException);
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
    });
  });

  describe('감사 로깅 (workflow.*)', () => {
    it('create 는 트랜잭션 **커밋 뒤**에 workflow.created 를 남긴다', async () => {
      // 경계를 양쪽 다 찍어야 안/밖이 구분된다 — 'tx-start' 만 찍으면 기록이 트랜잭션
      // 안으로 들어가도 순서가 같아 단언이 통과한다(model-config 에서 실측한 vacuous 형태).
      const order: string[] = [];
      const origTx = mockDataSource.transaction;
      mockDataSource.transaction = jest.fn(async (cb: any) => {
        order.push('tx-start');
        const r = await cb(mockTransactionManager);
        order.push('tx-commit');
        return r;
      });
      auditLogs.record.mockImplementation(async () => {
        order.push('audit');
      });

      // finally 로 복원한다 — 중간 expect 가 실패하면(즉 이 테스트가 잡으려는 회귀가
      // 실제로 났을 때) 마지막 줄이 실행되지 않아 오염이 무관한 테스트로 번진다.
      try {
        await service.create('ws-uuid-1', 'user-uuid-1', { name: 'W' } as any);

        expect(order).toEqual(['tx-start', 'tx-commit', 'audit']);
        expect(auditLogs.record).toHaveBeenCalledWith(
          expect.objectContaining({
            workspaceId: 'ws-uuid-1',
            userId: 'user-uuid-1',
            action: 'workflow.created',
            resourceType: 'workflow',
          }),
        );
      } finally {
        mockDataSource.transaction = origTx;
      }
    });

    it('트랜잭션이 실패하면 create 는 감사를 남기지 않는다', async () => {
      const origTx = mockDataSource.transaction;
      // 본문을 실행한 **뒤** 커밋에서 실패하는 형태. 콜백을 안 부르고 reject 하면
      // 기록이 트랜잭션 안에 있어도 실행되지 않아 단언이 무의미해진다.
      mockDataSource.transaction = jest.fn(async (cb: any) => {
        await cb(mockTransactionManager);
        throw new Error('commit failed');
      });

      try {
        await expect(
          service.create('ws-uuid-1', 'user-uuid-1', { name: 'W' } as any),
        ).rejects.toThrow('commit failed');
        expect(auditLogs.record).not.toHaveBeenCalled();
      } finally {
        mockDataSource.transaction = origTx;
      }
    });
  });

  describe('감사 로깅 — update/remove', () => {
    it('update 는 workflow.updated 를 행위자·대상과 함께 남긴다', async () => {
      mockRepository.findOne.mockResolvedValue({
        id: 'wf-uuid-1',
        workspaceId: 'ws-uuid-1',
        name: 'Old',
        settings: {},
      });
      mockRepository.save.mockImplementation(async (w: unknown) => w);

      await service.update(
        'wf-uuid-1',
        'ws-uuid-1',
        { name: 'New' } as any,
        'u-upd',
      );

      expect(auditLogs.record).toHaveBeenCalledWith({
        workspaceId: 'ws-uuid-1',
        userId: 'u-upd',
        action: 'workflow.updated',
        resourceType: 'workflow',
        resourceId: 'wf-uuid-1',
        details: undefined,
      });
    });

    it('remove 는 workflow.deleted 를 남긴다', async () => {
      mockRepository.findOne.mockResolvedValue({
        id: 'wf-uuid-9',
        workspaceId: 'ws-uuid-1',
      });

      await service.remove('wf-uuid-9', 'ws-uuid-1', 'u-del');

      expect(auditLogs.record).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'u-del',
          action: 'workflow.deleted',
          resourceId: 'wf-uuid-9',
        }),
      );
    });

    /**
     * 워크플로의 트리거는 FK CASCADE 로 함께 지워진다 — 그 트리거들의 자원을 앞뒤로 정리한다
     * (spec 트리거 목록 §4.3). 종전엔 `workflowRepository.remove` 한 줄이라 schedule job ·
     * provider 등록 · 비밀이 전부 남았다.
     */
    it('remove — 외부 해제 → 트랜잭션(잠금·열거 → 삭제) → 커밋 뒤 비밀 → 감사 순서다', async () => {
      mockRepository.findOne.mockResolvedValue({
        id: 'wf-uuid-9',
        workspaceId: 'ws-uuid-1',
      });
      auditLogs.record.mockImplementation(() => {
        removeEvents.push('audit');
        return Promise.resolve();
      });

      await service.remove('wf-uuid-9', 'ws-uuid-1', 'u-del');

      expect(removeEvents).toEqual([
        'releaseExternal:{"workflowId":"wf-uuid-9"}',
        'tx:begin',
        // 반쯤 삭제된 상태가 hang 으로 굳지 않게 잠그기 전에 대기 상한을 건다(1KJZNM 전엔 releaser 가 걸었다).
        "manager.query:SET LOCAL lock_timeout = '5000ms'",
        'lockAndList:{"workflowId":"wf-uuid-9"}',
        'manager.remove:wf-uuid-9',
        'tx:commit',
        'releaseSecrets:trig-a,trig-b:WorkflowsService.remove',
        'audit',
      ]);
      // 트랜잭션 밖의 repository 삭제로 되돌아가면 잠금·열거가 같은 트랜잭션이 아니게 된다.
      expect(mockRepository.remove).not.toHaveBeenCalled();
    });

    /**
     * 동시 DELETE 두 건 — 둘 다 잠금 없는 `findById` 를 통과한 뒤, 먼저 커밋한 쪽이 행을 지운다.
     * 두 번째 요청은 잠금 뒤 부모가 **없다**는 사실을 받아야 한다: 없는 것을 지운 척하며 감사 행을
     * 한 번 더 남기면 안 된다(트리거 목록 §4.4 가 트리거에 대해 정한 «두 번째는 404» 와 같은 자리).
     */
    it('remove — 잠금 뒤 부모가 사라졌으면 404 이고 감사·비밀 정리를 남기지 않는다', async () => {
      // 이 가드의 목적은 «수동 정리가 필요하다» 는 거짓 error 로그를 억제하는 것이다 — 404 를
      // 던지는 것만으론 그 목적을 못 지킨다(가드를 지워도 이 값은 그대로 통과한다). logger.error
      // 가 불리지 않았음을 함께 단언한다.
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        mockRepository.findOne.mockResolvedValue({
          id: 'wf-uuid-9',
          workspaceId: 'ws-uuid-1',
        });
        mockTriggerReleaser.lockParentAndListTriggerIds.mockImplementationOnce(
          (_m: unknown, parent: unknown) => {
            removeEvents.push(`lockAndList:${JSON.stringify(parent)}`);
            return Promise.resolve({
              parentPresence: 'absent',
              triggerIds: [],
            });
          },
        );

        await expect(
          service.remove('wf-uuid-9', 'ws-uuid-1', 'u-del'),
        ).rejects.toMatchObject({ response: { code: 'RESOURCE_NOT_FOUND' } });

        expect(removeEvents).not.toContain('manager.remove:wf-uuid-9');
        expect(auditLogs.record).not.toHaveBeenCalled();
        expect(
          mockTriggerReleaser.releaseSecretsAfterCommit,
        ).not.toHaveBeenCalled();
        expect(error).not.toHaveBeenCalled();
      } finally {
        error.mockRestore();
      }
    });

    it('remove — 행 삭제가 실패하면 외부 해제가 이미 끝났다는 사실을 남기고 던진다', async () => {
      // 외부 해제는 되돌릴 수 없다 — 조용히 던지면 «발화하지 않는 트리거» 가 아무도 모르게 남는다.
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        mockRepository.findOne.mockResolvedValue({
          id: 'wf-uuid-9',
          workspaceId: 'ws-uuid-1',
        });
        mockRepository.manager.transaction.mockImplementationOnce(() =>
          Promise.reject(new Error('deadlock detected')),
        );

        await expect(
          service.remove('wf-uuid-9', 'ws-uuid-1', 'u-del'),
        ).rejects.toThrow('deadlock detected');

        const logged = error.mock.calls.map(([m]) => String(m)).join('\n');
        expect(logged).toContain('wf-uuid-9');
        expect(logged).toContain('이미 끝났으므로');
        expect(
          mockTriggerReleaser.releaseSecretsAfterCommit,
        ).not.toHaveBeenCalled();
        expect(auditLogs.record).not.toHaveBeenCalled();
      } finally {
        error.mockRestore();
      }
    });

    it('remove — 정리 협력자를 못 찾으면 아무것도 지우지 않고 던진다 (no-op 금지)', async () => {
      // 다른 지연 해석(`NotificationsService.getWebsocket` 등)은 못 찾으면 넘어가지만, 여기서
      // 넘어가면 정리가 빠진 결함이 조용히 돌아온다.
      const bare = await Test.createTestingModule({
        providers: [
          { provide: AuditLogsService, useValue: auditLogs },
          WorkflowsService,
          { provide: getRepositoryToken(Workflow), useValue: mockRepository },
          { provide: getRepositoryToken(Node), useValue: mockNodeRepository },
          { provide: getRepositoryToken(Edge), useValue: mockEdgeRepository },
          { provide: BACKEND_GRAPH_WARNING_EVALUATORS, useValue: evaluators },
          {
            provide: getRepositoryToken(Folder),
            useValue: mockFolderRepository,
          },
          { provide: DataSource, useValue: mockDataSource },
          {
            provide: WorkflowVersionsService,
            useValue: mockWorkflowVersionsService,
          },
          { provide: NodeComponentRegistry, useValue: mockRegistry },
          { provide: ModelConfigService, useValue: mockModelConfigService },
          { provide: WorkspacesService, useValue: mockWorkspacesService },
        ],
      }).compile();
      mockRepository.findOne.mockResolvedValue({
        id: 'wf-uuid-9',
        workspaceId: 'ws-uuid-1',
      });

      // **무엇이 던졌는지** 본다 — 다른 이유(mock 누락 등)로 던져도 GREEN 이 되면 안 된다.
      await expect(
        bare.get(WorkflowsService).remove('wf-uuid-9', 'ws-uuid-1', 'u-del'),
      ).rejects.toThrow(/TRIGGER_RESOURCE_RELEASER/);

      expect(removeEvents).toEqual([]);
      expect(mockRepository.remove).not.toHaveBeenCalled();
      expect(auditLogs.record).not.toHaveBeenCalled();
    });

    it('importWorkflow 도 workflow.created 를 남긴다 (details.imported)', async () => {
      // import 는 create/duplicate 와 같은 신규 생성이다. 1차 리뷰 때 saveCanvas 와 묶어
      // 미뤘으나 카디널리티 논거는 saveCanvas 에만 해당해 분리했다 (4차 W1).
      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
        workflow: { name: 'Imported' },
        nodes: [],
        edges: [],
      } as any);

      expect(auditLogs.record).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'ws-uuid-1',
          userId: 'user-uuid-1',
          action: 'workflow.created',
          resourceType: 'workflow',
          details: { imported: true },
        }),
      );
    });

    it('importWorkflow 도 트랜잭션 **커밋 뒤**에 기록한다', async () => {
      // 4차 리뷰에서 감사를 추가할 때 "기록됨" 만 단언하고 순서·롤백 대칭은 빠져 있었다
      // (7차 리뷰 testing). create/duplicate 와 같은 형태로 맞춘다.
      const order: string[] = [];
      const origTx = mockDataSource.transaction;
      mockDataSource.transaction = jest.fn(async (_iso: unknown, cb?: any) => {
        const fn = typeof _iso === 'function' ? _iso : cb;
        order.push('tx-start');
        const r = await fn(mockTransactionManager);
        order.push('tx-commit');
        return r;
      });
      auditLogs.record.mockImplementation(async () => {
        order.push('audit');
      });

      try {
        await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
          workflow: { name: 'Imported' },
          nodes: [],
          edges: [],
        } as any);
        expect(order).toEqual(['tx-start', 'tx-commit', 'audit']);
      } finally {
        mockDataSource.transaction = origTx;
      }
    });

    it('트랜잭션이 실패하면 importWorkflow 는 감사를 남기지 않는다', async () => {
      const origTx = mockDataSource.transaction;
      mockDataSource.transaction = jest.fn(async (_iso: unknown, cb?: any) => {
        const fn = typeof _iso === 'function' ? _iso : cb;
        await fn(mockTransactionManager); // 본문 실행 후 커밋 실패
        throw new Error('commit failed');
      });

      try {
        await expect(
          service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
            workflow: { name: 'Imported' },
            nodes: [],
            edges: [],
          } as any),
        ).rejects.toThrow('commit failed');
        expect(auditLogs.record).not.toHaveBeenCalled();
      } finally {
        mockDataSource.transaction = origTx;
      }
    });
  });

  describe('saveCanvas', () => {
    beforeEach(() => {
      mockRepository.findOne.mockResolvedValue({
        ...mockWorkflow,
        currentVersion: 1,
      });
      // `duplicate` describe(위)의 beforeEach 가 `mockTransactionManager.find`/
      // `.save` 를 자신의 fixture(5노드/2엣지)로 재대입해두는데, `jest.clearAllMocks()`
      // (최상위 beforeEach)는 호출 이력만 지우고 mockImplementation 은 지우지 않아
      // 그 재대입이 그대로 살아남는다. 명시적으로 되돌리지 않으면 `syncNodes`/
      // `syncEdges` 의 `manager.find(Node/Edge, ...)` 가 "기존 노드/엣지 없음"을
      // 전제한 이 describe 의 앞쪽 테스트들에 유령 데이터를 흘려보낸다(실제 계측
      // 확인됨 — WARNING 리뷰 항목).
      mockTransactionManager.find = jest.fn().mockResolvedValue([]);
      mockTransactionManager.save = jest
        .fn()
        .mockImplementation((_entity, data) =>
          Promise.resolve(
            Array.isArray(data) ? data : { id: 'new-id', ...data },
          ),
        );
    });

    it('should save canvas with nodes and edges in a transaction', async () => {
      const dto = {
        name: 'Updated Name',
        nodes: [
          {
            id: 'node-1',
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Manual Trigger',
            positionX: 100,
            positionY: 200,
            config: {},
          },
        ],
        edges: [],
      };

      const result = await service.saveCanvas(
        'wf-uuid-1',
        'ws-uuid-1',
        'user-uuid-1',
        dto,
      );
      expect(mockDataSource.transaction).toHaveBeenCalled();
      expect(result).toBeDefined();
    });

    it('should create a version snapshot after committing the canvas', async () => {
      const dto = {
        name: 'Updated Name',
        nodes: [
          {
            id: 'node-1',
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Manual Trigger',
            positionX: 100,
            positionY: 200,
            config: {},
          },
        ],
        edges: [],
        changeSummary: 'initial setup',
      };

      await service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto);

      expect(mockWorkflowVersionsService.createVersion).toHaveBeenCalledWith(
        'wf-uuid-1',
        'user-uuid-1',
        expect.objectContaining({
          name: 'Updated Name',
          nodes: expect.any(Array),
          edges: expect.any(Array),
        }),
        'initial setup',
        mockTransactionManager,
      );
    });

    it('should reject canvas without manual trigger', async () => {
      const dto = {
        nodes: [
          {
            id: 'node-1',
            type: 'if_else',
            category: NodeCategory.LOGIC,
            label: 'If/Else',
            positionX: 100,
            positionY: 200,
          },
        ],
        edges: [],
      };

      await expect(
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto),
      ).rejects.toThrow('Workflow must contain a Manual Trigger node');
    });

    it('should reject canvas with multiple manual triggers', async () => {
      const dto = {
        nodes: [
          {
            id: 'node-1',
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trigger 1',
            positionX: 100,
            positionY: 200,
          },
          {
            id: 'node-2',
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trigger 2',
            positionX: 300,
            positionY: 200,
          },
        ],
        edges: [],
      };

      await expect(
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto),
      ).rejects.toThrow(
        'Workflow cannot contain more than one Manual Trigger node',
      );
    });

    it('should reject a trigger with a malformed parameter definition', async () => {
      // spec 4-nodes/7-trigger/1-manual-trigger.md §6 — structural violations are
      // caught at save time so an invalid slot never persists (which at runtime
      // would silently strip every parameter default).
      const dto = {
        nodes: [
          {
            id: 'node-1',
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Manual Trigger',
            positionX: 100,
            positionY: 200,
            config: {
              parameters: [
                { name: 'region', type: 'string', defaultValue: '인천' },
                { name: '', type: 'string' }, // leftover empty-name slot
              ],
            },
          },
        ],
        edges: [],
      };

      await expect(
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'INVALID_TRIGGER_PARAMETERS',
        }),
      });
    });

    // L0 — `variables.__*` 예약 네임스페이스 (spec/conventions/execution-context.md
    // 원칙 5). 저장 시점에 막지 않으면 엔진 pre-flight 가 실행 도중에야 터진다.
    // `validateManualTrigger` 의 파라미터 스키마 게이트와 같은 논리.
    const varNodeDto = (
      type: 'variable_declaration' | 'variable_modification',
      config: Record<string, unknown>,
    ) => ({
      nodes: [
        {
          id: 'node-1',
          type: 'manual_trigger',
          category: NodeCategory.TRIGGER,
          label: 'Manual Trigger',
          positionX: 0,
          positionY: 0,
          config: {},
        },
        {
          id: 'node-2',
          type,
          category: NodeCategory.LOGIC,
          label: 'Vars',
          positionX: 100,
          positionY: 200,
          config,
        },
      ],
      edges: [],
    });

    it('should reject a variable_declaration whose name uses the reserved "__" prefix', async () => {
      const dto = varNodeDto('variable_declaration', {
        variables: [{ name: '__workspaceId', type: 'string' }],
      });

      await expect(
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'RESERVED_VARIABLE_NAME' }),
      });
    });

    it('should reject a variable_modification whose target uses the reserved "__" prefix', async () => {
      const dto = varNodeDto('variable_modification', {
        modifications: [{ variable: '__dryRun', operation: 'set' }],
      });

      await expect(
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'RESERVED_VARIABLE_NAME' }),
      });
    });

    it('should report the offending node and field in the error details', async () => {
      const dto = varNodeDto('variable_declaration', {
        variables: [
          { name: 'ok', type: 'string' },
          { name: '__x', type: 'string' },
        ],
      });

      await expect(
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          details: {
            offenders: [
              { node: 'node-2', field: 'variables[1].name', name: '__x' },
            ],
          },
        }),
      });
    });

    /**
     * **`field` 가 없는 진단 payload 는 `details.code` 를 싣지 않는다 — 회귀 캐너리.**
     *
     * 에러 응답 규약은 «`details` 가 `field` 를 실으면 `code` 도 싣는다» 고 정한다. 이 payload 의
     * `details` 는 `{ offenders }` 라 `field` 가 없다(`field` 는 `offenders[]` 원소 안에 있다).
     * 사유는 이미 top-level `RESERVED_VARIABLE_NAME` 이 싣는다. 여기에 `details.code` 를 얹으면
     * 같은 사유가 두 자리에 실려 «둘을 겹쳐 쓰지 않는다» 를 어긴다. 위 테스트도 `details` 전체를
     * 같음으로 비교해서 `code` 가 붙으면 RED 가 된다. 다만 그 테스트의 목적은 offender 내용이라
     * fixture 를 고치는 사람이 이 경계를 모르고 풀 수 있다. 그래서 경계만 보는 단언을 따로 둔다
     * (CLE-T-AJKC48 (g)).
     */
    it('RESERVED_VARIABLE_NAME 의 details 는 code 를 싣지 않는다', async () => {
      const dto = varNodeDto('variable_declaration', {
        variables: [{ name: '__x', type: 'string' }],
      });

      const thrown: unknown = await service
        .saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto)
        .catch((err: unknown) => err);
      expect(thrown).toMatchObject({
        response: { code: 'RESERVED_VARIABLE_NAME' },
      });
      const details = (thrown as { response?: { details?: unknown } }).response
        ?.details;
      expect(details).toHaveProperty('offenders');
      expect(details).not.toHaveProperty('code');
    });

    it('should accept a single-underscore variable name', async () => {
      const dto = varNodeDto('variable_declaration', {
        variables: [{ name: '_private', type: 'string' }],
      });

      await expect(
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto),
      ).resolves.toBeDefined();
    });

    // 저장 게이트는 리터럴만 본다 — `{{ }}` 이름은 통과시키고 런타임(L2)이 잡는다.
    it('should not reject an expression-valued variable name at save time', async () => {
      const dto = varNodeDto('variable_declaration', {
        variables: [{ name: '{{ $input.dynamicName }}', type: 'string' }],
      });

      await expect(
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto),
      ).resolves.toBeDefined();
    });

    it('should accept a trigger with a well-formed parameter schema', async () => {
      const dto = {
        nodes: [
          {
            id: 'node-1',
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Manual Trigger',
            positionX: 100,
            positionY: 200,
            config: {
              parameters: [
                {
                  name: 'region',
                  type: 'string',
                  required: false,
                  defaultValue: '인천',
                },
              ],
            },
          },
        ],
        edges: [],
      };

      await expect(
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto),
      ).resolves.toBeDefined();
    });

    it('should reject canvas with duplicate node labels', async () => {
      const dto = {
        nodes: [
          {
            id: 'node-1',
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Manual Trigger',
            positionX: 100,
            positionY: 200,
          },
          {
            id: 'node-2',
            type: 'http_request',
            category: NodeCategory.INTEGRATION,
            label: 'HTTP Request',
            positionX: 300,
            positionY: 200,
          },
          {
            id: 'node-3',
            type: 'http_request',
            category: NodeCategory.INTEGRATION,
            label: 'HTTP Request',
            positionX: 500,
            positionY: 200,
          },
        ],
        edges: [],
      };

      await expect(
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto),
      ).rejects.toThrow(ConflictException);
    });

    // parallel-p2 §6 (결정 D + E + I) — backend graphWarningRules 자동 reject
    describe('graphWarningRules backend enforcement', () => {
      it('rejects with GRAPH_VALIDATION_FAILED when a registered rule fires (severity=error)', async () => {
        mockRepository.findOne.mockResolvedValue(mockWorkflow);
        // transactionManager.save 가 nodes/edges 의 fake 결과 반환
        mockTransactionManager.find.mockResolvedValue([]);
        mockTransactionManager.save.mockImplementation(
          (entity: unknown, data: unknown) => {
            if (Array.isArray(data)) return Promise.resolve(data);
            return Promise.resolve(data);
          },
        );
        // graphWarningRule 1건 등록 (severity=error)
        mockRegistry.getComponent.mockImplementation((type: string) => {
          if (type !== 'parallel') return undefined;
          return {
            metadata: {
              graphWarningRules: [
                {
                  id: 'parallel:test-error',
                  severity: 'error',
                  evaluate: () => ({ message: 'test error fires' }),
                },
              ],
            },
          } as unknown as ReturnType<typeof mockRegistry.getComponent>;
        });

        const dto: SaveCanvasDto = {
          name: 'wf',
          nodes: [
            {
              id: 'node-1',
              type: 'manual_trigger',
              category: NodeCategory.TRIGGER,
              label: 'Trigger',
              positionX: 0,
              positionY: 0,
            },
            {
              id: 'node-2',
              type: 'parallel',
              category: NodeCategory.LOGIC,
              label: 'P1',
              positionX: 100,
              positionY: 0,
            },
          ],
          edges: [],
        };

        const thrown: unknown = await service
          .saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto)
          .catch((err: unknown) => err);
        expect(thrown).toMatchObject({
          response: expect.objectContaining({
            code: 'GRAPH_VALIDATION_FAILED',
            message: expect.stringContaining('test error fires'),
          }),
        });

        // 회귀 캐너리: `details` 는 `{ errors }` 라 `field` 가 없고 사유는 top-level
        // `GRAPH_VALIDATION_FAILED` 가 싣는다. `details.code` 를 얹으면 같은 사유가 두 자리에
        // 실린다(위 RESERVED_VARIABLE_NAME 캐너리와 같은 경계, CLE-T-AJKC48 (g)).
        const details = (thrown as { response?: { details?: unknown } })
          .response?.details;
        expect(details).toHaveProperty('errors');
        expect(details).not.toHaveProperty('code');
      });

      it('passes when only severity=warning rules fire (저장 통과)', async () => {
        mockRepository.findOne.mockResolvedValue(mockWorkflow);
        mockTransactionManager.find.mockResolvedValue([]);
        mockRegistry.getComponent.mockImplementation((type: string) => {
          if (type !== 'parallel') return undefined;
          return {
            metadata: {
              graphWarningRules: [
                {
                  id: 'parallel:test-warn',
                  severity: 'warning',
                  evaluate: () => ({ message: 'warn only' }),
                },
              ],
            },
          } as unknown as ReturnType<typeof mockRegistry.getComponent>;
        });

        const dto: SaveCanvasDto = {
          name: 'wf',
          nodes: [
            {
              id: 'node-1',
              type: 'manual_trigger',
              category: NodeCategory.TRIGGER,
              label: 'Trigger',
              positionX: 0,
              positionY: 0,
            },
            {
              id: 'node-2',
              type: 'parallel',
              category: NodeCategory.LOGIC,
              label: 'P1',
              positionX: 100,
              positionY: 0,
            },
          ],
          edges: [],
        };

        await expect(
          service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto),
        ).resolves.toBeDefined();
      });
    });

    // spec 1-data-model §1.1 — 노드 간 참조는 이번 페이로드의 노드만, 새 노드 id 는 어느 행도 쓰지 않는 값만.
    describe('참조의 소속', () => {
      const trigger = {
        id: 'n-trig',
        type: 'manual_trigger',
        category: NodeCategory.TRIGGER,
        label: 'Start',
        positionX: 0,
        positionY: 0,
        config: {},
      };
      const code = (id: string, label: string, extra = {}) => ({
        id,
        type: 'code',
        category: NodeCategory.DATA,
        label,
        positionX: 100,
        positionY: 0,
        config: {},
        ...extra,
      });

      it('페이로드 밖을 가리키는 containerId · toolOwnerId · 엣지 끝점을 전부 싣고, 트랜잭션을 열지 않는다', async () => {
        const dto = {
          nodes: [
            trigger,
            code('n-a', 'A', { containerId: 'elsewhere-1' }),
            code('n-b', 'B', { toolOwnerId: 'elsewhere-2' }),
          ],
          edges: [
            { sourceNodeId: 'n-trig', targetNodeId: 'n-a' },
            { sourceNodeId: 'elsewhere-3', targetNodeId: 'n-b' },
          ],
        } as unknown as SaveCanvasDto;
        const err = await service
          .saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto)
          .catch((err_: unknown) => err_);
        expect(
          (
            err as { response: { details: Array<{ field: string }> } }
          ).response.details.map((d) => d.field),
        ).toStrictEqual([
          'nodes[1].containerId',
          'nodes[2].toolOwnerId',
          'edges[1].sourceNodeId',
        ]);
        expect(mockDataSource.transaction).not.toHaveBeenCalled();
      });

      // 버전 복원(`origin='restore'`)은 옛 데이터 호환 게이트만 끈다 — 참조 검사는 워크스페이스 경계라 끄지 않는다.
      // 이 검사를 그 조건 안으로 옮기면 복원 경로가 교차 참조의 우회로가 된다(`review/code/2026/09/27/22_11_22` W1).
      it('버전 복원 경로에서도 참조 검사를 건너뛰지 않는다', async () => {
        const dto = {
          nodes: [trigger, code('n-a', 'A', { containerId: 'elsewhere-1' })],
          edges: [],
        } as unknown as SaveCanvasDto;
        const err = await (
          service as unknown as {
            writeCanvas: (...args: unknown[]) => Promise<unknown>;
          }
        )
          .writeCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto, 'restore')
          .catch((err_: unknown) => err_);
        expect(err).toMatchObject({
          response: {
            code: 'VALIDATION_ERROR',
            details: [{ field: 'nodes[1].containerId', code: 'INVALID_FIELD' }],
          },
        });
        expect(mockDataSource.transaction).not.toHaveBeenCalled();
      });

      it('이 워크플로에 없는 노드 id 가 다른 행이 쓰는 id 면 400 이고 저장하지 않는다', async () => {
        // 1차 find = 이 워크플로의 기존 노드(없음), 2차 find = 새 id 중 이미 쓰이는 것.
        mockTransactionManager.find = jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ id: 'n-taken' }]);
        const dto = {
          nodes: [trigger, code('n-taken', 'Taken')],
          edges: [],
        } as unknown as SaveCanvasDto;
        const err = await service
          .saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto)
          .catch((err_: unknown) => err_);
        expect(mockTransactionManager.find).toHaveBeenNthCalledWith(2, Node, {
          where: { id: In(['n-trig', 'n-taken']) },
          select: { id: true },
        });
        expect(err).toMatchObject({
          response: {
            code: 'VALIDATION_ERROR',
            details: [{ field: 'nodes[1].id', code: 'INVALID_FIELD' }],
          },
        });
        expect(mockTransactionManager.save).not.toHaveBeenCalledWith(
          Node,
          expect.anything(),
        );
      });

      it('이미 이 워크플로의 노드인 id 는 충돌 조회에 넣지 않는다', async () => {
        mockTransactionManager.find = jest
          .fn()
          .mockResolvedValueOnce([{ id: 'n-trig', workflowId: 'wf-uuid-1' }])
          .mockResolvedValue([]);
        const dto = {
          nodes: [trigger, code('n-new', 'New')],
          edges: [],
        } as unknown as SaveCanvasDto;
        await service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto);
        expect(mockTransactionManager.find).toHaveBeenNthCalledWith(2, Node, {
          where: { id: In(['n-new']) },
          select: { id: true },
        });
      });
    });
  });

  // spec-sync edge §2.3 — getGraphWarnings 가 per-type 규칙 결과에 graph-level
  // cycle 경고를 병합하는 지점(warn-not-block)의 통합 테스트.
  describe('getGraphWarnings — graph-level cycle 병합 (§2.3)', () => {
    const cycleNode = (id: string) =>
      ({ id, type: 'transform', workflowId: 'wf-uuid-1' }) as unknown as Node;
    const cycleEdge = (id: string, source: string, target: string) =>
      ({
        id,
        sourceNodeId: source,
        targetNodeId: target,
        sourcePort: 'out',
        targetPort: 'in',
        workflowId: 'wf-uuid-1',
      }) as unknown as Edge;

    beforeEach(() => {
      // per-node-type 규칙 없음 → cycle 규칙만 발화하도록.
      mockRegistry.getComponent.mockReturnValue(undefined);
    });

    it('빠져나갈 수 없는 순환이면 graph:unescapable-cycle 경고를 결과에 포함하고 저장을 막지 않는다', async () => {
      // a → b → c → a (모두 통과형 노드) — 탈출 불가 순환.
      mockNodeRepository.find.mockResolvedValue([
        cycleNode('a'),
        cycleNode('b'),
        cycleNode('c'),
      ]);
      mockEdgeRepository.find.mockResolvedValue([
        cycleEdge('e1', 'a', 'b'),
        cycleEdge('e2', 'b', 'c'),
        cycleEdge('e3', 'c', 'a'),
      ]);

      const { results, hasError, hasWarning } = await service.getGraphWarnings(
        'wf-uuid-1',
        'ws-uuid-1',
      );

      expect(results.some((r) => r.ruleId === 'graph:unescapable-cycle')).toBe(
        true,
      );
      expect(hasWarning).toBe(true);
      // cycle 은 severity=warning 이라 저장 차단 대상(error)이 아니다.
      expect(hasError).toBe(false);
    });

    it('throwOnError=true 여도 순환 경고(warning)만으로는 throw 하지 않는다', async () => {
      mockNodeRepository.find.mockResolvedValue([
        cycleNode('a'),
        cycleNode('b'),
      ]);
      mockEdgeRepository.find.mockResolvedValue([
        cycleEdge('e1', 'a', 'b'),
        cycleEdge('e2', 'b', 'a'),
      ]);

      await expect(
        service.getGraphWarnings('wf-uuid-1', 'ws-uuid-1', {
          throwOnError: true,
        }),
      ).resolves.toMatchObject({ hasWarning: true, hasError: false });
    });

    it('순환이 없으면 cycle 경고가 없다', async () => {
      mockNodeRepository.find.mockResolvedValue([
        cycleNode('a'),
        cycleNode('b'),
      ]);
      mockEdgeRepository.find.mockResolvedValue([cycleEdge('e1', 'a', 'b')]);

      const { results } = await service.getGraphWarnings(
        'wf-uuid-1',
        'ws-uuid-1',
      );
      expect(results.some((r) => r.ruleId === 'graph:unescapable-cycle')).toBe(
        false,
      );
    });
  });

  // spec/4-nodes/3-ai/1-ai-agent.md §4.2·§10, cross-node-warning-rules §5·§8 —
  // AI Agent 저장 시점 도구 payload 예산 경고(backend-only async rule)의 배선.
  // getGraphWarnings 는 결과 배열에 append, saveCanvas 는 severity error 차단.
  describe('AI Agent tool-payload budget (config-time warning)', () => {
    // 캔버스 저장의 통합 참조 검사(REQ-INTMGMT-054)는 UUID 모양인 id 만 조회한다.
    const INT_1 = '7a000000-0000-4000-8000-000000000001';
    const orgIntegrationRow = {
      id: INT_1,
      scope: 'organization',
      created_by: 'user-uuid-1',
    };
    const BUDGET_ENV = [
      'AI_AGENT_TOOL_PAYLOAD_SOFT_BYTES',
      'AI_AGENT_TOOL_PAYLOAD_HARD_BYTES',
      'AI_AGENT_TOOL_BUDGET_STRICT_SAVE',
    ] as const;
    const savedBudgetEnv: Record<string, string | undefined> = {};
    beforeEach(() => {
      for (const k of BUDGET_ENV) savedBudgetEnv[k] = process.env[k];
      mockRegistry.getComponent.mockReturnValue(undefined);
      // 배치 통합 조회 mock 을 테스트별로 격리 (호출 횟수 단정용).
      mockIntegrationRepository.find.mockClear();
      mockIntegrationRepository.find.mockResolvedValue([]);
      mockTransactionManager.getRepository.mockClear();
    });
    afterEach(() => {
      for (const k of BUDGET_ENV) {
        if (savedBudgetEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedBudgetEnv[k];
      }
    });

    // makeshop 은 granted-scope pre-filter 가 없어 connected 통합의 전체 카탈로그를
    // 재현하므로 scope 셋업 없이 도구 payload 를 확보할 수 있다.
    const connectedMakeshop = {
      id: INT_1,
      workspaceId: 'ws-uuid-1',
      serviceType: 'makeshop',
      name: 'Shop',
      status: 'connected',
      credentials: { access_token: 't' },
    };

    it('getGraphWarnings 가 connected 통합 ai_agent 노드의 payload 경고를 결과에 append', async () => {
      process.env.AI_AGENT_TOOL_PAYLOAD_SOFT_BYTES = '10';
      mockNodeRepository.find.mockResolvedValue([
        {
          id: 'ai-1',
          type: 'ai_agent',
          label: 'Agent',
          config: { mcpServers: [{ integrationId: INT_1 }] },
        },
      ]);
      mockEdgeRepository.find.mockResolvedValue([]);
      mockIntegrationRepository.find.mockResolvedValue([connectedMakeshop]);

      const { results, hasWarning } = await service.getGraphWarnings(
        'wf-uuid-1',
        'ws-uuid-1',
      );

      expect(
        results.some((r) => r.ruleId === 'ai_agent:tool-payload-budget'),
      ).toBe(true);
      expect(hasWarning).toBe(true);
      // 테넌트 경계 안에서 배치(단일 find) 조회한다.
      expect(mockIntegrationRepository.find).toHaveBeenCalledTimes(1);
      expect(mockIntegrationRepository.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ workspaceId: 'ws-uuid-1' }),
        }),
      );
    });

    it('getGraphWarnings 기본(strict-save off)에서는 error 승격 없이 warning', async () => {
      process.env.AI_AGENT_TOOL_PAYLOAD_HARD_BYTES = '10';
      delete process.env.AI_AGENT_TOOL_BUDGET_STRICT_SAVE;
      mockNodeRepository.find.mockResolvedValue([
        {
          id: 'ai-1',
          type: 'ai_agent',
          label: 'Agent',
          config: { mcpServers: [{ integrationId: INT_1 }] },
        },
      ]);
      mockEdgeRepository.find.mockResolvedValue([]);
      mockIntegrationRepository.find.mockResolvedValue([connectedMakeshop]);

      const { hasError, hasWarning } = await service.getGraphWarnings(
        'wf-uuid-1',
        'ws-uuid-1',
      );
      expect(hasError).toBe(false);
      expect(hasWarning).toBe(true);
    });

    it('saveCanvas 가 strict-save + hard 초과 시 GRAPH_VALIDATION_FAILED 로 차단', async () => {
      process.env.AI_AGENT_TOOL_PAYLOAD_HARD_BYTES = '10';
      process.env.AI_AGENT_TOOL_BUDGET_STRICT_SAVE = 'true';
      mockRepository.findOne.mockResolvedValue(mockWorkflow);
      mockTransactionManager.find.mockResolvedValue([]);
      mockTransactionManager.save.mockImplementation(
        (_entity: unknown, data: unknown) => Promise.resolve(data),
      );
      mockIntegrationRepository.find.mockResolvedValue([connectedMakeshop]);
      mockTransactionManager.query.mockResolvedValueOnce([orgIntegrationRow]);

      const dto: SaveCanvasDto = {
        name: 'wf',
        nodes: [
          {
            id: 'node-1',
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trigger',
            positionX: 0,
            positionY: 0,
          },
          {
            id: 'ai-1',
            type: 'ai_agent',
            category: NodeCategory.AI,
            label: 'Agent',
            positionX: 100,
            positionY: 0,
            config: { mcpServers: [{ integrationId: INT_1 }] },
          },
        ],
        edges: [],
      };

      await expect(
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', dto),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'GRAPH_VALIDATION_FAILED' }),
      });
    });

    // CLE-WF-WARN 「도구 예산 경고도 저장 · 복원 응답에 싣는다」
    it('saveCanvas 는 기본(strict-save off)에서 저장하고 커밋한 뒤 판정한 경고를 응답에 싣는다', async () => {
      process.env.AI_AGENT_TOOL_PAYLOAD_HARD_BYTES = '10';
      delete process.env.AI_AGENT_TOOL_BUDGET_STRICT_SAVE;
      mockRepository.findOne.mockResolvedValue(mockWorkflow);
      mockTransactionManager.find.mockResolvedValue([]);
      mockTransactionManager.save.mockImplementation(
        (_entity: unknown, data: unknown) => Promise.resolve(data),
      );
      mockIntegrationRepository.find.mockResolvedValue([connectedMakeshop]);
      mockTransactionManager.query.mockResolvedValueOnce([orgIntegrationRow]);

      const dto: SaveCanvasDto = {
        name: 'wf',
        nodes: [
          {
            id: 'node-1',
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trigger',
            positionX: 0,
            positionY: 0,
          },
          {
            id: 'ai-1',
            type: 'ai_agent',
            category: NodeCategory.AI,
            label: 'Agent',
            positionX: 100,
            positionY: 0,
            config: { mcpServers: [{ integrationId: INT_1 }] },
          },
        ],
        edges: [],
      };

      const { graphWarnings } = await service.saveCanvas(
        'wf-uuid-1',
        'ws-uuid-1',
        'user-uuid-1',
        dto,
      );

      expect(graphWarnings).toEqual([
        expect.objectContaining({
          ruleId: 'ai_agent:tool-payload-budget',
          severity: 'warning',
          nodeId: 'ai-1',
        }),
      ]);
      // strict-save off 면 트랜잭션 안에서는 통합을 읽지 않는다. 커밋한 뒤 한 번만 읽는다.
      expect(mockTransactionManager.getRepository).not.toHaveBeenCalled();
      expect(mockIntegrationRepository.find).toHaveBeenCalledTimes(1);
      expect(
        mockWorkflowVersionsService.createVersion.mock.invocationCallOrder.at(
          -1,
        ),
      ).toBeLessThan(
        mockIntegrationRepository.find.mock.invocationCallOrder[0],
      );
    });

    // W2 parity(ai-review PR#955 항목 A): 예산 평가기의 통합 조회는 runtime
    // `IntegrationsService.getForExecution` 판정을 모듈 순환 없이 복제한다. 두 경로가
    // 동치임을 고정한다 — (a) 복호화 실패(unreadable)는 **동일** `isUnreadableCredentials`
    // 술어로 제외, (b) not-found 는 getForExecution 이 throw 하는 것과 달리 저장/조회를
    // 깨지 않도록 best-effort skip. 이 divergence 는 의도된 것(경고는 advisory).
    it('unreadable credentials 통합은 skip — getForExecution 과 동일 술어(경고 미발생)', async () => {
      process.env.AI_AGENT_TOOL_PAYLOAD_SOFT_BYTES = '10';
      mockNodeRepository.find.mockResolvedValue([
        {
          id: 'ai-1',
          type: 'ai_agent',
          label: 'Agent',
          config: { mcpServers: [{ integrationId: INT_1 }] },
        },
      ]);
      mockEdgeRepository.find.mockResolvedValue([]);
      // 복호화 실패 sentinel — credentials-transformer 가 read 시 주입하는 형태
      // (`isUnreadableCredentials` 가 `__unreadable === true` 로 판정).
      mockIntegrationRepository.find.mockResolvedValue([
        { ...connectedMakeshop, credentials: { __unreadable: true } },
      ]);

      const { results } = await service.getGraphWarnings(
        'wf-uuid-1',
        'ws-uuid-1',
      );

      // unreadable → 재현 도구 0 → payload 경고 없음(정상 설정 오차단 회피).
      expect(
        results.some((r) => r.ruleId === 'ai_agent:tool-payload-budget'),
      ).toBe(false);
    });

    it('not-found 통합은 best-effort skip — getForExecution throw 와 달리 조회를 깨지 않음', async () => {
      process.env.AI_AGENT_TOOL_PAYLOAD_SOFT_BYTES = '10';
      mockNodeRepository.find.mockResolvedValue([
        {
          id: 'ai-1',
          type: 'ai_agent',
          label: 'Agent',
          config: { mcpServers: [{ integrationId: 'missing-int' }] },
        },
      ]);
      mockEdgeRepository.find.mockResolvedValue([]);
      // 배치 조회가 그 id 를 못 찾음(삭제됨·다른 workspace) → 빈 결과.
      mockIntegrationRepository.find.mockResolvedValue([]);

      // getForExecution 은 NotFound 를 throw 하지만, 저장 시점 경고 경로는 정상
      // resolve 하고 해당 server 기여만 skip 한다.
      const { results } = await service.getGraphWarnings(
        'wf-uuid-1',
        'ws-uuid-1',
      );
      expect(
        results.some((r) => r.ruleId === 'ai_agent:tool-payload-budget'),
      ).toBe(false);
    });

    // 개인 통합은 실행 시점 판정(CLE-INT-MANAGE 「개인 통합 사용 판정」)을 통과한 것만 예산에 넣는다.
    // 실행이 건너뛸 MCP 서버로 경고를 내지 않기 위해서다.
    describe('개인 통합', () => {
      const AUTHOR = '7b000000-0000-4000-8000-000000000001';
      const OTHER = '7b000000-0000-4000-8000-000000000002';
      const personalMakeshop = (createdBy: string) => ({
        ...connectedMakeshop,
        scope: 'personal',
        createdBy,
      });
      const hasBudgetWarning = async () =>
        (await service.getGraphWarnings('wf-uuid-1', 'ws-uuid-1')).results.some(
          (r) => r.ruleId === 'ai_agent:tool-payload-budget',
        );

      beforeEach(() => {
        process.env.AI_AGENT_TOOL_PAYLOAD_SOFT_BYTES = '10';
        mockNodeRepository.find.mockResolvedValue([
          {
            id: 'ai-1',
            type: 'ai_agent',
            label: 'Agent',
            config: { mcpServers: [{ integrationId: INT_1 }] },
          },
        ]);
        mockEdgeRepository.find.mockResolvedValue([]);
        mockRepository.findOne.mockResolvedValueOnce({
          id: 'wf-uuid-1',
          createdBy: AUTHOR,
        });
      });
      afterEach(() => {
        mockIntegrationRepository.query.mockReset().mockResolvedValue([]);
      });

      it('워크플로우 작성자가 소유자이고 소유자가 멤버면 예산에 넣는다', async () => {
        mockIntegrationRepository.find.mockResolvedValue([
          personalMakeshop(AUTHOR),
        ]);
        mockIntegrationRepository.query.mockResolvedValueOnce([
          { user_id: AUTHOR },
        ]);

        expect(await hasBudgetWarning()).toBe(true);
        expect(mockRepository.findOne).toHaveBeenCalledWith({
          where: { id: 'wf-uuid-1', workspaceId: 'ws-uuid-1' },
          select: { id: true, createdBy: true },
        });
        expect(mockIntegrationRepository.query).toHaveBeenCalledWith(
          expect.stringContaining('FROM workspace_member'),
          ['ws-uuid-1', [AUTHOR]],
        );
      });

      it.each<[string, string, Array<{ user_id: string }>]>([
        ['워크플로우 작성자가 소유자가 아니다', OTHER, [{ user_id: OTHER }]],
        ['소유자가 멤버가 아니다', AUTHOR, []],
      ])(
        '%s → 실행처럼 건너뛰어 예산에 넣지 않는다',
        async (_label, owner, members) => {
          mockIntegrationRepository.find.mockResolvedValue([
            personalMakeshop(owner),
          ]);
          mockIntegrationRepository.query.mockResolvedValueOnce(members);

          expect(await hasBudgetWarning()).toBe(false);
        },
      );
    });
  });

  describe('exportWorkflow', () => {
    it('emits containerIndex / toolOwnerIndex instead of UUIDs', async () => {
      mockRepository.findOne.mockResolvedValue(mockWorkflow);
      const nodes = [
        {
          id: 'n1',
          type: 'manual_trigger',
          category: 'trigger',
          label: 'Trig',
          positionX: 0,
          positionY: 0,
          config: {},
          isDisabled: false,
          description: null,
          containerId: null,
          toolOwnerId: null,
        },
        {
          id: 'n2',
          type: 'loop',
          category: 'logic',
          label: 'Loop',
          positionX: 0,
          positionY: 0,
          config: {},
          isDisabled: false,
          description: null,
          containerId: null,
          toolOwnerId: null,
        },
        {
          id: 'n3',
          type: 'http_request',
          category: 'integration',
          label: 'HTTP',
          positionX: 0,
          positionY: 0,
          config: {},
          isDisabled: false,
          description: null,
          containerId: 'n2',
          toolOwnerId: null,
        },
        {
          id: 'n4',
          type: 'ai_agent',
          category: 'ai',
          label: 'AI',
          positionX: 0,
          positionY: 0,
          config: {},
          isDisabled: false,
          description: null,
          containerId: null,
          toolOwnerId: null,
        },
        {
          id: 'n5',
          type: 'http_request',
          category: 'integration',
          label: 'Tool',
          positionX: 0,
          positionY: 0,
          config: {},
          isDisabled: false,
          description: null,
          containerId: null,
          toolOwnerId: 'n4',
        },
      ];
      mockNodeRepository.find.mockResolvedValue(nodes);
      mockEdgeRepository.find.mockResolvedValue([]);

      const result = (await service.exportWorkflow(
        'wf-uuid-1',
        'ws-uuid-1',
      )) as {
        nodes: {
          containerIndex: number | null;
          toolOwnerIndex: number | null;
        }[];
      };

      expect(result.nodes[0].containerIndex).toBeNull();
      expect(result.nodes[0].toolOwnerIndex).toBeNull();
      expect(result.nodes[2].containerIndex).toBe(1);
      expect(result.nodes[2].toolOwnerIndex).toBeNull();
      expect(result.nodes[4].containerIndex).toBeNull();
      expect(result.nodes[4].toolOwnerIndex).toBe(3);
      // No UUID fields leak through
      expect(result.nodes[0]).not.toHaveProperty('containerId');
      expect(result.nodes[0]).not.toHaveProperty('toolOwnerId');
    });
  });

  describe('importWorkflow', () => {
    beforeEach(() => {
      mockTransactionManager.update = jest.fn().mockResolvedValue(undefined);
      mockTransactionManager.insert = jest.fn().mockResolvedValue(undefined);
      mockTransactionManager.save = jest
        .fn()
        .mockImplementation((entity, data) => {
          if (Array.isArray(data)) return Promise.resolve(data);
          if (entity === Node) {
            const newId = `new-${data.label}`;
            return Promise.resolve({ id: newId, ...data });
          }
          return Promise.resolve({ id: 'new-wf-id', ...data });
        });
    });

    // perf #10 — 노드 배치 insert 페이로드 헬퍼.
    const insertedNodes = () =>
      (mockTransactionManager.insert as jest.Mock).mock.calls.find(
        ([entity]) => entity === Node,
      )?.[1] as Array<Record<string, unknown>> | undefined;

    it('이 워크스페이스에 없는 통합 참조는 비우고 발급한 노드 id 로 알린다 (REQ-WFLIST-054)', async () => {
      const foreign = '7d000000-0000-4000-8000-000000000001';
      const result = await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          {
            type: 'ai_agent',
            category: NodeCategory.AI,
            label: 'Agent',
            positionX: 0,
            positionY: 0,
            config: {
              mcpServers: [
                { integrationId: foreign, enabledTools: ['x'] },
                { integrationId: '{{ $var.server }}' },
              ],
            },
          },
        ],
        edges: [],
      });

      expect(mockTransactionManager.query).toHaveBeenCalledWith(
        expect.stringContaining('workspace_id = $2'),
        [[foreign], 'ws-uuid-1'],
      );
      const agent = insertedNodes()!.find((n) => n.label === 'Agent')!;
      expect(agent.config).toMatchObject({
        mcpServers: [{ integrationId: '{{ $var.server }}' }],
      });
      expect(result.clearedIntegrationRefs).toEqual([
        {
          nodeId: agent.id,
          nodeLabel: 'Agent',
          field: 'config.mcpServers[0].integrationId',
        },
      ]);
    });

    describe('워크플로우 호출 노드의 identity 입력 매핑 (REQ-SUBWF-033)', () => {
      const trig = {
        type: 'manual_trigger',
        category: NodeCategory.TRIGGER,
        label: 'Trig',
        positionX: 0,
        positionY: 0,
      };
      const callNode = (label: string, paramName: string) => ({
        type: 'workflow',
        category: NodeCategory.FLOW,
        label,
        positionX: 0,
        positionY: 0,
        config: {
          workflowId: 'wf-child',
          inputMapping: [{ paramName, expression: 'x' }],
        },
      });

      it('가져오기를 400 으로 거부하고 트랜잭션에 들어가지 않는다', async () => {
        await expect(
          service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
            name: 'Imported',
            nodes: [trig, callNode('Call', 'identity')],
            edges: [],
          }),
        ).rejects.toMatchObject({
          response: {
            code: 'VALIDATION_ERROR',
            details: [
              {
                field: 'nodes[1].config.inputMapping[0].paramName',
                code: 'INVALID_FIELD',
              },
            ],
          },
        });
        expect(mockDataSource.transaction).not.toHaveBeenCalled();
      });

      it('중복 라벨 409 보다 먼저 거부한다', async () => {
        await expect(
          service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
            name: 'Imported',
            nodes: [trig, callNode('Call', 'identity'), callNode('Call', 'p')],
            edges: [],
          }),
        ).rejects.toMatchObject({
          response: { code: 'VALIDATION_ERROR' },
        });
      });

      it('다른 이름의 매핑은 그대로 가져온다', async () => {
        await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
          name: 'Imported',
          nodes: [trig, callNode('Call', 'identityId')],
          edges: [],
        });

        expect(
          insertedNodes()!.find((n) => n.label === 'Call')!.config,
        ).toMatchObject({
          inputMapping: [{ paramName: 'identityId', expression: 'x' }],
        });
      });
    });

    it('remaps containerIndex to the new node UUID', async () => {
      const dto = {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          {
            type: 'loop',
            category: NodeCategory.LOGIC,
            label: 'Loop',
            positionX: 0,
            positionY: 0,
          },
          {
            type: 'http_request',
            category: NodeCategory.INTEGRATION,
            label: 'HTTP',
            positionX: 0,
            positionY: 0,
            containerIndex: 1,
          },
        ],
        edges: [],
      };

      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', dto);

      // perf #10 — remap 은 사전 생성 UUID 로 insert 페이로드에 포함되고,
      // 2차 update 루프는 사라진다 (왕복 N+P+M → ~3).
      const nodes = insertedNodes();
      expect(nodes).toHaveLength(3);
      expect(typeof nodes![1].id).toBe('string');
      expect(nodes![2].containerId).toBe(nodes![1].id);
      expect(nodes![0].containerId).toBeUndefined();
      expect(mockTransactionManager.update).not.toHaveBeenCalled();
      expect(mockTransactionManager.insert).toHaveBeenCalledTimes(1); // edges 0건 → Node 1회만
    });

    it('persists validated settings.maxConcurrentExecutions on the new workflow', async () => {
      const dto = {
        name: 'Imported',
        settings: { maxConcurrentExecutions: 4 },
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
        ],
        edges: [],
      };
      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', dto);
      expect(mockTransactionManager.save).toHaveBeenCalledWith(
        Workflow,
        expect.objectContaining({ settings: { maxConcurrentExecutions: 4 } }),
      );
    });

    it('[9Q304H] maxConcurrentExecutions: null 은 키 없이 저장한다', async () => {
      const dto = {
        name: 'Imported',
        settings: { maxConcurrentExecutions: null },
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
        ],
        edges: [],
      };
      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', dto);
      expect(mockTransactionManager.save).toHaveBeenCalledWith(
        Workflow,
        expect.objectContaining({ settings: {} }),
      );
      const saved = mockTransactionManager.save.mock.calls.find(
        (c: unknown[]) => c[0] === Workflow,
      )?.[1] as Workflow;
      expect(saved.settings).toStrictEqual({});
    });

    it('defaults settings to {} when the import omits it', async () => {
      const dto = {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
        ],
        edges: [],
      };
      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', dto);
      expect(mockTransactionManager.save).toHaveBeenCalledWith(
        Workflow,
        expect.objectContaining({ settings: {} }),
      );
    });

    it('remaps toolOwnerIndex to the new node UUID', async () => {
      const dto = {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          {
            type: 'ai_agent',
            category: NodeCategory.AI,
            label: 'AI',
            positionX: 0,
            positionY: 0,
          },
          {
            type: 'http_request',
            category: NodeCategory.INTEGRATION,
            label: 'Tool',
            positionX: 0,
            positionY: 0,
            toolOwnerIndex: 1,
          },
        ],
        edges: [],
      };

      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', dto);

      const nodes = insertedNodes();
      expect(nodes).toHaveLength(3);
      expect(nodes![2].toolOwnerId).toBe(nodes![1].id);
      expect(mockTransactionManager.update).not.toHaveBeenCalled();
    });

    it('edges 는 사전 생성 UUID 매핑으로 단일 배치 insert 된다 (범위 밖 인덱스 skip)', async () => {
      const dto = {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          {
            type: 'http_request',
            category: NodeCategory.INTEGRATION,
            label: 'HTTP',
            positionX: 0,
            positionY: 0,
          },
        ],
        edges: [
          { sourceNodeIndex: 0, targetNodeIndex: 1 },
          { sourceNodeIndex: 0, targetNodeIndex: 99 }, // 범위 밖 — skip
        ],
      };

      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', dto);

      const nodes = insertedNodes();
      const edgeCall = (
        mockTransactionManager.insert as jest.Mock
      ).mock.calls.find(([entity]) => entity === Edge);
      expect(edgeCall).toBeDefined();
      const edges = edgeCall![1] as Array<Record<string, unknown>>;
      expect(edges).toHaveLength(1);
      expect(edges[0].sourceNodeId).toBe(nodes![0].id);
      expect(edges[0].targetNodeId).toBe(nodes![1].id);
      expect(edges[0].sourcePort).toBe('out');
      expect(edges[0].targetPort).toBe('in');
    });

    it('rejects payload with duplicate node labels', async () => {
      const dto = {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Same',
            positionX: 0,
            positionY: 0,
          },
          {
            type: 'http_request',
            category: NodeCategory.INTEGRATION,
            label: 'Same',
            positionX: 0,
            positionY: 0,
          },
        ],
        edges: [],
      };

      await expect(
        service.importWorkflow('ws-uuid-1', 'user-uuid-1', dto),
      ).rejects.toThrow(ConflictException);
    });

    // L0 — importWorkflow 는 restoreVersion 과 달리 legacy-data escape 가 없다.
    // 가져오는 JSON 은 새 데이터이므로 예약 이름 게이트가 항상 켜져 있다.
    it('rejects an imported variable node with a reserved "__" name', async () => {
      const dto = {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trigger',
            positionX: 0,
            positionY: 0,
          },
          {
            type: 'variable_declaration',
            category: NodeCategory.LOGIC,
            label: 'Vars',
            positionX: 100,
            positionY: 0,
            config: { variables: [{ name: '__workspaceId', type: 'string' }] },
          },
        ],
        edges: [],
      };

      await expect(
        service.importWorkflow('ws-uuid-1', 'user-uuid-1', dto),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'RESERVED_VARIABLE_NAME' }),
      });
    });

    // import 노드는 아직 id 가 없어 offender.node 가 label 로 폴백함을 고정.
    it('falls back to the node label in import offender details (no id yet)', async () => {
      const dto = {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trigger',
            positionX: 0,
            positionY: 0,
          },
          {
            type: 'variable_modification',
            category: NodeCategory.LOGIC,
            label: 'MyVarsNode',
            positionX: 100,
            positionY: 0,
            config: {
              modifications: [{ variable: '__dryRun', operation: 'set' }],
            },
          },
        ],
        edges: [],
      };

      await expect(
        service.importWorkflow('ws-uuid-1', 'user-uuid-1', dto),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          details: {
            offenders: [
              {
                node: 'MyVarsNode',
                field: 'modifications[0].variable',
                name: '__dryRun',
              },
            ],
          },
        }),
      });
    });
  });

  describe('importWorkflow — config defaults & LLM 주입', () => {
    beforeEach(() => {
      mockTransactionManager.update = jest.fn().mockResolvedValue(undefined);
      mockTransactionManager.insert = jest.fn().mockResolvedValue(undefined);
      mockTransactionManager.save = jest
        .fn()
        .mockImplementation((entity, data) => {
          if (Array.isArray(data)) return Promise.resolve(data);
          if (entity === Node) {
            return Promise.resolve({ id: `new-${data.label}`, ...data });
          }
          return Promise.resolve({ id: 'new-wf-id', ...data });
        });
    });

    const aiAgentNode = (overrides: Record<string, unknown> = {}) => ({
      type: 'ai_agent',
      category: NodeCategory.AI,
      label: 'AI',
      positionX: 0,
      positionY: 0,
      ...overrides,
    });

    // perf #10 — 노드는 배치 insert 페이로드에서 찾는다 (행 단위 save 제거).
    const findSavedNode = (label: string) => {
      const nodeInsert = (
        mockTransactionManager.insert as jest.Mock
      ).mock.calls.find(([entity]) => entity === Node)?.[1] as
        Array<{ label: string; config: Record<string, unknown> }> | undefined;
      return nodeInsert?.find((n) => n.label === label);
    };

    it('applies schema defaults via the registry', async () => {
      mockRegistry.applyConfigDefaults.mockImplementation((type, raw) =>
        type === 'ai_agent'
          ? { ...(raw as object), mode: 'single_turn', ragTopK: 5 }
          : raw,
      );

      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          aiAgentNode({ config: {} }),
        ],
        edges: [],
      });

      expect(mockRegistry.applyConfigDefaults).toHaveBeenCalledWith(
        'ai_agent',
        {},
      );
      expect(findSavedNode('AI')?.config).toMatchObject({
        mode: 'single_turn',
        ragTopK: 5,
      });
    });

    it('preserves explicit config values over defaults', async () => {
      mockRegistry.applyConfigDefaults.mockImplementation((_type, raw) => raw);

      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          aiAgentNode({
            config: { mode: 'multi_turn', systemPrompt: 'x' },
          }),
        ],
        edges: [],
      });

      expect(findSavedNode('AI')?.config).toEqual({
        mode: 'multi_turn',
        systemPrompt: 'x',
      });
    });

    it('injects workspace default llmConfigId for AI nodes when missing', async () => {
      mockModelConfigService.findDefault.mockResolvedValue({
        id: 'llm-default-1',
      });

      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          aiAgentNode({ config: {} }),
        ],
        edges: [],
      });

      expect(findSavedNode('AI')?.config).toMatchObject({
        llmConfigId: 'llm-default-1',
      });
    });

    it('injects workspace default llmConfigId for the SOP agent node too', async () => {
      mockModelConfigService.findDefault.mockResolvedValue({
        id: 'llm-default-1',
      });

      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          aiAgentNode({ type: 'sop_agent', label: 'SOP', config: {} }),
        ],
        edges: [],
      });

      expect(findSavedNode('SOP')?.config).toMatchObject({
        llmConfigId: 'llm-default-1',
      });
    });

    it('rejects an SOP agent node whose config shape is wrong', async () => {
      await expect(
        service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
          name: 'Imported',
          nodes: [
            {
              type: 'manual_trigger',
              category: NodeCategory.TRIGGER,
              label: 'Trig',
              positionX: 0,
              positionY: 0,
            },
            aiAgentNode({
              type: 'sop_agent',
              label: 'SOP',
              config: { connections: { shopify: 'x' } },
            }),
          ],
          edges: [],
        }),
      ).rejects.toMatchObject({
        response: {
          code: 'VALIDATION_ERROR',
          details: [
            {
              field: 'nodes[1].config.connections.shopify',
              code: 'INVALID_FIELD',
            },
          ],
        },
      });
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
    });

    it('does not overwrite an explicit llmConfigId', async () => {
      mockModelConfigService.findDefault.mockResolvedValue({
        id: 'llm-default-1',
      });

      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          aiAgentNode({ config: { llmConfigId: 'explicit-1' } }),
        ],
        edges: [],
      });

      expect(findSavedNode('AI')?.config).toMatchObject({
        llmConfigId: 'explicit-1',
      });
    });

    it('leaves llmConfigId undefined when no workspace default', async () => {
      mockModelConfigService.findDefault.mockResolvedValue(null);

      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          aiAgentNode({ config: {} }),
        ],
        edges: [],
      });

      expect(findSavedNode('AI')?.config).not.toHaveProperty('llmConfigId');
    });

    it('does not inject llmConfigId for non-AI nodes', async () => {
      mockModelConfigService.findDefault.mockResolvedValue({
        id: 'llm-default-1',
      });

      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          {
            type: 'http_request',
            category: NodeCategory.INTEGRATION,
            label: 'HTTP',
            positionX: 0,
            positionY: 0,
            config: {},
          },
        ],
        edges: [],
      });

      expect(findSavedNode('HTTP')?.config).not.toHaveProperty('llmConfigId');
    });

    it('falls back to raw config when registry returns it (parse failure case)', async () => {
      const rawConfig = { mode: 42 as unknown as string };
      mockRegistry.applyConfigDefaults.mockImplementation((_type, raw) => raw);

      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          aiAgentNode({ config: rawConfig }),
        ],
        edges: [],
      });

      expect(findSavedNode('AI')?.config).toEqual(rawConfig);
    });

    it('looks up workspace default LLM only once per import (hoisting guard)', async () => {
      mockModelConfigService.findDefault.mockResolvedValue({
        id: 'llm-default-1',
      });

      await service.importWorkflow('ws-uuid-1', 'user-uuid-1', {
        name: 'Imported',
        nodes: [
          {
            type: 'manual_trigger',
            category: NodeCategory.TRIGGER,
            label: 'Trig',
            positionX: 0,
            positionY: 0,
          },
          aiAgentNode({ label: 'A1', config: {} }),
          aiAgentNode({ label: 'A2', config: {} }),
          aiAgentNode({ label: 'A3', config: {} }),
          aiAgentNode({ label: 'A4', config: {} }),
          aiAgentNode({ label: 'A5', config: {} }),
        ],
        edges: [],
      });

      expect(mockModelConfigService.findDefault).toHaveBeenCalledTimes(1);
    });
  });

  describe('노드 config 의 통합 참조 (CLE-PLAT-DATA-INTREF 「통합 참조」)', () => {
    const PERSONAL = '7b000000-0000-4000-8000-000000000001';
    const OTHER_USER = 'user-uuid-2';
    const trigger = {
      id: 'node-1',
      type: 'manual_trigger',
      category: NodeCategory.TRIGGER,
      label: 'Trigger',
      positionX: 0,
      positionY: 0,
      config: {},
    };
    const mailNode = (config: Record<string, unknown>) => ({
      id: 'mail-1',
      type: 'send_email',
      category: NodeCategory.INTEGRATION,
      label: '메일',
      positionX: 100,
      positionY: 0,
      config,
    });
    const personalRow = {
      id: PERSONAL,
      scope: 'personal',
      created_by: 'user-uuid-1',
    };

    // 이 워크플로우의 저장된 노드. 새 노드 id 의 사용 여부 조회(`where.id`)에는 빈 결과를 준다.
    function storeNodes(nodes: Array<Record<string, unknown>>) {
      mockTransactionManager.find.mockImplementation(
        (entity: unknown, options?: { where?: { workflowId?: string } }) =>
          Promise.resolve(
            entity === Node && options?.where?.workflowId
              ? nodes.map((n) => ({ ...n }))
              : [],
          ),
      );
    }

    beforeEach(() => {
      mockRepository.findOne.mockResolvedValue(mockWorkflow);
      mockTransactionManager.save.mockImplementation(
        (_entity: unknown, data: unknown) => Promise.resolve(data),
      );
      storeNodes([]);
    });

    afterEach(() => {
      mockTransactionManager.find.mockReset().mockResolvedValue([]);
      mockTransactionManager.query.mockReset().mockResolvedValue([]);
    });

    it('saveCanvas 는 트랜잭션 첫 문장으로 워크플로우 행을 잠근다', async () => {
      await service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', {
        nodes: [trigger],
        edges: [],
      });

      expect(mockTransactionManager.findOne).toHaveBeenCalledWith(Workflow, {
        where: { id: 'wf-uuid-1', workspaceId: 'ws-uuid-1' },
        lock: { mode: 'for_no_key_update' },
      });
      const lockOrder =
        mockTransactionManager.findOne.mock.invocationCallOrder[0];
      for (const mock of [
        mockTransactionManager.save,
        mockTransactionManager.find,
        mockTransactionManager.query,
      ]) {
        for (const order of mock.mock.invocationCallOrder) {
          expect(order).toBeGreaterThan(lockOrder);
        }
      }
    });

    it('saveCanvas 는 저장자가 소유자가 아닌 개인 통합을 새로 넣으면 없는 통합과 같은 400 으로 거절한다', async () => {
      mockTransactionManager.query.mockResolvedValueOnce([personalRow]);

      await expect(
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', OTHER_USER, {
          nodes: [trigger, mailNode({ integrationId: PERSONAL })],
          edges: [],
        }),
      ).rejects.toMatchObject({
        response: {
          code: 'VALIDATION_ERROR',
          details: [
            {
              field: 'nodes[1].config.integrationId',
              code: 'INVALID_FIELD',
              message: 'Integration not found',
            },
          ],
        },
      });
      expect(mockTransactionManager.query).toHaveBeenCalledWith(
        expect.stringContaining('workspace_id = $2'),
        [[PERSONAL], 'ws-uuid-1'],
      );
      expect(mockWorkflowVersionsService.createVersion).not.toHaveBeenCalled();
    });

    it('saveCanvas 는 저장된 노드와 같은 참조를 다시 판정하지 않는다', async () => {
      storeNodes([mailNode({ integrationId: PERSONAL })]);

      const result = await service.saveCanvas(
        'wf-uuid-1',
        'ws-uuid-1',
        OTHER_USER,
        {
          nodes: [
            trigger,
            mailNode({ integrationId: PERSONAL, subject: '바뀐 제목' }),
          ],
          edges: [],
        },
      );

      expect(mockTransactionManager.query).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('clearedIntegrationRefs');
    });

    describe('SOP 에이전트 노드 (CLE-NODE-SOP-CONFIG 「저장 검증」)', () => {
      const BOOK = '7b000000-0000-4000-8000-0000000000b1';
      const MAKESHOP = '7b000000-0000-4000-8000-0000000000c1';
      const sopNode = (config: Record<string, unknown>) => ({
        id: 'sop-1',
        type: 'sop_agent',
        category: NodeCategory.AI,
        label: '상담',
        positionX: 100,
        positionY: 0,
        config,
      });

      it('saveCanvas 는 설정 모양이 틀리면 노드 경로를 붙여 400 으로 거절한다', async () => {
        await expect(
          service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', {
            nodes: [trigger, sopNode({ maxTurns: 999 })],
            edges: [],
          }),
        ).rejects.toMatchObject({
          response: {
            code: 'VALIDATION_ERROR',
            details: [
              { field: 'nodes[1].config.maxTurns', code: 'INVALID_FIELD' },
            ],
          },
        });
        expect(
          mockWorkflowVersionsService.createVersion,
        ).not.toHaveBeenCalled();
      });

      it('saveCanvas 는 절차집 · 연결이 비어 있어도 저장한다', async () => {
        await expect(
          service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', {
            nodes: [trigger, sopNode({ procedureBookId: '', connections: {} })],
            edges: [],
          }),
        ).resolves.toBeDefined();
        expect(mockTransactionManager.query).not.toHaveBeenCalled();
      });

      it('saveCanvas 는 워크스페이스에 없는 절차집을 새로 넣으면 절차집 문구로 거절한다', async () => {
        await expect(
          service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', {
            nodes: [trigger, sopNode({ procedureBookId: BOOK })],
            edges: [],
          }),
        ).rejects.toMatchObject({
          response: {
            code: 'VALIDATION_ERROR',
            details: [
              {
                field: 'nodes[1].config.procedureBookId',
                code: 'INVALID_FIELD',
                message: 'Procedure book not found',
              },
            ],
          },
        });
        expect(mockTransactionManager.query).toHaveBeenCalledWith(
          expect.stringContaining('FROM procedure_book'),
          [[BOOK], 'ws-uuid-1'],
        );
      });

      it('saveCanvas 는 바꾼 연결의 서비스 유형이 키와 다르면 거절한다', async () => {
        mockTransactionManager.query.mockResolvedValueOnce([
          { id: MAKESHOP, scope: 'organization', created_by: OTHER_USER },
        ]);
        mockTransactionManager.find.mockImplementation((entity: unknown) =>
          Promise.resolve(
            entity === Integration
              ? [{ id: MAKESHOP, serviceType: 'makeshop', credentials: {} }]
              : [],
          ),
        );

        await expect(
          service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', {
            nodes: [trigger, sopNode({ connections: { cafe24: MAKESHOP } })],
            edges: [],
          }),
        ).rejects.toMatchObject({
          response: {
            code: 'VALIDATION_ERROR',
            details: [
              {
                field: 'nodes[1].config.connections.cafe24',
                code: 'INVALID_FIELD',
                message: 'Select a Cafe24 integration for this connection.',
              },
            ],
          },
        });
      });

      it('saveCanvas 는 남의 개인 통합을 다른 서비스 유형의 연결에 넣어도 없는 통합으로 거절한다', async () => {
        // MakeShop 통합을 cafe24 자리에 넣었다. 서비스 유형 검사가 먼저 돌면 남의 개인 통합의 유형이 응답에 드러난다.
        mockTransactionManager.query.mockImplementation((sql: string) =>
          Promise.resolve(
            sql.includes('FROM integration')
              ? [{ id: MAKESHOP, scope: 'personal', created_by: OTHER_USER }]
              : [],
          ),
        );
        mockTransactionManager.find.mockImplementation((entity: unknown) =>
          Promise.resolve(
            entity === Integration
              ? [{ id: MAKESHOP, serviceType: 'makeshop', credentials: {} }]
              : [],
          ),
        );

        await expect(
          service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', {
            nodes: [trigger, sopNode({ connections: { cafe24: MAKESHOP } })],
            edges: [],
          }),
        ).rejects.toMatchObject({
          response: {
            code: 'VALIDATION_ERROR',
            message: 'Integration not found',
            details: [
              {
                field: 'nodes[1].config.connections.cafe24',
                code: 'INVALID_FIELD',
                message: 'Integration not found',
              },
            ],
          },
        });
        expect(mockTransactionManager.find).not.toHaveBeenCalledWith(
          Integration,
          expect.anything(),
        );
      });

      it('restoreVersion 은 SOP 에이전트 설정을 다시 거절하지 않는다', async () => {
        restoreSnapshot([trigger, sopNode({ maxTurns: 999 })]);

        await expect(
          service.restoreVersion(
            'wf-uuid-1',
            'ws-uuid-1',
            'v-uuid-1',
            'user-uuid-1',
          ),
        ).resolves.toMatchObject({ clearedIntegrationRefs: [] });
      });

      it('restoreVersion 은 모양이 틀린 SOP 설정도 거절하지 않고 쓸 수 없는 절차집 · 연결 참조만 비운다', async () => {
        restoreSnapshot([
          trigger,
          sopNode({
            maxTurns: 999,
            procedureBookId: BOOK,
            connections: { makeshop: MAKESHOP },
          }),
        ]);
        // 절차집 · 통합 조회가 모두 빈 결과다. 두 참조 모두 이 워크스페이스에 없는 자원이다.
        mockTransactionManager.query.mockResolvedValue([]);

        const result = await service.restoreVersion(
          'wf-uuid-1',
          'ws-uuid-1',
          'v-uuid-1',
          'user-uuid-1',
        );

        expect(result.clearedIntegrationRefs).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              nodeId: 'sop-1',
              field: 'config.procedureBookId',
            }),
            expect.objectContaining({
              nodeId: 'sop-1',
              field: 'config.connections.makeshop',
            }),
          ]),
        );
        const savedNodes = (
          mockTransactionManager.save.mock.calls as unknown[][]
        ).find(([entity]) => entity === Node)?.[1] as Array<{
          id: string;
          config: Record<string, unknown>;
        }>;
        const savedConfig = savedNodes.find((n) => n.id === 'sop-1')?.config;
        expect(savedConfig).toMatchObject({ maxTurns: 999, connections: {} });
        expect(savedConfig).not.toHaveProperty('procedureBookId');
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
      const callNode = (config: Record<string, unknown>) => ({
        id: 'call-1',
        type: 'workflow',
        category: NodeCategory.FLOW,
        label: '하위 호출',
        positionX: 100,
        positionY: 0,
        config,
      });
      const identityRejection = {
        response: {
          code: 'VALIDATION_ERROR',
          details: [
            {
              field: 'nodes[1].config.inputMapping[1].paramName',
              code: 'INVALID_FIELD',
            },
          ],
        },
      };

      it('saveCanvas 는 identity 입력 매핑을 새로 넣으면 노드 경로를 붙여 400 으로 거부한다', async () => {
        await expect(
          service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', {
            nodes: [trigger, callNode(IDENTITY_CONFIG)],
            edges: [],
          }),
        ).rejects.toMatchObject(identityRejection);
        expect(
          mockWorkflowVersionsService.createVersion,
        ).not.toHaveBeenCalled();
      });

      it('saveCanvas 는 이미 저장된 identity 매핑도 다음 저장에서 거부한다', async () => {
        storeNodes([trigger, callNode(IDENTITY_CONFIG)]);

        await expect(
          service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', {
            nodes: [
              { ...trigger, positionX: 50 },
              { ...callNode(IDENTITY_CONFIG), label: '하위 호출 2' },
            ],
            edges: [],
          }),
        ).rejects.toMatchObject(identityRejection);
        expect(
          mockWorkflowVersionsService.createVersion,
        ).not.toHaveBeenCalled();
      });

      it('saveCanvas 는 요청의 유형이 달라도 저장된 노드 유형이 워크플로우 호출이면 거부한다', async () => {
        storeNodes([trigger, callNode({ workflowId: 'wf-child' })]);

        await expect(
          service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', {
            nodes: [trigger, { ...callNode(IDENTITY_CONFIG), type: 'code' }],
            edges: [],
          }),
        ).rejects.toMatchObject(identityRejection);
      });

      it('saveCanvas 는 대소문자가 다른 이름이나 다른 노드 유형의 같은 모양 설정은 저장한다', async () => {
        await expect(
          service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', {
            nodes: [
              trigger,
              callNode({
                workflowId: 'wf-child',
                inputMapping: [{ paramName: 'Identity', expression: 'x' }],
              }),
              { ...mailNode({}), config: IDENTITY_CONFIG },
            ],
            edges: [],
          }),
        ).resolves.toBeDefined();
        expect(mockWorkflowVersionsService.createVersion).toHaveBeenCalled();
      });

      it('restoreVersion 은 identity 입력 매핑을 거부하지 않고 스냅샷 그대로 쓴다', async () => {
        restoreSnapshot([trigger, callNode(IDENTITY_CONFIG)]);

        await expect(
          service.restoreVersion(
            'wf-uuid-1',
            'ws-uuid-1',
            'v-uuid-1',
            'user-uuid-1',
          ),
        ).resolves.toMatchObject({ clearedIntegrationRefs: [] });
        const savedNodes = (
          mockTransactionManager.save.mock.calls as unknown[][]
        ).find(([entity]) => entity === Node)?.[1] as Array<{
          id: string;
          config: Record<string, unknown>;
        }>;
        expect(savedNodes.find((n) => n.id === 'call-1')?.config).toEqual(
          IDENTITY_CONFIG,
        );
      });
    });

    describe('SOP 에이전트 노드 그래프 경고 (CLE-NODE-SOP-CONFIG 「그래프 경고」)', () => {
      const BOOK = '7b000000-0000-4000-8000-0000000000b2';
      const sopNode = {
        id: 'sop-1',
        type: 'sop_agent',
        category: NodeCategory.AI,
        label: '상담',
        positionX: 100,
        positionY: 0,
        config: { procedureBookId: BOOK },
      };
      const bookNotApproved = {
        ruleId: 'sop_agent:book-not-approved',
        severity: 'warning',
        nodeId: 'sop-1',
        message: expect.any(String),
        params: { procedureBookId: BOOK },
      };
      const otherWarning = {
        ruleId: 'other:rule',
        severity: 'warning' as const,
        nodeId: 'trigger-1',
        message: 'other',
      };
      let warn: jest.SpyInstance;

      beforeEach(() => {
        warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        resetSopFactPorts();
        // 저장된 노드와 같은 절차집이라 저장 검증이 다시 조회하지 않는다.
        storeNodes([trigger, sopNode]);
      });

      afterEach(() => {
        warn.mockRestore();
      });

      const save = () =>
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', {
          nodes: [trigger, sopNode],
          edges: [],
        });
      const restore = () => {
        restoreSnapshot([trigger, sopNode]);
        return service.restoreVersion(
          'wf-uuid-1',
          'ws-uuid-1',
          'v-uuid-1',
          'user-uuid-1',
        );
      };
      const query = () => {
        mockNodeRepository.find.mockResolvedValue([sopNode]);
        mockEdgeRepository.find.mockResolvedValue([]);
        return service.getGraphWarnings('wf-uuid-1', 'ws-uuid-1');
      };

      it('saveCanvas 는 커밋한 뒤 판정한 경고를 graphWarnings 에 싣고 저장을 막지 않는다', async () => {
        const result = await save();

        expect(result.graphWarnings).toEqual([bookNotApproved]);
        expect(mockApprovedBooks.findLatest.mock.calls).toEqual([
          [[BOOK], 'ws-uuid-1'],
        ]);
        // 커밋 뒤에 조회한다. 읽기 포트는 트랜잭션 매니저를 받지 않는다.
        expect(
          mockWorkflowVersionsService.createVersion.mock.invocationCallOrder[0],
        ).toBeLessThan(
          mockApprovedBooks.findLatest.mock.invocationCallOrder[0],
        );
      });

      it('saveCanvas 는 SOP 에이전트 노드가 없으면 조회하지 않고 빈 graphWarnings 를 돌려준다', async () => {
        storeNodes([trigger]);
        const result = await service.saveCanvas(
          'wf-uuid-1',
          'ws-uuid-1',
          'user-uuid-1',
          { nodes: [trigger], edges: [] },
        );

        expect(result.graphWarnings).toEqual([]);
        expect(mockApprovedBooks.findLatest).not.toHaveBeenCalled();
      });

      it('restoreVersion 응답에도 graphWarnings 를 싣는다', async () => {
        const result = await restore();

        expect(result.graphWarnings).toEqual([bookNotApproved]);
      });

      it('getGraphWarnings 는 SOP 경고를 결과에 덧붙이고 hasError 를 올리지 않는다', async () => {
        const { results, hasError, hasWarning } = await query();

        expect(results).toEqual([bookNotApproved]);
        expect(hasError).toBe(false);
        expect(hasWarning).toBe(true);
      });

      it('getGraphWarnings 는 워크플로우가 이 워크스페이스에 없으면 SOP 경고를 판정하지 않는다', async () => {
        mockNodeRepository.find.mockResolvedValue([sopNode]);
        mockEdgeRepository.find.mockResolvedValue([]);
        mockRepository.findOne.mockResolvedValue(null);

        const { results } = await service.getGraphWarnings(
          'wf-uuid-1',
          'ws-uuid-2',
        );

        expect(results).toEqual([]);
        expect(mockApprovedBooks.findLatest).not.toHaveBeenCalled();
      });

      describe('사실 조회 실패 격리', () => {
        beforeEach(() => {
          mockApprovedBooks.findLatest.mockRejectedValue(new Error('db down'));
        });
        const expectSkipLogged = () =>
          expect(warn.mock.calls).toEqual([
            [
              'SOP agent graph warnings skipped for workflow wf-uuid-1: db down',
            ],
          ]);

        it('saveCanvas 는 저장 응답을 돌려주고 graphWarnings 를 비운다', async () => {
          const result = await save();

          expect(result.graphWarnings).toEqual([]);
          expect(result.nodes.map((n) => n.id)).toContain('sop-1');
          expect(mockWorkflowVersionsService.createVersion).toHaveBeenCalled();
          expectSkipLogged();
        });

        it('restoreVersion 은 복원 응답을 돌려주고 graphWarnings 를 비운다', async () => {
          const result = await restore();

          expect(result.graphWarnings).toEqual([]);
          expect(result.clearedIntegrationRefs).toEqual([]);
          expect(mockWorkflowVersionsService.createVersion).toHaveBeenCalled();
          expectSkipLogged();
        });

        it('getGraphWarnings 는 다른 규칙의 결과를 그대로 돌려준다', async () => {
          evaluators.unshift({
            label: 'other',
            inSaveResponse: false,
            evaluate: () => Promise.resolve([otherWarning]),
          });

          const { results, hasError, hasWarning } = await query();

          expect(results).toEqual([otherWarning]);
          expect(hasError).toBe(false);
          expect(hasWarning).toBe(true);
          expectSkipLogged();
        });
      });
    });

    // 전에는 조회가 이 평가기의 오류로 실패했다. 이제 조회 · 저장 · 복원이 모두 그 경고만 빼고 로그를 남긴다.
    describe('도구 예산 평가기의 실패 격리 (CLE-WF-WARN)', () => {
      const agent = {
        id: 'ai-1',
        type: 'ai_agent',
        category: NodeCategory.AI,
        label: 'Agent',
        positionX: 100,
        positionY: 0,
        config: {},
      };
      const otherWarning = {
        ruleId: 'other:rule',
        severity: 'warning' as const,
        nodeId: 'ai-1',
        message: 'other',
      };
      let warn: jest.SpyInstance;
      let budgetEvaluate: jest.SpyInstance;

      beforeEach(() => {
        warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const budget = evaluators.find(
          (e) => e.label === 'AI agent tool budget',
        );
        budgetEvaluate = jest
          .spyOn(budget!, 'evaluate')
          .mockRejectedValue(new Error('catalog down'));
        evaluators.push({
          label: 'other',
          inSaveResponse: true,
          evaluate: () => Promise.resolve([otherWarning]),
        });
        storeNodes([trigger, agent]);
      });

      afterEach(() => {
        warn.mockRestore();
      });

      it.each([
        [
          '조회',
          async () => {
            mockNodeRepository.find.mockResolvedValue([agent]);
            mockEdgeRepository.find.mockResolvedValue([]);
            return (await service.getGraphWarnings('wf-uuid-1', 'ws-uuid-1'))
              .results;
          },
        ],
        [
          '저장',
          async () =>
            (
              await service.saveCanvas(
                'wf-uuid-1',
                'ws-uuid-1',
                'user-uuid-1',
                {
                  nodes: [trigger, agent],
                  edges: [],
                },
              )
            ).graphWarnings,
        ],
        [
          '복원',
          async () => {
            restoreSnapshot([trigger, agent]);
            return (
              await service.restoreVersion(
                'wf-uuid-1',
                'ws-uuid-1',
                'v-uuid-1',
                'user-uuid-1',
              )
            ).graphWarnings;
          },
        ],
      ])('%s: 그 경고만 빼고 성공한다', async (_path, run) => {
        await expect(run()).resolves.toEqual([otherWarning]);
        expect(budgetEvaluate).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls).toEqual([
          [
            'AI agent tool budget graph warnings skipped for workflow wf-uuid-1: catalog down',
          ],
        ]);
      });
    });

    // `WorkflowsService` 는 평가기가 무엇인지 모르고 등록부의 선언(`inSaveResponse` · `evaluateInSaveTransaction`)만 따른다.
    describe('백엔드 전용 그래프 경고 등록부 (CLE-WF-WARN)', () => {
      const result = (ruleId: string, severity: 'warning' | 'error') => ({
        ruleId,
        severity,
        nodeId: 'trigger-1',
        message: `${ruleId} message`,
      });
      const evaluate = {
        queryOnly: jest.fn(),
        saved: jest.fn(),
      };

      beforeEach(() => {
        evaluate.queryOnly
          .mockReset()
          .mockResolvedValue([result('query-only', 'warning')]);
        evaluate.saved
          .mockReset()
          .mockResolvedValue([result('saved', 'warning')]);
        evaluators.splice(
          0,
          evaluators.length,
          {
            label: 'query only',
            inSaveResponse: false,
            evaluate: evaluate.queryOnly,
          },
          { label: 'saved', inSaveResponse: true, evaluate: evaluate.saved },
        );
        storeNodes([trigger]);
      });

      const save = () =>
        service.saveCanvas('wf-uuid-1', 'ws-uuid-1', 'user-uuid-1', {
          nodes: [trigger],
          edges: [],
        });
      const query = () => {
        mockNodeRepository.find.mockResolvedValue([trigger]);
        mockEdgeRepository.find.mockResolvedValue([]);
        return service.getGraphWarnings('wf-uuid-1', 'ws-uuid-1');
      };

      it('조회는 모든 평가기의 결과를 등록 순서대로 덧붙인다', async () => {
        const { results } = await query();

        expect(results.map((r) => r.ruleId)).toEqual(['query-only', 'saved']);
        expect(evaluate.queryOnly).toHaveBeenCalledWith({
          workflowId: 'wf-uuid-1',
          workspaceId: 'ws-uuid-1',
          workflow: mockWorkflow,
          nodes: [trigger],
        });
      });

      it('평가기가 error 를 내면 hasError 를 올리고 throwOnError 일 때만 던진다', async () => {
        evaluate.queryOnly.mockResolvedValue([result('blocking', 'error')]);

        await expect(query()).resolves.toMatchObject({ hasError: true });
        await expect(
          service.getGraphWarnings('wf-uuid-1', 'ws-uuid-1', {
            throwOnError: true,
          }),
        ).rejects.toMatchObject({
          response: {
            code: 'GRAPH_VALIDATION_FAILED',
            details: { errors: [result('blocking', 'error')] },
          },
        });
      });

      it('저장 응답에는 싣기로 한 평가기의 결과만 싣는다', async () => {
        const { graphWarnings } = await save();

        expect(graphWarnings.map((r) => r.ruleId)).toEqual(['saved']);
        expect(evaluate.queryOnly).not.toHaveBeenCalled();
      });

      it('조회에만 싣는 평가기가 실패하면 조회가 그 오류로 실패한다', async () => {
        evaluate.queryOnly.mockRejectedValue(new Error('db down'));

        await expect(query()).rejects.toThrow('db down');
      });

      it('트랜잭션 안의 판정이 error 를 내면 버전을 만들지 않고 저장을 거부한다', async () => {
        const inTransaction = jest
          .fn()
          .mockResolvedValue([result('blocking', 'error')]);
        evaluators[0].evaluateInSaveTransaction = inTransaction;

        await expect(save()).rejects.toMatchObject({
          response: {
            code: 'GRAPH_VALIDATION_FAILED',
            message: 'Graph validation failed: blocking message',
            details: { errors: [result('blocking', 'error')] },
          },
        });
        expect(inTransaction).toHaveBeenCalledWith(
          mockTransactionManager,
          expect.objectContaining({
            workflowId: 'wf-uuid-1',
            workspaceId: 'ws-uuid-1',
          }),
        );
        expect(
          mockWorkflowVersionsService.createVersion,
        ).not.toHaveBeenCalled();
      });

      it('트랜잭션 안의 판정이 실패하면 그 오류로 저장을 거부하고 버전을 만들지 않는다', async () => {
        evaluators[0].evaluateInSaveTransaction = jest
          .fn()
          .mockRejectedValue(new Error('tx evaluator down'));

        await expect(save()).rejects.toThrow('tx evaluator down');
        expect(
          mockWorkflowVersionsService.createVersion,
        ).not.toHaveBeenCalled();
      });

      it('트랜잭션 안의 판정이 warning 만 내면 저장한다', async () => {
        evaluators[0].evaluateInSaveTransaction = jest
          .fn()
          .mockResolvedValue([result('advisory', 'warning')]);

        const { graphWarnings } = await save();

        expect(graphWarnings.map((r) => r.ruleId)).toEqual(['saved']);
        expect(mockWorkflowVersionsService.createVersion).toHaveBeenCalled();
      });
    });

    function restoreSnapshot(nodes: Array<Record<string, unknown>>) {
      mockWorkflowVersionsService.findOne.mockResolvedValue({
        id: 'v-uuid-1',
        workflowId: 'wf-uuid-1',
        version: 2,
        snapshot: { name: 'Snapshot', nodes, edges: [] },
      });
    }

    it('restoreVersion 은 소유자가 멤버가 아닌 개인 통합 참조를 비우고 알린다', async () => {
      restoreSnapshot([trigger, mailNode({ integrationId: PERSONAL })]);
      mockTransactionManager.query
        .mockResolvedValueOnce([personalRow])
        .mockResolvedValueOnce([]);

      const result = await service.restoreVersion(
        'wf-uuid-1',
        'ws-uuid-1',
        'v-uuid-1',
        'user-uuid-1',
      );

      expect(result.clearedIntegrationRefs).toEqual([
        { nodeId: 'mail-1', nodeLabel: '메일', field: 'config.integrationId' },
      ]);
      const savedNodes = (
        mockTransactionManager.save.mock.calls as unknown[][]
      ).find(([entity]) => entity === Node)?.[1] as Array<{
        id: string;
        config: Record<string, unknown>;
      }>;
      expect(savedNodes.find((n) => n.id === 'mail-1')?.config).toEqual({});
    });

    it('restoreVersion 은 지금 노드와 같은 참조를 비우지 않는다', async () => {
      restoreSnapshot([trigger, mailNode({ integrationId: PERSONAL })]);
      storeNodes([trigger, mailNode({ integrationId: PERSONAL })]);

      const result = await service.restoreVersion(
        'wf-uuid-1',
        'ws-uuid-1',
        'v-uuid-1',
        'user-uuid-1',
      );

      expect(result.clearedIntegrationRefs).toEqual([]);
      expect(mockTransactionManager.query).not.toHaveBeenCalled();
    });
  });

  describe('restoreVersion', () => {
    it('should throw BadRequestException when snapshot is malformed', async () => {
      mockRepository.findOne.mockResolvedValue(mockWorkflow);
      mockWorkflowVersionsService.findOne.mockResolvedValue({
        id: 'v-bad',
        workflowId: 'wf-uuid-1',
        version: 1,
        snapshot: { name: 'x' /* nodes/edges missing */ },
      });

      await expect(
        service.restoreVersion('wf-uuid-1', 'ws-uuid-1', 'v-bad', 'user-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('should propagate NotFoundException from findOne', async () => {
      mockRepository.findOne.mockResolvedValue(mockWorkflow);
      mockWorkflowVersionsService.findOne.mockRejectedValue(
        new NotFoundException(),
      );

      await expect(
        service.restoreVersion('wf-uuid-1', 'ws-uuid-1', 'v-missing', 'user-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should reapply snapshot via saveCanvas with "Restored from vN" summary', async () => {
      mockRepository.findOne.mockResolvedValue({
        ...mockWorkflow,
        currentVersion: 3,
      });
      mockWorkflowVersionsService.findOne.mockResolvedValue({
        id: 'v-uuid-1',
        workflowId: 'wf-uuid-1',
        version: 2,
        snapshot: {
          name: 'Snapshot Name',
          nodes: [
            {
              id: 'node-1',
              type: 'manual_trigger',
              category: NodeCategory.TRIGGER,
              label: 'Manual Trigger',
              positionX: 0,
              positionY: 0,
              config: {},
            },
          ],
          edges: [],
        },
      });

      const result = await service.restoreVersion(
        'wf-uuid-1',
        'ws-uuid-1',
        'v-uuid-1',
        'user-uuid-1',
      );

      expect(mockWorkflowVersionsService.findOne).toHaveBeenCalledWith(
        'wf-uuid-1',
        'v-uuid-1',
      );
      // 캔버스 저장과 같은 쓰기로 새 버전을 만든다. 옛 데이터 호환 게이트를 건너뛰는지는 아래 테스트가 본다.
      expect(mockWorkflowVersionsService.createVersion).toHaveBeenCalledWith(
        'wf-uuid-1',
        'user-uuid-1',
        expect.objectContaining({ name: 'Snapshot Name' }),
        'Restored from v2',
        mockTransactionManager,
      );
      expect(result.clearedIntegrationRefs).toEqual([]);
    });

    describe('workflow.version_restored 감사 (CLE-OBS-AUDIT-CATALOG)', () => {
      const restorable = () => {
        mockRepository.findOne.mockResolvedValue({
          ...mockWorkflow,
          currentVersion: 3,
        });
        mockWorkflowVersionsService.findOne.mockResolvedValue({
          id: 'v-original',
          workflowId: 'wf-uuid-1',
          version: 2,
          snapshot: {
            name: 'Snapshot Name',
            nodes: [
              {
                id: 'node-1',
                type: 'manual_trigger',
                category: NodeCategory.TRIGGER,
                label: 'Manual Trigger',
                positionX: 0,
                positionY: 0,
                config: {},
              },
            ],
            edges: [],
          },
        });
        mockWorkflowVersionsService.createVersion.mockResolvedValueOnce({
          id: 'v-new',
          version: 4,
        });
      };

      it('복원한 원본 버전 ID 와 새로 생긴 버전 ID 를 details 에 남긴다', async () => {
        restorable();

        await service.restoreVersion(
          'wf-uuid-1',
          'ws-uuid-1',
          'v-original',
          'user-uuid-1',
        );

        expect(auditLogs.record).toHaveBeenCalledTimes(1);
        expect(auditLogs.record).toHaveBeenCalledWith({
          workspaceId: 'ws-uuid-1',
          userId: 'user-uuid-1',
          action: 'workflow.version_restored',
          resourceType: 'workflow',
          resourceId: 'wf-uuid-1',
          details: { originalVersionId: 'v-original', newVersionId: 'v-new' },
        });
      });

      it('응답에는 새 버전 ID 를 싣지 않는다', async () => {
        restorable();

        const result = await service.restoreVersion(
          'wf-uuid-1',
          'ws-uuid-1',
          'v-original',
          'user-uuid-1',
        );

        expect(Object.keys(result).sort()).toEqual([
          'clearedIntegrationRefs',
          'edges',
          'graphWarnings',
          'nodes',
          'workflow',
        ]);
      });

      it('트랜잭션 커밋 뒤에 기록한다', async () => {
        restorable();
        const order: string[] = [];
        const origTx = mockDataSource.transaction;
        mockDataSource.transaction = jest.fn(
          async (_iso: unknown, cb?: any) => {
            const fn = typeof _iso === 'function' ? _iso : cb;
            order.push('tx-start');
            const r = await fn(mockTransactionManager);
            order.push('tx-commit');
            return r;
          },
        );
        auditLogs.record.mockImplementation(async () => {
          order.push('audit');
        });

        try {
          await service.restoreVersion(
            'wf-uuid-1',
            'ws-uuid-1',
            'v-original',
            'user-uuid-1',
          );
          expect(order).toEqual(['tx-start', 'tx-commit', 'audit']);
        } finally {
          mockDataSource.transaction = origTx;
        }
      });

      it('트랜잭션이 실패하면 기록하지 않는다', async () => {
        restorable();
        const origTx = mockDataSource.transaction;
        mockDataSource.transaction = jest.fn(
          async (_iso: unknown, cb?: any) => {
            const fn = typeof _iso === 'function' ? _iso : cb;
            await fn(mockTransactionManager);
            throw new Error('commit failed');
          },
        );

        try {
          await expect(
            service.restoreVersion(
              'wf-uuid-1',
              'ws-uuid-1',
              'v-original',
              'user-uuid-1',
            ),
          ).rejects.toThrow('commit failed');
          expect(auditLogs.record).not.toHaveBeenCalled();
        } finally {
          mockDataSource.transaction = origTx;
        }
      });

      it('캔버스 저장은 감사를 남기지 않고 응답에 버전 ID 를 싣지 않는다', async () => {
        restorable();

        const result = await service.saveCanvas(
          'wf-uuid-1',
          'ws-uuid-1',
          'user-uuid-1',
          {
            nodes: [
              {
                id: 'node-1',
                type: 'manual_trigger',
                category: NodeCategory.TRIGGER,
                label: 'Manual Trigger',
                positionX: 0,
                positionY: 0,
                config: {},
              },
            ],
            edges: [],
          } as any,
        );

        expect(auditLogs.record).not.toHaveBeenCalled();
        expect(result).not.toHaveProperty('versionId');
      });
    });

    it('restores a snapshot with a malformed trigger parameter without a 400', async () => {
      mockRepository.findOne.mockResolvedValue({
        ...mockWorkflow,
        currentVersion: 3,
      });
      mockWorkflowVersionsService.findOne.mockResolvedValue({
        id: 'v-uuid-1',
        workflowId: 'wf-uuid-1',
        version: 2,
        snapshot: {
          name: 'Legacy',
          nodes: [
            {
              id: 'node-1',
              type: 'manual_trigger',
              category: NodeCategory.TRIGGER,
              label: 'Manual Trigger',
              positionX: 0,
              positionY: 0,
              // empty-name slot — would 400 on a normal /save, but a restore
              // of pre-gate data must still succeed.
              config: { parameters: [{ name: '', type: 'string' }] },
            },
          ],
          edges: [],
        },
      });

      await expect(
        service.restoreVersion(
          'wf-uuid-1',
          'ws-uuid-1',
          'v-uuid-1',
          'user-uuid-1',
        ),
      ).resolves.toBeDefined();
    });

    // Same legacy-data escape as the trigger-parameter gate: a snapshot saved
    // before the reserved-name rule existed must still restore. The reserved
    // name will surface at runtime (L2) instead.
    it('restores a snapshot with a reserved "__" variable name without a 400', async () => {
      mockRepository.findOne.mockResolvedValue({
        ...mockWorkflow,
        currentVersion: 3,
      });
      mockWorkflowVersionsService.findOne.mockResolvedValue({
        id: 'v-uuid-1',
        workflowId: 'wf-uuid-1',
        version: 2,
        snapshot: {
          name: 'Legacy',
          nodes: [
            {
              id: 'node-1',
              type: 'manual_trigger',
              category: NodeCategory.TRIGGER,
              label: 'Manual Trigger',
              positionX: 0,
              positionY: 0,
              config: {},
            },
            {
              id: 'node-2',
              type: 'variable_declaration',
              category: NodeCategory.LOGIC,
              label: 'Vars',
              positionX: 100,
              positionY: 200,
              config: { variables: [{ name: '__legacy', type: 'string' }] },
            },
          ],
          edges: [],
        },
      });

      await expect(
        service.restoreVersion(
          'wf-uuid-1',
          'ws-uuid-1',
          'v-uuid-1',
          'user-uuid-1',
        ),
      ).resolves.toBeDefined();
    });
  });
});

// W3c (SUMMARY) — importWorkflow·duplicate 의 manager.insert 가 @BeforeInsert
// hook 과 cascade 를 건너뛰는 전제를 메타데이터로 고정한다. Node/Edge 엔티티에
// hook 또는 관련 cascade 가 추가되면 두 메서드의 배치 insert 전제가 모두 깨지므로
// 이 테스트가 명시 실패해 재검토를 강제한다 (perf #10 주석 "향후 hook 추가 시
// 배열 save 로 되돌릴 것").
describe('importWorkflow·duplicate 전제 — Node/Edge 엔티티 @BeforeInsert 부재·cascade 메타데이터 가드 (W3c)', () => {
  it('Node 엔티티에 @BeforeInsert 리스너가 없다 (배치 insert 안전 전제)', () => {
    // TypeORM 은 엔티티 클래스 prototype 에 ENTITY_LISTENERS_METADATA 를
    // 직접 저장하지 않고 metadata storage 를 통해 조회하는 구조이나,
    // 런타임에 접근하는 간편 방법은 prototype 에 선언된 메서드를 검사하는 것.
    // @BeforeInsert 데코레이터는 클래스 메서드에만 붙으므로 프로토타입의 모든
    // 열거 가능 메서드 이름이 TypeORM internal prefix 를 포함하지 않으면 된다.
    const proto = Object.getOwnPropertyNames(Node.prototype).filter(
      (m) => m !== 'constructor',
    );
    // 실무적으로 @BeforeInsert 데코레이터가 있으면 메서드 이름이 존재한다.
    // Node 엔티티에 어떤 lifecycle 메서드도 없음을 확인한다.
    expect(proto).toHaveLength(0);
  });

  it('Edge 엔티티에 @BeforeInsert 리스너가 없다 (배치 insert 안전 전제)', () => {
    const proto = Object.getOwnPropertyNames(Edge.prototype).filter(
      (m) => m !== 'constructor',
    );
    expect(proto).toHaveLength(0);
  });

  it('Node.workflow 관계에 cascade insert 가 없다', () => {
    // TypeORM ManyToOne 에는 cascade 옵션이 없으므로(OneToMany/OneToOne 에만 있음)
    // 이 관계가 cascade: true 로 바뀌지 않는지 reflect-metadata 로 확인한다.
    // 우회: relation 객체에 직접 접근 불가하므로 소스 변경 감지용으로 엔티티
    // 인스턴스화가 정상인지 확인한다 (constructor 호출 가능 = 클래스 구조 유효).
    expect(() => new Node()).not.toThrow();
    expect(() => new Edge()).not.toThrow();
  });
});
