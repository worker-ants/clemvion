import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { omitUndefined } from '../../common/utils/omit-undefined';
import {
  type InvalidReference,
  throwInvalidReferences,
} from '../../common/utils/reference-in-scope';
import { Node } from './entities/node.entity';
import { Workflow } from '../workflows/entities/workflow.entity';
import {
  assertWorkflowInWorkspace,
  lockWorkflowInWorkspace,
} from '../workflows/workflow-ownership.util';
import { assertNodeIntegrationRefsUsable } from '../integrations/node-integration-ref-check';
import { assertSopAgentConfigsSavable } from '../integrations/sop-agent-config-check';
import { assertWorkflowNodeConfigsSavable } from '../workflows/workflow-node-save-check';
import { CreateNodeDto } from './dto/create-node.dto';
import { UpdateNodeDto } from './dto/update-node.dto';

@Injectable()
export class NodesService {
  private readonly logger = new Logger(NodesService.name);

  constructor(
    @InjectRepository(Node)
    private readonly nodeRepository: Repository<Node>,
    @InjectRepository(Workflow)
    private readonly workflowRepository: Repository<Workflow>,
  ) {}

  async findByWorkflow(
    workflowId: string,
    workspaceId: string,
  ): Promise<Node[]> {
    await assertWorkflowInWorkspace(
      this.workflowRepository,
      workflowId,
      workspaceId,
    );
    return this.nodeRepository.find({
      where: { workflowId },
      order: { createdAt: 'ASC' },
    });
  }

  /**
   * 노드 `config` 를 쓰는 생성 · 수정은 워크플로우 행을 잠근 트랜잭션에서 통합 참조를 검사하고 저장한다(CLE-WF-DATA 저장 3단계,
   * REQ-INTMGMT-054). 새로 넣거나 바꾼 참조만 보고, 생성은 모든 참조가 새 참조다. SOP 에이전트 노드는 통합 참조 검사 뒤에 설정
   * 모양과 바꾼 연결의 서비스 유형 · 기준 URL 을 본다(CLE-NODE-SOP-CONFIG 「저장 검증」). 워크플로우 호출 노드는 그다음
   * `identity` 입력 매핑을 거부한다(REQ-SUBWF-033). 수정은 `config` 를 보낸 요청만 검사하고, 저장된 매핑을 그대로 다시 보내도 거부한다.
   */
  async create(
    workflowId: string,
    workspaceId: string,
    userId: string,
    dto: CreateNodeDto,
  ): Promise<Node> {
    return this.nodeRepository.manager.transaction(async (manager) => {
      // 잠글 행이 없으면(다른 워크스페이스 포함) `assertWorkflowInWorkspace` 와 같은 404 다.
      const workflow = await lockWorkflowInWorkspace(
        manager,
        workflowId,
        workspaceId,
      );
      const nodes = manager.getRepository(Node);
      await this.assertLabelUnique(nodes, workflowId, dto.label);
      await this.assertPlacementInWorkflow(nodes, workflowId, dto);
      const checked = [
        {
          nodeId: null,
          type: dto.type,
          config: dto.config ?? {},
          fieldPrefix: '',
        },
      ];
      await assertNodeIntegrationRefsUsable(manager, this.logger, {
        workspaceId,
        workflowAuthorId: workflow.createdBy ?? null,
        saverId: userId,
        nodes: checked,
      });
      await assertSopAgentConfigsSavable(manager, {
        workspaceId,
        nodes: checked,
      });
      assertWorkflowNodeConfigsSavable(checked);
      const node = nodes.create({ ...dto, workflowId });
      return this.saveWithUniqueConstraint(nodes, node);
    });
  }

  async update(
    id: string,
    workspaceId: string,
    userId: string,
    dto: UpdateNodeDto,
  ): Promise<Omit<Node, 'workflow'>> {
    // Single query: load the node with its workflow relation and verify the
    // workflow belongs to the caller's workspace. A miss (no row, or a row in a
    // foreign workspace) throws the same NotFoundException so callers cannot
    // probe foreign-workspace rows (IDOR guard).
    const found = await this.nodeRepository.findOne({
      where: { id },
      relations: { workflow: true },
    });
    if (!found || found.workflow?.workspaceId !== workspaceId) {
      throw nodeNotFound();
    }
    const workflowId = found.workflowId;
    return this.nodeRepository.manager.transaction(async (manager) => {
      const workflow = await lockWorkflowInWorkspace(
        manager,
        workflowId,
        workspaceId,
      );
      const nodes = manager.getRepository(Node);
      // 잠근 뒤 다시 읽은 노드가 바뀐 통합 참조를 가리는 기준선이고 저장할 대상이다. 그 사이 지워졌으면 404 다.
      const node = await nodes.findOne({ where: { id, workflowId } });
      if (!node) throw nodeNotFound();
      if (dto.label !== undefined && dto.label !== node.label) {
        await this.assertLabelUnique(nodes, workflowId, dto.label, id);
      }
      await this.assertPlacementInWorkflow(nodes, workflowId, dto);
      if (dto.config !== undefined) {
        const checked = [
          {
            nodeId: id,
            type: node.type,
            config: dto.config,
            stored: { type: node.type, config: node.config },
            fieldPrefix: '',
          },
        ];
        await assertNodeIntegrationRefsUsable(manager, this.logger, {
          workspaceId,
          workflowAuthorId: workflow.createdBy ?? null,
          saverId: userId,
          nodes: checked,
        });
        await assertSopAgentConfigsSavable(manager, {
          workspaceId,
          nodes: checked,
        });
        assertWorkflowNodeConfigsSavable(checked);
      }
      // 보내지 않은 필드는 뺀다(이유는 `omitUndefined` JSDoc). 빼지 않으면 응답에 `description` · `containerId` 가
      // null 로 실리고 위치 · 설정 · 비활성 여부가 빠졌다 — `test/patch-partial-body.e2e-spec.ts` 가 고정한다.
      Object.assign(node, omitUndefined(dto));
      const saved = await this.saveWithUniqueConstraint(nodes, node);
      // `workflow` 관계는 응답이 아니다 — `NodeDto` 가 선언하지 않는데 부모 워크플로 행이 통째로 실렸다
      // (`test/patch-partial-body.e2e-spec.ts` 의 계약 대조가 드러냈다).
      const { workflow: _workflow, ...response } = saved;
      return response;
    });
  }

  /**
   * `containerId` · `toolOwnerId` 는 **같은 워크플로**의 노드만 가리킨다(spec 1-data-model §1.1). 종전엔 다른 워크플로 — 다른
   * 워크스페이스 포함 — 의 노드를 그대로 저장했다(엔진은 워크플로 단위로 읽은 노드 안에서만 매칭해 그 노드는 조용히 실행되지 않았다).
   * type · 순환 검사는 여기서 하지 않는다 — 실행 시점 몫이다(spec data-flow/11-workflow §1.2).
   */
  private async assertPlacementInWorkflow(
    nodes: Repository<Node>,
    workflowId: string,
    dto: { containerId?: string | null; toolOwnerId?: string | null },
  ): Promise<void> {
    const refs: Array<{ field: string; id: string; what: string }> = [];
    if (dto.containerId != null) {
      refs.push({
        field: 'containerId',
        id: dto.containerId,
        what: 'Container',
      });
    }
    if (dto.toolOwnerId != null) {
      refs.push({
        field: 'toolOwnerId',
        id: dto.toolOwnerId,
        what: 'Tool owner',
      });
    }
    if (refs.length === 0) return;
    // 엣지 끝점 검사(`EdgesService.assertEndpointsInWorkflow`)와 같은 형태 — 한 번의 `In()` 조회로 전부 본다.
    const found = await nodes.find({
      where: { id: In(refs.map((ref) => ref.id)), workflowId },
      select: { id: true },
    });
    const foundIds = new Set(found.map((node) => node.id));
    const invalid: InvalidReference[] = refs
      .filter((ref) => !foundIds.has(ref.id))
      .map((ref) => ({
        field: ref.field,
        message: `${ref.what} node not found in this workflow`,
      }));
    if (invalid.length > 0) throwInvalidReferences(invalid);
  }

  async remove(id: string, workspaceId: string): Promise<void> {
    // Single query with workflow relation + workspace check (IDOR guard).
    const node = await this.nodeRepository.findOne({
      where: { id },
      relations: { workflow: true },
    });
    if (!node || node.workflow?.workspaceId !== workspaceId) {
      throw nodeNotFound();
    }
    await this.nodeRepository.remove(node);
  }

  /**
   * Checks that no other node in the same workflow has the given label.
   * @param excludeNodeId - Node ID to exclude from the check (used during update/rename)
   * @throws ConflictException if a node with the same label already exists
   */
  private async assertLabelUnique(
    nodes: Repository<Node>,
    workflowId: string,
    label: string,
    excludeNodeId?: string,
  ): Promise<void> {
    const where: Record<string, unknown> = { workflowId, label };
    if (excludeNodeId) {
      where.id = Not(excludeNodeId);
    }
    const existing = await nodes.findOne({ where });
    if (existing) {
      throw new ConflictException({
        code: 'DUPLICATE_NODE_LABEL',
        message: `A node with label "${label}" already exists in this workflow`,
      });
    }
  }

  private async saveWithUniqueConstraint(
    nodes: Repository<Node>,
    node: Node,
  ): Promise<Node> {
    try {
      return await nodes.save(node);
    } catch (err: unknown) {
      if (
        err instanceof Error &&
        'code' in err &&
        (err as { code?: unknown }).code === '23505'
      ) {
        throw new ConflictException({
          code: 'DUPLICATE_NODE_LABEL',
          message: 'A node with this label already exists in this workflow',
        });
      }
      throw err;
    }
  }
}

function nodeNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'RESOURCE_NOT_FOUND',
    message: 'Node not found',
  });
}
