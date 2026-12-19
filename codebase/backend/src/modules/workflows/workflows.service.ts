import {
  AUDIT_ACTIONS,
  AuditActionFor,
} from '../audit-logs/audit-action.const';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  Injectable,
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ModuleRef } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { Workflow } from './entities/workflow.entity';
import { lockWorkflowInWorkspace } from './workflow-ownership.util';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import { Edge, EdgeType } from '../edges/entities/edge.entity';
import { ImportWorkflowDto } from './dto/import-workflow.dto';
import { CreateWorkflowDto } from './dto/create-workflow.dto';
import { UpdateWorkflowDto } from './dto/update-workflow.dto';
import { QueryWorkflowDto } from './dto/query-workflow.dto';
import { SaveCanvasDto } from './dto/save-canvas.dto';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { omitUndefined } from '../../common/utils/omit-undefined';
import { pickSortColumn } from '../../common/utils/list-sort';
import {
  assertReferenceInScope,
  type InvalidReference,
  throwInvalidReferences,
} from '../../common/utils/reference-in-scope';
import { Folder } from '../folders/entities/folder.entity';
import { WorkflowVersionsService } from '../workflow-versions/workflow-versions.service';
import { NodeComponentRegistry } from '../../nodes/core/node-component.registry';
import {
  evaluateGraphWarningRulesForGraph,
  evaluateGraphCycleWarnings,
  type GraphWarningRuleResult,
} from '../../nodes/core/graph-warning-rule';
import { Integration } from '../integrations/entities/integration.entity';
import {
  type ClearedIntegrationRef,
  assertNodeIntegrationRefsUsable,
  clearUnusableNodeIntegrationRefs,
} from '../integrations/node-integration-ref-check';
import {
  assertSopAgentConfigShapes,
  assertSopAgentConfigsSavable,
} from '../integrations/sop-agent-config-check';
import { filterExecutionUsableIntegrations } from '../integrations/personal-integration-use-facts';
import { isUnreadableCredentials } from '../integrations/services/credentials-transformer';
import { evaluateAiAgentToolPayloadWarnings } from '../../nodes/ai/ai-agent/tool-payload-save-warning';
import { evaluateSopAgentGraphWarnings } from '../../nodes/ai/sop-agent/sop-agent-graph-warnings';
import {
  type WorkflowNodeSaveCheckNode,
  assertWorkflowNodeConfigsSavable,
} from './workflow-node-save-check';
import { createSopAgentGraphWarningDeps } from './sop-agent-graph-warning-facts';
import { toolBudgetStrictSave } from '../../nodes/ai/ai-agent/tool-payload-budget';
import { ModelConfigService } from '../model-config/model-config.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { resolveTriggerResourceReleaser } from '../triggers/trigger-resource-release';
import { runDeleteAfterExternalRelease } from '../triggers/trigger-config-lock';
import { validateTriggerParameterSchema } from '../execution-engine/utils/resolve-trigger-parameters';
import { toTriggerParameterErrorDetails } from '../execution-engine/types/trigger-parameter.types';
import {
  RESERVED_VARIABLE_NAME_CODE,
  RESERVED_VARIABLE_PREFIX,
  isReservedVariableName,
} from '../../nodes/logic/_shared/reserved-variable-name.util';

const MANUAL_TRIGGER_TYPE = 'manual_trigger';
const VARIABLE_DECLARATION_TYPE = 'variable_declaration';
const VARIABLE_MODIFICATION_TYPE = 'variable_modification';
const MANUAL_TRIGGER_DEFAULT_POSITION = { x: 250, y: 300 };

/**
 * Import 시 `llmConfigId`가 비어 있으면 워크스페이스 기본 LLM provider를
 * 자동 주입할 노드 타입. 신규 AI 노드를 추가할 때 함께 등록한다.
 */
const AI_NODE_TYPES_WITH_LLM_CONFIG = new Set<string>([
  'ai_agent',
  'information_extractor',
  'text_classifier',
  'sop_agent',
]);

/** `audit_log.resource_type` 값 — 액션 prefix 와 동일 어휘. */
const WORKFLOW_RESOURCE_TYPE = 'workflow';

/**
 * `Workflow.settings` 에서 값이 `null` 인 키를 뺀 사본. 설정 키의 `null` 은 「설정 해제(기본값 복귀)」라
 * 저장하지 않고 키를 지운다(CLE-T-9Q304H). PATCH 병합과 가져오기가 같은 규칙을 쓴다.
 */
function dropNullSettingKeys(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(settings).filter(([, v]) => v !== null),
  );
}

@Injectable()
export class WorkflowsService {
  private readonly logger = new Logger(WorkflowsService.name);

  constructor(
    @InjectRepository(Workflow)
    private readonly workflowRepository: Repository<Workflow>,
    @InjectRepository(Node)
    private readonly nodeRepository: Repository<Node>,
    @InjectRepository(Edge)
    private readonly edgeRepository: Repository<Edge>,
    // AI Agent 저장 시점 도구 payload 예산 경고(backend-only graph warning)의
    // 통합 조회용. cross-node-warning-rules §5 예외 — async 통합 조회가 필요해
    // shared pure rule 로 표현 불가하므로 backend-only 평가가 직접 로드한다.
    @InjectRepository(Integration)
    private readonly integrationRepository: Repository<Integration>,
    @InjectRepository(Folder)
    private readonly folderRepository: Repository<Folder>,
    private readonly dataSource: DataSource,
    private readonly workflowVersionsService: WorkflowVersionsService,
    private readonly registry: NodeComponentRegistry,
    private readonly modelConfigService: ModelConfigService,
    private readonly auditLogsService: AuditLogsService,
    private readonly workspacesService: WorkspacesService,
    private readonly moduleRef: ModuleRef,
  ) {}

  async findAll(
    workspaceId: string,
    query: QueryWorkflowDto,
    userId: string,
  ): Promise<PaginatedResponseDto<Workflow>> {
    const {
      page = 1,
      limit = 20,
      sort = 'created_at',
      order = 'desc',
      search,
      status,
      tag,
      folderId,
      ownership,
    } = query;

    const qb = this.workflowRepository
      .createQueryBuilder('w')
      .where('w.workspace_id = :workspaceId', { workspaceId });

    if (search) {
      qb.andWhere('w.name ILIKE :search', { search: `%${search}%` });
    }
    if (status === 'active') {
      qb.andWhere('w.is_active = true');
    } else if (status === 'inactive') {
      qb.andWhere('w.is_active = false');
    }
    if (tag) {
      qb.andWhere(':tag = ANY(w.tags)', { tag });
    }
    if (folderId) {
      qb.andWhere('w.folder_id = :folderId', { folderId });
    }

    // Ownership 필터는 팀 워크스페이스에서만 의미가 있다. 개인 워크스페이스에서
    // mine/shared 가 들어오면 서버가 무시한다 (= all 처럼 동작). spec/2-navigation/1-workflow-list.md §2.3
    if (ownership === 'mine' || ownership === 'shared') {
      const workspace = await this.workspacesService.findById(workspaceId);
      if (workspace?.type === 'team') {
        if (ownership === 'mine') {
          qb.andWhere('w.created_by = :userId', { userId });
        } else {
          qb.andWhere('w.created_by != :userId', { userId });
        }
      }
    }

    const orderDir: 'ASC' | 'DESC' =
      order.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    if (sort === 'last_run') {
      // §2.4 "마지막 실행순" — workflows 에 last_run 컬럼이 없어 execution 테이블에서 워크플로별
      // 최근 실행 시각을 correlated subquery 로 도출해 정렬한다. 한 번도 실행 안 된 워크플로(NULL)는
      // 항상 마지막. 서브쿼리 문자열은 고정(사용자 입력 미반영) — injection 안전.
      qb.orderBy(
        '(SELECT MAX(e.started_at) FROM execution e WHERE e.workflow_id = w.id)',
        orderDir,
        'NULLS LAST',
      );
    } else {
      const sortColumn = this.getSortColumn(sort);
      qb.orderBy(`w.${sortColumn}`, orderDir);
    }

    const totalItems = await qb.getCount();
    const data = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getMany();

    return PaginatedResponseDto.create(data, totalItems, page, limit);
  }

  async findById(id: string, workspaceId: string): Promise<Workflow> {
    const workflow = await this.workflowRepository.findOne({
      where: { id, workspaceId },
    });
    if (!workflow) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Workflow not found',
      });
    }
    return workflow;
  }

  /**
   * `workflow.*` 감사 기록. named 필드 — positional 이면 동일 타입(string) 인자 순서 스왑을
   * 컴파일러가 못 잡아 감사 주체·대상이 조용히 뒤바뀐다 (auth-configs W-1 과 동일 근거).
   */
  private recordAudit(params: {
    workspaceId: string;
    userId: string;
    action: AuditActionFor<typeof WORKFLOW_RESOURCE_TYPE>;
    resourceId: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    return this.auditLogsService.record({
      workspaceId: params.workspaceId,
      userId: params.userId,
      action: params.action,
      resourceType: WORKFLOW_RESOURCE_TYPE,
      resourceId: params.resourceId,
      details: params.details,
    });
  }

  async create(
    workspaceId: string,
    userId: string,
    dto: CreateWorkflowDto,
  ): Promise<Workflow> {
    await this.assertFolderInWorkspace(dto.folderId, workspaceId);
    const created = await this.dataSource.transaction(async (manager) => {
      const workflow = manager.create(Workflow, {
        ...dto,
        workspaceId,
        createdBy: userId,
      });
      const savedWorkflow = await manager.save(Workflow, workflow);

      // Auto-create Manual Trigger start node
      const triggerNode = manager.create(Node, {
        workflowId: savedWorkflow.id,
        type: MANUAL_TRIGGER_TYPE,
        category: NodeCategory.TRIGGER,
        label: 'Manual Trigger',
        positionX: MANUAL_TRIGGER_DEFAULT_POSITION.x,
        positionY: MANUAL_TRIGGER_DEFAULT_POSITION.y,
        config: {},
        isDisabled: false,
      });
      await manager.save(Node, triggerNode);

      return savedWorkflow;
    });
    // 트랜잭션 **커밋 뒤** 기록 — 안에서 남기면 롤백 시 일어나지 않은 일이 감사에 남는다.
    await this.recordAudit({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.WORKFLOW_CREATED,
      resourceId: created.id,
    });
    return created;
  }

  async update(
    id: string,
    workspaceId: string,
    dto: UpdateWorkflowDto,
    userId: string,
  ): Promise<Workflow> {
    const workflow = await this.findById(id, workspaceId);
    await this.assertFolderInWorkspace(dto.folderId, workspaceId);
    const { settings, ...rest } = dto;
    // 보내지 않은 필드는 뺀다(이유는 `omitUndefined` JSDoc). 빼지 않으면 응답에 `description` · `folderId` 가
    // null 로 실리고 `isActive` · `tags` 가 빠졌다 — `test/patch-partial-body.e2e-spec.ts` 가 고정한다.
    Object.assign(workflow, omitUndefined(rest));
    // settings 는 전체 교체 대신 병합 — DB 잔여 키를 보존한다(workspace
    // updateWorkspaceSettings 의 spread-merge 대칭). DTO 검증(WorkflowSettingsDto)을
    // 통과한 키만 전달되므로 부적합 값이 유입되지 않는다.
    // `settings` 도 DTO 인스턴스라 같은 필터를 거친다 — 거르지 않으면 `settings: {}` 가 저장된 키를
    // undefined 로 덮고, JSONB 직렬화가 그 키를 버려 **DB 에서 지워졌다**.
    // `null` 도 건너뛴다 — `@IsOptional()` 이 `settings: null` 을 통과시키는데 이 병합은 원래 그것을 no-op 으로
    // 다뤘다(`{ ...null }` 은 빈 객체). `!== undefined` 로 두면 `omitUndefined(null)` 이 던져 500 이 된다.
    // 값이 `null` 인 키는 지운다 — `maxConcurrentExecutions: null` 은 「상한 해제」 계약이다(CLE-T-9Q304H,
    // `WorkflowSettingsDto`). null 을 저장하지 않는다.
    if (settings != null) {
      workflow.settings = dropNullSettingKeys({
        ...(workflow.settings ?? {}),
        ...omitUndefined(settings),
      });
    }
    const saved = await this.workflowRepository.save(workflow);
    await this.recordAudit({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.WORKFLOW_UPDATED,
      resourceId: id,
    });
    return saved;
  }

  /**
   * `folderId` 는 같은 워크스페이스의 폴더만(spec 1-data-model §1.1). 종전엔 다른 워크스페이스의 폴더를 그대로 저장했다 — FK 가
   * `SET NULL` 이라 상대가 폴더를 지우면 이 워크플로의 폴더가 비워지고, `duplicate` 가 그 값을 복사했다. `null`(폴더 밖으로)은 통과.
   */
  private async assertFolderInWorkspace(
    folderId: string | null | undefined,
    workspaceId: string,
  ): Promise<void> {
    if (folderId == null) return;
    await assertReferenceInScope(
      this.folderRepository,
      { id: folderId, workspaceId },
      'folderId',
      'Folder not found in this workspace',
    );
  }

  async remove(id: string, workspaceId: string, userId: string): Promise<void> {
    const workflow = await this.findById(id, workspaceId);
    // 트리거는 FK CASCADE 로 함께 지워진다 — 그 트리거들의 자원을 앞뒤로 정리한다
    // (spec 트리거 목록 §4.3). 외부 해제는 트랜잭션 **밖에서 먼저**, 비밀은 **커밋 뒤**.
    const releaser = resolveTriggerResourceReleaser(this.moduleRef);
    await releaser.releaseExternalForParent({ workflowId: id });
    // 상한 · 404 통과 · 반쯤 삭제 로그는 `runDeleteAfterExternalRelease` 가 네 삭제 경로에 같게 건다.
    // 외부 해제는 되돌릴 수 없다 — 조용히 던지면 «발화하지 않는 트리거» 가 아무도 모르게 남는다.
    const triggerIds = await runDeleteAfterExternalRelease(
      this.workflowRepository.manager,
      async (manager) => {
        // 워크플로 행을 먼저 잠그고 연다 — 잠금 뒤엔 이 워크플로를 참조하는 트리거 INSERT 가
        // FK 검사에서 막혀, 비밀을 지울 대상에서 빠지는 트리거가 없다.
        const locked = await releaser.lockParentAndListTriggerIds(manager, {
          workflowId: id,
        });
        // 동시 DELETE 두 건이 잠금 없는 `findById` 를 모두 통과할 수 있다. 먼저 커밋한 쪽이 행을
        // 지웠으면 여기서 멈춘다 — `manager.remove` 는 0행이어도 던지지 않으므로, 그냥 진행하면
        // 두 번째 요청도 성공으로 끝나며 `workflow.deleted` 감사를 한 번 더 남긴다.
        // 트리거 삭제가 이미 «두 번째 요청은 404» 다(spec 트리거 목록 §4.4) — 같은 답으로 맞춘다.
        if (locked.parentPresence === 'absent') {
          throw new NotFoundException({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Workflow not found',
          });
        }
        await manager.remove(workflow);
        return locked.triggerIds;
      },
      {
        logger: this.logger,
        describe: (reason) =>
          `WorkflowsService.remove: workflow=${id} 의 행 삭제가 실패했다 — 그 트리거들의 schedule job·` +
          `provider teardown·listener 해제는 **이미 끝났으므로** 반쯤 삭제된 상태다(비밀은 아직 ` +
          `남아 있다). 수동 정리가 필요하다: ${reason}`,
      },
    );
    await releaser.releaseSecretsAfterCommit(
      triggerIds,
      'WorkflowsService.remove',
    );
    await this.recordAudit({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.WORKFLOW_DELETED,
      resourceId: id,
    });
  }

  /**
   * 워크플로우를 캔버스째 복제한다 (data-flow §1.5).
   *
   * import 경로와 **UUID 재매핑 알고리즘만** 공유하고 게이트는 공유하지 않는다 —
   * label 중복 검사·reserved 변수명 검사·`applyConfigDefaults`·기본 LLM 주입은
   * 전부 "외부에서 들어온 신뢰할 수 없는 페이로드" 를 위한 것이고, 원본은 이미 그
   * 게이트를 통과해 저장된 데이터다. 특히 기본 LLM 주입은 원본이 의도적으로 비워둔
   * `llmConfigId` 를 채워 복제가 설정을 변조하게 만든다 (§Rationale).
   *
   * 복제 범위 밖: 버전 이력(`workflow_version` — 사본은 default `current_version=1`
   * 로 새로 시작), `trigger`, `workflow_test_dataset`, 실행 이력.
   */
  async duplicate(
    id: string,
    workspaceId: string,
    userId: string,
  ): Promise<Workflow & { clearedIntegrationRefs: ClearedIntegrationRef[] }> {
    // 권한·존재 확인은 트랜잭션 밖에서 (없으면 트랜잭션 자체를 열지 않는다).
    const original = await this.findById(id, workspaceId);

    // node/edge 조회(아래 두 SELECT)가 기본 READ COMMITTED 하에서 별도 스냅샷을
    // 쓰면, 그 사이 동시 `saveCanvas()` 커밋이 끼어들 때 read skew 로 그래프
    // 일관성이 깨진 사본이 조용히 생성될 수 있다. `executions.service.ts`
    // `findById` 의 기존 해법(REPEATABLE READ 트랜잭션으로 다중 SELECT 를 단일
    // 스냅샷에 묶기)과 동일하게 isolation 을 명시한다. 그 선례처럼 이 트랜잭션도
    // 원본 row 를 다시 write(UPDATE/DELETE)하지 않고 새 UUID 의 사본 row 만
    // INSERT 하므로 write-write 충돌이 없어 40001(serialization failure) 재시도
    // 로직은 불필요 — 순수 read 스냅샷 고정 목적의 REPEATABLE READ 만으로 충분
    // (그 선례에도 재시도 로직 없음).
    const duplicated = await this.dataSource.transaction(
      'REPEATABLE READ',
      async (manager) => {
        const copy = manager.create(Workflow, {
          name: `${original.name} (Copy)`,
          description: original.description,
          isActive: false,
          // 배열/JSONB 는 얕은 복사 — 반환 엔티티가 원본 엔티티와 참조를 공유하면
          // 호출부의 변이가 원본까지 오염시킨다.
          tags: [...(original.tags ?? [])],
          folderId: original.folderId,
          settings: { ...(original.settings ?? {}) },
          workspaceId,
          createdBy: userId,
          // currentVersion 은 넘기지 않는다 — 엔티티 default(1) 로 새로 시작.
        });
        const savedCopy = await manager.save(Workflow, copy);

        // 노드/엣지는 사본을 쓰는 것과 같은 트랜잭션에서 읽는다 — 실패 시 부분 사본이
        // 남지 않는다.
        const originalNodes = await manager.find(Node, {
          where: { workflowId: id },
        });
        const originalEdges = await manager.find(Edge, {
          where: { workflowId: id },
        });

        // importWorkflow 와 같은 형태 — UUID 를 앱 측에서 사전 발급해 참조 remap 을
        // insert 페이로드에 바로 담는다 (2차 update 루프 없이 왕복 ~2회).
        // manager.insert 는 @BeforeInsert hook·cascade 를 건너뛴다 — Node/Edge 엔티티
        // 에는 둘 다 없음(같은 전제를 고정하는 가드 테스트가 `workflows.service.spec.ts`
        // 의 W3c 가드에 있다).
        const idMap = new Map<string, string>(
          originalNodes.map((node) => [node.id, randomUUID()]),
        );
        // 참조 노드가 원본 조회 결과에 없으면(FK CASCADE 상 발생하지 않아야 하지만)
        // null 로 두어 배치 정보 없는 노드로 취급한다 — 엣지 쪽 skip(아래 flatMap)과
        // 같은 방어적 태도.
        const remap = (nodeId: string | null): string | null =>
          nodeId ? (idMap.get(nodeId) ?? null) : null;

        // Node 필드 집합 3중 중복 지점 1/3 — `importWorkflow()` 의 `nodeRows`,
        // `syncNodes()` 의 신규 `newNode` 리터럴과 컬럼 이름 집합이 동일해야 한다.
        // Node 엔티티에 컬럼을 추가하면 이 3곳 모두 손으로 동기화할 것 — 아래
        // `manager.insert` 는 `QueryDeepPartialEntity<Node>[]` 로 타입을 우회해
        // 하나만 빠뜨려도 컴파일 에러 없이 조용히 필드가 유실된다.
        const nodeRows = originalNodes.map((node) => ({
          id: idMap.get(node.id)!,
          workflowId: savedCopy.id,
          type: node.type,
          category: node.category,
          label: node.label,
          positionX: node.positionX,
          positionY: node.positionY,
          config: { ...node.config },
          isDisabled: node.isDisabled,
          description: node.description,
          containerId: remap(node.containerId),
          toolOwnerId: remap(node.toolOwnerId),
        }));
        // 복제는 요청자가 사본의 작성자다. 사본을 실행하면 실패할 통합 참조는 비우고 응답으로 알린다(REQ-WFLIST-055).
        const cleared = await this.clearCopiedNodeRefs(
          manager,
          workspaceId,
          userId,
          nodeRows,
        );
        if (nodeRows.length > 0) {
          await manager.insert(
            Node,
            nodeRows as QueryDeepPartialEntity<Node>[],
          );
        }

        // Edge 필드 집합 3중 중복 지점 1/3 — `importWorkflow()` 의 `edgeRows`,
        // `syncEdges()` 의 `newEdges` 리터럴과 동기화 필요(컬럼 추가 시 3곳 전부).
        const edgeRows = originalEdges.flatMap((edge) => {
          // FK CASCADE 상 원본에 고아 엣지는 없어야 하지만, 있으면 사본에 옮기지
          // 않는다 (import 경로의 범위 밖 인덱스 skip 과 같은 방어).
          const sourceNodeId = idMap.get(edge.sourceNodeId);
          const targetNodeId = idMap.get(edge.targetNodeId);
          if (!sourceNodeId || !targetNodeId) return [];
          return [
            {
              workflowId: savedCopy.id,
              sourceNodeId,
              sourcePort: edge.sourcePort,
              targetNodeId,
              targetPort: edge.targetPort,
              type: edge.type,
              // node.config 와 같은 이유의 얕은 복사 — 반환/후속 변이가 원본 엔티티를
              // 오염시키지 않게. nullable 이라 값이 없으면 그대로 둔다.
              condition: edge.condition
                ? { ...edge.condition }
                : edge.condition,
            },
          ];
        });
        if (edgeRows.length > 0) {
          await manager.insert(
            Edge,
            edgeRows as QueryDeepPartialEntity<Edge>[],
          );
        }

        return Object.assign(savedCopy, { clearedIntegrationRefs: cleared });
      },
    );
    // 트랜잭션 커밋 뒤 기록. `details.duplicatedFrom` 으로 원본을 남긴다 — 복제본은 별개
    // 리소스지만 사후 감사에서 "어디서 나온 것인가" 가 곧 그 리소스의 출처다.
    await this.recordAudit({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.WORKFLOW_CREATED,
      resourceId: duplicated.id,
      details: { duplicatedFrom: id },
    });
    return duplicated;
  }

  async exportWorkflow(
    id: string,
    workspaceId: string,
  ): Promise<Record<string, unknown>> {
    const workflow = await this.findById(id, workspaceId);
    const nodes = await this.nodeRepository.find({ where: { workflowId: id } });
    const edges = await this.edgeRepository.find({ where: { workflowId: id } });

    return {
      name: workflow.name,
      description: workflow.description,
      tags: workflow.tags,
      settings: workflow.settings,
      nodes: nodes.map((n) => {
        const containerIndex = n.containerId
          ? nodes.findIndex((x) => x.id === n.containerId)
          : -1;
        const toolOwnerIndex = n.toolOwnerId
          ? nodes.findIndex((x) => x.id === n.toolOwnerId)
          : -1;
        return {
          type: n.type,
          category: n.category,
          label: n.label,
          positionX: n.positionX,
          positionY: n.positionY,
          config: n.config,
          isDisabled: n.isDisabled,
          description: n.description,
          containerIndex: containerIndex >= 0 ? containerIndex : null,
          toolOwnerIndex: toolOwnerIndex >= 0 ? toolOwnerIndex : null,
        };
      }),
      edges: edges.map((e) => ({
        sourceNodeIndex: nodes.findIndex((n) => n.id === e.sourceNodeId),
        sourcePort: e.sourcePort,
        targetNodeIndex: nodes.findIndex((n) => n.id === e.targetNodeId),
        targetPort: e.targetPort,
        type: e.type,
        condition: e.condition,
      })),
    };
  }

  async importWorkflow(
    workspaceId: string,
    userId: string,
    dto: ImportWorkflowDto,
  ): Promise<Workflow & { clearedIntegrationRefs: ClearedIntegrationRef[] }> {
    // Imported JSON is new data, never a historical snapshot of this
    // workspace — the legacy-data escape that `restoreVersion` gets does not
    // apply, so the reserved-name gate is always on here.
    this.validateReservedVariableNames(dto.nodes);
    const checkedNodes: WorkflowNodeSaveCheckNode[] = dto.nodes.map(
      (node, i) => ({
        type: node.type,
        config: node.config,
        fieldPrefix: `nodes[${i}].`,
      }),
    );
    assertSopAgentConfigShapes(checkedNodes);
    // 가져온 JSON 은 새 데이터라 워크플로우 호출 노드의 `identity` 입력 매핑도 거부한다(REQ-SUBWF-033).
    assertWorkflowNodeConfigsSavable(checkedNodes);

    // Validate unique labels in imported nodes
    const seen = new Set<string>();
    for (const nodeDto of dto.nodes) {
      if (seen.has(nodeDto.label)) {
        throw new ConflictException({
          code: 'DUPLICATE_NODE_LABEL',
          message: `Duplicate node label in import: "${nodeDto.label}"`,
        });
      }
      seen.add(nodeDto.label);
    }

    // 워크스페이스 기본 LLM provider 는 모든 AI 노드가 공유하므로 트랜잭션
    // 외부에서 1회만 조회한다 (loop 내 호출 방지 + write 트랜잭션에 read 미포함).
    const defaultLlm = await this.modelConfigService.findDefault(
      workspaceId,
      'chat',
    );
    const defaultLlmId = defaultLlm?.id ?? null;

    const imported = await this.dataSource.transaction(async (manager) => {
      const workflow = manager.create(Workflow, {
        name: dto.name,
        description: dto.description,
        tags: dto.tags ?? [],
        // 검증된 WorkflowSettingsDto 인스턴스를 jsonb Record 로 평탄화(값은 동일). null 키는 PATCH 와 같이 뺀다.
        settings: dropNullSettingKeys({ ...dto.settings }),
        workspaceId,
        createdBy: userId,
      });
      const savedWorkflow = await manager.save(Workflow, workflow);

      // perf #10 — 노드/엣지를 행 단위 save 루프 대신 배치 insert 2회로.
      // UUID 를 앱 측에서 사전 생성해 containerIndex/toolOwnerIndex remap 을
      // insert 페이로드에 바로 포함한다 (2차 update 루프 제거: N+P+M → ~3 왕복).
      // 주의: manager.insert 는 @BeforeInsert hook·cascade 를 건너뛴다 — Node/
      // Edge 엔티티에는 둘 다 없음(2026-06-10 확인). 향후 hook 추가 시 배열
      // save 로 되돌릴 것.
      const nodeIdMap: string[] = dto.nodes.map(() => randomUUID());

      // Node 필드 집합 3중 중복 지점 2/3 — `duplicate()` 의 `nodeRows`,
      // `syncNodes()` 의 `newNode` 리터럴과 동기화 필요(컬럼 추가 시 3곳 전부).
      const nodeRows = dto.nodes.map((nodeDto, i) => {
        const withDefaults = this.registry.applyConfigDefaults(
          nodeDto.type,
          nodeDto.config ?? {},
        );
        const finalConfig =
          defaultLlmId &&
          AI_NODE_TYPES_WITH_LLM_CONFIG.has(nodeDto.type) &&
          !withDefaults.llmConfigId
            ? { ...withDefaults, llmConfigId: defaultLlmId }
            : withDefaults;

        // Export 는 container/toolOwner 참조를 nodes 배열 인덱스로 내보낸다 —
        // 사전 생성한 UUID 로 즉시 remap (범위 밖 인덱스는 기존과 동일하게 무시).
        const containerId =
          typeof nodeDto.containerIndex === 'number' &&
          nodeIdMap[nodeDto.containerIndex]
            ? nodeIdMap[nodeDto.containerIndex]
            : undefined;
        const toolOwnerId =
          typeof nodeDto.toolOwnerIndex === 'number' &&
          nodeIdMap[nodeDto.toolOwnerIndex]
            ? nodeIdMap[nodeDto.toolOwnerIndex]
            : undefined;

        // plain literal — manager.insert 는 entity 인스턴스가 아닌 partial 을
        // 받는다 (relation 프로퍼티 타입 충돌 회피. hook/cascade 미사용 전제와
        // 도 일관 — 위 perf #10 주석 참조). JSONB(Record) 컬럼은 TypeORM 의
        // QueryDeepPartialEntity 인덱스-시그니처 quirk 로 단언이 필요하다.
        return {
          id: nodeIdMap[i],
          workflowId: savedWorkflow.id,
          type: nodeDto.type,
          category: nodeDto.category,
          label: nodeDto.label,
          positionX: nodeDto.positionX,
          positionY: nodeDto.positionY,
          config: finalConfig,
          isDisabled: nodeDto.isDisabled ?? false,
          description: nodeDto.description,
          containerId,
          toolOwnerId,
        };
      });
      // 가져오기도 복제와 같은 규칙이다. 요청자가 새 워크플로우의 작성자이고, 다른 워크스페이스에서 내보낸 파일의 통합 id 는
      // 이 워크스페이스에 없으니 모두 비워진다(REQ-WFLIST-054, CLE-WF-LIST 가져오기 5단계).
      const cleared = await this.clearCopiedNodeRefs(
        manager,
        workspaceId,
        userId,
        nodeRows,
      );
      if (nodeRows.length > 0) {
        await manager.insert(Node, nodeRows as QueryDeepPartialEntity<Node>[]);
      }

      // Create edges using index-to-ID mapping
      // Edge 필드 집합 3중 중복 지점 2/3 — `duplicate()` 의 `edgeRows`,
      // `syncEdges()` 의 `newEdges` 리터럴과 동기화 필요(컬럼 추가 시 3곳 전부).
      const edgeRows = (dto.edges ?? []).flatMap((edgeDto) => {
        const sourceId = nodeIdMap[edgeDto.sourceNodeIndex];
        const targetId = nodeIdMap[edgeDto.targetNodeIndex];
        if (!sourceId || !targetId) return [];
        return [
          {
            workflowId: savedWorkflow.id,
            sourceNodeId: sourceId,
            sourcePort: edgeDto.sourcePort ?? 'out',
            targetNodeId: targetId,
            targetPort: edgeDto.targetPort ?? 'in',
            type: (edgeDto.type as EdgeType) ?? EdgeType.DATA,
            condition: edgeDto.condition,
          },
        ];
      });
      if (edgeRows.length > 0) {
        await manager.insert(Edge, edgeRows as QueryDeepPartialEntity<Edge>[]);
      }

      return Object.assign(savedWorkflow, { clearedIntegrationRefs: cleared });
    });
    // 트랜잭션 커밋 뒤 기록. import 도 `create`/`duplicate` 와 같은 **신규 워크플로 생성**이라
    // 같은 액션을 쓴다. `details.imported` 로 유입 경로를 남긴다 — 외부 JSON 이 들어온 것이라
    // 사후 감사에서 "이 워크플로가 어디서 왔나" 가 특히 중요하다.
    //
    // (4차 리뷰 W1. 1차 리뷰 때 `saveCanvas` 와 묶어 미뤘는데, 카디널리티 논거는 캔버스 편집
    // 마다 발동하는 `saveCanvas` 에만 해당하고 import 는 이산적 생성 이벤트라 분리했다.)
    await this.recordAudit({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.WORKFLOW_CREATED,
      resourceId: imported.id,
      details: { imported: true },
    });
    return imported;
  }

  /**
   * 캔버스를 저장하고 저장 응답의 `graphWarnings` 에 백엔드 전용 그래프 경고(심각도 `warning`)를 싣는다. 경고는 커밋한 뒤에
   * 판정하므로 저장을 막지 않는다(CLE-WF-WARN 「백엔드 전용 비동기 규칙」).
   */
  async saveCanvas(
    id: string,
    workspaceId: string,
    userId: string,
    dto: SaveCanvasDto,
  ): Promise<{
    workflow: Workflow;
    nodes: Node[];
    edges: Edge[];
    graphWarnings: GraphWarningRuleResult[];
  }> {
    const {
      clearedIntegrationRefs: _cleared,
      versionId: _versionId,
      ...result
    } = await this.writeCanvas(id, workspaceId, userId, dto, 'save');
    const graphWarnings = await this.evaluateSaveGraphWarnings(
      result.nodes,
      workspaceId,
      id,
    );
    return { ...result, graphWarnings };
  }

  /**
   * 캔버스 저장과 버전 복원이 함께 쓰는 쓰기(CLE-WF-DATA 저장 흐름). 둘은 노드 `config` 의 통합 참조에서만 갈린다. 저장은 바뀐
   * 참조가 쓸 수 없으면 거절하고(REQ-INTMGMT-054), 복원은 지금 노드와 다른 참조 가운데 실행하면 실패할 것을 비운다(REQ-WFVER-026).
   * SOP 에이전트 노드의 저장 검증(설정 모양 · 연결의 서비스 유형 · 기준 URL)과 워크플로우 호출 노드의 `identity` 입력 매핑
   * 거부(REQ-SUBWF-033)도 저장에서만 건다. 복원은 스냅샷의 매핑을 그대로 쓰고 그다음 저장에서 거부된다.
   * 저장은 늘 빈 `clearedIntegrationRefs` 를 돌려준다. `versionId` 는 이번 쓰기로 생긴 버전의 ID 이고 응답에는 싣지 않는다.
   */
  private async writeCanvas(
    id: string,
    workspaceId: string,
    userId: string,
    dto: SaveCanvasDto,
    // `restore`: a historical snapshot may pre-date a gate introduced later,
    // and restoring it must not be blocked by data that was valid when saved.
    // User-initiated `POST /:id/save` keeps every gate on. Currently guards the
    // Manual Trigger parameter schema and the reserved `__` variable-name rule.
    origin: 'save' | 'restore',
  ): Promise<{
    workflow: Workflow;
    nodes: Node[];
    edges: Edge[];
    clearedIntegrationRefs: ClearedIntegrationRef[];
    versionId: string;
  }> {
    await this.findById(id, workspaceId);
    const skipLegacyDataGates = origin === 'restore';

    // Server-side validation: Manual Trigger must exist and be unique
    this.validateManualTrigger(dto, skipLegacyDataGates);
    this.validateUniqueLabels(dto);
    // 버전 복원(`skipLegacyDataGates`)에서도 건너뛰지 않는다 — 옛 데이터 호환 게이트가 아니라 워크스페이스 경계다.
    this.validateCanvasReferences(dto);
    if (!skipLegacyDataGates) this.validateReservedVariableNames(dto.nodes);

    return this.dataSource.transaction(async (manager) => {
      // 트랜잭션의 첫 문장으로 워크플로우 행을 잠근다. 같은 워크플로우의 동시 저장이 여기서 줄을 서므로 아래에서 읽는 저장된
      // 노드가 통합 참조 검사의 기준선이 된다(CLE-WF-DATA 저장 3단계). 잠근 행의 값에 1 을 더하므로 버전 UPDATE 도 늘 나간다.
      const workflow = await lockWorkflowInWorkspace(manager, id, workspaceId);
      if (dto.name !== undefined) {
        workflow.name = dto.name;
      }
      workflow.currentVersion = (workflow.currentVersion ?? 0) + 1;
      await manager.save(Workflow, workflow);

      const existingNodes = await manager.find(Node, {
        where: { workflowId: id },
      });
      const { nodes: checkedNodes, clearedIntegrationRefs } =
        await this.applyIntegrationRefRules(
          manager,
          workspaceId,
          userId,
          workflow,
          dto.nodes,
          existingNodes,
          origin,
        );
      const canvas: SaveCanvasDto = { ...dto, nodes: checkedNodes };

      const savedNodes = await this.syncNodes(
        manager,
        id,
        canvas,
        existingNodes,
      );
      const savedEdges = await this.syncEdges(manager, id, canvas);

      // parallel-p2 §6 (결정 D + E, 2026-05-30) — cross-node graphWarningRules
      // 의 backend 측 enforcement. 같은 transaction 안에서 평가 → severity
      // 'error' 가 하나라도 있으면 throw → transaction rollback → 저장 차단.
      // frontend canvas 우회 (직접 API 호출 / 옛 워크플로 마이그레이션) 케이스
      // 의 안전망. SoT: spec/conventions/cross-node-warning-rules.md.
      this.evaluateGraphWarnings(savedNodes, savedEdges);

      // AI Agent 저장 시점 도구 payload 예산 경고(backend-only async rule) 의
      // 저장 차단 게이트 (3중 가드 ①). severity `error` (AI_AGENT_TOOL_BUDGET_
      // STRICT_SAVE=true 시 hard 초과 승격) 가 하나라도 있으면 GRAPH_VALIDATION_
      // FAILED 로 transaction rollback. flag 기본 off 면 평가 자체 skip(도달 불가
      // 차단 분기 비용 회피). 켜져 있을 때만 트랜잭션 매니저 스코프 repository 로
      // 통합을 배치 조회한다(추가 커넥션 미확보). 표면화는 getGraphWarnings 전담.
      await this.evaluateToolPayloadWarningsAndThrow(
        manager,
        savedNodes,
        workspaceId,
        workflow.createdBy ?? null,
      );

      // Snapshot creation runs in the same transaction so canvas + version
      // either both commit or both roll back. The pessimistic lock inside
      // createVersion serialises concurrent saves on this workflow.
      const version = await this.workflowVersionsService.createVersion(
        id,
        userId,
        this.buildSnapshot(workflow, savedNodes, savedEdges),
        dto.changeSummary,
        manager,
      );

      return {
        workflow,
        nodes: savedNodes,
        edges: savedEdges,
        clearedIntegrationRefs,
        versionId: version.id,
      };
    });
  }

  /**
   * 복제 · 가져오기가 새로 만드는 노드 행의 쓸 수 없는 통합 참조를 비운다(REQ-WFLIST-054 · 055). 요청자가 새 워크플로우의
   * 작성자다. `nodeRows` 의 `config` 를 비운 사본으로 바꾸고 비운 참조를 돌려준다. 두 경로가 같은 규칙을 한 곳에서 쓴다.
   */
  private async clearCopiedNodeRefs(
    manager: EntityManager,
    workspaceId: string,
    userId: string,
    nodeRows: Array<{
      id: string;
      type: string;
      label: string;
      config: Record<string, unknown>;
    }>,
  ): Promise<ClearedIntegrationRef[]> {
    const { configs, cleared } = await clearUnusableNodeIntegrationRefs(
      manager,
      this.logger,
      {
        workspaceId,
        workflowAuthorId: userId,
        check: { path: 'clone' },
        nodes: nodeRows.map((row) => ({
          nodeId: row.id,
          nodeLabel: row.label,
          type: row.type,
          config: row.config,
        })),
      },
    );
    nodeRows.forEach((row, i) => {
      row.config = configs[i];
    });
    return cleared;
  }

  /**
   * 캔버스 노드의 통합 참조를 저장된 노드와 비교해 경로 규칙대로 다룬다(CLE-PLAT-DATA-INTREF 「통합 참조」). 워크플로우 행을 잠근 뒤
   * 같은 트랜잭션에서 부른다. 저장된 노드의 유형이 기준이다(`syncNodes` 는 저장된 노드의 유형을 바꾸지 않는다).
   * 저장(`save`)에서는 SOP 에이전트 노드의 저장 검증과 워크플로우 호출 노드의 `identity` 입력 매핑 거부도 여기서 건다.
   */
  private async applyIntegrationRefRules(
    manager: EntityManager,
    workspaceId: string,
    userId: string,
    workflow: Workflow,
    nodes: SaveCanvasDto['nodes'],
    existingNodes: Node[],
    origin: 'save' | 'restore',
  ): Promise<{
    nodes: SaveCanvasDto['nodes'];
    clearedIntegrationRefs: ClearedIntegrationRef[];
  }> {
    const existingNodeMap = new Map(existingNodes.map((n) => [n.id, n]));
    const refNodes = nodes.map((node, i) => {
      const stored = existingNodeMap.get(node.id);
      return {
        nodeId: node.id,
        nodeLabel: node.label,
        type: stored?.type ?? node.type,
        config: node.config ?? {},
        stored: stored
          ? { type: stored.type, config: stored.config }
          : undefined,
        fieldPrefix: `nodes[${i}].`,
      };
    });
    const workflowAuthorId = workflow.createdBy ?? null;
    if (origin === 'save') {
      await assertNodeIntegrationRefsUsable(manager, this.logger, {
        workspaceId,
        workflowAuthorId,
        saverId: userId,
        nodes: refNodes,
      });
      // 통합 참조 검사를 통과한 연결만 서비스 유형 · 기준 URL 을 본다(CLE-NODE-SOP-CONFIG 「저장 검증」).
      await assertSopAgentConfigsSavable(manager, {
        workspaceId,
        nodes: refNodes,
      });
      // 이미 저장된 매핑도 다음 저장에서 거부한다(REQ-SUBWF-033, CLE-NODE-SUBWF 「고객 식별」).
      assertWorkflowNodeConfigsSavable(refNodes);
      return { nodes, clearedIntegrationRefs: [] };
    }
    const { configs, cleared } = await clearUnusableNodeIntegrationRefs(
      manager,
      this.logger,
      {
        workspaceId,
        workflowAuthorId,
        check: { path: 'restore' },
        nodes: refNodes,
      },
    );
    return {
      nodes: nodes.map((node, i) =>
        configs[i] === refNodes[i].config
          ? node
          : { ...node, config: configs[i] },
      ),
      clearedIntegrationRefs: cleared,
    };
  }

  async restoreVersion(
    workflowId: string,
    workspaceId: string,
    versionId: string,
    userId: string,
  ): Promise<{
    workflow: Workflow;
    nodes: Node[];
    edges: Edge[];
    clearedIntegrationRefs: ClearedIntegrationRef[];
    graphWarnings: GraphWarningRuleResult[];
  }> {
    await this.findById(workflowId, workspaceId);
    const target = await this.workflowVersionsService.findOne(
      workflowId,
      versionId,
    );

    // Reject obviously malformed snapshots before they reach saveCanvas, where
    // a missing `nodes` array would silently wipe the canvas.
    const snapshot = target.snapshot as {
      name?: unknown;
      nodes?: unknown;
      edges?: unknown;
    };
    if (
      !Array.isArray(snapshot.nodes) ||
      !Array.isArray(snapshot.edges) ||
      (snapshot.name !== undefined && typeof snapshot.name !== 'string')
    ) {
      throw new BadRequestException({
        code: 'INVALID_VERSION_SNAPSHOT',
        message: 'Version snapshot is malformed and cannot be restored',
      });
    }

    const dto: SaveCanvasDto = {
      name: snapshot.name,
      nodes: snapshot.nodes as SaveCanvasDto['nodes'],
      edges: snapshot.edges as SaveCanvasDto['edges'],
      changeSummary: `Restored from v${target.version}`,
    };

    const { versionId: newVersionId, ...result } = await this.writeCanvas(
      workflowId,
      workspaceId,
      userId,
      dto,
      'restore',
    );
    // 복원 트랜잭션이 커밋된 뒤에 남긴다. 기록 실패는 `record` 가 삼켜 복원 응답을 깨지 않는다
    // ([감사 액션 카탈로그](CLE-OBS-AUDIT-CATALOG) `workflow.version_restored`).
    await this.recordAudit({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.WORKFLOW_VERSION_RESTORED,
      resourceId: workflowId,
      details: { originalVersionId: target.id, newVersionId },
    });
    const graphWarnings = await this.evaluateSaveGraphWarnings(
      result.nodes,
      workspaceId,
      workflowId,
    );
    return { ...result, graphWarnings };
  }

  private buildSnapshot(
    workflow: Workflow,
    nodes: Node[],
    edges: Edge[],
  ): Record<string, unknown> {
    return {
      name: workflow.name,
      description: workflow.description,
      nodes: nodes.map((n) => ({
        id: n.id,
        type: n.type,
        category: n.category,
        label: n.label,
        positionX: n.positionX,
        positionY: n.positionY,
        config: n.config ?? {},
        isDisabled: n.isDisabled ?? false,
        description: n.description ?? null,
        containerId: n.containerId ?? null,
        toolOwnerId: n.toolOwnerId ?? null,
      })),
      edges: edges.map((e) => ({
        id: e.id,
        sourceNodeId: e.sourceNodeId,
        sourcePort: e.sourcePort,
        targetNodeId: e.targetNodeId,
        targetPort: e.targetPort,
        type: e.type,
        condition: e.condition ?? null,
      })),
    };
  }

  /**
   * SUMMARY#1/2 — 컨트롤러 Repository 직접 접근 캡슐화 + 단일 evaluateGraphWarningRulesForGraph 진입점.
   *
   * GET /workflows/:id/graph-warnings 엔드포인트 응답 shape 을 반환.
   * 워크플로 nodes/edges 를 로드하고 graphWarningRules 를 평가한다.
   * throwOnError=false(기본) 이면 결과만 반환; throwOnError=true 이면
   * severity=error 시 BadRequestException throw (saveCanvas 경로와 동일).
   *
   * `workspaceId` 는 AI Agent 저장 시점 도구 payload 예산 경고(backend-only rule
   * `ai_agent:tool-payload-budget`)가 통합을 테넌트 경계 안에서 배치 조회해 결과
   * 배열에 append 하는 데 필요하다(cross-node-warning-rules §5 backend-only 예외).
   *
   * SoT: spec/conventions/cross-node-warning-rules.md.
   */
  async getGraphWarnings(
    workflowId: string,
    workspaceId: string,
    opts: { throwOnError?: boolean } = {},
  ): Promise<{
    results: GraphWarningRuleResult[];
    hasError: boolean;
    hasWarning: boolean;
  }> {
    const [nodes, edges, workflow] = await Promise.all([
      this.nodeRepository.find({ where: { workflowId } }),
      this.edgeRepository.find({ where: { workflowId } }),
      this.workflowRepository.findOne({
        where: { id: workflowId, workspaceId },
        select: { id: true, createdBy: true },
      }),
    ]);
    // AI Agent 저장 시점 도구 payload 예산 경고(backend-only async rule) 를
    // 결과 배열에 append — 이 backend-only 결과의 표면화는 본 조회 endpoint 가
    // 전담한다 (cross-node-warning-rules §5, ai-agent §10).
    const toolBudgetResults = await this.evaluateToolPayloadWarnings(
      nodes,
      workspaceId,
      workflow?.createdBy ?? null,
    );
    // SOP 에이전트 노드 그래프 경고(백엔드 전용). 워크플로우가 이 워크스페이스에 없으면 노드도 보지 않는다.
    const sopAgentResults = workflow
      ? await this.evaluateSopAgentWarnings(nodes, workspaceId, workflowId)
      : [];
    const results: GraphWarningRuleResult[] = [
      ...evaluateGraphWarningRulesForGraph(
        { nodes, edges },
        (type) => this.registry.getComponent(type)?.metadata.graphWarningRules,
      ),
      // graph 전역 사이클 경고 (warning-only) — canvas 로컬 평가와 동일 규칙을
      // backend 응답에도 포함해 두 surface 가 일치하게 한다.
      ...evaluateGraphCycleWarnings({ nodes, edges }),
      ...toolBudgetResults,
      ...sopAgentResults,
    ];
    const errors = results.filter((r) => r.severity === 'error');
    if (opts.throwOnError && errors.length > 0) {
      throw new BadRequestException({
        code: 'GRAPH_VALIDATION_FAILED',
        message: `Graph validation failed: ${errors[0].message}`,
        details: { errors },
      });
    }
    return {
      results,
      hasError: errors.length > 0,
      hasWarning: results.some((r) => r.severity === 'warning'),
    };
  }

  /**
   * Cross-node graphWarningRules 평가 (parallel-p2 §6, 결정 D + E + I).
   * severity 'error' 가 하나라도 있으면 BadRequestException 으로 transaction
   * rollback → 저장 차단. frontend canvas 가 사전 평가하지만 직접 API 호출 /
   * 옛 워크플로 마이그레이션 케이스의 backend 안전망.
   *
   * 본 private 메서드는 saveCanvas 트랜잭션 안에서 이미 로드된 nodes/edges 로
   * 호출되므로 DB 쿼리를 중복 발행하지 않는다. 외부 호출은 getGraphWarnings 사용.
   *
   * SoT: spec/conventions/cross-node-warning-rules.md.
   */
  private evaluateGraphWarnings(nodes: Node[], edges: Edge[]): void {
    const results = evaluateGraphWarningRulesForGraph(
      { nodes, edges },
      (type) => this.registry.getComponent(type)?.metadata.graphWarningRules,
    );
    const errors = results.filter((r) => r.severity === 'error');
    if (errors.length > 0) {
      throw new BadRequestException({
        code: 'GRAPH_VALIDATION_FAILED',
        message: `Graph validation failed: ${errors[0].message}`,
        details: { errors },
      });
    }
  }

  /**
   * AI Agent 저장 시점 도구 payload 예산 경고 평가 (backend-only async rule).
   * 각 ai_agent 노드의 `presentationTools`·`mcpServers`(connected cafe24/makeshop
   * 정적 카탈로그) 로부터 config-time 도구 정의 payload 를 재현해 예산 초과를
   * GraphWarningRuleResult 로 낸다. 통합은 그래프 전체 integrationId 를 모아 단일
   * 배치(`In()`)로 로드(§loadIntegrationsForBudget) — 노드 수 만큼의 N+1 회피.
   * `repo` 를 넘기면 그 스코프로 조회한다(saveCanvas 는 트랜잭션 매니저 repository
   * 를 넘겨 추가 커넥션을 잡지 않는다). SoT: ai-agent §4.2·§10, cross-node-warning-rules §5·§8.
   */
  private evaluateToolPayloadWarnings(
    nodes: Node[],
    workspaceId: string,
    workflowAuthorId: string | null,
    repo: Repository<Integration> = this.integrationRepository,
  ): Promise<GraphWarningRuleResult[]> {
    return evaluateAiAgentToolPayloadWarnings(nodes, {
      loadIntegrations: (ids) =>
        this.loadIntegrationsForBudget(
          ids,
          workspaceId,
          workflowAuthorId,
          repo,
        ),
    });
  }

  /**
   * 저장 · 복원 응답의 `graphWarnings`. 커밋한 뒤 판정하는 백엔드 전용 그래프 경고이고 지금은 SOP 에이전트 노드의 네 규칙이다.
   * AI 에이전트 노드의 도구 payload 예산 경고는 그래프 경고 조회(`getGraphWarnings`)에만 싣는다. 경고가 있으면 로그를 남긴다.
   */
  private async evaluateSaveGraphWarnings(
    nodes: Node[],
    workspaceId: string,
    workflowId: string,
  ): Promise<GraphWarningRuleResult[]> {
    const results = await this.evaluateSopAgentWarnings(
      nodes,
      workspaceId,
      workflowId,
    );
    if (results.length > 0) {
      this.logger.log(
        `Workflow ${workflowId} saved with graph warnings: ${results
          .map((r) => `${r.ruleId}@${r.nodeId}`)
          .join(', ')}`,
      );
    }
    return results;
  }

  /**
   * SOP 에이전트 노드의 그래프 경고 네 규칙(CLE-NODE-SOP-CONFIG 「그래프 경고」). 트랜잭션 밖의 매니저로 조회한다. 조회가
   * 실패하면 경고 없이 넘어가고 로그만 남긴다. 실행할 때 노드와 도구 실행기가 같은 조건을 다시 확인한다.
   */
  private async evaluateSopAgentWarnings(
    nodes: Node[],
    workspaceId: string,
    workflowId: string,
  ): Promise<GraphWarningRuleResult[]> {
    try {
      return await evaluateSopAgentGraphWarnings(
        nodes,
        createSopAgentGraphWarningDeps(this.dataSource.manager, {
          workspaceId,
          workflowId,
        }),
      );
    } catch (err) {
      this.logger.warn(
        `SOP agent graph warnings skipped for workflow ${workflowId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  /**
   * saveCanvas 트랜잭션 내 저장 차단 게이트 (3중 가드 ①). tool-payload 경고 중
   * severity `error` 가 있으면 기존 GRAPH_VALIDATION_FAILED 로 throw → rollback.
   *
   * severity `error` 는 `AI_AGENT_TOOL_BUDGET_STRICT_SAVE` opt-in 에서만 발생하므로,
   * 그 flag 가 꺼져 있으면(기본) 평가 자체를 **skip** 한다 — 매 저장마다 도달 불가능한
   * 차단 분기를 위해 통합 조회 비용을 지불하지 않는다. 켜져 있을 때만 트랜잭션 매니저
   * 스코프 repository 로 조회해(추가 커넥션 미확보) 평가한다. warning 표면화는
   * getGraphWarnings 가 전담(saveCanvas 응답 계약 불변).
   */
  private async evaluateToolPayloadWarningsAndThrow(
    manager: EntityManager,
    nodes: Node[],
    workspaceId: string,
    workflowAuthorId: string | null,
  ): Promise<void> {
    if (!toolBudgetStrictSave()) return;
    const results = await this.evaluateToolPayloadWarnings(
      nodes,
      workspaceId,
      workflowAuthorId,
      manager.getRepository(Integration),
    );
    const errors = results.filter((r) => r.severity === 'error');
    if (errors.length > 0) {
      throw new BadRequestException({
        code: 'GRAPH_VALIDATION_FAILED',
        message: `Graph validation failed: ${errors[0].message}`,
        details: { errors },
      });
    }
  }

  /**
   * budget 재현용 통합 배치 best-effort 로드 — `In(ids)` 단일 쿼리로 워크스페이스
   * 경계 안에서 조회하고 id→Integration Map 을 만든다. runtime `getForExecution`
   * 과 동일하게 credentials 가 entity transformer 로 복호화된 row 를 주되,
   * not-found·credentials unreadable 은 Map 에서 제외해(해당 server 는 재현에서
   * skip) 저장/조회를 절대 깨뜨리지 않는다.
   *
   * 개인 통합은 실행 시점과 같은 판정(CLE-INT-MANAGE 「개인 통합 사용 판정」)을 통과한 것만 넣는다. 실행이 건너뛸 MCP 서버를
   * 예산에 넣지 않기 위해서다. 참조는 리터럴만 모으므로 표현식 조건은 늘 통과한다. 경고 계산이라 거절 로그는 남기지 않는다.
   */
  private async loadIntegrationsForBudget(
    ids: readonly string[],
    workspaceId: string,
    workflowAuthorId: string | null,
    repo: Repository<Integration>,
  ): Promise<Map<string, Integration>> {
    const map = new Map<string, Integration>();
    if (ids.length === 0) return map;
    const rows = (
      await repo.find({
        where: { id: In([...ids]), workspaceId },
      })
    ).filter((row) => !isUnreadableCredentials(row.credentials));
    for (const row of await filterExecutionUsableIntegrations(
      repo,
      { workspaceId, workflowAuthorId },
      rows,
    )) {
      map.set(row.id, row);
    }
    return map;
  }

  private validateManualTrigger(
    dto: SaveCanvasDto,
    skipParamSchemaValidation = false,
  ): void {
    const triggerNodes = dto.nodes.filter(
      (n) => n.type === MANUAL_TRIGGER_TYPE,
    );
    if (triggerNodes.length === 0) {
      throw new BadRequestException(
        'Workflow must contain a Manual Trigger node',
      );
    }
    if (triggerNodes.length > 1) {
      throw new BadRequestException(
        'Workflow cannot contain more than one Manual Trigger node',
      );
    }
    // Reject malformed parameter definitions at save time. spec
    // 4-nodes/7-trigger/1-manual-trigger.md §6 places these structural checks
    // at "저장 시점" (handler.validate). Without this gate an invalid slot
    // (e.g. a leftover empty-name row) persists silently; at runtime it then
    // either strips every parameter's default (loadTriggerParameterSchema
    // discards the whole schema) or fails the run with a generic
    // INVALID_NODE_CONFIG (the engine's handler.validate pre-flight). Blocking
    // here surfaces the precise per-field error immediately, on save.
    if (skipParamSchemaValidation) return;
    const params = (
      triggerNodes[0].config as { parameters?: unknown } | undefined
    )?.parameters;
    if (params !== undefined) {
      const errors = validateTriggerParameterSchema(params);
      if (errors.length > 0) {
        throw new BadRequestException({
          code: 'INVALID_TRIGGER_PARAMETERS',
          message: 'Manual Trigger has an invalid parameter schema',
          details: toTriggerParameterErrorDetails(errors),
        });
      }
    }
  }

  /**
   * L0 — reject literal `__`-prefixed variable names at save time.
   *
   * `variables.__*` is the engine's reserved system namespace
   * (`spec/conventions/execution-context.md` 원칙 5). Without this gate the
   * only enforcement is the engine's pre-flight `handler.validate` (L1), which
   * fires mid-run: the workflow saves fine and then dies on its next
   * execution. Blocking here surfaces the exact node + field immediately, the
   * same reasoning as `validateManualTrigger`'s parameter-schema gate.
   *
   * Literal names only. A name written as `{{ }}` resolves at runtime, so the
   * handlers re-check the resolved value (L2) — that is the layer that
   * actually enforces the reservation.
   */
  private validateReservedVariableNames(
    // Shared by `saveCanvas` (nodes carry `id`) and `importWorkflow` (ids are
    // regenerated after this gate, so fall back to the label).
    nodes: ReadonlyArray<{
      id?: string;
      label?: string;
      type: string;
      config?: unknown;
    }>,
  ): void {
    const offenders: Array<{ node: string; field: string; name: string }> = [];

    for (const node of nodes) {
      const nodeRef = node.id ?? node.label ?? '';
      if (node.type === VARIABLE_DECLARATION_TYPE) {
        const vars = (node.config as { variables?: unknown } | undefined)
          ?.variables;
        if (!Array.isArray(vars)) continue;
        vars.forEach((v, i) => {
          const name = (v as { name?: unknown } | undefined)?.name;
          if (isReservedVariableName(name)) {
            offenders.push({
              node: nodeRef,
              field: `variables[${i}].name`,
              name: name as string,
            });
          }
        });
      } else if (node.type === VARIABLE_MODIFICATION_TYPE) {
        const mods = (node.config as { modifications?: unknown } | undefined)
          ?.modifications;
        if (!Array.isArray(mods)) continue;
        mods.forEach((m, i) => {
          const name = (m as { variable?: unknown } | undefined)?.variable;
          if (isReservedVariableName(name)) {
            offenders.push({
              node: nodeRef,
              field: `modifications[${i}].variable`,
              name: name as string,
            });
          }
        });
      }
    }

    if (offenders.length > 0) {
      throw new BadRequestException({
        code: RESERVED_VARIABLE_NAME_CODE,
        message: `Variable names must not start with the reserved prefix "${RESERVED_VARIABLE_PREFIX}"`,
        details: { offenders },
      });
    }
  }

  private validateUniqueLabels(dto: SaveCanvasDto): void {
    const seen = new Set<string>();
    for (const node of dto.nodes) {
      if (seen.has(node.label)) {
        throw new ConflictException({
          code: 'DUPLICATE_NODE_LABEL',
          message: `Duplicate node label: "${node.label}"`,
        });
      }
      seen.add(node.label);
    }
  }

  /**
   * 노드 간 참조(`containerId` · `toolOwnerId` · 엣지 끝점)는 **이번 페이로드의 노드**만 가리킨다(spec 1-data-model §1.1). 저장 뒤
   * 워크플로의 노드가 정확히 페이로드의 노드라(없는 노드는 `syncNodes` 가 지운다), 페이로드 밖을 가리키면 다른 워크플로 — 다른
   * 워크스페이스 포함 — 의 노드이거나 곧 지워질 노드다. 종전엔 그대로 저장돼 남의 노드를 가리키거나 FK 위반(500)이 났다.
   * 틀린 참조는 전부 싣는다. type · 순환 검사는 실행 시점 몫이다(spec data-flow/11-workflow §1.2).
   */
  private validateCanvasReferences(dto: SaveCanvasDto): void {
    const nodeIds = new Set(dto.nodes.map((node) => node.id));
    const invalid: InvalidReference[] = [];
    dto.nodes.forEach((node, i) => {
      if (node.containerId && !nodeIds.has(node.containerId)) {
        invalid.push({
          field: `nodes[${i}].containerId`,
          message: 'Container node not found in this canvas',
        });
      }
      if (node.toolOwnerId && !nodeIds.has(node.toolOwnerId)) {
        invalid.push({
          field: `nodes[${i}].toolOwnerId`,
          message: 'Tool owner node not found in this canvas',
        });
      }
    });
    dto.edges.forEach((edge, i) => {
      if (!nodeIds.has(edge.sourceNodeId)) {
        invalid.push({
          field: `edges[${i}].sourceNodeId`,
          message: 'Source node not found in this canvas',
        });
      }
      if (!nodeIds.has(edge.targetNodeId)) {
        invalid.push({
          field: `edges[${i}].targetNodeId`,
          message: 'Target node not found in this canvas',
        });
      }
    });
    if (invalid.length > 0) throwInvalidReferences(invalid);
  }

  private async syncNodes(
    manager: EntityManager,
    workflowId: string,
    dto: SaveCanvasDto,
    // 워크플로우 행을 잠근 뒤 읽은 이 워크플로우의 노드(`writeCanvas`). 통합 참조 검사와 같은 기준선을 쓴다.
    existingNodes: Node[],
  ): Promise<Node[]> {
    const existingNodeMap = new Map(existingNodes.map((n) => [n.id, n]));
    await this.assertNewNodeIdsUnused(manager, dto, existingNodeMap);
    const submittedNodeIds = new Set(dto.nodes.map((n) => n.id));

    // Delete nodes not in submitted list
    const nodesToDelete = existingNodes.filter(
      (n) => !submittedNodeIds.has(n.id),
    );
    if (nodesToDelete.length > 0) {
      await manager.remove(Node, nodesToDelete);
    }

    // Prepare nodes for batch save
    const nodesToSave: Node[] = [];
    for (const nodeDto of dto.nodes) {
      const existing = existingNodeMap.get(nodeDto.id);
      if (existing) {
        existing.label = nodeDto.label;
        existing.positionX = nodeDto.positionX;
        existing.positionY = nodeDto.positionY;
        existing.config = nodeDto.config ?? {};
        existing.isDisabled = nodeDto.isDisabled ?? false;
        existing.description = nodeDto.description ?? existing.description;
        existing.containerId = nodeDto.containerId ?? null;
        existing.toolOwnerId = nodeDto.toolOwnerId ?? null;
        nodesToSave.push(existing);
      } else {
        // Node 필드 집합 3중 중복 지점 3/3 — `duplicate()` 의 `nodeRows`,
        // `importWorkflow()` 의 `nodeRows` 와 동기화 필요(컬럼 추가 시 3곳 전부).
        const newNode = manager.create(Node, {
          id: nodeDto.id,
          workflowId,
          type: nodeDto.type,
          category: nodeDto.category,
          label: nodeDto.label,
          positionX: nodeDto.positionX,
          positionY: nodeDto.positionY,
          config: nodeDto.config ?? {},
          isDisabled: nodeDto.isDisabled ?? false,
          description: nodeDto.description,
          containerId: nodeDto.containerId ?? null,
          toolOwnerId: nodeDto.toolOwnerId ?? null,
        });
        nodesToSave.push(newNode);
      }
    }

    // Batch save all nodes at once
    return manager.save(Node, nodesToSave);
  }

  /**
   * 이 워크플로에 없는 노드 id 는 새 노드다 — **어느 행도 쓰지 않는** id 여야 한다(spec 1-data-model §1.1). 아래 신규 분기는
   * `manager.create(Node, { id, … })` 를 `save` 하는데, TypeORM `save` 는 id 로만 행을 찾아 있으면 UPDATE 한다. 그래서 종전엔
   * 다른 워크플로(다른 워크스페이스 포함)의 노드 id 를 실으면 그 행이 이 워크플로로 옮겨지고 덮였다. 프런트는 새 노드 · 붙여넣기 ·
   * 복제 때 id 를 새로 발급하므로 정상 흐름은 여기 걸리지 않는다.
   */
  private async assertNewNodeIdsUnused(
    manager: EntityManager,
    dto: SaveCanvasDto,
    existingNodeMap: Map<string, Node>,
  ): Promise<void> {
    const fresh = dto.nodes
      .map((node, i) => ({ id: node.id, i }))
      .filter(({ id }) => !existingNodeMap.has(id));
    if (fresh.length === 0) return;
    const taken = await manager.find(Node, {
      where: { id: In(fresh.map(({ id }) => id)) },
      select: { id: true },
    });
    if (taken.length === 0) return;
    const takenIds = new Set(taken.map((node) => node.id));
    throwInvalidReferences(
      fresh
        .filter(({ id }) => takenIds.has(id))
        .map(({ i }) => ({
          field: `nodes[${i}].id`,
          message: 'Node id is already used by another workflow',
        })),
    );
  }

  private async syncEdges(
    manager: EntityManager,
    workflowId: string,
    dto: SaveCanvasDto,
  ): Promise<Edge[]> {
    // Delete all existing edges
    const existingEdges = await manager.find(Edge, {
      where: { workflowId },
    });
    if (existingEdges.length > 0) {
      await manager.remove(Edge, existingEdges);
    }

    if (dto.edges.length === 0) {
      return [];
    }

    // Batch create all edges
    // Edge 필드 집합 3중 중복 지점 3/3 — `duplicate()` 의 `edgeRows`,
    // `importWorkflow()` 의 `edgeRows` 와 동기화 필요(컬럼 추가 시 3곳 전부).
    const newEdges = dto.edges.map((edgeDto) =>
      manager.create(Edge, {
        workflowId,
        sourceNodeId: edgeDto.sourceNodeId,
        sourcePort: edgeDto.sourcePort ?? 'out',
        targetNodeId: edgeDto.targetNodeId,
        targetPort: edgeDto.targetPort ?? 'in',
        type: edgeDto.type ?? EdgeType.DATA,
        condition: edgeDto.condition ?? undefined,
      }),
    );

    return manager.save(Edge, newEdges);
  }

  /**
   * 정렬 컬럼 화이트리스트 — `orderBy(`w.${col}`)` 에 보간되므로 SQL injection 방어의
   * 핵심 경로다. 미허용 값은 `created_at` 으로 폴백한다. 요청 경로에서는 이미
   * `PaginationQueryDto` 의 `@Matches(/^[a-zA-Z][a-zA-Z0-9_]*$/)` 가 1차 차단하지만,
   * 서비스 단독 호출(다른 internal caller)에 대한 다층 방어로 여기서도 검증한다.
   * (`last_run` 은 findAll 에서 별도 분기 처리되어 여기 도달하지 않는다.)
   */
  private getSortColumn(sort: string): string {
    const allowed: Record<string, string> = {
      created_at: 'created_at',
      updated_at: 'updated_at',
      name: 'name',
    };
    return pickSortColumn(allowed, sort, 'created_at');
  }
}
